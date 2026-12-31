import { drivePreviewHref } from "@/lib/watch/video";
import { DossierKind, Prisma, type AssetKind, type DataSource } from "@prisma/client";
import { withClearance, withSession, type TransactionClient } from "@/lib/db";
import { groupClipRows } from "@/lib/clips/group";
import { isTalkDayKey, talkDaysBounds, talkSpeaker, talkThread, type TalkDayScope } from "@/lib/clip-progress/talk-day";
import { jstDayString } from "@/lib/utils";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { assetFromSourceSql, sourcePatternConds, TALK_DAY_SQL } from "./coverage";

interface Actor { id: string; clearance: string }

const TALK_SOURCE_KEY = "talk";
const NINA_NAME = "坂井新奈";
/** 本人のトーク (本人が写る他メンバーの投稿も含む) か、本文で言及があるもの。1 行ずつ確かめるので、日付で絞るか、見つけた所で止める問い合わせで使う */
const FOCUS_SQL = Prisma.sql`(a."mentionsNina" OR EXISTS (
  SELECT 1 FROM "AssetEntity" ae WHERE ae."assetId" = a.id AND ae."entityId" = ${NINA_ENTITY_ID}
))`;

const DAY_MS = 24 * 3600 * 1000;

/**
 * その日と前後 1 日の範囲。言及の文脈は日をまたぐことがあるので前後も読む。
 * `TALK_DAY_SQL` との文字列比較は索引が効かず 5 秒かかる (実測)
 */
function talkWindowSql(day: string): Prisma.Sql {
  const dayStart = new Date(`${day}T00:00:00+09:00`).getTime();
  const start = new Date(dayStart - DAY_MS);
  const end = new Date(dayStart + 2 * DAY_MS);
  return Prisma.sql`a."canonicalDate" >= ${start.toISOString()}::text::timestamp AND a."canonicalDate" < ${end.toISOString()}::text::timestamp`;
}

export interface TalkClip {
  id: string;
  excerpt: string;
  note: string;
  /** メモの保存先。まとめたクリップではメモを持つ行 */
  noteItemId: string;
  /** 外すときに消す行すべて */
  itemIds: string[];
}

export interface TalkMessage {
  assetId: string;
  kind: AssetKind;
  speaker: string;
  /** 本人の投稿 */
  self: boolean;
  /** 本人でない話し手の言及 */
  mention: boolean;
  /** 時刻順に並べるための ISO 文字列 */
  at: string;
  /** 表示用。別の日のメッセージは日付も付く */
  time: string;
  body: string;
  transcript: string;
  imageUrl: string | null;
  /** Drive のプレーヤー。動画・音声で Drive にあるときだけ */
  playerUrl: string | null;
  clips: TalkClip[];
  /** プールから移した先の企画 (見える範囲) */
  dossiers: { id: string; title: string }[];
}

export interface TalkDay {
  day: string;
  scope: TalkDayScope;
  messages: TalkMessage[];
  /** 言及の assetId → 同じ話し手の前後。本人・言及の表示のときだけ */
  threads: Record<string, { before: TalkMessage[]; after: TalkMessage[] }>;
  focusCount: number;
  totalCount: number;
  done: boolean;
  newerDay: string | null;
  olderDay: string | null;
  nextUnfinishedDay: string | null;
}

async function getTalkSource(tx: TransactionClient): Promise<DataSource | null> {
  return tx.dataSource.findUnique({ where: { key: TALK_SOURCE_KEY } });
}

const canonicalBefore = (at: Date) => Prisma.sql`a."canonicalDate" < ${at.toISOString()}::text::timestamp`;

/**
 * 隣のトークの日。前は全期間の日の一覧 (トーク約 9 万件の集計) を 1 時間ごとに作り直していて、控えが無いと画面が 8 秒待った。
 * 要るのは隣の 1 件ずつなので、`canonicalDate` の索引をその日から順にたどり、見つけた所で止める。
 */
export async function getAdjacentTalkDays(clearance: string, day: string): Promise<{ newer: string | null; older: string | null }> {
  const { start, end } = talkDaysBounds([day])!;
  return withClearance(clearance, async (tx) => {
    const source = await getTalkSource(tx);
    if (!source) return { newer: null, older: null };
    const isTalk = assetFromSourceSql(source);
    const [row] = await tx.$queryRaw<{ newer: string | null; older: string | null }[]>`
      SELECT
        (SELECT ${TALK_DAY_SQL}::text FROM "Asset" a
         WHERE a."canonicalDate" >= ${end.toISOString()}::text::timestamp AND ${isTalk}
         ORDER BY a."canonicalDate" LIMIT 1) AS newer,
        (SELECT ${TALK_DAY_SQL}::text FROM "Asset" a
         WHERE ${canonicalBefore(start)} AND ${isTalk}
         ORDER BY a."canonicalDate" DESC LIMIT 1) AS older
    `;
    return row;
  });
}

/**
 * 次に見る、本人か言及があって、まだ済でない日。新しい日から 1 日ずつさかのぼり、見つけた所で止める。
 * 済の日は 1 件読むだけで丸ごと飛ばす (1 件ずつ条件で落とすと、済が 2 か月続いただけで 1 万件を読んで 3〜5 秒かかった)。
 * 隣の日とは別のトランザクションにして、時間切れに巻き込まない。
 */
export async function getNextUnfinishedTalkDay(clearance: string, day: string): Promise<string | null> {
  const { start } = talkDaysBounds([day])!;
  return withClearance(clearance, async (tx) => {
    const source = await getTalkSource(tx);
    if (!source) return null;
    const done = await tx.materialClipStatus.findMany({ where: { dataSourceKey: TALK_SOURCE_KEY, done: true }, select: { itemKey: true } });
    await tx.$executeRaw`SELECT set_config('statement_timeout', '5s', true)`;
    // その時刻より前で、いちばん新しい素材のある日の始まり (JST の 0 時を UTC で)
    const dayBefore = (at: Prisma.Sql) => Prisma.sql`(
      SELECT date_trunc('day', a."canonicalDate" + interval '9 hours') - interval '9 hours' FROM "Asset" a
      WHERE a."canonicalDate" < ${at} ORDER BY a."canonicalDate" DESC LIMIT 1
    )`;
    const rows = await tx.$queryRaw<{ day: string }[]>`
      WITH RECURSIVE walk AS (
        SELECT d.at, FALSE AS hit FROM (SELECT ${start.toISOString()}::text::timestamp AS at) d
        UNION ALL
        SELECT n.at, CASE
          WHEN n.at IS NULL OR (n.at + interval '9 hours')::date::text = ANY(${done.map((s) => s.itemKey)}) THEN FALSE
          ELSE EXISTS (
            SELECT 1 FROM "Asset" a
            WHERE a."canonicalDate" >= n.at AND a."canonicalDate" < n.at + interval '1 day' AND ${FOCUS_SQL} AND ${assetFromSourceSql(source)}
          ) END
        FROM walk w CROSS JOIN LATERAL (SELECT ${dayBefore(Prisma.sql`w.at`)} AS at) n
        WHERE NOT w.hit AND w.at IS NOT NULL
      )
      SELECT (at + interval '9 hours')::date::text AS day FROM walk WHERE hit
    `;
    return rows[0]?.day ?? null;
  });
}

const timeFormat = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" });
const dateTimeFormat = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

/** その日のトークと、付いているクリップ。無い日は null。 */
export async function getTalkDay(user: Actor, day: string, scope: TalkDayScope): Promise<TalkDay | null> {
  if (!isTalkDayKey(day)) return null;
  const result = await withSession(user, async (tx) => {
    const source = await getTalkSource(tx);
    if (!source) return null;
    const conds = [talkWindowSql(day), ...sourcePatternConds(source)];
    const window = await tx.$queryRaw<{ id: string; title: string; day: string; focus: boolean }[]>`
      SELECT DISTINCT a.id, a.title, ${TALK_DAY_SQL}::text AS day, ${FOCUS_SQL} AS focus
      FROM "Asset" a JOIN "SourceRecord" sr ON sr."assetId" = a.id
      WHERE ${Prisma.join(conds, " AND ")}
    `;
    const found = window.filter((f) => f.day === day);
    if (!found.length) return null;
    const shownIds = new Set(found.filter((f) => scope === "all" || f.focus).map((f) => f.id));
    const focusIds = new Set(found.filter((f) => f.focus).map((f) => f.id));
    const speakerOf = (title: string) => talkSpeaker(title) ?? title;
    const mentionSpeakers = new Set(found.filter((f) => f.focus).map((f) => speakerOf(f.title)).filter((s) => s !== NINA_NAME));
    // 全メンバーの表示では前後がそのまま並ぶので、文脈は読まない
    const contextIds = scope === "focus" ? window.filter((f) => mentionSpeakers.has(speakerOf(f.title))).map((f) => f.id) : [];
    const ids = [...new Set([...shownIds, ...contextIds])];

    const [assets, items, statuses] = await Promise.all([
      tx.asset.findMany({
        where: { id: { in: ids } },
        orderBy: [{ canonicalDate: "asc" }, { id: "asc" }],
        select: {
          id: true, kind: true, title: true, canonicalDate: true, thumbnailUrl: true,
          storageProvider: true, storageKey: true,
          texts: {
            where: { textType: { in: ["message_body", "transcript"] } },
            orderBy: { createdAt: "asc" },
            select: { textType: true, content: true },
          },
        },
      }),
      tx.dossierItem.findMany({
        where: { assetId: { in: ids }, kind: "asset_ref" },
        // 1 つのメッセージのクリップは作った順。メモの保存で並びが変わらないように固定する
        orderBy: { createdAt: "asc" },
        select: {
          id: true, assetId: true, note: true, excerpt: true, clipGroupId: true, sortOrder: true,
          dossier: { select: { id: true, title: true, kind: true } },
        },
      }),
      tx.materialClipStatus.findMany({ where: { dataSourceKey: TALK_SOURCE_KEY, itemKey: day, done: true }, select: { itemKey: true } }),
    ]);

    const inPool = items.filter((i) => i.dossier.kind === DossierKind.clips);
    const groupIds = [...new Set(inPool.flatMap((i) => i.clipGroupId ? [i.clipGroupId] : []))];
    // まとめたクリップの一部が今の表示に無くても、メモと外す対象は全行で決める
    const siblings = groupIds.length ? await tx.dossierItem.findMany({
      where: { clipGroupId: { in: groupIds }, dossier: { kind: DossierKind.clips } },
      select: { id: true, note: true, clipGroupId: true, sortOrder: true },
    }) : [];
    const ungrouped = inPool.filter((i) => !i.clipGroupId);
    const groupOf = new Map(groupClipRows([...siblings, ...ungrouped]).flatMap((g) => g.members.map((m) => [m.id, g] as const)));

    const loaded = assets.map((asset): TalkMessage => {
      const body = asset.texts.find((t) => t.textType === "message_body")?.content ?? "";
      const own = items.filter((i) => i.assetId === asset.id);
      const clips = own.filter((i) => i.dossier.kind === DossierKind.clips).map((i): TalkClip => {
        const group = groupOf.get(i.id);
        return {
          id: i.id, excerpt: i.excerpt, note: group?.head.note ?? i.note, noteItemId: group?.head.id ?? i.id,
          itemIds: group?.members.map((m) => m.id) ?? [i.id],
        };
      });
      const speaker = speakerOf(asset.title);
      const fromDrive = asset.storageProvider === "gdrive" && asset.storageKey;
      return {
        assetId: asset.id, kind: asset.kind, speaker, self: speaker === NINA_NAME, mention: speaker !== NINA_NAME && focusIds.has(asset.id),
        at: asset.canonicalDate?.toISOString() ?? "",
        time: !asset.canonicalDate ? "" : (jstDayString(asset.canonicalDate) === day ? timeFormat : dateTimeFormat).format(asset.canonicalDate),
        body,
        transcript: asset.texts.find((t) => t.textType === "transcript")?.content ?? "",
        imageUrl: asset.thumbnailUrl ?? (asset.kind === "image" && fromDrive ? `/api/drive-image/${asset.storageKey}` : null),
        playerUrl: (asset.kind === "video" || asset.kind === "audio") && fromDrive
          ? drivePreviewHref(asset.storageKey!) : null,
        clips,
        dossiers: [...new Map(own.filter((i) => i.dossier.kind !== DossierKind.clips).map((i) => [i.dossier.id, { id: i.dossier.id, title: i.dossier.title }])).values()],
      };
    });
    const messages = loaded.filter((m) => shownIds.has(m.assetId));
    const threads = scope === "focus"
      ? Object.fromEntries(messages.filter((m) => m.mention).map((m) => [m.assetId, talkThread(loaded, m.assetId)]))
      : {};
    return {
      messages, threads, focusCount: focusIds.size, totalCount: found.length,
      done: statuses.length > 0,
    };
  });
  if (!result) return null;

  // 日の移動先が引けなくても画面は出す
  const failed = (error: unknown) => {
    console.error("talk day nav failed", error instanceof Error ? error.name : "unknown");
    return null;
  };
  const [adjacent, nextUnfinishedDay] = await Promise.all([
    getAdjacentTalkDays(user.clearance, day).catch(failed),
    getNextUnfinishedTalkDay(user.clearance, day).catch(failed),
  ]);
  return {
    day, scope, messages: result.messages, threads: result.threads, focusCount: result.focusCount, totalCount: result.totalCount,
    done: result.done, newerDay: adjacent?.newer ?? null, olderDay: adjacent?.older ?? null, nextUnfinishedDay,
  };
}
