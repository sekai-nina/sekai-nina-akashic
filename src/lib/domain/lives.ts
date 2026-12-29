/**
 * ライブ記事の作成ワークフロー (#148) のドメイン層。
 *
 * `Live` は 1 つのライブ (ツアー) につき 1 行で、素材置き場のドシエ・X レポの RepoCollection・
 * 生成した記事を束ね、公演 (`LivePerformance`) と披露曲 (`LiveSong` → `Song`) を持つ。
 * ミーグリ (meetgreets.ts) と同じ作りで、共有できる部分は article-workflow.ts にある。
 *
 * Live / LivePerformance / LiveSong は保護テーブル (Live の classification に従う RLS)。
 * ドシエは所有者判定 (app.user_id) が要るので読み書きとも withSession で行う。
 */

import type { ClearanceLevel, LiveSongRole, Prisma } from "@prisma/client";
import { withClearance, withSession, type TransactionClient } from "@/lib/db";
import { accessibleClassifications, assertClearance } from "@/lib/classification";
import {
  addDaysToDateString,
  formatJpDateRange,
  isValidDateString,
  jstDayEndExclusive,
  jstDayStart,
  normalizeText,
} from "@/lib/utils";
import { buildQuery } from "@/lib/twitter/x-search";
import {
  jsonStringArray,
  MATERIAL_WINDOW_DAYS,
  MAX_ARTICLE_CLEARANCE,
  MAX_EXTRA_SKETCH_PROMPT,
  MEETGREET_PERSON_NAME,
  REPORT_WINDOW_DAYS,
} from "@/lib/meetgreet/config";
import { classifyCandidates, type CandidateGroup } from "@/lib/meetgreet/candidates";
import {
  liveKeywords,
  MAX_PERFORMANCES,
  MAX_REPORT_TAG_LENGTH,
  MAX_REPORT_TAGS,
  MAX_SONG_TITLE,
  MAX_SONGS_PER_LIST,
} from "@/lib/live/config";
import {
  isAutoReportSearch,
  liveReportSearch,
  MAX_ARCHIVE_QUERY,
  userExtraOf,
  withMinLikes,
  type ReportSearch,
} from "@/lib/live/report-query";
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { deriveLiveSongs, MAX_SETLIST_ITEMS, SETLIST_SECTIONS } from "@/lib/live/setlist";
import { logAudit } from "./audit";
import { countCollection } from "./repo";
import {
  applyMaterialsToDossier,
  assertContainersFree,
  claimDossierTemplate,
  keepCounts,
  loadDossiers,
  loadMaterialInputs,
  loadNeedsSync,
  refetchCollection,
  WorkflowInputError,
  type ActingUser,
  type DossierBrief,
  type ReportFetchOutcome,
} from "./article-workflow";

export type { ActingUser, DossierBrief, ReportFetchOutcome };

/** 入力が不正なことを呼び出し元 (REST の 400) に伝える */
export class LiveInputError extends WorkflowInputError {}

/** X レポ収集の名前。ミーグリの `… 坂井新奈` に合わせる */
export function collectionNameFor(name: string): string {
  return `${name.trim()} ${MEETGREET_PERSON_NAME}`;
}

export interface PerformanceInput {
  /** 既存の行を残して更新するときの ID。無ければ新しく作る */
  id?: string;
  /** 公演日 (JST "YYYY-MM-DD") */
  date: string;
  venue?: string;
  label?: string;
  note?: string;
  /** 公演限定の追加曲 (ライブ共通の披露曲には入れない) */
  songs?: string[];
  /** センター曲 */
  centerSongs?: string[];
}

export interface SetlistInput {
  performances: PerformanceInput[];
  /** ライブ共通の披露曲 */
  commonSongs?: string[];
}

export interface CreateLiveInput extends SetlistInput {
  name: string;
  note?: string;
  classification?: ClearanceLevel;
  /** 既にある event エンティティを使う (未指定なら同名で find-or-create) */
  entityId?: string;
  /** 既にあるドシエを使う (未指定なら新しく作る) */
  dossierId?: string;
  /** 既にある X レポ収集を使う (未指定なら新しく作る) */
  repoCollectionId?: string;
}

function cleanSongs(list: readonly string[] | undefined, what: string): string[] {
  const out: string[] = [];
  // 同じリストの中の表記揺れ (「HEY!OHISAMA!」と「HEY！OHISAMA！」) も 1 曲にする
  const keys = new Set<string>();
  for (const raw of list ?? []) {
    const t = raw.replace(/\s+/g, " ").trim();
    if (!t) continue;
    if ([...t].length > MAX_SONG_TITLE) {
      throw new LiveInputError(`${what}の曲名が長すぎます (${MAX_SONG_TITLE} 文字まで): ${t.slice(0, 20)}…`);
    }
    const key = normalizeSongTitle(t);
    if (keys.has(key)) continue;
    keys.add(key);
    out.push(t);
  }
  if (out.length > MAX_SONGS_PER_LIST) {
    throw new LiveInputError(`${what}が多すぎます (${MAX_SONGS_PER_LIST} 曲まで)`);
  }
  return out;
}

interface CleanPerformance {
  id?: string;
  date: string;
  venue: string;
  label: string;
  note: string;
  songs: string[];
  centerSongs: string[];
}

/** 公演の入力を検証して整える。順番は入力のまま (= sortOrder になる) */
function cleanSetlist(input: SetlistInput): { performances: CleanPerformance[]; commonSongs: string[] } {
  if (input.performances.length === 0) throw new LiveInputError("公演を 1 つ以上入れてください");
  if (input.performances.length > MAX_PERFORMANCES) {
    throw new LiveInputError(`公演が多すぎます (${MAX_PERFORMANCES} 件まで)`);
  }
  const performances = input.performances.map((p, i) => {
    if (!isValidDateString(p.date)) {
      throw new LiveInputError(`${i + 1} 行目の日付は暦に実在する YYYY-MM-DD で指定してください`);
    }
    return {
      ...(p.id ? { id: p.id } : {}),
      date: p.date,
      venue: (p.venue ?? "").trim(),
      label: (p.label ?? "").trim(),
      note: (p.note ?? "").trim(),
      songs: cleanSongs(p.songs, `${i + 1} 行目の追加曲`),
      centerSongs: cleanSongs(p.centerSongs, `${i + 1} 行目のセンター曲`),
    };
  });
  return { performances, commonSongs: cleanSongs(input.commonSongs, "共通披露曲") };
}

/**
 * 曲名を曲マスタの ID にする (無ければ作る)。
 * `Song` は非保護テーブルだが、同じトランザクションの中で触ってよい (RLS が無いだけ)。
 */
async function resolveSongIds(tx: TransactionClient, titles: Iterable<string>): Promise<Map<string, string>> {
  // 曲は 1 曲ずつ upsert しない (Prisma の upsert は 1 曲 3 クエリで、20 曲で 60 往復になる)。
  // **名寄せキー (normalizedTitle) で既存に寄せる** (#167: 「HEY!OHISAMA!」と「HEY！OHISAMA！」を
  // 別の曲にしない)。無いものだけまとめて作り (同時に同じ曲を作る競合は skipDuplicates が吸う)、引き直す
  const list = [...new Set(titles)];
  const songIds = new Map<string, string>();
  if (list.length > 0) {
    const keyOf = new Map(list.map((t) => [t, normalizeSongTitle(t)] as const));
    const keys = [...new Set(keyOf.values())];
    const have = await tx.song.findMany({
      where: { normalizedTitle: { in: keys } },
      select: { id: true, normalizedTitle: true },
    });
    const idByKey = new Map(have.map((s) => [s.normalizedTitle, s.id]));
    const missing = list.filter((t) => !idByKey.has(keyOf.get(t)!));
    if (missing.length > 0) {
      // 同じキーに畳まれる表記が入力に 2 つあれば先のものを公式表記にする
      const seen = new Set<string>();
      const rows = missing.flatMap((title) => {
        const key = keyOf.get(title)!;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ title, normalizedTitle: key }];
      });
      await tx.song.createMany({ data: rows, skipDuplicates: true });
      const made = await tx.song.findMany({
        where: { normalizedTitle: { in: rows.map((r) => r.normalizedTitle) } },
        select: { id: true, normalizedTitle: true },
      });
      for (const s of made) idByKey.set(s.normalizedTitle, s.id);
    }
    for (const t of list) {
      const id = idByKey.get(keyOf.get(t)!);
      // 起きるとすれば normalizedTitle が title と食い違っている行がある (手で直した等) とき
      if (!id) throw new LiveInputError(`曲「${t}」を曲マスタに登録できませんでした`);
      songIds.set(t, id);
    }
  }
  return songIds;
}

/** 曲を find-or-create して、ライブの LiveSong を丸ごと入れ替える */
async function writeSetlist(
  tx: TransactionClient,
  liveId: string,
  performances: { id: string; songs: string[]; centerSongs: string[] }[],
  commonSongs: string[]
): Promise<void> {
  const titles = new Set<string>(commonSongs);
  for (const p of performances) {
    for (const t of p.songs) titles.add(t);
    for (const t of p.centerSongs) titles.add(t);
  }
  const songIds = await resolveSongIds(tx, titles);
  await writeLiveSongIds(
    tx,
    liveId,
    commonSongs.map((t) => songIds.get(t)!),
    performances.map((p) => ({
      id: p.id,
      songs: p.songs.map((t) => songIds.get(t)!),
      centerSongs: p.centerSongs.map((t) => songIds.get(t)!),
    }))
  );
}

/** ライブの LiveSong を (曲 ID で) 丸ごと入れ替える */
async function writeLiveSongIds(
  tx: TransactionClient,
  liveId: string,
  commonSongs: string[],
  performances: { id: string; songs: string[]; centerSongs: string[] }[]
): Promise<void> {
  await tx.liveSong.deleteMany({ where: { liveId } });

  const rows: Prisma.LiveSongCreateManyInput[] = [];
  const push = (performanceId: string | null, list: string[], role: LiveSongRole) => {
    list.forEach((songId, i) => {
      rows.push({ liveId, performanceId, songId, role, sortOrder: i });
    });
  };
  push(null, commonSongs, "performed");
  for (const p of performances) {
    push(p.id, p.songs, "performed");
    push(p.id, p.centerSongs, "center");
  }
  if (rows.length > 0) await tx.liveSong.createMany({ data: rows });
}

/**
 * 公演のセトリ (LiveSetlistItem) から LiveSong を組み直す。**セトリのある公演が 1 つも無ければ何もしない**
 * (従来の手入力がそのまま正)。セトリの無い公演は今の LiveSong (共通 + 追加) をその公演の曲とみなすので、
 * 一部の公演だけセトリを入れても他の公演の曲は消えない (`deriveLiveSongs`)
 */
async function deriveSongsFromSetlists(tx: TransactionClient, liveId: string): Promise<boolean> {
  const performances = await tx.livePerformance.findMany({
    where: { liveId },
    orderBy: [{ sortOrder: "asc" }, { date: "asc" }],
    select: {
      id: true,
      setlist: { orderBy: { position: "asc" }, select: { songId: true, participated: true, center: true } },
    },
  });
  if (!performances.some((p) => p.setlist.length > 0)) return false;
  const current = await tx.liveSong.findMany({
    where: { liveId },
    orderBy: [{ sortOrder: "asc" }],
    select: { performanceId: true, role: true, songId: true },
  });
  const derived = deriveLiveSongs(
    performances.map((p) => ({
      id: p.id,
      setlist: p.setlist.length > 0 ? p.setlist : null,
      legacySongs: current.filter((s) => s.performanceId === p.id && s.role === "performed").map((s) => s.songId),
      legacyCenter: current.filter((s) => s.performanceId === p.id && s.role === "center").map((s) => s.songId),
    })),
    current.filter((s) => !s.performanceId && s.role === "performed").map((s) => s.songId)
  );
  await writeLiveSongIds(tx, liveId, derived.common, derived.performances);
  return true;
}

/** 公演の初日と最終日 (収集の期間に使う) */
function dateRange(performances: { date: string }[]): { first: string; last: string } {
  const dates = performances.map((p) => p.date).sort();
  return { first: dates[0], last: dates[dates.length - 1] };
}

/** ハッシュタグの入力を整える (前後の空白と `#` を落とし、空と重複を除く) */
export function cleanReportTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim().replace(/^#/, "").trim();
    if (!t) continue;
    if ([...t].length > MAX_REPORT_TAG_LENGTH) {
      throw new LiveInputError(`ハッシュタグが長すぎます (${MAX_REPORT_TAG_LENGTH} 文字まで): ${t.slice(0, 20)}…`);
    }
    if (/\s/.test(t)) throw new LiveInputError(`ハッシュタグに空白は入れられません: ${t}`);
    if (!out.includes(t)) out.push(t);
  }
  if (out.length > MAX_REPORT_TAGS) throw new LiveInputError(`ハッシュタグは ${MAX_REPORT_TAGS} 個までです`);
  return out;
}

/**
 * X レポ収集の条件と期間をライブに追随させる (#150)。
 * 公演を直したとき (初日 / 最終日が動く)とハッシュタグを変えたときに呼ぶ。
 * 収集が見えない (機密を上げられた / 消された) ときは何もしない。
 *
 * **人が手直しした条件は変えない** (期間だけ合わせる)。`savedTags` は、今の条件を組んだときのタグ
 * (タグを変えるときは変える前のもの)。`rebuild` なら手直しを捨ててタグから組み直す。
 * `minLikes` はいいね数の下限 (null で外す。undefined なら今のまま)。入れられないときは黙って捨てずに断る
 */
async function syncReportCollection(
  tx: TransactionClient,
  liveId: string,
  opts: { savedTags?: readonly string[]; rebuild?: boolean; minLikes?: number | null } = {}
): Promise<void> {
  const live = await tx.live.findUnique({
    where: { id: liveId },
    select: {
      reportTags: true,
      performances: { select: { date: true } },
      repoCollection: {
        select: { id: true, groups: true, groupOp: true, query: true, extra: true, excludeRetweets: true, langJa: true },
      },
    },
  });
  const collection = live?.repoCollection;
  if (!live || !collection || live.performances.length === 0) {
    if (opts.minLikes !== undefined) throw new LiveInputError("公演と X レポ収集が無いので、いいね数の条件を入れられません");
    return;
  }
  const tags = jsonStringArray(live.reportTags);
  const range = dateRange(live.performances);
  const auto = opts.rebuild || isAutoReportSearch(collection, opts.savedTags ?? tags);
  if (!auto && opts.minLikes !== undefined) {
    throw new LiveInputError("集める条件が手直しされているので、いいね数の条件を入れられません。ハッシュタグから組み直してください");
  }
  const kept = opts.rebuild ? "" : userExtraOf(collection.extra);
  const userExtra = opts.minLikes === undefined ? kept : withMinLikes(kept, opts.minLikes);
  await tx.repoCollection.update({
    where: { id: collection.id },
    data: {
      // 既にある収集を紐づけた場合に、その収集側の設定 (RT 除外・日本語・追加条件) は壊さない
      ...(auto ? searchData(liveReportSearch(tags, userExtra), collection) : {}),
      startDate: range.first,
      endDate: addDaysToDateString(range.last, REPORT_WINDOW_DAYS),
    },
  });
}

/** 条件を収集の列にする。X の長さの上限を超えるなら、保存する前に止める */
function searchData(search: ReportSearch, flags: { excludeRetweets: boolean; langJa: boolean }) {
  const query = buildQuery(search.groups, search.groupOp, flags.excludeRetweets, flags.langJa, search.extra);
  if ([...query].length > MAX_ARCHIVE_QUERY) {
    throw new LiveInputError(`検索の条件が長すぎます (${MAX_ARCHIVE_QUERY} 文字まで)。ハッシュタグを減らしてください`);
  }
  return { groups: search.groups as unknown as Prisma.InputJsonValue, groupOp: search.groupOp, extra: search.extra, query };
}

/** 一覧・詳細の見出しに出す公演期間 (「2025年9月20日〜11月21日」)。公演が無ければその旨 */
export function livePeriodLabel(live: { firstDate: string | null; lastDate: string | null }): string {
  if (!live.firstDate) return "公演未設定";
  return formatJpDateRange(live.firstDate, live.lastDate ?? live.firstDate);
}

/**
 * 起点。ドシエと X レポ収集を用意して紐づけ、公演と曲を入れる。
 *
 * **X の収集は走らせない** (ミーグリ #118 と同じ。X レポのステップから明示的に実行する)。
 * `dossierId` / `repoCollectionId` を渡すと既にあるものを使う。
 *
 * event エンティティは `entityId` を渡せばそれを使い、無ければライブ名で find-or-create する
 * (このエンティティが付いたアセットも素材候補に出す。過去のライブは既に event エンティティが
 * あるので、作るときに選べるようにしている)。
 *
 * 作成は **1 トランザクション** (途中で落ちたときに名前だけ同じドシエ・収集が孤児として残らない)。
 */
export async function createLive(user: ActingUser, input: CreateLiveInput): Promise<{ id: string }> {
  const name = input.name.trim();
  if (!name) throw new LiveInputError("ライブ名を入れてください");
  const classification = input.classification ?? "internal";
  assertClearance(user.clearance, classification);
  const setlist = cleanSetlist(input);
  const range = dateRange(setlist.performances);

  // **Entity は非保護で、名前が全員に見える。** 記事にできる上限 (internal) より上の機密の
  // ライブは、ライブ名をエンティティとして作らない (作るとライブ名が /entities に出て、
  // Live / ドシエ / 収集に付けた classification が意味を失う)。既にあるものを選ぶのは可
  const entityAllowed = new Set<string>(accessibleClassifications(MAX_ARTICLE_CLEARANCE)).has(classification);

  const created = await withSession(user, async (tx) => {
    // 既にあるものを使う場合は、見えること・まだ他の器に使われていないこと・プールでないことを確かめる
    try {
      await assertContainersFree(tx, input, "live");
      if (input.dossierId) await claimDossierTemplate(tx, user, input.dossierId, "live");
    } catch (e) {
      if (e instanceof WorkflowInputError) throw new LiveInputError(e.message);
      throw e;
    }

    // Entity は非保護 (ポリシーが素通し) なので tx から触ってよい。place 以外なので clearance の絞りも要らない
    let entityId: string | null = null;
    if (input.entityId) {
      const found = await tx.entity.findUnique({
        where: { id: input.entityId },
        select: { id: true, type: true },
      });
      if (!found || found.type !== "event") throw new LiveInputError("指定されたイベントエンティティが見つかりません");
      entityId = found.id;
    } else if (entityAllowed) {
      const entity = await tx.entity.upsert({
        where: { type_canonicalName: { type: "event", canonicalName: name } },
        update: {},
        create: { type: "event", canonicalName: name, normalizedName: normalizeText(name) },
        select: { id: true },
      });
      entityId = entity.id;
    }

    const dossier = input.dossierId
      ? { id: input.dossierId }
      : await tx.dossier.create({
          data: {
            ownerId: user.id,
            title: name,
            summary: `${name}の記事素材`,
            classification,
            // 作成者以外も素材を足せるようにする (ドシエ既定の private では bot も触れない)
            viewMode: "clearance",
            editMode: "clearance",
            // 記事テンプレートは器が決める (#170)
            articleTemplate: "live",
          },
          select: { id: true },
        });
    const collection = input.repoCollectionId
      ? { id: input.repoCollectionId }
      : await tx.repoCollection.create({
          data: {
            name: collectionNameFor(name),
            ...searchData(liveReportSearch([]), { excludeRetweets: true, langJa: true }),
            startDate: range.first,
            endDate: addDaysToDateString(range.last, REPORT_WINDOW_DAYS),
            excludeRetweets: true,
            langJa: true,
            // Live と同じ機密にする (既定の internal のままだと上位機密のライブ名が /repo に出る)
            classification,
          },
          select: { id: true },
        });
    const live = await tx.live.create({
      data: {
        name,
        note: (input.note ?? "").trim(),
        entityId,
        classification,
        dossierId: dossier.id,
        repoCollectionId: collection.id,
        createdById: user.id,
        performances: {
          create: setlist.performances.map((p, i) => ({
            date: p.date,
            venue: p.venue,
            label: p.label,
            note: p.note,
            sortOrder: i,
          })),
        },
      },
      select: { id: true, performances: { select: { id: true }, orderBy: { sortOrder: "asc" } } },
    });
    // **DB が振った ID を使う。** 入力の `id` は作成では受け付けない (REST のスキーマも弾く) が、
    // spread の順序で上書きされると他のライブの公演に曲が紐づくので、ここでも後勝ちにしておく
    await writeSetlist(
      tx,
      live.id,
      live.performances.map((row, i) => ({ ...setlist.performances[i], id: row.id })),
      setlist.commonSongs
    );
    // 既にある収集を紐づけたときは期間をこのライブに合わせる。その収集に作ってあった条件は変えない
    if (input.repoCollectionId) await syncReportCollection(tx, live.id);
    return { liveId: live.id, dossierId: dossier.id, collectionId: collection.id, entityId };
  });

  await logAudit({
    actorId: user.id,
    action: "live.create",
    targetType: "Live",
    targetId: created.liveId,
    metadata: {
      name,
      performances: setlist.performances.length,
      dossierId: created.dossierId,
      collectionId: created.collectionId,
      entityId: created.entityId,
      linkedExisting: !!(input.dossierId || input.repoCollectionId || input.entityId),
    },
  });

  return { id: created.liveId };
}

const listInclude = {
  entity: { select: { id: true, canonicalName: true } },
  repoCollection: {
    select: {
      id: true, name: true, lastFetchedAt: true,
      groups: true, groupOp: true, query: true, extra: true, excludeRetweets: true, langJa: true,
    },
  },
  article: { select: { id: true, shortId: true, title: true, draft: true, dirty: true, lastPushedAt: true } },
  createdBy: { select: { id: true, name: true } },
  performances: {
    select: {
      id: true,
      date: true,
      venue: true,
      label: true,
      note: true,
      sortOrder: true,
      setlistSourceLabel: true,
      setlistSourceUrl: true,
      setlist: {
        orderBy: { position: "asc" },
        select: { section: true, participated: true, center: true, song: { select: { title: true } } },
      },
    },
    orderBy: [{ sortOrder: "asc" }, { date: "asc" }],
  },
  songs: {
    select: { performanceId: true, role: true, sortOrder: true, song: { select: { title: true } } },
    orderBy: [{ sortOrder: "asc" }],
  },
} satisfies Prisma.LiveInclude;

type LiveRow = Prisma.LiveGetPayload<{ include: typeof listInclude }>;

export interface LivePerformanceView {
  id: string;
  date: string;
  venue: string;
  label: string;
  note: string;
  sortOrder: number;
  /** 公演限定の追加曲 */
  songs: string[];
  centerSongs: string[];
  /** セトリ (出ていない曲も含めた全曲、順番どおり)。入っていなければ空 */
  setlist: LiveSetlistItemView[];
  /** セトリの出典。セトリが無ければ空文字 */
  setlistSource: SetlistSource;
}

export interface SetlistSource {
  /** 「Sakamichi Universe」「公式ブログ」等 */
  label: string;
  /** 任意 */
  url: string;
}

export interface LiveSetlistItemView {
  title: string;
  /** 「アンコール」「Wアンコール」。本編は空 */
  section: string;
  participated: boolean;
  center: boolean;
}

/** LiveSong の行を公演ごと / 共通に振り分ける */
function shapeSetlist(row: LiveRow): { performances: LivePerformanceView[]; commonSongs: string[] } {
  const common: string[] = [];
  const byPerf = new Map<string, { songs: string[]; centerSongs: string[] }>();
  for (const s of row.songs) {
    if (!s.performanceId) {
      if (s.role === "performed") common.push(s.song.title);
      continue;
    }
    const bucket = byPerf.get(s.performanceId) ?? { songs: [], centerSongs: [] };
    (s.role === "center" ? bucket.centerSongs : bucket.songs).push(s.song.title);
    byPerf.set(s.performanceId, bucket);
  }
  return {
    commonSongs: common,
    performances: row.performances.map(({ setlistSourceLabel, setlistSourceUrl, ...p }) => ({
      ...p,
      setlistSource: { label: setlistSourceLabel, url: setlistSourceUrl },
      songs: byPerf.get(p.id)?.songs ?? [],
      centerSongs: byPerf.get(p.id)?.centerSongs ?? [],
      setlist: p.setlist.map((s) => ({
        title: s.song.title,
        section: s.section,
        participated: s.participated,
        center: s.center,
      })),
    })),
  };
}

function shapeRow(
  r: LiveRow,
  dossiers: Map<string, DossierBrief>,
  counts: Map<string, { keep: number; total: number }>,
  needsSync: Set<string>
) {
  const { performances, commonSongs } = shapeSetlist(r);
  const range = performances.length > 0 ? dateRange(performances) : null;
  // 曲の行は shape 済みのものだけ返す (生の LiveSong を外に出さない)
  const { songs: _, ...rest } = r;
  return {
    ...rest,
    performances,
    commonSongs,
    /** 初日 / 最終日 (公演が無ければ null) */
    firstDate: range?.first ?? null,
    lastDate: range?.last ?? null,
    dossier: dossiers.get(r.dossierId) ?? null,
    reports: r.repoCollectionId ? (counts.get(r.repoCollectionId) ?? { keep: 0, total: 0 }) : null,
    /** ドシエが記事より新しい = 追記すべきものがある */
    needsSync: r.articleId ? needsSync.has(r.articleId) : false,
  };
}

export async function listLives(user: ActingUser) {
  const loaded = await withSession(user, async (tx) => {
    const rows = await tx.live.findMany({
      orderBy: [{ createdAt: "desc" }],
      include: listInclude,
    });
    const [dossiers, counts] = await Promise.all([
      loadDossiers(tx, rows.map((r) => r.dossierId)),
      keepCounts(tx, rows.flatMap((r) => (r.repoCollectionId ? [r.repoCollectionId] : []))),
    ]);
    return { rows, dossiers, counts };
  });

  // Article は非保護テーブル。**トランザクションの外で引く**
  const needsSync = await loadNeedsSync(
    loaded.rows.flatMap((r) => (r.articleId ? [r.articleId] : [])),
    loaded.dossiers,
    new Map(loaded.rows.flatMap((r) => (r.articleId ? [[r.articleId, r.dossierId] as const] : [])))
  );
  const shaped = loaded.rows.map((r) => shapeRow(r, loaded.dossiers, loaded.counts, needsSync));
  // 初日の新しい順 (公演が無いものは末尾)。作成順だと過去のライブを後から入れたときに並びが崩れる
  shaped.sort((a, b) => (b.firstDate ?? "").localeCompare(a.firstDate ?? ""));
  return shaped;
}

export type LiveSummary = Awaited<ReturnType<typeof listLives>>[number];

export async function getLive(user: ActingUser, id: string) {
  const loaded = await withSession(user, async (tx) => {
    const row = await tx.live.findUnique({ where: { id }, include: listInclude });
    if (!row) return null;
    const [dossiers, counts] = await Promise.all([
      loadDossiers(tx, [row.dossierId]),
      keepCounts(tx, row.repoCollectionId ? [row.repoCollectionId] : []),
    ]);
    return { row, dossiers, counts };
  });
  if (!loaded) return null;

  const needsSync = await loadNeedsSync(
    loaded.row.articleId ? [loaded.row.articleId] : [],
    loaded.dossiers,
    new Map(loaded.row.articleId ? [[loaded.row.articleId, loaded.row.dossierId] as const] : [])
  );
  return shapeRow(loaded.row, loaded.dossiers, loaded.counts, needsSync);
}

export type LiveDetail = NonNullable<Awaited<ReturnType<typeof getLive>>>;

export interface UpdateLiveInput {
  name?: string;
  note?: string;
  /** X レポ収集のハッシュタグ (#150)。変えると収集の条件も追随する */
  reportTags?: string[];
  /** X レポ収集で、いいねがこの数以上の投稿だけを集める。null で外す */
  reportMinLikes?: number | null;
  /** 手直しした収集の条件を捨てて、ハッシュタグから組み直す */
  rebuildReportQuery?: boolean;
  extraSketchPrompt?: string;
}

/**
 * 名前・補足・ハッシュタグ・スケッチの追加指示の更新。作成済みのドシエ・収集・エンティティの
 * 名前は変えない (それぞれの画面で変える。ミーグリの label と同じ扱い)
 */
export async function updateLive(user: ActingUser, id: string, input: UpdateLiveInput) {
  const fields = Object.keys(input).filter((k) => input[k as keyof UpdateLiveInput] !== undefined);
  if (fields.length === 0) throw new LiveInputError("更新項目がありません");
  const name = input.name?.trim();
  if (name !== undefined && !name) throw new LiveInputError("ライブ名を入れてください");
  const reportTags = input.reportTags !== undefined ? cleanReportTags(input.reportTags) : undefined;
  if (input.extraSketchPrompt !== undefined && [...input.extraSketchPrompt].length > MAX_EXTRA_SKETCH_PROMPT) {
    throw new LiveInputError(`スケッチの追加指示が長すぎます (${MAX_EXTRA_SKETCH_PROMPT} 文字まで)`);
  }

  const row = await withClearance(user.clearance, async (tx) => {
    const before = await tx.live.findUnique({ where: { id }, select: { reportTags: true } });
    const updated = await tx.live.update({
      where: { id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(input.note !== undefined ? { note: input.note.trim() } : {}),
        ...(reportTags !== undefined ? { reportTags } : {}),
        ...(input.extraSketchPrompt !== undefined ? { extraSketchPrompt: input.extraSketchPrompt } : {}),
      },
      select: { id: true, name: true, note: true, repoCollectionId: true },
    });
    if (reportTags !== undefined || input.reportMinLikes !== undefined || input.rebuildReportQuery) {
      await syncReportCollection(tx, id, {
        savedTags: jsonStringArray(before?.reportTags),
        rebuild: input.rebuildReportQuery,
        minLikes: input.reportMinLikes,
      });
    }
    return updated;
  });
  await logAudit({
    actorId: user.id,
    action: "live.update",
    targetType: "Live",
    targetId: id,
    metadata: { fields },
  });
  return row;
}

/**
 * 公演と曲を丸ごと入れ替える。
 *
 * `id` 付きの行は残して更新し (= 行の ID が変わらない)、入力に無い既存の行は消す。
 * 曲は毎回 LiveSong を作り直す (差分を取るより単純で、件数も高々数十)。
 */
export async function replaceSetlist(user: ActingUser, live: { id: string }, input: SetlistInput) {
  const setlist = cleanSetlist(input);

  const result = await withSession(user, async (tx) => {
    const found = await tx.live.findUnique({ where: { id: live.id }, select: { id: true } });
    if (!found) throw new LiveInputError("ライブが見つかりません");

    const existing = new Set(
      (await tx.livePerformance.findMany({ where: { liveId: live.id }, select: { id: true } })).map((p) => p.id)
    );
    // 渡された id は既存でも未知でも 2 回は受けない (未知の同じ id が 2 行に化けるのを防ぐ)
    const given = setlist.performances.flatMap((p) => (p.id ? [p.id] : []));
    if (new Set(given).size !== given.length) throw new LiveInputError("同じ公演が 2 回指定されています");
    const keep = given.filter((id) => existing.has(id));

    await tx.livePerformance.deleteMany({ where: { liveId: live.id, id: { notIn: keep } } });

    const written: { id: string; songs: string[]; centerSongs: string[] }[] = [];
    for (const [i, p] of setlist.performances.entries()) {
      const data = { date: p.date, venue: p.venue, label: p.label, note: p.note, sortOrder: i };
      const row =
        p.id && existing.has(p.id)
          ? await tx.livePerformance.update({ where: { id: p.id }, data, select: { id: true } })
          : await tx.livePerformance.create({ data: { ...data, liveId: live.id }, select: { id: true } });
      written.push({ id: row.id, songs: p.songs, centerSongs: p.centerSongs });
    }
    await writeSetlist(tx, live.id, written, setlist.commonSongs);
    // セトリのある公演は手入力より セトリが正 (手入力の欄は画面で読み取り専用にしてある)
    await deriveSongsFromSetlists(tx, live.id);
    // 初日 / 最終日が動くので収集の期間も追随させる
    await syncReportCollection(tx, live.id);
    return { performances: written.length, removed: existing.size - keep.length };
  });

  await logAudit({
    actorId: user.id,
    action: "live.setlist.replace",
    targetType: "Live",
    targetId: live.id,
    metadata: { ...result, commonSongs: setlist.commonSongs.length },
  });
  return result;
}

export interface SetlistItemInput {
  title: string;
  section?: string;
  participated?: boolean;
  center?: boolean;
}

const MAX_SETLIST_SOURCE_LABEL = 100;
const MAX_SETLIST_SOURCE_URL = 1000;

/** セトリの出典を検証する。セトリがあればラベル必須、URL は任意で http(s) のみ */
function cleanSetlistSource(source: Partial<SetlistSource> | undefined, hasItems: boolean): SetlistSource {
  // セトリを消すときは出典も消す
  if (!hasItems) return { label: "", url: "" };
  const label = (source?.label ?? "").replace(/\s+/g, " ").trim();
  const url = (source?.url ?? "").trim();
  if (!label) throw new LiveInputError("セトリの出典を入れてください (どこから写したか)");
  if ([...label].length > MAX_SETLIST_SOURCE_LABEL) {
    throw new LiveInputError(`出典の名前が長すぎます (${MAX_SETLIST_SOURCE_LABEL} 文字まで)`);
  }
  if (url) {
    if (url.length > MAX_SETLIST_SOURCE_URL) throw new LiveInputError("出典の URL が長すぎます");
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      // 下で弾く
    }
    if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
      throw new LiveInputError("出典の URL は http(s):// で始めてください");
    }
  }
  return { label, url };
}

/**
 * 1 公演のセトリ (全曲) を丸ごと入れ替え、ライブの LiveSong (共通披露曲 / 追加曲 / センター曲) を
 * 組み直す。空で保存するとその公演のセトリと出典を消す (LiveSong は直前の派生のまま残る)。
 * センター曲は参加扱いにする。セトリがあれば出典 (どこから写したか) が必須
 */
export async function replacePerformanceSetlist(
  user: ActingUser,
  live: { id: string },
  performanceId: string,
  items: SetlistItemInput[],
  source?: Partial<SetlistSource>
) {
  const cleanSource = cleanSetlistSource(source, items.length > 0);
  if (items.length > MAX_SETLIST_ITEMS) {
    throw new LiveInputError(`セトリが長すぎます (${MAX_SETLIST_ITEMS} 曲まで)`);
  }
  const clean = items.map((it, i) => {
    const title = it.title.replace(/\s+/g, " ").trim();
    if (!title) throw new LiveInputError(`${i + 1} 曲目の曲名が空です`);
    if ([...title].length > MAX_SONG_TITLE) {
      throw new LiveInputError(`${i + 1} 曲目の曲名が長すぎます (${MAX_SONG_TITLE} 文字まで)`);
    }
    const section = (it.section ?? "").trim();
    if (!(SETLIST_SECTIONS as readonly string[]).includes(section)) {
      throw new LiveInputError(`${i + 1} 曲目の区切りが不正です: ${section}`);
    }
    const center = it.center ?? false;
    return { title, section, center, participated: center || (it.participated ?? true) };
  });

  const result = await withSession(user, async (tx) => {
    const perf = await tx.livePerformance.findFirst({
      where: { id: performanceId, liveId: live.id },
      select: { id: true },
    });
    if (!perf) throw new LiveInputError("公演が見つかりません");
    const songIds = await resolveSongIds(
      tx,
      clean.map((c) => c.title)
    );
    await tx.livePerformance.update({
      where: { id: performanceId },
      data: { setlistSourceLabel: cleanSource.label, setlistSourceUrl: cleanSource.url },
    });
    await tx.liveSetlistItem.deleteMany({ where: { liveId: live.id, performanceId } });
    if (clean.length > 0) {
      await tx.liveSetlistItem.createMany({
        data: clean.map((c, position) => ({
          liveId: live.id,
          performanceId,
          songId: songIds.get(c.title)!,
          position,
          section: c.section,
          participated: c.participated,
          center: c.center,
        })),
      });
    }
    await deriveSongsFromSetlists(tx, live.id);
    return {
      songs: clean.length,
      participated: clean.filter((c) => c.participated).length,
      center: clean.filter((c) => c.center).length,
    };
  });

  await logAudit({
    actorId: user.id,
    action: "live.setlist.performance",
    targetType: "Live",
    targetId: live.id,
    metadata: { performanceId, ...result, source: cleanSource.label },
  });
  return result;
}

/**
 * Live の行だけを消す (公演・曲の紐づけは CASCADE)。自動で作ったドシエ / X レポ収集 /
 * event エンティティ・記事は残す (それぞれの画面から消せる。素材が入ったあとに巻き込んで消さない)。
 *
 * **消せるのは作成者か admin だけ** (ミーグリ #112 と同じ。公演・曲の手入力とスケッチ・
 * 除外リストがまとめて消えるので、誰でも消せる状態にしない)。
 */
export async function deleteLive(user: ActingUser, id: string) {
  const row = await withClearance(user.clearance, (tx) =>
    tx.live.findUnique({ where: { id }, select: { createdById: true } })
  );
  if (!row) throw new LiveInputError("見つかりません");
  if (user.role !== "admin" && row.createdById !== user.id) {
    throw new LiveInputError("このライブを消せるのは作った人か管理者だけです");
  }
  await withClearance(user.clearance, (tx) => tx.live.delete({ where: { id } }));
  await logAudit({
    actorId: user.id,
    action: "live.delete",
    targetType: "Live",
    targetId: id,
  });
}

// --- 素材候補 ---

/**
 * 各公演日〜 +MATERIAL_WINDOW_DAYS 日の本人 (坂井新奈) のアセットと、ライブの event エンティティが
 * 付いたアセットを候補にする。分類・初期チェックは純粋関数 classifyCandidates に任せ、
 * キーワードはライブ用 (ライブ名・会場名を含む)、トークの初期チェックはどれかの公演日〜翌日。
 */
export async function listMaterialCandidates(
  user: ActingUser,
  live: {
    name: string;
    dossierId: string;
    entityId: string | null;
    performances: { date: string; venue: string }[];
  }
): Promise<CandidateGroup[]> {
  // 公演日ごとの窓を作り、重なるものはまとめる (ツアーの連日公演で OR が増えすぎないように)
  const windows: { start: Date; end: Date }[] = [];
  for (const date of [...new Set(live.performances.map((p) => p.date))].sort()) {
    const start = jstDayStart(new Date(`${date}T00:00:00Z`));
    const end = jstDayEndExclusive(
      new Date(`${addDaysToDateString(date, MATERIAL_WINDOW_DAYS)}T00:00:00Z`)
    );
    const last = windows[windows.length - 1];
    if (last && start <= last.end) last.end = end > last.end ? end : last.end;
    else windows.push({ start, end });
  }
  // **日付窓とエンティティは別々に引く。** 最上位を OR にすると Postgres が Asset を全件
  // 走査する (実測 220〜650ms。ミーグリと同じ AND の形なら 40ms) ので、2 本に分けて id で畳む
  const wheres: Prisma.AssetWhereInput[] = [];
  if (windows.length > 0) {
    wheres.push({
      entities: { some: { entity: { type: "person", canonicalName: MEETGREET_PERSON_NAME } } },
      OR: windows.map((w) => ({ canonicalDate: { gte: w.start, lt: w.end } })),
    });
  }
  if (live.entityId) wheres.push({ entities: { some: { entityId: live.entityId } } });
  if (wheres.length === 0) return [];

  const dates = [...new Set(live.performances.map((p) => p.date))];
  const keywords = liveKeywords({ name: live.name, venues: live.performances.map((p) => p.venue) });

  return withSession(user, async (tx) => {
    const loaded = await Promise.all(wheres.map((where) => loadMaterialInputs(tx, where, live.dossierId)));
    const seen = new Set<string>();
    const inputs = loaded
      .flatMap((l) => l.inputs)
      .filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)));
    const staffTexts = new Map(loaded.flatMap((l) => [...l.staffTexts]));
    return classifyCandidates(inputs, {
      dates,
      keywords,
      inDossier: loaded[0].inDossier,
      staffTexts,
    });
  });
}

/**
 * チェックされたアセットをドシエに asset_ref で入れる (本体は `applyMaterialsToDossier`)。
 * ドシエが見えないときはこの器のエラーに読み替える (REST が 404 にする)。
 */
export async function applyMaterials(
  user: ActingUser,
  live: { id: string; dossierId: string },
  assetIds: string[]
): Promise<{ added: number; skipped: number }> {
  const ids = [...new Set(assetIds)];
  if (ids.length === 0) return { added: 0, skipped: 0 };

  let result: { added: number; skipped: number };
  try {
    result = await applyMaterialsToDossier(user, live.dossierId, ids);
  } catch (e) {
    if (e instanceof WorkflowInputError) throw new LiveInputError(e.message);
    throw e;
  }

  await logAudit({
    actorId: user.id,
    action: "live.materials.apply",
    targetType: "Live",
    targetId: live.id,
    metadata: { ...result, requested: ids.length, dossierId: live.dossierId },
  });
  return result;
}

/** X レポを (再) 収集する (作成時には走らせないので、ここが最初の収集にもなる) */
export async function refetchReports(
  user: ActingUser,
  live: { id: string; repoCollectionId: string | null },
  maxTweets?: number
): Promise<ReportFetchOutcome> {
  if (!live.repoCollectionId) return { ok: false, error: "X レポ収集が紐づいていません" };
  return refetchCollection(live.repoCollectionId, user.clearance, maxTweets);
}

/** 集めずに、条件に当たる件数だけを X に聞く (期間 1 つにつき約 $0.01) */
export async function countReports(
  user: ActingUser,
  live: { id: string; repoCollectionId: string | null }
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  if (!live.repoCollectionId) return { ok: false, error: "X レポ収集が紐づいていません" };
  try {
    return { ok: true, count: await countCollection(live.repoCollectionId, user.clearance) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 抜粋の提案 / 反映 (excerpts.ts) に渡す器の情報。LLM にはライブ名と公演期間・会場を伝える */
export function liveExcerptTarget(live: {
  id: string;
  dossierId: string;
  name: string;
  firstDate: string | null;
  lastDate: string | null;
  performances: { venue: string }[];
}) {
  const venues = [...new Set(live.performances.map((p) => p.venue.trim()).filter(Boolean))];
  const period = live.firstDate ? `${live.firstDate}〜${live.lastDate ?? live.firstDate}` : "";
  const detail = [period, venues.join(" / ")].filter(Boolean).join("、");
  return {
    kind: "live" as const,
    id: live.id,
    dossierId: live.dossierId,
    subject: detail ? `${live.name}（${detail}）` : live.name,
    inputError: LiveInputError,
  };
}
