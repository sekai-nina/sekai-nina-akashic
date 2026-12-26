import * as z from "zod";
import { prisma, withSession } from "@/lib/db";
import { canEditDossier } from "@/lib/auth/dossier-permissions";
import { accessibleClassifications } from "@/lib/classification";
import { getAsset } from "@/lib/domain/assets";
import { parseDateOnly, toDateOnlyString } from "@/lib/domain/coverage";
import { searchVideoCaptions } from "@/lib/domain/dictionary";
import { NOT_CLIP_POOL } from "@/lib/domain/dossiers";
import { getFaceSummary } from "@/lib/domain/faces";
import { resolveEntityNames } from "@/lib/mcp/entity-resolution";
import { search, SearchTooBroadError } from "@/lib/search";
import { ASSET_KIND_LABELS, normalizeText, stripImagePlaceholders, toJstDateOnly } from "@/lib/utils";
import { readSegments } from "@/lib/video/captions";
import { formatTime, youtubeId, youtubeTimeUrl } from "@/lib/video/watch";
import { defineOp, ID, OpError, type OpUser, type Seen } from "./define";

const ALL_ROLES = ["admin", "member", "viewer"] as const;
const SEARCH_LIMIT = 12;
/** 画面の検索より短く切る。1 回の頼みで何度も探すので、広い語で DB を長く占めない */
const SEARCH_TIMEOUT_MS = 2_500;
/** 広い頼みを、AI に聞き直さずにサーバーで絞る幅 (日) */
const RECENT_DAYS = 60;
const RETRY_DAYS = 365;
/** 種類を言っているだけの語。これだけでは全部の素材に当たる */
const BROAD_WORD = /^(?:ブログ|トーク|写真|画像|動画|メッセージ|坂井新奈|坂井|新奈|日向坂46|日向坂|坂井新奈ブログ|坂井新奈トーク)$/;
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
    "数万件あるので、「ブログ」「写真」のような広い語や絞り込みだけで期間を付けずに探すと、最近の分だけを返す (searched に出る)。もっと前が要るときは dateFrom・dateTo を付ける。結果は、題名に一致したものが先、その中で新しい順。",
  input: z.object({
    q: z.string().max(200).default("").describe("探す語。絞り込みだけなら空でよい"),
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
    if (!i.q.trim() && !entityIds && !i.kinds?.length && !i.dateFrom && !i.dateTo) throw new OpError("探す語か絞り込みが要ります");
    const find = (from: string | undefined, timeout: number) =>
      search(
        {
          q: i.q,
          kinds: i.kinds,
          entityIds,
          dateFrom: from ? (parseDateOnly(from) ?? undefined) : undefined,
          dateTo: i.dateTo ? (parseDateOnly(i.dateTo) ?? undefined) : undefined,
          page: i.page,
          perPage: SEARCH_LIMIT,
        },
        user.clearance,
        { statementTimeoutMs: timeout },
      );
    const tooBroad = (e: unknown): never => {
      if (e instanceof SearchTooBroadError) throw new OpError("広すぎて探しきれません。dateFrom・dateTo で期間を絞るか、もっと具体的な語で探し直してください");
      throw e;
    };
    // 期間の無い広い検索は、全部を読む前に最近の分から見る。AI に絞り直させると 1 往復 (数秒) よけいにかかる
    const undated = !i.dateFrom && !i.dateTo;
    const broad = undated && (!i.q.trim() || i.q.split("/").every((w) => BROAD_WORD.test(w.trim())));
    let from = broad ? daysAgo(RECENT_DAYS) : i.dateFrom;
    let result = await find(from, undated ? SEARCH_TIMEOUT_MS : SEARCH_TIMEOUT_MS * 2).catch((e: unknown) => {
      if (!undated || !(e instanceof SearchTooBroadError)) return tooBroad(e);
      return null;
    });
    if (!result || (broad && result.total === 0)) {
      from = daysAgo(RETRY_DAYS);
      result = await find(from, SEARCH_TIMEOUT_MS).catch(tooBroad);
    }
    for (const a of result.items) noteAsset(seen, { id: a.assetId, title: a.assetTitle, kind: a.assetKind, canonicalDate: a.canonicalDate });
    return {
      total: result.total,
      ...(undated && from ? { searched: `${from} から今日まで。もっと前は探していない` } : {}),
      page: i.page,
      items: result.items.map((a) => ({
        id: a.assetId,
        kind: a.assetKind,
        title: a.assetTitle,
        date: toDateOnlyString(a.canonicalDate),
        text: a.snippets.map((s) => clip(s, 160)).slice(0, 2),
        ...(a.bodyPreview ? { preview: clip(a.bodyPreview, 160) } : {}),
        people: a.personNames.slice(0, 6),
        tags: a.tagNames.slice(0, 6),
      })),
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
    "YouTube の動画の字幕から、その語を話している場所 (秒) を探す。1 語ずつ探す (空白・全角半角の違いは無視する)。" +
    "当たらなければ別の言い方 (ひらがな・漢字・似た語) で探し直す。",
  input: z.object({ q: z.string().min(1).max(60) }),
  async run({ user, seen }, i) {
    const hits = await searchVideoCaptions(user.clearance, i.q);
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

export const readAsset = defineOp({
  name: "asset.read",
  tool: "read_asset",
  label: "素材を読む",
  risk: "read",
  roles: ALL_ROLES,
  step: "素材の中身を読んでいます",
  description: "素材 1 件の中身 (日付・本文・紐づく人物やタグ・写っている人・入っている企画) を読む。長い本文は from で続きを読む。",
  input: z.object({ id: ID, from: z.number().int().min(0).max(1_000_000).default(0).describe("本文の何文字目から") }),
  async run({ user, seen }, i) {
    const [a, faces, inDossiers] = await Promise.all([
      getAsset(i.id, user.clearance),
      getFaceSummary(user.clearance, i.id).catch(() => null),
      withSession(user, (tx) =>
        tx.dossier.findMany({ where: { ...dossierWhere(user), items: { some: { assetId: i.id } } }, select: { id: true, title: true }, take: 10 }),
      ),
    ]);
    if (!a) throw new OpError("その素材は見つからないか、ここでは読めません");
    noteAsset(seen, a);
    seen.opened.add(a.id);
    for (const d of inDossiers) seen.dossiers.set(d.id, { title: d.title });
    const body = a.texts.map((t) => `【${t.textType}】\n${stripImagePlaceholders(t.content)}`).join("\n\n");
    return {
      id: a.id,
      kind: a.kind,
      title: a.title,
      description: clip(a.description, 500),
      date: toDateOnlyString(a.canonicalDate),
      linked: a.entities.slice(0, 30).map((e) => `${e.entity.type}:${e.entity.canonicalName}`),
      facesInPhoto: faces?.appearing.map((f) => f.name) ?? [],
      sources: a.sourceRecords.slice(0, 5).map((s) => ({ title: s.title, publisher: s.publisher, date: s.publishedAt?.toISOString().slice(0, 10) ?? null })),
      dossiers: inDossiers,
      text: body.slice(i.from, i.from + TEXT_PAGE),
      ...(body.length > i.from + TEXT_PAGE ? { more: { nextFrom: i.from + TEXT_PAGE, total: body.length } } : {}),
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
  description: "企画 1 つのメモと、入っている素材の一覧を返す。",
  input: z.object({ id: ID }),
  async run({ user, seen }, i) {
    const d = await withSession(user, (tx) =>
      tx.dossier.findFirst({
        where: { ...dossierWhere(user), id: i.id },
        select: {
          id: true, title: true, summary: true,
          articles: { select: { shortId: true, title: true, draft: true }, take: 5 },
          _count: { select: { items: true } },
          items: {
            orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
            take: DOSSIER_ITEM_LIMIT,
            select: {
              kind: true, caption: true, note: true, excerpt: true, assetId: true,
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
    const items = d.items.filter((it) => it.assetId === null || it.asset);
    for (const it of items) if (it.asset) noteAsset(seen, it.asset);
    return {
      id: d.id,
      title: d.title,
      memo: clip(d.summary, 600),
      articles: d.articles,
      itemCount: d._count.items,
      items: items.map((it) => ({
        ...(it.asset ? { assetId: it.asset.id, kind: it.asset.kind, title: it.asset.title, date: toDateOnlyString(it.asset.canonicalDate) } : { kind: it.kind, title: it.caption }),
        ...(it.excerpt ? { excerpt: clip(it.excerpt, 120) } : {}),
        ...(it.note ? { note: clip(it.note, 120) } : {}),
      })),
    };
  },
});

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
          shortId: true, title: true, draft: true, body: true, dossierId: true,
          sources: {
            where: { classification: { in: accessibleClassifications(user.clearance) } },
            orderBy: { sortOrder: "asc" },
            take: 30,
            select: { sourceNo: true, label: true, status: true, assetId: true, asset: { select: { id: true, title: true, kind: true, canonicalDate: true } } },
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
      dossierId: a.dossierId,
      body: a.body.slice(i.from, i.from + TEXT_PAGE),
      ...(a.body.length > i.from + TEXT_PAGE ? { more: { nextFrom: i.from + TEXT_PAGE, total: a.body.length } } : {}),
      sources: a.sources.filter((s) => !s.assetId || s.asset).map((s) => ({ no: s.sourceNo, label: s.label, status: s.status, assetId: s.asset?.id ?? null })),
    };
  },
});
