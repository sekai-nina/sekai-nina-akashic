import * as z from "zod";
import { Prisma, type AssetKind } from "@prisma/client";
import { prisma, withSession } from "@/lib/db";
import { HITOKOTO_NONE, hasHitokotoField, hitokotoState, type HitokotoArticle } from "@/lib/articles/hitokoto";
import { canEditDossier } from "@/lib/auth/dossier-permissions";
import { accessibleClassifications } from "@/lib/classification";
import { getAsset } from "@/lib/domain/assets";
import { parseDateOnly, toDateOnlyString } from "@/lib/domain/coverage";
import { searchVideoCaptions } from "@/lib/domain/dictionary";
import { NOT_CLIP_POOL } from "@/lib/domain/dossiers";
import { getFaceSummary } from "@/lib/domain/faces";
import { NINA_ENTITY_ID, ninaAppearanceOf } from "@/lib/nina";
import { resolveEntityNames } from "@/lib/mcp/entity-resolution";
import { search, SearchTooBroadError } from "@/lib/search";
import { ASSET_KIND_LABELS, CLEARANCE_LABELS, HITOKOTO_STATE_LABELS, jstDayEndExclusive, jstDayStart, normalizeText, stripImagePlaceholders, toJstDateOnly } from "@/lib/utils";
import { readSegments } from "@/lib/video/captions";
import { formatTime, youtubeId, youtubeTimeUrl } from "@/lib/video/watch";
import { defineOp, ID, OpError, type OpUser, type Seen } from "./define";

const ALL_ROLES = ["admin", "member", "viewer"] as const;
const SEARCH_LIMIT = 12;
/** 全員の結果が 1 ページに収まらないとき、いっしょに返す坂井新奈の分 */
const NINA_LIMIT = 8;
/** 画面の検索より短く切る。1 回の頼みで何度も探すので、広い語で DB を長く占めない */
const SEARCH_TIMEOUT_MS = 2_500;
/** 期間の無い検索が時間切れになったとき、サーバーで絞る幅 (日) */
const RETRY_DAYS = 365;
/** 種類だけの検索で見る幅 (日)。狭いほうから見て、1 件も無ければ広げる。広く読むと、DB が温まっていないとき数秒かかる */
const NEWEST_DAYS = [10, 60, RETRY_DAYS];
/** 種類を言っているだけの語。どの素材にもあるので、全文検索にかけると時間切れになる */
const BROAD_WORDS = ["坂井新奈", "日向坂46", "メッセージ", "ブログ", "トーク", "写真", "画像", "動画", "日向坂", "坂井", "新奈", "の", " ", "　"];
const CAPTION_LIMIT = 15;
const DOSSIER_LIMIT = 20;
const DOSSIER_ITEM_LIMIT = 40;
/** 本文を 1 回に返す長さ。続きは from で読む */
const TEXT_PAGE = 4_000;

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const clip = (s: string | null | undefined, n: number) => {
  const t = stripImagePlaceholders(s ?? "").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 途中経過に出す語。長い OR は先頭だけ */
const stepWord = (q: string) => q.split("/")[0].trim().slice(0, 20);

const daysAgo = (n: number) => toJstDateOnly(new Date(Date.now() - n * 86_400_000))!;

export function assetMeta(kind: string, date: Date | null): string {
  return [toDateOnlyString(date), ASSET_KIND_LABELS[kind] ?? kind].filter(Boolean).join(" ・ ");
}

export function noteAsset(seen: Seen, a: { id: string; title: string; kind: string; canonicalDate: Date | null }) {
  seen.assets.set(a.id, { title: a.title || "(題名なし)", meta: assetMeta(a.kind, a.canonicalDate) });
}

/** AI に見せてよい企画。持ち主には区分に関係なく RLS が見せるので、ここで区分でも絞る */
export function dossierWhere(user: OpUser) {
  return { ...NOT_CLIP_POOL, classification: { in: accessibleClassifications(user.clearance) } };
}

/**
 * 種類を言っているだけの検索 (「ブログの写真」「トーク」) なら、題名の語と種類に読み替える。具体的な語があれば null。
 * 題名は「坂井新奈ブログ「…」」「坂井新奈トーク 2026.5.11」の形
 */
export function broadSearch(q: string): { nina: boolean; words: string[]; kinds: AssetKind[] } | null {
  let rest = q.replaceAll("/", "");
  for (const w of BROAD_WORDS) rest = rest.replaceAll(w, "");
  if (rest) return null;
  return {
    nina: /坂井|新奈/.test(q),
    words: [...(/ブログ/.test(q) ? ["ブログ"] : []), ...(/トーク|メッセージ/.test(q) ? ["トーク"] : [])],
    kinds: [...(/写真|画像/.test(q) ? ["image" as const] : []), ...(/動画/.test(q) ? ["video" as const] : [])],
  };
}

/** 新しい順に読むだけの検索。日付の索引を使い、期間の外は読まない */
async function listNewest(
  user: OpUser,
  q: { nina: boolean; words: string[]; kinds: AssetKind[]; entityIds?: string[]; from: string; to?: string; page: number },
): Promise<{ id: string; title: string; kind: AssetKind; canonicalDate: Date | null; messageBodyPreview: string | null }[]> {
  const from = parseDateOnly(q.from);
  const to = parseDateOnly(q.to ?? toJstDateOnly(new Date())!);
  if (!from || !to) throw new OpError("日付は YYYY-MM-DD で書いてください");
  return withSession(user, async (tx) => {
    await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(SEARCH_TIMEOUT_MS)}, true)`;
    // 題名を '' とつなぐのは、PGroonga の索引でなく日付の索引を使わせるため。`::timestamp` が無いと、RLS の下で日付の索引が使われない (dateRangeCondition と同じ)
    return tx.$queryRaw<{ id: string; title: string; kind: AssetKind; canonicalDate: Date | null; messageBodyPreview: string | null }[]>`
      SELECT a."id", a."title", a."kind", a."canonicalDate", a."messageBodyPreview"
      FROM "Asset" a
      WHERE a."canonicalDate" >= ${jstDayStart(from)}::timestamp AND a."canonicalDate" < ${jstDayEndExclusive(to)}::timestamp
        ${q.nina ? Prisma.sql`AND (a."title" || '') LIKE '%坂井新奈%'` : Prisma.empty}
        ${q.words.length ? Prisma.sql`AND (a."title" || '') LIKE ANY (${q.words.map((w) => `%${w}%`)})` : Prisma.empty}
        ${q.kinds.length ? Prisma.sql`AND a."kind"::text = ANY (${q.kinds})` : Prisma.empty}
        ${q.entityIds ? Prisma.sql`AND EXISTS (SELECT 1 FROM "AssetEntity" e WHERE e."assetId" = a."id" AND e."entityId" = ANY (${q.entityIds}))` : Prisma.empty}
      ORDER BY a."canonicalDate" DESC, a."id" DESC
      LIMIT ${SEARCH_LIMIT} OFFSET ${(q.page - 1) * SEARCH_LIMIT}
    `;
  }).catch((e: unknown) => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.meta?.code === "57014") throw new SearchTooBroadError();
    throw e;
  });
}

/** 記事の出典を一度に渡す数 */
const MAX_SOURCES = 60;

/** 番組の略称 → 題名に入っている正式な名前 */
const SHOW_TITLES = new Map([["ひなあい", "日向坂で会いましょう"], ["ひななり", "日向坂になりましょう"], ["ひなちゃんねる", "日向坂ちゃんねる"]]);

export const searchAssets = defineOp({
  name: "asset.search",
  tool: "search_assets",
  label: "素材を探す",
  risk: "read",
  roles: ALL_ROLES,
  step: (i) => (i.q.trim() ? `「${stepWord(i.q)}」を探しています` : "素材を探しています"),
  description:
    "Akashic の素材 (写真・動画・ブログ・トークなど) を全文検索する。題名・本文・OCR・文字起こしが対象。" +
    "q は空白で分割されない 1 つの語。似た言い方をまとめて探すときは「猫/ネコ/ねこ」のように / でつなぐ。文ではなく短い語で探す。" +
    "/ は「どれか」なので、番組名と中身の語をつながない。番組の回を内容で探すときは、番組名を inTitle、中身の語を q に入れる (例: inTitle「ひなあい」・q「料理/クッキング/お菓子」)。" +
    "「いちばん新しいブログの写真」のように種類だけで探すなら、q は「坂井新奈ブログ」「坂井新奈トーク」とし kinds で絞る (ほかの人の分も入っているので、だれのと言われなければ坂井新奈の分を探す。だれでもよければ「ブログ」)。期間を付けなければ最近の分だけを新しい順に返す (searched に出る)。もっと前が要るときは dateFrom・dateTo を付ける。語で探した結果は、題名に一致したものが先、その中で新しい順。" +
    "people を付けない検索が 1 ページに収まらないときは、坂井新奈の分を nina に分けて返す (items は全員の分の先頭だけなので、坂井新奈のものがあるかは nina で見る)。",
  input: z.object({
    q: z.string().max(200).default("").describe("探す語。絞り込みだけなら空でよい"),
    inTitle: z.string().trim().min(2).max(50).optional().describe("題名にこの語が入ったものだけ。番組名は略称でよい"),
    kinds: z.array(z.enum(["image", "video", "audio", "text", "document", "other"])).max(6).optional(),
    people: z.array(z.string().max(50)).max(5).optional().describe("この人物・タグ・場所が紐づくもの (いずれか)。名前で書く"),
    dateFrom: DATE.optional().describe("YYYY-MM-DD"),
    dateTo: DATE.optional().describe("YYYY-MM-DD"),
    page: z.number().int().min(1).max(20).default(1),
  }),
  async run({ user, seen }, i) {
    let entityIds: string[] | undefined;
    if (i.people?.length) {
      const r = await resolveEntityNames(i.people, { clearance: user.clearance });
      entityIds = r.resolved.map((e) => e.id);
      if (entityIds.length === 0) return { total: 0, items: [], note: `「${i.people.join("」「")}」という人物・タグが見つかりません` };
    }
    const tooBroad = (e: unknown): never => {
      if (e instanceof SearchTooBroadError) throw new OpError("広すぎて探しきれません。dateFrom・dateTo で期間を絞るか、もっと具体的な語で探し直してください");
      throw e;
    };
    const undated = !i.dateFrom && !i.dateTo;
    const searched = (from: string) => ({ searched: `${from} から${i.dateTo ?? "今日"}まで。もっと前は探していない` });

    const titleIncludes = i.inTitle && (SHOW_TITLES.get(i.inTitle) ?? i.inTitle);
    const broad = titleIncludes ? null : broadSearch(i.q);
    if (broad) {
      const list = (from: string) => listNewest(user, { nina: broad.nina, words: broad.words, kinds: i.kinds ?? broad.kinds, entityIds, from, to: i.dateTo, page: i.page });
      const back = (days: number) => (i.dateTo ? toJstDateOnly(new Date((parseDateOnly(i.dateTo) ?? new Date()).getTime() - days * 86_400_000))! : daysAgo(days));
      const windows = i.dateFrom ? [i.dateFrom] : NEWEST_DAYS.map(back);
      let from = windows[0];
      let rows: Awaited<ReturnType<typeof list>> = [];
      for (from of windows) {
        rows = await list(from).catch(tooBroad);
        if (rows.length) break;
      }
      for (const a of rows) noteAsset(seen, a);
      return {
        order: "新しい順",
        ...searched(from),
        page: i.page,
        more: rows.length === SEARCH_LIMIT,
        items: rows.map((a) => ({
          id: a.id,
          kind: a.kind,
          title: a.title,
          date: toDateOnlyString(a.canonicalDate),
          ...(a.messageBodyPreview ? { preview: clip(a.messageBodyPreview, 160) } : {}),
        })),
      };
    }

    const find = (from: string | undefined, timeout: number, nina = false) =>
      search(
        {
          q: i.q,
          titleIncludes,
          kinds: i.kinds,
          entityIds: nina ? [NINA_ENTITY_ID] : entityIds,
          dateFrom: from ? (parseDateOnly(from) ?? undefined) : undefined,
          dateTo: i.dateTo ? (parseDateOnly(i.dateTo) ?? undefined) : undefined,
          page: nina ? 1 : i.page,
          perPage: nina ? NINA_LIMIT : SEARCH_LIMIT,
        },
        user.clearance,
        { statementTimeoutMs: timeout },
      );
    // 期間の無い検索が時間切れになったら、最近の分だけを見る。AI に絞り直させると 1 往復 (数秒) よけいにかかる
    let from = i.dateFrom;
    let result = await find(from, undated ? SEARCH_TIMEOUT_MS : SEARCH_TIMEOUT_MS * 2).catch((e: unknown) => {
      if (!undated || !(e instanceof SearchTooBroadError)) return tooBroad(e);
      return null;
    });
    if (!result) {
      from = daysAgo(RETRY_DAYS);
      result = await find(from, SEARCH_TIMEOUT_MS).catch(tooBroad);
    }
    // 全員の分は新しい順の先頭しか見えず、「餃子」なら 182 件の先頭 12 件に坂井新奈のものが 1 件も無い。
    // AI がそれを見て「無い」と答えないよう、溢れたときは坂井新奈の分をここで探して渡す (AI に探し直させると 1 往復よけいにかかる)
    const crowded = i.q.trim() !== "" && !entityIds && i.page === 1 && result.total > result.items.length;
    const nina = crowded
      ? await find(from, SEARCH_TIMEOUT_MS, true).catch((e: unknown) => {
          if (e instanceof SearchTooBroadError) return null;
          throw e;
        })
      : undefined;
    for (const a of [...result.items, ...(nina?.items ?? [])]) noteAsset(seen, { id: a.assetId, title: a.assetTitle, kind: a.assetKind, canonicalDate: a.canonicalDate });
    /** 坂井新奈の分があるとき、全員の分は短くする (結果の長さと費用を増やさない) */
    const row = (a: (typeof result.items)[number], short = false) => ({
      id: a.assetId,
      kind: a.assetKind,
      title: a.assetTitle,
      date: toDateOnlyString(a.canonicalDate),
      text: a.snippets.map((s) => clip(s, short ? 60 : 160)).slice(0, short ? 1 : 2),
      ...(a.bodyPreview && !short ? { preview: clip(a.bodyPreview, 160) } : {}),
      people: a.personNames.slice(0, 6),
      tags: a.tagNames.slice(0, 6),
    });
    return {
      // 結果は長さで切られるので、坂井新奈の分を先に置く
      ...(nina === undefined ? {} : nina ? { nina: { total: nina.total, items: nina.items.map((a) => row(a)) } } : { nina: "探しきれなかった。people に坂井新奈を入れ、期間を絞って探し直す" }),
      total: result.total,
      ...(undated && from ? searched(from) : {}),
      page: i.page,
      // 坂井新奈の分に出したものは繰り返さない
      items: result.items.filter((a) => !nina?.items.some((n) => n.assetId === a.assetId)).map((a) => row(a, !!nina?.total)),
    };
  },
});

export const searchCaptions = defineOp({
  name: "caption.search",
  tool: "search_captions",
  label: "動画の字幕を探す",
  risk: "read",
  roles: ALL_ROLES,
  step: (i) => `動画の字幕で「${stepWord(i.q)}」を探しています`,
  description:
    "YouTube の動画の字幕から、その語を話している場所 (秒) を探す。空白・全角半角の違いは無視する。" +
    "字幕は聞こえたとおりなので、言い方の違い (ひらがな・漢字・似た語) は、初めから「料理/クッキング/お菓子作り」のように / で 5 つまでつないで 1 回で探す。動画の題名・番組名・企画名は字幕に無いので、search_assets (kinds: video) で探す。",
  input: z.object({ q: z.string().min(1).max(100) }),
  async run({ user, seen }, i) {
    const hits = await searchVideoCaptions(user.clearance, i.q.split("/").slice(0, 5));
    const shown = hits.slice(0, CAPTION_LIMIT);
    for (const h of shown) {
      seen.assets.set(h.assetId, { title: h.title || "(題名なし)", meta: assetMeta("video", h.at ? new Date(h.at) : null) });
      const at = seen.moments.get(h.assetId) ?? new Map<number, string>();
      at.set(Math.floor(h.sec), youtubeTimeUrl(h.youtubeId, h.sec));
      seen.moments.set(h.assetId, at);
      seen.opened.add(h.assetId);
    }
    return {
      total: hits.length,
      items: shown.map((h) => ({ id: h.assetId, title: h.title, date: h.at?.slice(0, 10) ?? null, sec: Math.floor(h.sec), time: formatTime(h.sec), text: clip(h.text, 200) })),
    };
  },
});

/** 1 回に読む字幕の長さ (秒) */
const CAPTION_WINDOW_SEC = 180;

export const readCaptions = defineOp({
  name: "caption.read",
  tool: "read_captions",
  label: "動画の字幕を読む",
  risk: "read",
  roles: ALL_ROLES,
  step: (i) => `動画の ${formatTime(i.sec)} あたりの字幕を読んでいます`,
  description:
    "YouTube の動画 1 本の字幕を、sec の少し前から 3 分ぶん読む。search_captions で当たった場所の前後の話を確かめるときに使う。字幕は自動で作られたもので、聞き違いがある。",
  input: z.object({ id: ID, sec: z.number().min(0).max(100_000).transform(Math.floor) }),
  async run({ user, seen }, i) {
    const row = await withSession(user, (tx) =>
      tx.videoCaption.findFirst({
        where: { assetId: i.id, error: null },
        select: {
          segments: true,
          asset: { select: { id: true, title: true, kind: true, canonicalDate: true, sourceRecords: { where: { url: { contains: "youtu" } }, select: { url: true }, take: 5 } } },
        },
      }),
    );
    const yt = row?.asset.sourceRecords.map((x) => youtubeId(x.url)).find((v): v is string => !!v);
    if (!row || !yt) throw new OpError("その動画の字幕はありません");
    const start = Math.max(0, i.sec - 30);
    const lines = readSegments(row.segments).filter((s) => s.e >= start && s.s <= start + CAPTION_WINDOW_SEC);
    noteAsset(seen, row.asset);
    seen.opened.add(i.id);
    const at = seen.moments.get(i.id) ?? new Map<number, string>();
    for (const l of lines) at.set(Math.floor(l.s), youtubeTimeUrl(yt, l.s));
    seen.moments.set(i.id, at);
    return { id: i.id, title: row.asset.title, date: toDateOnlyString(row.asset.canonicalDate), lines: lines.map((l) => `${formatTime(l.s)} ${l.t}`) };
  },
});

/** 見せる企画のメモの長さ */
export const DOSSIER_MEMO_SHOWN = 600;
/** 見せる説明の長さ */
export const DESCRIPTION_SHOWN = 500;
/** 子の素材 (ブログの写真など) を見せる数。1 回の頼みで変えられる件数に合わせる */
const CHILDREN_SHOWN = 20;

export const readAsset = defineOp({
  name: "asset.read",
  tool: "read_asset",
  label: "素材を読む",
  risk: "read",
  roles: ALL_ROLES,
  step: "素材の中身を読んでいます",
  description: "素材 1 件の中身 (日付・本文・紐づく人物やタグ・写っている人・坂井新奈の印・機密・子の素材・入っている企画) を読む。長い本文は from で続きを読む。",
  input: z.object({ id: ID, from: z.number().int().min(0).max(1_000_000).default(0).describe("本文の何文字目から") }),
  async run({ user, seen }, i) {
    const [a, faces, inDossiers, children] = await Promise.all([
      getAsset(i.id, user.clearance),
      getFaceSummary(user.clearance, i.id).catch(() => null),
      withSession(user, (tx) =>
        tx.dossier.findMany({ where: { ...dossierWhere(user), items: { some: { assetId: i.id } } }, select: { id: true, title: true }, take: 10 }),
      ),
      // ブログの写真・雑誌のページなど
      withSession(user, (tx) =>
        tx.assetRelation.findMany({
          where: { sourceId: i.id, relationType: "parent_child" },
          orderBy: { sortOrder: "asc" },
          select: { target: { select: { id: true, title: true, kind: true, canonicalDate: true } } },
          take: CHILDREN_SHOWN + 1,
        }),
      ),
    ]);
    if (!a) throw new OpError("その素材は見つからないか、ここでは読めません");
    noteAsset(seen, a);
    seen.opened.add(a.id);
    const kids = children.slice(0, CHILDREN_SHOWN).map((c) => c.target);
    for (const c of kids) noteAsset(seen, c);
    for (const d of inDossiers) seen.dossiers.set(d.id, { title: d.title });
    const body = a.texts.map((t) => `【${t.textType}】\n${stripImagePlaceholders(t.content)}`).join("\n\n");
    // 結果は 7,000 字で切れる。子が多いときは本文を短くし、続きの印は本文より前に置く
    const page = kids.length > 5 ? TEXT_PAGE / 2 : TEXT_PAGE;
    return {
      id: a.id,
      kind: a.kind,
      title: a.title,
      description: clip(a.description, DESCRIPTION_SHOWN),
      date: toJstDateOnly(a.canonicalDate),
      confidentiality: CLEARANCE_LABELS[a.classification],
      nina: { appears: "出ている", absent: "出ていない", unchecked: "未確認" }[ninaAppearanceOf(a)],
      ...(kids.length ? { children: kids.map((c) => ({ id: c.id, title: clip(c.title, 60), kind: c.kind })), ...(children.length > kids.length ? { moreChildren: `${CHILDREN_SHOWN} 件より多い` } : {}) } : {}),
      linked: a.entities.slice(0, 30).map((e) => `${e.entity.type}:${e.entity.canonicalName}`),
      facesInPhoto: faces?.appearing.map((f) => f.name) ?? [],
      sources: a.sourceRecords.slice(0, 5).map((s) => ({ title: s.title, publisher: s.publisher, date: s.publishedAt?.toISOString().slice(0, 10) ?? null })),
      dossiers: inDossiers,
      ...(body.length > i.from + page ? { more: { nextFrom: i.from + page, total: body.length } } : {}),
      text: body.slice(i.from, i.from + page),
    };
  },
});

export const listDossiers = defineOp({
  name: "dossier.list",
  tool: "list_dossiers",
  label: "企画を探す",
  risk: "read",
  roles: ALL_ROLES,
  step: "企画を探しています",
  description: "企画の一覧を新しい順に返す。q で題名 (とその企画の記事の題名) を絞る。短い語で探す。",
  input: z.object({ q: z.string().max(60).default("") }),
  async run({ user, seen }, i) {
    const rows = await withSession(user, (tx) =>
      tx.dossier.findMany({
        where: dossierWhere(user),
        orderBy: { createdAt: "desc" },
        select: {
          id: true, title: true, createdAt: true, ownerId: true, classification: true, viewMode: true, editMode: true,
          articles: { select: { title: true }, take: 3 },
        },
      }),
    );
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const hit = rows.filter((d) => {
      const hay = normalizeText([d.title, ...d.articles.map((a) => a.title)].join(" "));
      return words.every((w) => hay.includes(w));
    });
    const shown = hit.slice(0, DOSSIER_LIMIT);
    for (const d of shown) seen.dossiers.set(d.id, { title: d.title });
    return {
      total: hit.length,
      items: shown.map((d) => ({ id: d.id, title: d.title, createdOn: d.createdAt.toISOString().slice(0, 10), canEdit: canEditDossier(user, d) })),
    };
  },
});

export const readDossier = defineOp({
  name: "dossier.read",
  tool: "read_dossier",
  label: "企画を読む",
  risk: "read",
  roles: ALL_ROLES,
  step: "企画を読んでいます",
  description: "企画 1 つのメモ・共有設定・機密と、入っているものの一覧を返す。長い企画は from で続きを読む。",
  input: z.object({ id: ID, from: z.number().int().min(0).max(10_000).default(0).describe("何件目から") }),
  async run(ctx, i) {
    const { items, ...d } = await dossierContents(ctx, i.id, 120, { from: i.from, itemIds: true });
    // 結果は 7,000 字で切れる。入る所までにして、続きがあることを必ず書く
    let shown = items.length;
    while (shown > 1 && JSON.stringify({ ...d, items: items.slice(0, shown) }).length > 6_500) shown--;
    const next = i.from + (shown < items.length ? items[shown].index! : DOSSIER_ITEM_LIMIT);
    return { ...d, ...(next < d.itemCount ? { more: { nextFrom: next, total: d.itemCount } } : {}), items: items.slice(0, shown).map(({ index: _, ...it }) => it) };
  },
});

/** 企画の中身。`chars` は素材ごとの抜粋・メモを渡す長さ (作業台では、人の書いたメモを切らないよう長くする) */
export async function dossierContents({ user, seen }: { user: OpUser; seen: Seen }, id: string, chars: number, page: { from: number; itemIds?: boolean } = { from: 0 }) {
  const d = await withSession(user, (tx) =>
    tx.dossier.findFirst({
      where: { ...dossierWhere(user), id },
      select: {
        id: true, title: true, summary: true, viewMode: true, editMode: true, classification: true,
        articles: { select: { shortId: true, title: true, draft: true }, take: 5 },
        _count: { select: { items: true } },
        items: {
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
          skip: page.from,
          take: DOSSIER_ITEM_LIMIT,
          select: {
            id: true, kind: true, caption: true, note: true, excerpt: true, assetId: true,
            asset: { select: { id: true, title: true, kind: true, canonicalDate: true } },
          },
        },
      },
    }),
  );
  if (!d) throw new OpError("その企画は見つからないか、ここでは読めません");
  seen.dossiers.set(d.id, { title: d.title });
  for (const a of d.articles) seen.articles.set(a.shortId, { title: a.title });
  // 素材が見えない行 (上の機密) は、抜粋・見出しも含めて渡さない
  const items = d.items.map((it, index) => ({ ...it, index })).filter((it) => it.assetId === null || it.asset);
  for (const it of items) if (it.asset) noteAsset(seen, it.asset);
  return {
    id: d.id,
    title: d.title,
    memo: clip(d.summary, DOSSIER_MEMO_SHOWN),
    canView: d.viewMode === "private" ? "作った人だけ" : "権限のある全員",
    canEdit: d.editMode === "private" ? "作った人だけ" : "権限のある全員",
    confidentiality: CLEARANCE_LABELS[d.classification],
    articles: d.articles,
    itemCount: d._count.items,
    items: items.map((it) => ({
      ...(page.itemIds ? { itemId: it.id, index: it.index } : {}),
      ...(it.asset ? { assetId: it.asset.id, kind: it.asset.kind, title: it.asset.title, date: toDateOnlyString(it.asset.canonicalDate) } : { kind: it.kind, title: it.caption }),
      ...(it.excerpt ? { excerpt: clip(it.excerpt, chars) } : {}),
      ...(it.note ? { note: clip(it.note, chars) } : {}),
    })),
  };
}

/** ふぃたんに見せる、今のひとこと */
function hitokotoForAi(a: HitokotoArticle) {
  if (!hasHitokotoField(a.type)) return {};
  const state = hitokotoState(a);
  return { hitokoto: { text: a.hitokoto === "" ? HITOKOTO_NONE : (a.hitokoto ?? null), state: HITOKOTO_STATE_LABELS[state] } };
}

export const readArticle = defineOp({
  name: "article.read",
  tool: "read_article",
  label: "記事を読む",
  risk: "read",
  roles: ALL_ROLES,
  step: "記事を読んでいます",
  description: "記事を読む。shortId が分かればその本文と出典を、分からなければ q (題名の一部) で一覧を返す。",
  input: z.object({ shortId: ID.optional(), q: z.string().max(60).optional(), from: z.number().int().min(0).max(1_000_000).default(0) }),
  async run({ user, seen }, i) {
    // Article は保護テーブルではない (docs/security-dev.md)。出典だけ RLS で絞る
    if (!i.shortId) {
      if (!i.q?.trim()) throw new OpError("shortId か q が要ります");
      const rows = await prisma.article.findMany({
        where: { title: { contains: i.q.trim(), mode: "insensitive" } },
        orderBy: { updatedAt: "desc" },
        take: 10,
        select: { shortId: true, title: true, draft: true },
      });
      for (const a of rows) seen.articles.set(a.shortId, { title: a.title });
      return { items: rows };
    }
    const shortId = i.shortId;
    const a = await withSession(user, (tx) =>
      tx.article.findUnique({
        where: { shortId },
        select: {
          shortId: true, title: true, draft: true, needsReview: true, body: true, dossierId: true, type: true, hitokoto: true, hitokotoBodyHash: true,
          sources: {
            where: { classification: { in: accessibleClassifications(user.clearance) } },
            orderBy: { sortOrder: "asc" },
            take: MAX_SOURCES + 1,
            select: { id: true, sourceNo: true, label: true, status: true, assetId: true, asset: { select: { id: true, title: true, kind: true, canonicalDate: true } } },
          },
        },
      }),
    );
    if (!a) throw new OpError("その記事は見つかりません");
    seen.articles.set(a.shortId, { title: a.title });
    for (const s of a.sources) if (s.asset) noteAsset(seen, s.asset);
    return {
      shortId: a.shortId,
      title: a.title,
      published: !a.draft,
      ...(a.needsReview ? { reviewed: false } : {}),
      dossierId: a.dossierId,
      ...hitokotoForAi(a),
      body: a.body.slice(i.from, i.from + TEXT_PAGE),
      ...(a.body.length > i.from + TEXT_PAGE ? { more: { nextFrom: i.from + TEXT_PAGE, total: a.body.length } } : {}),
      ...(a.sources.length > MAX_SOURCES ? { note: `出典は先頭の ${MAX_SOURCES} 件だけ。残りは記事のページで見てもらう` } : {}),
      sources: a.sources.slice(0, MAX_SOURCES).filter((s) => !s.assetId || s.asset).map((s) => ({ id: s.id, no: s.sourceNo, label: s.label, status: s.status, assetId: s.asset?.id ?? null })),
    };
  },
});
