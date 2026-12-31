import { withClearance, withSession, prisma } from "@/lib/db";
import { accessibleClassifications, assertClearance, isAboveClearance } from "@/lib/classification";
import { logAudit } from "@/lib/domain/audit";
import { createDossier, deleteDossier } from "@/lib/domain/dossiers";
import { afterArticleSourcesAdded, afterArticleSourcesRemoved } from "@/lib/domain/article-dossier-sync";
import { nextSortOrder, nextSourceNo } from "@/lib/articles/apply";
import { paragraphsCiting, unreferencedSourceIds } from "@/lib/articles/footnotes";
import type { WikiLinkCandidate } from "@/lib/articles/wiki-link-complete";
import { articleSourceUrl, WEB_SOURCE_NOTE, type ReservedArticleSource } from "@/lib/articles/source-article";
import type { NumberedSource } from "@/lib/articles/source-numbering";
import {
  bodyLinksTo,
  normalizeRelated,
  readRelated,
  sameRelated,
  withRelated,
  type ArticleBacklink,
} from "@/lib/articles/related";
import { cleanAuthor, collectAuthors, isColumnWithoutAuthor, readAuthor, withAuthor, type ArticleAuthor } from "@/lib/articles/author";
import {
  deriveArticlePath,
  generateShortId,
  parseArticleCreateInput,
  type ArticleCreateInput,
} from "@/lib/articles/create";
import {
  diffArticleEdit,
  parseArticleEditForm,
  toArticleEditValues,
  type ArticleEditField,
  type ArticleEditValues,
} from "@/lib/articles/edit";
import { mergeArticleEditPatch, type ArticleEditPatch } from "@/lib/articles/patch";
import { parseFrontmatterDate, renderArticleMarkdown, type ArticlePlaceRow } from "@/lib/articles/frontmatter";
import type { PlaceIdentity } from "@/lib/articles/place-redact";
import { hitokotoNeedsCheck, planHitokoto, publishableHitokoto, type StoredHitokoto } from "@/lib/articles/hitokoto";
import { buildCommitMessage, isUntaggedSnap, planPush, type PushPlan, type RenderedArticle } from "@/lib/articles/push";
import { gitBlobSha } from "@/lib/github/blob";
import { todayJst } from "@/lib/utils";
import { enqueueArticleTweets } from "@/lib/domain/article-tweets";
import { assertImagesReady, ImageStopError, type ImageAnswers } from "@/lib/domain/article-image-stop";
import { assertNoTalkStops, TalkStopError, type TalkAllowed } from "@/lib/domain/article-talk-stop";
import { findUntaggedSnaps, UntaggedSnapError } from "@/lib/domain/article-tag-stop";
import {
  commitFiles,
  getArticlesRepo,
  getBranchHead,
  getTreeBlobs,
  GithubApiError,
  isGithubConfigured,
  type BranchHead,
  type CommitResult,
} from "@/lib/github/client";
import {
  ArticleSourceStatus,
  ClearanceLevel,
  Prisma,
  type ArticleType,
  type TextType,
} from "@prisma/client";

/**
 * 記事 (世界新奈) の取得。
 *
 * Article 自体は非保護テーブルだが、ArticleSource は保護テーブルなので
 * clearance を通さないと無言で 0 行になる。両方まとめて withClearance の
 * 中で読む。
 */

export const ARTICLE_PAGE_SIZE = 30;

/**
 * 書き込みの主体。監査ログ (`article.update` / `article.source.apply`) は domain がここから書く
 * (他の domain 書き込みと同じ規約。呼び出し側が経路ごとに書くと 3 経路で重複する)。
 * API キー経路は `apiKeyId` を添える (人間の操作と区別するため)。
 */
export interface ArticleActor {
  /** 人の操作なら利用者。CLI からは誰が実行したか分からないので null */
  id: string | null;
  apiKeyId?: string;
}

/** 監査ログの失敗で本体の書き込みを「失敗」にしない (既にコミット済み)。ログに残して先へ進む */
export async function auditArticle(actor: ArticleActor, params: Omit<Parameters<typeof logAudit>[0], "actorId">) {
  await logAudit({
    actorId: actor.id,
    ...params,
    metadata: { ...(params.metadata ?? {}), ...(actor.apiKeyId ? { apiKeyId: actor.apiKeyId } : {}) },
  }).catch((e: unknown) => console.error(`${params.action} の監査ログに失敗:`, e));
}

export interface ListArticlesOptions {
  clearance: string;
  page?: number;
  perPage?: number;
  type?: ArticleType;
  /** タイトル・本文の部分一致 (pg_trgm + ILIKE) */
  q?: string;
  /** 下書きを含めるか (既定: 含める。公開サイトと違い内部ツールなので) */
  includeDraft?: boolean;
  /** unresolved な紐づけを持つ記事だけに絞る */
  onlyUnresolved?: boolean;
  /** pending (未反映) の紐づけを持つ記事だけに絞る。API の「反映待ちを探す」用 */
  onlyPending?: boolean;
  /**
   * pending として数える (`pendingCount` / `onlyPending`) classification の上限。API キー経路は
   * `API_APPLY_MAX_CLASSIFICATION` を渡す — それより上の行は API からは apply できず、詳細でも
   * 返さないので、一覧でも「作業がある」と見せない。画面は undefined (= RLS で見える行すべて)
   */
  pendingMaxClassification?: ClearanceLevel;
  /** 未 push (dirty) の記事だけに絞る */
  onlyDirty?: boolean;
}

export async function listArticles(opts: ListArticlesOptions) {
  const page = Math.max(1, opts.page ?? 1);
  const perPage = opts.perPage ?? ARTICLE_PAGE_SIZE;

  const where: Prisma.ArticleWhereInput = {};
  if (opts.type) where.type = opts.type;
  if (opts.includeDraft === false) where.draft = false;
  if (opts.q && opts.q.trim() !== "") {
    const q = opts.q.trim();
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { body: { contains: q, mode: "insensitive" } },
    ];
  }
  // pending の絞り込みと件数で同じ条件を使う
  const pendingWhere: Prisma.ArticleSourceWhereInput = {
    status: ArticleSourceStatus.pending,
    ...(opts.pendingMaxClassification
      ? { classification: { in: accessibleClassifications(opts.pendingMaxClassification) } }
      : {}),
  };
  const isPending = (s: { status: ArticleSourceStatus; classification: ClearanceLevel }) =>
    s.status === ArticleSourceStatus.pending &&
    (!opts.pendingMaxClassification || !isAboveClearance(s.classification, opts.pendingMaxClassification));

  // 両方指定されたら AND (片方が黙って消えないように)。RLS 下で評価されるので、
  // 見えない pending 行しか無い記事は「pending なし」になる (意図どおり)
  const sourceFilters: Prisma.ArticleWhereInput[] = [];
  if (opts.onlyUnresolved) sourceFilters.push({ sources: { some: { status: ArticleSourceStatus.unresolved } } });
  if (opts.onlyPending) sourceFilters.push({ sources: { some: pendingWhere } });
  if (sourceFilters.length) where.AND = sourceFilters;
  if (opts.onlyDirty) where.dirty = true;

  return withClearance(opts.clearance, async (tx) => {
    const [items, total] = await Promise.all([
      tx.article.findMany({
        where,
        // Postgres の DESC は NULL を **先頭** に置く。素の desc だと日付の無い
        // 下書きが一覧の先頭を占め、新しい記事が見えなくなる
        orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { title: "asc" }],
        skip: (page - 1) * perPage,
        take: perPage,
        select: {
          id: true,
          shortId: true,
          path: true,
          title: true,
          type: true,
          tags: true,
          publishedAt: true,
          articleUpdatedAt: true,
          draft: true,
          unlisted: true,
          needsReview: true,
          dirty: true,
          editedAt: true,
          updatedAt: true,
          // 件数だけ要るが `_count` は relation ごとに 1 条件しか持てない (総数と pending 数を
          // 同時に取れない)。1 記事 3 行程度なので status だけ引いて数える
          sources: { select: { status: true, classification: true } },
        },
      }),
      tx.article.count({ where }),
    ]);
    return {
      items: items.map(({ sources, ...a }) => ({
        ...a,
        sourceCount: sources.length,
        // 反映待ちの件数。API の一覧で「どの記事に作業が残っているか」を見せる
        pendingCount: sources.filter(isPending).length,
      })),
      total,
      page,
      perPage,
    };
  });
}

/** 記事詳細の形 (`ArticleSource` は保護テーブルなので `withClearance` の中でしか読まない) */
const ARTICLE_DETAIL_INCLUDE = {
  sources: {
    // pending 行の sortOrder は apply 後の行と同値になりうる (nextSortOrder は非 pending だけで
    // 採る)。同値の並びが不定にならないよう紐づけた順で安定させる
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: {
      asset: {
        select: {
          id: true,
          title: true,
          kind: true,
          canonicalDate: true,
          thumbnailUrl: true,
          classification: true,
        },
      },
      // 記事を出典にした行 (#320)。表示はその時のタイトル
      refArticle: { select: { shortId: true, title: true } },
    },
  },
} satisfies Prisma.ArticleInclude;

export type ArticleDetailRow = Prisma.ArticleGetPayload<{ include: typeof ARTICLE_DETAIL_INCLUDE }>;

export async function getArticleByShortId(shortId: string, clearance: string): Promise<ArticleDetailRow | null> {
  return withClearance(clearance, (tx) => tx.article.findUnique({ where: { shortId }, include: ARTICLE_DETAIL_INCLUDE }));
}

/**
 * 紐づけ用の軽量な記事一覧 (ピッカーに渡す)。
 *
 * Article は非保護テーブルなので withClearance は不要 (トランザクション 1 本分の
 * 往復が丸ごと無駄になる)。shortId はピッカーで使わないので select しない
 * (332 件 × 7 文字でペイロードが無駄に膨らむ)。
 */
export async function listArticlesForPicker() {
  return prisma.article.findMany({
    orderBy: [{ title: "asc" }],
    select: { id: true, title: true, type: true },
  });
}

/**
 * 記事エディタの `[[` 補完の候補 (#318)。下書き・一覧外も含めた全件。
 *
 * Article は非保護テーブルなので withClearance は不要。300 行台なのでページ表示時に全件渡す。
 * 記事パネル (#319) から開けるよう shortId も持たせる。
 */
export async function listArticleLinkCandidates(excludeShortId: string): Promise<WikiLinkCandidate[]> {
  const rows = await prisma.article.findMany({
    where: { shortId: { not: excludeShortId }, title: { not: "" } },
    select: { shortId: true, title: true, type: true, draft: true, unlisted: true },
    orderBy: { title: "asc" },
  });
  return rows;
}

/**
 * 記事タイトル → shortId。本文の `[[記事タイトル]]` を解決するのに使う。
 *
 * Article は非保護テーブルなので withClearance は不要。332 行 × 2 列なので
 * 全件引いて構わない (リンクは 1 記事に複数あり、都度引くと N+1 になる)。
 */
export async function getArticleTitleIndex(): Promise<Map<string, string>> {
  // orderBy が無いと Postgres の返す行順が不定になり、同名タイトルのとき
  // リクエストごとに飛び先が変わる (実データに 1 組あり、実際にリンクされている)
  const rows = await prisma.article.findMany({
    select: { shortId: true, title: true },
    orderBy: { shortId: "asc" },
  });
  const map = new Map<string, string>();
  // 同名タイトルは先勝ち。どちらに飛ぶかは曖昧だが、決め打ちで安定させる
  for (const r of rows) if (r.title && !map.has(r.title)) map.set(r.title, r.shortId);
  return map;
}

export interface ArticleReferenceForAsset {
  sourceId: string;
  status: ArticleSourceStatus;
  sourceNo: number | null;
  excerpt: string;
  article: { shortId: string; title: string; path: string };
  /** 本文でこの出典を参照している段落 (applied のみ。まだ本文に ^[n] が無ければ空) */
  paragraphs: string[];
}

/**
 * あるアセットを出典にしている記事と、その記述 (#41)。
 *
 * アセット詳細に出して「ここはもう記事 X に書いた」を分からせ、同じ箇所を重ねて
 * クリップしないようにする。ArticleSource は保護テーブルなので RLS 下で引く
 * (見えない紐づけは出ない)。unresolved は assetId が無いのでここには来ない。
 */
export async function listArticleReferencesForAsset(
  assetId: string,
  clearance: string
): Promise<ArticleReferenceForAsset[]> {
  const rows = await withClearance(clearance, (tx) =>
    tx.articleSource.findMany({
      where: { assetId },
      orderBy: [{ article: { title: "asc" } }, { sourceNo: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        status: true,
        sourceNo: true,
        excerpt: true,
        article: { select: { id: true, shortId: true, title: true, path: true } },
      },
    })
  );
  // 本文は段落を切り出す applied の記事だけ、記事ごとに 1 回引く (行ごとに body を運ばない)。
  // Article は非保護なので素の prisma でよい
  const bodyIds = [
    ...new Set(
      rows.filter((r) => r.status === ArticleSourceStatus.applied && r.sourceNo != null).map((r) => r.article.id)
    ),
  ];
  const bodies = new Map(
    bodyIds.length
      ? (await prisma.article.findMany({ where: { id: { in: bodyIds } }, select: { id: true, body: true } })).map(
          (a) => [a.id, a.body] as const
        )
      : []
  );
  return rows.map((r) => ({
    sourceId: r.id,
    status: r.status,
    sourceNo: r.sourceNo,
    excerpt: r.excerpt,
    article: { shortId: r.article.shortId, title: r.article.title, path: r.article.path },
    paragraphs:
      r.status === ArticleSourceStatus.applied && r.sourceNo != null
        ? paragraphsCiting(bodies.get(r.article.id) ?? "", r.sourceNo)
        : [],
  }));
}

// ============================================================
// 素材ドシエ (#41)
// ============================================================

/** 入力起因の失敗。画面にそのまま出してよい文言 */
export class ArticleDossierError extends Error {}

/**
 * 記事に対応する素材ドシエを返す。無ければ作ってリンクする。
 *
 * クリップを「この記事に足す」= その記事のドシエへ移す、なので記事にはドシエが要る。
 * 既存記事は `pnpm cli:backfill-article-dossiers` が作るが、出典の無い記事 (下書き等) と
 * それ以降に作られた記事はここで初めて作る。
 *
 * - 共有設定は view / edit とも `clearance` (誰でも足せる素材置き場なので private にしない)
 * - `Article.dossierId` は素の SQL で書く。`prisma.article.update` だと `updatedAt` が進み、
 *   編集画面を開いている人の楽観ロックが偽の衝突になる。push の出力にも影響しないので
 *   `dirty` / `editedAt` も立てない
 * - 同時に 2 人が押しても 1 本だけ残す: `dossierId IS NULL` のときだけ書き、負けた側は
 *   作ったドシエを消して勝った側のリンクを返す
 */
export async function ensureArticleDossier(
  user: { id: string; role: string; clearance: string },
  articleId: string
): Promise<{ dossierId: string; created: boolean }> {
  // Article は非保護テーブル。MeetGreet も所有者判定は無い (classification のみ) が
  // 保護テーブルなので、ここは withSession で読む
  const article = await withSession(user, (tx) =>
    tx.article.findUnique({
      where: { id: articleId },
      select: { id: true, title: true, path: true, dossierId: true, meetGreet: { select: { dossierId: true } } },
    })
  );
  if (!article) throw new ArticleDossierError("記事が見つかりません");
  if (article.dossierId) return linkedDossier(user, article.dossierId);

  // ミーグリ記事は回の素材ドシエ (MeetGreet.dossierId) がそのまま素材ドシエ。二重に作らない
  if (article.meetGreet?.dossierId) {
    await prisma.$executeRaw`
      UPDATE "Article" SET "dossierId" = ${article.meetGreet.dossierId}
      WHERE "id" = ${article.id} AND "dossierId" IS NULL`;
    return linkedDossier(user, article.meetGreet.dossierId);
  }

  const dossier = await createDossier(user, {
    title: article.title || article.path,
    summary: `記事 ${article.path} の素材`,
    viewMode: "clearance",
    editMode: "clearance",
  });
  const linked = await prisma.$executeRaw`
    UPDATE "Article" SET "dossierId" = ${dossier.id}
    WHERE "id" = ${article.id} AND "dossierId" IS NULL`;
  if (linked === 0) {
    // 先を越された。自分のは空なので消して、勝った側を返す
    await deleteDossier(user, dossier.id);
    const again = await prisma.article.findUnique({ where: { id: articleId }, select: { dossierId: true } });
    if (!again?.dossierId) throw new ArticleDossierError("素材の企画を作れませんでした。再読み込みしてください");
    return linkedDossier(user, again.dossierId);
  }
  await logAudit({
    actorId: user.id,
    action: "article.dossier.link",
    targetType: "Article",
    targetId: article.id,
    metadata: { dossierId: dossier.id, created: true },
  });
  return { dossierId: dossier.id, created: true };
}

/** リンク済みのドシエがこの人に見えるか。見えない (private にされた等) なら勝手に作り直さない */
async function linkedDossier(user: { id: string; clearance: string }, dossierId: string) {
  const visible = await withSession(user, (tx) =>
    tx.dossier.findUnique({ where: { id: dossierId }, select: { id: true } })
  );
  if (!visible) throw new ArticleDossierError("この記事の素材の企画はあなたには見えません");
  return { dossierId: visible.id, created: false };
}

export interface AddAssetToArticleInput {
  articleId: string;
  assetId: string;
  label?: string;
  excerpt?: string;
  excerptType?: TextType;
  excerptStart?: number;
  excerptEnd?: number;
  /**
   * 出典の URL (frontmatter の `url`)。作業台の「見返す」で、動画の時刻付きの URL (`&t=754s`) を載せるときだけ渡す。
   * http(s) でなければ捨てる
   */
  url?: string;
  /** 監査ログ `article.source.add` の主体。渡したときだけ書く */
  actor?: ArticleActor;
  /**
   * 記事の企画に写さない (#337)。企画から記事を組み立てる経路 (`article-generate.ts`) 用。
   * 出典は企画の素材から作るので写す必要が無く、写すとブログ画像の親の本文などが企画に増える
   */
  skipDossierSync?: boolean;
}

/** 紐づけの応答に使う形 (記事詳細の sources[] と同じ include) */
const ARTICLE_SOURCE_DETAIL_INCLUDE = ARTICLE_DETAIL_INCLUDE.sources.include;

/**
 * アセット (と抜粋) を記事に紐づける。
 *
 * status は常に pending。applied は「記事本文に反映済み」を意味するので、
 * 本文へ反映する処理 (AI / 人) が別途 applied に遷移させる。
 *
 * DossierItem と同じく、同一アセットを抜粋ごとに複数回紐づけられる
 * (= 重複チェックをしない)。
 *
 * **classification は元アセットから継承する。** ArticleSource の RLS は
 * 自テーブルの classification しか見ない (親アセットと連動しない) ため、
 * internal 決め打ちにすると confidential なアセットの抜粋が internal に
 * 格下げされて下位クリアランスから読めてしまう。記事詳細は asset が RLS で
 * 落ちても label / excerpt は表示するので、実際に漏れる経路になる。
 *
 * pending の追加は push の出力に影響しないので、`dirty` / `editedAt` / `updatedAt` は触らない。
 */
export async function addAssetToArticle(input: AddAssetToArticleInput, clearance: string) {
  const created = await withClearance(clearance, async (tx) => {
    // RLS 下で引くので、見えないアセットは null になる (= 存在確認を兼ねる)
    const asset = await tx.asset.findUnique({
      where: { id: input.assetId },
      select: { classification: true },
    });
    if (!asset) throw new Error("Asset not found or not accessible");
    return createPendingSource(tx, input, asset.classification, clearance);
  });
  if (input.actor) await auditSourceAdd(input.actor, created);
  // 候補も記事の企画に入れる (#337)
  if (!input.skipDossierSync) await afterArticleSourcesAdded(input.articleId, [created], input.actor?.id);
  return created;
}

/** 出典の URL として受け取ってよいものだけ (http(s)・2000 字まで) */
function safeSourceUrl(url: string | undefined): string | null {
  const u = url?.trim();
  if (!u || u.length > 2000 || !/^https?:\/\//i.test(u)) return null;
  return u;
}

/** 未反映の出典を 1 行足す。呼んだ側は、コミット後に `afterArticleSourcesAdded` を呼ぶ */
async function createPendingSource(
  tx: Prisma.TransactionClient,
  input: Omit<AddAssetToArticleInput, "assetId"> & { assetId: string | null; note?: string },
  classification: ClearanceLevel,
  clearance: string
) {
  // RLS は読みを守るが、自分より上のクリアランスを付けて書く操作は
  // アプリ層で止める (このリポジトリの規約)
  assertClearance(clearance, classification);

  const last = await tx.articleSource.findFirst({
    where: { articleId: input.articleId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return tx.articleSource.create({
    data: {
      articleId: input.articleId,
      assetId: input.assetId,
      status: ArticleSourceStatus.pending,
      label: input.label ?? "",
      excerpt: input.excerpt ?? "",
      excerptType: input.excerptType,
      excerptStart: input.excerptStart,
      excerptEnd: input.excerptEnd,
      url: safeSourceUrl(input.url),
      note: input.note ?? "",
      sortOrder: (last?.sortOrder ?? -1) + 1,
      classification,
    },
    include: ARTICLE_SOURCE_DETAIL_INCLUDE,
  });
}

/** アセットの未反映の出典を、まとめて足す。呼んだ側は、コミット後に `afterArticleSourcesAdded` を呼ぶ */
export async function createPendingAssetSources(
  tx: Prisma.TransactionClient,
  articleId: string,
  assets: readonly { id: string; title: string; classification: ClearanceLevel }[],
  clearance: string
) {
  for (const a of assets) assertClearance(clearance, a.classification);
  const last = await tx.articleSource.findFirst({ where: { articleId }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
  const base = (last?.sortOrder ?? -1) + 1;
  return tx.articleSource.createManyAndReturn({
    data: assets.map((a, n) => ({ articleId, assetId: a.id, status: ArticleSourceStatus.pending, label: a.title, sortOrder: base + n, classification: a.classification })),
    select: { id: true, assetId: true, url: true, refArticleId: true, label: true },
  });
}

/**
 * ネットのページを、URL だけの出典として記事に足す (ふぃたんの案を人が「本文に入れる」で入れたとき)。
 * 公開サイトは `ref` の無い出典を「題と外へのリンク」として出す (`src/content.config.ts` の `source` はどの欄も省ける)。
 * 規則は `addAssetToArticle` と同じで pending から始まる。同じ URL の未反映の行があれば、それを返す。
 * **企画には写さない。** 企画のリンクは、記事の組み立てで購入リンク・レポになる (`dossier-materials.ts`)
 */
export async function addWebSourceToArticle(
  input: { articleId: string; url: string; label: string; actor: ArticleActor },
  clearance: string
) {
  const url = safeSourceUrl(input.url);
  const label = input.label.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!url || !label) throw new Error("出典にできない URL です");
  const { created, isNew } = await withClearance(clearance, async (tx) => {
    const same = await tx.articleSource.findFirst({
      where: { articleId: input.articleId, assetId: null, url, note: WEB_SOURCE_NOTE, status: ArticleSourceStatus.pending },
      include: ARTICLE_SOURCE_DETAIL_INCLUDE,
    });
    if (same) return { created: same, isNew: false };
    const row = await createPendingSource(
      tx,
      { articleId: input.articleId, assetId: null, url, label, note: WEB_SOURCE_NOTE },
      ClearanceLevel.internal,
      clearance
    );
    return { created: row, isNew: true };
  });
  if (isNew) await auditSourceAdd(input.actor, created);
  return created;
}

function auditSourceAdd(actor: ArticleActor, source: { id: string; articleId: string; assetId: string | null }) {
  return auditArticle(actor, {
    action: "article.source.add",
    targetType: "ArticleSource",
    targetId: source.id,
    metadata: { articleId: source.articleId, assetId: source.assetId },
  });
}

export type AddArticleSourceResult =
  | { ok: true; source: Prisma.ArticleSourceGetPayload<{ include: typeof ARTICLE_SOURCE_DETAIL_INCLUDE }> }
  | { ok: false; reason: "article_not_found" | "asset_not_found" | "above_limit" };

/**
 * REST `POST /articles/:shortId/sources` と MCP `akashic_add_article_source` の入口 (#110)。
 * `addAssetToArticle` と同じ規則で pending を作り、失敗の理由を値で返す。
 *
 * - `maxClassification`: これより上のアセットは紐づけない (`above_limit`)。API キーからは
 *   上限より上の出典を apply できず、詳細でも返さない (`isApiVisibleSource`) ので、
 *   紐づけた時点で断る方が呼び出し側に分かりやすい
 * - 見えない / 存在しないアセットは `asset_not_found` (存在を漏らさない)
 */
export async function addArticleSource(
  input: Omit<AddAssetToArticleInput, "articleId"> & {
    shortId: string;
    actor: ArticleActor;
    maxClassification?: ClearanceLevel;
  },
  clearance: string
): Promise<AddArticleSourceResult> {
  const result = await withClearance(clearance, async (tx): Promise<AddArticleSourceResult> => {
    const article = await tx.article.findUnique({ where: { shortId: input.shortId }, select: { id: true } });
    if (!article) return { ok: false, reason: "article_not_found" };
    const asset = await tx.asset.findUnique({ where: { id: input.assetId }, select: { classification: true } });
    if (!asset) return { ok: false, reason: "asset_not_found" };
    if (input.maxClassification && isAboveClearance(asset.classification, input.maxClassification)) {
      return { ok: false, reason: "above_limit" };
    }
    const source = await createPendingSource(tx, { ...input, articleId: article.id }, asset.classification, clearance);
    return { ok: true, source };
  });
  if (result.ok) {
    await auditSourceAdd(input.actor, result.source);
    await afterArticleSourcesAdded(result.source.articleId, [result.source], input.actor.id);
  }
  return result;
}

/**
 * 紐づけの削除。
 *
 * **pending のものだけ消せる。** applied は取り込み由来で記事本文の脚注と
 * 対応しており、消すと出典が壊れる。UI では pending にしかボタンを出して
 * いないが、Server Action は任意の id を受け取れるのでサーバ側で担保する。
 */
export async function removeArticleSource(id: string, clearance: string) {
  const removed = await withClearance(clearance, async (tx) => {
    const row = await tx.articleSource.findFirst({
      where: { id, status: ArticleSourceStatus.pending },
      select: { articleId: true, assetId: true, url: true, refArticleId: true, excerpt: true, note: true },
    });
    if (!row) return null;
    const { count } = await tx.articleSource.deleteMany({ where: { id, status: ArticleSourceStatus.pending } });
    return count ? row : null;
  });
  if (!removed) throw new Error("削除できる紐づけが見つかりません (pending のみ削除可)");
  // 企画に残すと「反映待ち」に出るので、企画の写しも片付ける (#337)
  await afterArticleSourcesRemoved(removed.articleId, [removed]);
}

/** 1 本の記事から、未反映の出典をまとめて外す。もう無いもの・反映済みになったものは飛ばし、外した数を返す */
export async function removePendingArticleSources(articleId: string, ids: string[], clearance: string): Promise<number> {
  const where = { articleId, status: ArticleSourceStatus.pending };
  const removed = await withClearance(clearance, async (tx) => {
    const rows = await tx.articleSource.findMany({ where: { ...where, id: { in: ids } }, select: { id: true, assetId: true, url: true, refArticleId: true, excerpt: true, note: true } });
    const { count } = await tx.articleSource.deleteMany({ where: { ...where, id: { in: rows.map((r) => r.id) } } });
    if (count !== rows.length) throw new Error("外している間に出典が変わりました");
    return rows;
  });
  if (removed.length) await afterArticleSourcesRemoved(articleId, removed);
  return removed.length;
}

export type RemoveUnreferencedSourcesResult =
  | { ok: true; removed: number; updatedAt: Date }
  | { ok: false; reason: "not_found" | "conflict" | "referenced" };

/**
 * 本文のどこからも参照されていない出典 (反映済み・未解決) を記事から外す。
 * 企画から作った記事を手で直して、使わなくなった素材の出典が残ったときのため。
 *
 * - 外すのは `ArticleSource` の行 (記事との紐づけ) だけ。アセット本体は触らない
 * - **参照されているかはサーバーで保存済みの本文に対して判定し直す** (`unreferencedSourceIds`)。
 *   `ids` のうち 1 件でも参照されていたら (画面が古い等) 何も消さずに `referenced` を返す
 * - 楽観ロック: 画面を描いた時点の `Article.updatedAt`。本文の保存が割り込んでいたら `conflict`
 * - frontmatter の `source` が変わる = push の出力が変わるので `dirty` / `editedAt` を立てる
 * - 脚注番号は詰めない (本文の `^[n]` がずれるため)。空いた番号は次の反映で再利用されうるが、
 *   本文が参照していない番号なので宛先は変わらない
 * - 企画の写しは `removeArticleSource` と同じく片付ける (#337)
 */
export async function removeUnreferencedArticleSources(
  input: { shortId: string; ids: string[]; expectedUpdatedAt: Date; actor: ArticleActor },
  clearance: string,
): Promise<RemoveUnreferencedSourcesResult> {
  const ids = [...new Set(input.ids)];
  if (ids.length === 0) return { ok: false, reason: "not_found" };
  const result = await withClearance(clearance, async (tx) => {
    const article = await tx.article.findUnique({
      where: { shortId: input.shortId },
      select: {
        id: true,
        body: true,
        updatedAt: true,
        sources: { select: { id: true, sourceNo: true, url: true, status: true } },
      },
    });
    if (!article) return { ok: false as const, reason: "not_found" as const };
    if (article.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
      return { ok: false as const, reason: "conflict" as const };
    }
    const visible = new Set(article.sources.map((s) => s.id));
    if (ids.some((id) => !visible.has(id))) return { ok: false as const, reason: "not_found" as const };
    // pending は番号が無いので選ばれない (未反映の紐づけは removeArticleSource で外す)
    const removable = new Set(
      unreferencedSourceIds(
        article.body,
        article.sources.filter((s) => s.status !== ArticleSourceStatus.pending),
      ),
    );
    if (ids.some((id) => !removable.has(id))) return { ok: false as const, reason: "referenced" as const };

    const rows = await tx.articleSource.findMany({
      where: { id: { in: ids }, articleId: article.id },
      select: { id: true, sourceNo: true, assetId: true, url: true, refArticleId: true, excerpt: true, note: true },
    });
    const { count } = await tx.articleSource.deleteMany({ where: { id: { in: ids }, articleId: article.id } });
    const [after] = await tx.article.updateManyAndReturn({
      where: { id: article.id, updatedAt: input.expectedUpdatedAt },
      data: { dirty: true, editedAt: new Date() },
      select: { updatedAt: true },
    });
    // 読んでから書くまでに保存が入った。throw してトランザクションごと巻き戻す
    if (!after || count !== ids.length) throw new RemoveUnreferencedConflict();
    return { ok: true as const, articleId: article.id, rows, updatedAt: after.updatedAt };
  }).catch((e: unknown) => {
    if (e instanceof RemoveUnreferencedConflict) return { ok: false as const, reason: "conflict" as const };
    throw e;
  });
  if (!result.ok) return result;

  await auditArticle(input.actor, {
    action: "article.source.remove_unreferenced",
    targetType: "Article",
    targetId: result.articleId,
    metadata: {
      shortId: input.shortId,
      sources: result.rows.map((r) => ({ id: r.id, sourceNo: r.sourceNo, assetId: r.assetId, url: r.url })),
    },
  });
  await afterArticleSourcesRemoved(result.articleId, result.rows);
  return { ok: true, removed: result.rows.length, updatedAt: result.updatedAt };
}

class RemoveUnreferencedConflict extends Error {}

export interface ApplyArticleSourceInput {
  shortId: string;
  sourceId: string;
  /** 楽観ロック。呼び出し側が記事を読んだ時点の `Article.updatedAt` */
  expectedUpdatedAt: Date;
  /**
   * public に下げてよい classification の上限。API キー経路 (REST / MCP) は
   * `API_APPLY_MAX_CLASSIFICATION` (internal) を渡す。画面 (人間) は undefined = 上限なし
   * (RLS と `assertClearance` だけ)
   */
  maxClassification?: ClearanceLevel;
  /**
   * 振る脚注番号を指定する (編集画面で本文に `^[n]` を書いてから保存するとき)。省略時は
   * `nextSourceNo` (既存の番号と本文の `^[n]` の最大 + 1)。指定した番号が既存の出典 (pending 以外)
   * と重なれば `number_taken`。本文が既にその番号を参照していても構わない (それを繋ぐための指定)
   */
  sourceNo?: number;
  actor: ArticleActor;
}

type ApplyFailure =
  | { reason: "not_found" | "not_pending" | "asset_missing" | "above_limit" | "number_taken" }
  /** 呼び出し側が読み直さずに再試行できるよう、衝突時は現在の `updatedAt` を添える */
  | { reason: "conflict"; currentUpdatedAt: Date };

export type ApplyArticleSourceResult =
  | { ok: true; sourceNo: number; updatedAt: Date; previousClassification: ClearanceLevel }
  | ({ ok: false } & ApplyFailure);

/** `applyArticleSource` のトランザクションを巻き戻すための印。外に出さず結果に変換する */
class ApplyAbort extends Error {
  constructor(readonly failure: ApplyFailure) {
    super(failure.reason);
  }
}

/**
 * 紐づけ (pending) を「本文に反映済み」(applied) にする。REST / MCP / 画面の 3 経路がこれを呼ぶ。
 *
 * **これは公開を決める操作。** frontmatter に載るのは「pending 以外 かつ public」の行だけ
 * (`buildFrontmatter`) なので、applied にすると同時に classification を **public に下げる**。
 * 次の push でこの行の label / ref が公開リポジトリに出る。`excerpt` / `note` はそのまま残す
 * (どの箇所を根拠にした脚注かを後から辿るため。public 行になるので akashic 内では誰でも
 * 読める = 抜粋ごと公開判断、が規約。`docs/security-dev.md`)。
 *
 * - RLS 下で引くので、クリアランスを超える行は見えない (= `not_found`)。加えて `assertClearance`
 *   で「自分より上を public に下げる」操作をアプリ層でも止める (このリポジトリの規約)
 * - **ガードは行の classification と元アセットの現在の classification の両方に掛ける。**
 *   行の値は紐づけ時のスナップショットで、後からアセットを confidential に上げても伝播しない
 *   (`updateAsset` は ArticleSource を触らない)。アセットが RLS で見えない (関係が null なのに
 *   `assetId` はある) ときも `not_found`
 * - `maxClassification` を超える行 (またはアセット) は `above_limit`。API キーからは internal 以下しか
 *   公開化できない (`docs/api.md` の「引き下げ不可」の例外。confidential 以上は画面から人間が押す)
 * - 脚注番号は `nextSourceNo` (既存の番号と本文の `^[n]` の最大 + 1)、並びは `nextSortOrder`
 *   (非 pending 行の末尾)。`label` が空なら asset のタイトルで埋める (旧 sync-sources.ts と同じ)。
 *   `url` / `date` は捏造しない
 * - 出典が frontmatter に載るようになる = push の出力が変わるので、Article に `dirty = true` と
 *   `editedAt = now` を立てる (規約)。`updateMany` の where に `expectedUpdatedAt` を入れ、0 行なら
 *   **トランザクションごと巻き戻して `conflict`**。apply 自身が `updatedAt` を進めるので、
 *   別の apply や保存が割り込んで番号がズレる競合はこれで検出できる
 * - 呼び出し側は返った `sourceNo` で本文に `^[n]` を書く (apply → 本文の順。逆だと途中で
 *   止まったとき本文に宛先の無い脚注が残る)
 * - 監査ログ `article.source.apply` はここで書く (3 経路共通)
 */
export async function applyArticleSource(
  input: ApplyArticleSourceInput,
  clearance: string,
): Promise<ApplyArticleSourceResult> {
  const result = await applyArticleSourceTx(input, clearance);
  if (result.ok) {
    await auditArticle(input.actor, {
      action: "article.source.apply",
      targetType: "ArticleSource",
      targetId: input.sourceId,
      metadata: {
        shortId: input.shortId,
        sourceNo: result.sourceNo,
        previousClassification: result.previousClassification,
      },
    });
  }
  return result;
}

async function applyArticleSourceTx(
  input: ApplyArticleSourceInput,
  clearance: string,
): Promise<ApplyArticleSourceResult> {
  try {
    return await withClearance(clearance, async (tx) => {
      const article = await tx.article.findUnique({
        where: { shortId: input.shortId },
        select: {
          id: true,
          body: true,
          updatedAt: true,
          sources: {
            where: { status: { not: ArticleSourceStatus.pending } },
            select: { sourceNo: true, sortOrder: true },
          },
        },
      });
      if (!article) throw new ApplyAbort({ reason: "not_found" });
      // 衝突なら出典の行を触る前に返す (書くときにも where で二重に見る)
      if (article.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
        throw new ApplyAbort({ reason: "conflict", currentUpdatedAt: article.updatedAt });
      }

      const source = await tx.articleSource.findUnique({
        where: { id: input.sourceId },
        select: {
          articleId: true,
          status: true,
          classification: true,
          label: true,
          note: true,
          url: true,
          assetId: true,
          asset: { select: { title: true, classification: true } },
        },
      });
      if (!source || source.articleId !== article.id) throw new ApplyAbort({ reason: "not_found" });
      if (source.status !== ArticleSourceStatus.pending) throw new ApplyAbort({ reason: "not_pending" });
      // 紐づけた後に Asset が消されて SetNull された行。ref の無い出典を公開しても意味がない
      // (ネットのページは、はじめからアセットが無い。URL が出典そのもの)
      const isWeb = !source.assetId && source.note === WEB_SOURCE_NOTE && !!source.url;
      if (!source.assetId && !isWeb) throw new ApplyAbort({ reason: "asset_missing" });
      // FK があるので「assetId はあるのに関係が null」= RLS で見えていない。見えないものは公開しない
      if (!isWeb && !source.asset) throw new ApplyAbort({ reason: "not_found" });
      for (const classification of [source.classification, ...(source.asset ? [source.asset.classification] : [])]) {
        assertClearance(clearance, classification);
        if (input.maxClassification && isAboveClearance(classification, input.maxClassification)) {
          throw new ApplyAbort({ reason: "above_limit" });
        }
      }

      if (
        input.sourceNo != null &&
        (!Number.isInteger(input.sourceNo) ||
          input.sourceNo < 1 ||
          article.sources.some((s) => s.sourceNo === input.sourceNo))
      ) {
        throw new ApplyAbort({ reason: "number_taken" });
      }
      const sourceNo =
        input.sourceNo ??
        nextSourceNo(
          article.sources.map((s) => s.sourceNo),
          article.body,
        );
      const sortOrder = nextSortOrder(article.sources.map((s) => s.sortOrder));

      await tx.articleSource.update({
        where: { id: input.sourceId },
        data: {
          status: ArticleSourceStatus.applied,
          classification: ClearanceLevel.public,
          sourceNo,
          sortOrder,
          label: source.label || source.asset?.title || "",
        },
      });
      // 更新後の updatedAt は呼び出し側が次の書き込み (本文の PATCH) に使う。
      // 0 行 = 読んでから書くまでに別の保存が入った (巻き戻して衝突)
      const [after] = await tx.article.updateManyAndReturn({
        where: { id: article.id, updatedAt: input.expectedUpdatedAt },
        data: { dirty: true, editedAt: new Date() },
        select: { updatedAt: true },
      });
      if (!after) {
        const current = await tx.article.findUniqueOrThrow({ where: { id: article.id }, select: { updatedAt: true } });
        throw new ApplyAbort({ reason: "conflict", currentUpdatedAt: current.updatedAt });
      }
      return {
        ok: true as const,
        sourceNo,
        updatedAt: after.updatedAt,
        previousClassification: source.classification,
      };
    });
  } catch (e) {
    if (e instanceof ApplyAbort) return { ok: false, ...e.failure };
    throw e;
  }
}

/** 記事一覧の上部に出すサマリー (種別ごとの件数と未解決の総数) */
export async function getArticleStats(clearance: string) {
  return withClearance(clearance, async (tx) => {
    const [byType, total, unresolved, dirty] = await Promise.all([
      tx.article.groupBy({ by: ["type"], _count: true }),
      tx.article.count(),
      tx.articleSource.count({ where: { status: ArticleSourceStatus.unresolved } }),
      tx.article.count({ where: { dirty: true } }),
    ]);
    return { byType, total, unresolved, dirty };
  });
}

/**
 * タグ入力の候補。全記事の tags を件数の多い順に並べる (同数は名前順)。
 *
 * Article は非保護テーブルなので素の prisma でよい。335 行 × Json 1 列なので全件引く
 * (タグは 158 種で、表記揺れを防ぐには既存の並びをそのまま候補にするのが確実)。
 */
export async function listArticleTags(): Promise<string[]> {
  const rows = await prisma.article.findMany({ select: { tags: true } });
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (!Array.isArray(r.tags)) continue;
    for (const t of r.tags as unknown[]) {
      const tag = String(t);
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja"))
    .map(([tag]) => tag);
}

/** これまでのコラムの著者 (多い順)。著者の欄の選択肢と、保存のときのアイコン。Article は非保護なので素の prisma */
export async function listArticleAuthors(): Promise<ArticleAuthor[]> {
  const rows = await prisma.article.findMany({ where: { type: "column" }, orderBy: { createdAt: "asc" }, select: { frontmatterExtra: true } });
  return collectAuthors(rows.map((r) => r.frontmatterExtra));
}

export type UpdateArticleResult =
  | { ok: true; changed: ArticleEditField[]; previousTitle: string; updatedAt: Date }
  | { ok: false; reason: "not_found" }
  /** 呼び出し側が読み直さずに再試行できるよう、衝突時は現在の `updatedAt` を添える */
  | { ok: false; reason: "conflict"; currentUpdatedAt: Date };

/** 編集で読む列。`ArticleEditValues` に落とすのに要るもの + 楽観ロックの `updatedAt` */
const ARTICLE_EDIT_SELECT = {
  title: true,
  type: true,
  tags: true,
  body: true,
  date: true,
  dateDisplay: true,
  dateMode: true,
  publishedAt: true,
  articleUpdatedAt: true,
  draft: true,
  unlisted: true,
  ongoing: true,
  updatedAt: true,
} satisfies Prisma.ArticleSelect;

type ArticleEditRow = Prisma.ArticleGetPayload<{ select: typeof ARTICLE_EDIT_SELECT }>;

/**
 * 記事の編集を保存する (`/articles/[shortId]/edit`)。
 *
 * - **楽観ロック**: フォームが読み込んだ時点の `updatedAt` を持ち、`updateMany` の where に
 *   入れて 0 行なら `conflict`。別の保存か取り込みが先に入った場合で、呼び出し側は入力を
 *   保ったままエラーを見せる。push は素の SQL で `updatedAt` を動かさないので、push を
 *   挟んでも保存できる (編集後の内容は次の push に載る)
 * - **変わっていなければ書かない**: `dirty` / `editedAt` を立てるのは push の出力が変わる
 *   ときだけ。何もせず保存しても push 画面に出ない
 * - 書く内容は変更カラム + `dirty = true` + `editedAt = now` (`docs/security-dev.md` の規約。
 *   `editedAt` は「未 push の akashic 編集がある」の印で、取り込みの preserved ガードが見る)
 *
 * Article は非保護テーブルなので素の prisma。呼び出し側 (Server Action) が役割を確認する。
 * API の部分更新 (`patchArticle`) も現在値を読んだ後はここに合流する。監査ログ `article.update`
 * は変更があったときにここで書く (3 経路共通)。
 */
export async function updateArticle(
  shortId: string,
  expectedUpdatedAt: Date,
  values: ArticleEditValues,
  actor: ArticleActor,
): Promise<UpdateArticleResult> {
  const current = await prisma.article.findUnique({ where: { shortId }, select: ARTICLE_EDIT_SELECT });
  if (!current) return { ok: false, reason: "not_found" };
  return updateArticleFrom(shortId, current, expectedUpdatedAt, values, actor);
}

async function updateArticleFrom(
  shortId: string,
  current: ArticleEditRow,
  expectedUpdatedAt: Date,
  values: ArticleEditValues,
  actor: ArticleActor,
): Promise<UpdateArticleResult> {
  if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    return { ok: false, reason: "conflict", currentUpdatedAt: current.updatedAt };
  }

  const changed = diffArticleEdit(toArticleEditValues(current), values);
  if (!changed.length) return { ok: true, changed, previousTitle: current.title, updatedAt: current.updatedAt };

  // 読んでから書くまでに別の保存が入ると、上の比較だけでは検出できない。where にも入れる。
  // 更新後の updatedAt は API の呼び出し側が続けて書くときに使う
  const [after] = await prisma.article.updateManyAndReturn({
    where: { shortId, updatedAt: expectedUpdatedAt },
    data: { ...values, dirty: true, editedAt: new Date() },
    select: { updatedAt: true },
  });
  if (!after) {
    const now = await prisma.article.findUniqueOrThrow({ where: { shortId }, select: { updatedAt: true } });
    return { ok: false, reason: "conflict", currentUpdatedAt: now.updatedAt };
  }
  await auditArticle(actor, {
    action: "article.update",
    targetType: "Article",
    targetId: shortId,
    metadata: { changed },
  });
  return { ok: true, changed, previousTitle: current.title, updatedAt: after.updatedAt };
}

export type PatchArticleResult =
  | UpdateArticleResult
  | { ok: false; reason: "invalid"; errors: Partial<Record<ArticleEditField, string>> };

/**
 * 外部 (REST / MCP) からの部分更新。
 *
 * 現在値に `patch` を重ねてフォームの形にし (`mergeArticleEditPatch`)、UI と同じ
 * `parseArticleEditForm` → `updateArticleFrom` を通す。正規化・検証・変更検出・dirty / editedAt の
 * 立て方が UI と同じになる。`updatedAt` の楽観ロックも同じ (API は body で必須)。
 * 衝突は入力の検証より先に返す (古い値の上に組み立てた入力を検証しても意味がない)。
 */
export async function patchArticle(
  shortId: string,
  expectedUpdatedAt: Date,
  patch: ArticleEditPatch,
  actor: ArticleActor,
): Promise<PatchArticleResult> {
  const current = await prisma.article.findUnique({ where: { shortId }, select: ARTICLE_EDIT_SELECT });
  if (!current) return { ok: false, reason: "not_found" };
  if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    return { ok: false, reason: "conflict", currentUpdatedAt: current.updatedAt };
  }

  const parsed = parseArticleEditForm(mergeArticleEditPatch(toArticleEditValues(current), patch));
  if (!parsed.ok) return { ok: false, reason: "invalid", errors: parsed.errors };
  return updateArticleFrom(shortId, current, expectedUpdatedAt, parsed.values, actor);
}

export interface AppendSourceInput {
  /** 出典のアセット。frontmatter の ref になる。キーのクリアランスで見えないものは断る */
  assetId?: string | null;
  url?: string | null;
  /** 省略 / 空ならアセットのタイトル */
  label?: string | null;
  /** "YYYY-MM-DD" */
  date?: string | null;
}

export interface AppendToArticleInput {
  shortId: string;
  expectedUpdatedAt: Date;
  /** 追記後の本文全体 (行の挿入位置は呼び出し側が決める) */
  body: string;
  /** frontmatter の updated_at。省略で変えない */
  articleUpdatedAt?: string | null;
  sources?: AppendSourceInput[];
  actor: ArticleActor;
  /**
   * 出典にできるアセットの機密レベルの上限。API キー経路は `API_APPLY_MAX_CLASSIFICATION`
   * (apply と同じ)。出典は public で作られ ref と label が公開リポジトリに載るため
   */
  maxClassification: ClearanceLevel;
}

export type AppendToArticleResult =
  | {
      ok: true;
      changed: ArticleEditField[];
      /** 足した出典の数 (同じアセット / URL が既にあるものは足さない) */
      addedSources: number;
      updatedAt: Date;
      /**
       * 書く前から push 待ちだった (= 人の未 push の編集が残っている)。
       * 呼び出し側はこのとき自動で push せず、人に任せる
       */
      hadPendingEdits: boolean;
    }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentUpdatedAt: Date }
  | { ok: false; reason: "invalid"; errors: Partial<Record<ArticleEditField, string>> }
  | { ok: false; reason: "asset_not_found"; assetId: string }
  | { ok: false; reason: "above_limit"; assetId: string };

class AppendAbort extends Error {
  constructor(readonly failure: Exclude<AppendToArticleResult, { ok: true }>) {
    super(failure.reason);
  }
}

/**
 * 外部 (bot) からの「本文を置き換えて出典を足す」(#209)。
 *
 * Discord bot が一覧記事 (出演一覧・雑誌掲載一覧 等) に 1 行足すのに使う。行の挿入位置や連番の
 * 振り直しは bot 側が持ち、ここは **本文の置き換えと出典の追加を 1 トランザクションで**行う
 * (片方だけ入って本文と frontmatter が食い違うのを防ぐ)。
 *
 * - 本文と `articleUpdatedAt` は PATCH と同じ検証・正規化 (`parseArticleEditForm`) を通す
 * - 出典は `applied` / `public` で作る (frontmatter に載る)。**`applyArticleSource` と並ぶ公開化の経路**なので、
 *   アセットはキーのクリアランス内 (`assertClearance`) かつ `maxClassification` 以下に限る。脚注番号は振らない
 *   (一覧記事の表は `^[n]` を使わない。取り込み由来の行も sourceNo は null)
 * - 同じアセット (無ければ同じ URL) の出典が既にあれば足さない (bot の再送で重複しない)
 * - 書いたら dirty。push はしない (`pushDirtyArticles(…, { shortId })` を別に呼ぶ)
 *
 * `ArticleSource` は保護テーブルなので withClearance の中で書く。`Article` も同じトランザクションで書く。
 */
export async function appendToArticle(
  input: AppendToArticleInput,
  clearance: string,
): Promise<AppendToArticleResult> {
  let result: AppendToArticleResult;
  let articleId: string | null = null;
  const addedSources: { assetId: string | null; url: string | null; refArticleId: null }[] = [];
  try {
    result = await withClearance(clearance, async (tx): Promise<AppendToArticleResult> => {
      const current = await tx.article.findUnique({
        where: { shortId: input.shortId },
        select: {
          ...ARTICLE_EDIT_SELECT,
          id: true,
          dirty: true,
          sources: {
            where: { status: { not: ArticleSourceStatus.pending } },
            select: { assetId: true, originalRef: true, url: true, sortOrder: true },
          },
        },
      });
      if (!current) throw new AppendAbort({ ok: false, reason: "not_found" });
      if (current.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
        throw new AppendAbort({ ok: false, reason: "conflict", currentUpdatedAt: current.updatedAt });
      }
      articleId = current.id;

      const patch: ArticleEditPatch = { body: input.body };
      if (input.articleUpdatedAt !== undefined) patch.articleUpdatedAt = input.articleUpdatedAt;
      const parsed = parseArticleEditForm(mergeArticleEditPatch(toArticleEditValues(current), patch));
      if (!parsed.ok) throw new AppendAbort({ ok: false, reason: "invalid", errors: parsed.errors });
      const changed = diffArticleEdit(toArticleEditValues(current), parsed.values);

      // 既にある出典 (同じアセット / 同じ URL) は足さない
      const haveAssets = new Set(current.sources.flatMap((s) => [s.assetId, s.originalRef]).filter(Boolean));
      const haveUrls = new Set(current.sources.map((s) => s.url).filter(Boolean));
      let sortOrder = nextSortOrder(current.sources.map((s) => s.sortOrder));
      let added = 0;
      for (const src of input.sources ?? []) {
        const assetId = src.assetId?.trim() || null;
        const url = src.url?.trim() || null;
        if (assetId ? haveAssets.has(assetId) : url ? haveUrls.has(url) : false) continue;
        let label = src.label?.trim() ?? "";
        if (assetId) {
          // RLS 下で引くので、見えないアセットは null (= 存在確認を兼ねる)
          const asset = await tx.asset.findUnique({
            where: { id: assetId },
            select: { title: true, classification: true },
          });
          if (!asset) throw new AppendAbort({ ok: false, reason: "asset_not_found", assetId });
          assertClearance(clearance, asset.classification);
          if (isAboveClearance(asset.classification, input.maxClassification)) {
            throw new AppendAbort({ ok: false, reason: "above_limit", assetId });
          }
          // apply と同じく、label が無ければアセットのタイトルで埋める
          label ||= asset.title;
        }
        // frontmatter の日付と同じく UTC 深夜で持つ (`formatFrontmatterDate` が YYYY-MM-DD に戻せる形)
        const date = src.date ? parseFrontmatterDate(src.date) : null;
        if (src.date && !date) {
          throw new AppendAbort({ ok: false, reason: "invalid", errors: { body: `出典の日付が不正です: ${src.date}` } });
        }
        await tx.articleSource.create({
          data: {
            articleId: current.id,
            assetId,
            status: ArticleSourceStatus.applied,
            classification: ClearanceLevel.public,
            label,
            url,
            date,
            sortOrder: sortOrder++,
          },
        });
        if (assetId) haveAssets.add(assetId);
        if (url) haveUrls.add(url);
        addedSources.push({ assetId, url, refArticleId: null });
        added++;
      }

      if (!changed.length && added === 0) {
        return { ok: true, changed, addedSources: 0, updatedAt: current.updatedAt, hadPendingEdits: current.dirty };
      }
      const [after] = await tx.article.updateManyAndReturn({
        where: { id: current.id, updatedAt: input.expectedUpdatedAt },
        data: { ...parsed.values, dirty: true, editedAt: new Date() },
        select: { updatedAt: true },
      });
      if (!after) {
        const now = await tx.article.findUniqueOrThrow({ where: { id: current.id }, select: { updatedAt: true } });
        throw new AppendAbort({ ok: false, reason: "conflict", currentUpdatedAt: now.updatedAt });
      }
      return { ok: true, changed, addedSources: added, updatedAt: after.updatedAt, hadPendingEdits: current.dirty };
    });
  } catch (e) {
    if (e instanceof AppendAbort) return e.failure;
    throw e;
  }

  if (result.ok && (result.changed.length || result.addedSources)) {
    await auditArticle(input.actor, {
      action: "article.append",
      targetType: "Article",
      targetId: input.shortId,
      metadata: { changed: result.changed, addedSources: result.addedSources },
    });
  }
  if (result.ok && result.addedSources && articleId) {
    await afterArticleSourcesAdded(articleId, addedSources, input.actor.id);
  }
  return result;
}

export type CreateArticleResult =
  | { ok: true; article: ArticleDetailRow }
  /** `parseArticleEditForm` の検証 (暦に無い日付 / 本文の長さ / dateMode) */
  | { ok: false; reason: "invalid"; errors: Partial<Record<ArticleEditField, string>> }
  /** タイトルから path を導出できない (`deriveArticlePath`) */
  | { ok: false; reason: "invalid_path"; error: string }
  /** 同じ path の記事が既にある。呼び出し側はその shortId を PATCH すればよい */
  | { ok: false; reason: "path_exists"; path: string; existingShortId: string; existingTitle: string }
  /** DB には無いが公開リポジトリに同じ path のファイルがある。取り込んでからでないと作れない */
  | { ok: false; reason: "path_exists_upstream"; path: string };

/**
 * `shortId` の `@unique` 衝突で再採番する上限。62^7 ≈ 3.5 兆通りに対して 335 本なので
 * 実質 1 回で決まる。上限に達したら乱数か DB がおかしいので投げる
 */
const SHORT_ID_ATTEMPTS = 5;

/**
 * P2002 が `meta.target` で示す衝突先に列名が含まれるか。
 *
 * Postgres + prisma-client-js は列名の配列 (`["path"]`) を返すが、制約名 (`"Article_path_key"`)
 * を返す構成もある。どちらでも同じ分岐に入るよう部分一致で見る (外すと path 衝突が 409 ではなく
 * 500 になる)。
 */
function isUniqueViolationOn(e: Prisma.PrismaClientKnownRequestError, column: string): boolean {
  const target = e.meta?.target;
  const parts = Array.isArray(target) ? target.map(String) : typeof target === "string" ? [target] : [];
  return parts.some((t) => t.includes(column));
}

/**
 * 公開リポジトリ側に同じ path のファイルがあるか (DB には無いもの)。
 *
 * **これを見ないと取り込みが止まる。** 上流にあって DB に無いファイル (Obsidian で足して未取り込み /
 * `short_id` が無くて取り込まれない) と同じ path で作ると、
 *
 * - `planPush` は tree に path があるのに `githubSha` が null なので `not_imported` 扱いにし、
 *   その記事は永久に push できない
 * - 次の `pnpm cli:import-articles` は `pathConflicts` で **取り込み全体を中断する**
 *   (`src/cli/import-articles.ts`。DB の行を人が消すまで 1 本も取り込めない)
 *
 * GitHub 未設定なら見ない (ローカル開発)。読みに失敗したときも作成は止めない — 記事の作成が
 * GitHub の可用性に依存すると、トークン失効で書き込み経路ごと死ぬ。DB 側の検査は効いたままなので
 * fail-open で構わない。比較は DB と同じく大文字小文字を無視する。
 */
async function pathExistsUpstream(path: string): Promise<boolean> {
  if (!isGithubConfigured()) return false;
  try {
    const { tree } = await readUpstream();
    const lower = path.toLowerCase();
    for (const p of tree.keys()) if (p.toLowerCase() === lower) return true;
    return false;
  } catch (e) {
    console.error("記事作成時の GitHub tree 照会に失敗 (作成は続行):", e);
    return false;
  }
}

/**
 * 外部 (REST `POST /api/v1/articles` / MCP `akashic_create_article`) からの記事の新規作成。
 *
 * 採番規則と既定値は `src/lib/articles/create.ts` (#104)。入力は PATCH と同じ経路
 * (`mergeArticleEditPatch` → `parseArticleEditForm`) で `ArticleEditValues` にするので、
 * 正規化と検証が編集 UI / PATCH とズレない。
 *
 * - `shortId` はサーバが採番し、`@unique` 衝突 (P2002) なら再採番する
 * - `path` の衝突は create の前に DB と公開リポジトリの両方で見る (`path_exists` /
 *   `path_exists_upstream`)。読んでから書くまでに同じ path が作られた場合は create の P2002 で
 *   同じ結果にする
 * - 書く内容は `dirty = true` / `editedAt = now` / `githubSha = null` (規約。`githubSha` が null で
 *   GitHub の tree に path が無ければ `planPush` が新規ファイルとして push する)。`slug` は null、
 *   `frontmatterExtra` は `{}`
 * - 出典 (`ArticleSource`) は作らない。紐づけは別経路 (#110)
 * - 監査ログ `article.create` はここで書く (REST / MCP 共通)
 *
 * Article は非保護テーブルなので素の prisma。詳細と同じ形で返すために `sources` を足すが、
 * **`include` では引かない** — 保護テーブルを素の prisma で読むと RLS で無言の 0 行になり、
 * 「作成直後だから空」と「RLS で消えた」が型の上で区別できなくなる。空なのは事実なので直に置く。
 */
export async function createArticle(
  input: ArticleCreateInput,
  actor: ArticleActor,
  /**
   * `needsReview`: 「AI 書きたて (未確認)」で作るか (#327)。既定は true (REST / MCP / 企画は AI が書く前提)。
   * 機械で完成するテンプレートの記事は呼び出し側が false を渡す
   */
  opts: { needsReview?: boolean } = {},
): Promise<CreateArticleResult> {
  const derived = deriveArticlePath(input.type, input.title);
  if (!derived.ok) return { ok: false, reason: "invalid_path", error: derived.error };
  const parsed = parseArticleCreateInput(input, todayJst());
  if (!parsed.ok) return { ok: false, reason: "invalid", errors: parsed.errors };

  const pathExists = async (): Promise<CreateArticleResult | null> => {
    // 大文字小文字を無視して見る。`@@unique` は区別するので DB には両方入るが、
    // macOS (case-insensitive な APFS) の checkout は片方しか実体化できず、取り込みと
    // git status が永久に食い違う。Prisma の insensitive equals は `_` をワイルドカードに
    // しない (実測) ので path をそのまま渡してよい
    const owner = await prisma.article.findFirst({
      where: { path: { equals: derived.path, mode: "insensitive" } },
      select: { shortId: true, path: true, title: true },
    });
    // 既存のタイトルも返す: 全角置換は多対一なので「違う記事の本文を PATCH で潰す」判断材料が要る
    return owner
      ? { ok: false, reason: "path_exists", path: owner.path, existingShortId: owner.shortId, existingTitle: owner.title }
      : null;
  };
  const existing = await pathExists();
  if (existing) return existing;
  const upstream = await pathExistsUpstream(derived.path);
  if (upstream) return { ok: false, reason: "path_exists_upstream", path: derived.path };

  for (let attempt = 1; ; attempt++) {
    const shortId = generateShortId();
    try {
      const created = await prisma.article.create({
        data: {
          shortId,
          path: derived.path,
          slug: null,
          ...parsed.values,
          frontmatterExtra: {},
          githubSha: null,
          dirty: true,
          editedAt: new Date(),
          needsReview: opts.needsReview ?? true,
        },
      });
      const article: ArticleDetailRow = { ...created, sources: [] };
      await auditArticle(actor, {
        action: "article.create",
        targetType: "Article",
        targetId: shortId,
        metadata: { path: derived.path, title: article.title, type: article.type },
      });
      return { ok: true, article };
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") throw e;
      if (isUniqueViolationOn(e, "path")) {
        // 読んでから書くまでに同じ path が作られた。owner が引けないのは消された直後なので投げる
        const raced = await pathExists();
        if (raced) return raced;
        throw e;
      }
      if (!isUniqueViolationOn(e, "shortId")) throw e;
      // 「重複しているので更新ツールを使え」と読める P2002 のままにしない (そんな記事は無い)
      if (attempt >= SHORT_ID_ATTEMPTS) {
        throw new Error(`shortId を ${SHORT_ID_ATTEMPTS} 回採番しても空きが見つかりませんでした`);
      }
    }
  }
}

/**
 * タイトルを `[[title]]` / `[[title|表示]]` で参照している他の記事数。
 *
 * タイトルを変えた直後の警告に使う (宛先を失うリンクの数)。`remarkWikilinks` の解決は
 * タイトルの完全一致なので、ここも大文字小文字を区別する素の contains でよい。
 * Article は非保護テーブルなので素の prisma。
 */
export async function countArticlesLinkingTo(title: string, excludeShortId: string): Promise<number> {
  if (!title) return 0;
  return prisma.article.count({
    where: {
      shortId: { not: excludeShortId },
      OR: [{ body: { contains: `[[${title}]]` } }, { body: { contains: `[[${title}|` } }],
    },
  });
}

export type MarkReviewedResult = { ok: true; changed: boolean; updatedAt: Date } | { ok: false; reason: "not_found" | "conflict" };

/**
 * 「確認済みにする」(#327)。「AI 書きたて (未確認)」の印を外し、スナップのひとことも、いまの題と本文で確認したことにする。
 * 印は frontmatter に出ないので dirty / editedAt は立てない。ひとことが新しくサイトに出るようになるときだけ立てる
 */
export async function markArticleReviewed(
  shortId: string,
  actor: ArticleActor,
  /** 人が読んだ版。渡すと、そのあとで記事が変わっていたら付けない */
  expectedUpdatedAt?: Date,
): Promise<MarkReviewedResult> {
  const a = await prisma.article.findUnique({
    where: { shortId },
    select: { type: true, title: true, body: true, hitokoto: true, hitokotoBodyHash: true, needsReview: true, updatedAt: true },
  });
  if (!a) return { ok: false, reason: "not_found" };
  if (expectedUpdatedAt && a.updatedAt.getTime() !== expectedUpdatedAt.getTime()) return { ok: false, reason: "conflict" };
  const plan = hitokotoNeedsCheck(a) ? planHitokoto(a, { value: a.hitokoto, confirm: true }) : null;
  if (!a.needsReview && !plan?.changed) return { ok: true, changed: false, updatedAt: a.updatedAt };
  const now = new Date();
  const { count } = await prisma.article.updateMany({
    where: { shortId, updatedAt: a.updatedAt },
    data: { needsReview: false, updatedAt: now, ...plan?.data, ...(plan?.outputChanged ? { dirty: true, editedAt: now } : {}) },
  });
  if (!count) return { ok: false, reason: "conflict" };
  await auditArticle(actor, {
    action: "article.review",
    targetType: "Article",
    targetId: shortId,
    ...(plan?.changed ? { metadata: { hitokoto: a.hitokoto } } : {}),
  });
  return { ok: true, changed: true, updatedAt: now };
}

export type SetSiteVisibilityResult =
  | { ok: true; push: PushArticlesResult }
  | { ok: false; reason: "not_found" | "needs_review" | "not_public" };

/**
 * 記事をサイトから隠す / サイトに公開する (#327)。`draft` を切り替えて、その 1 本だけをすぐ push する。
 *
 * - 隠しても本文は公開リポジトリに残る (公開サイトの記事ページに出なくなるだけ)
 * - 「AI 書きたて (未確認)」の記事は公開させない (隠すのはいつでもできる)
 * - 未 push の編集があれば一緒に push される
 * - 公開するときにトークと同じ文があれば、`allowed` に印が無いかぎり止める (隠すときは止めない)
 * - タグが空のスナップを新しくサイトに出そうとしたら止める (隠すときは止めない)
 * - `updateOnly` は公開中の記事の直しだけを送る。開いたままの画面で、あとから隠した記事を公開し直さない
 */
export async function setArticleSiteVisibility(
  shortId: string,
  hidden: boolean,
  actor: ArticleActor,
  expect?: ExpectedPush,
  allowed?: TalkAllowed,
  images?: ImageAnswers,
  updateOnly = false,
): Promise<SetSiteVisibilityResult> {
  const article = await prisma.article.findUnique({
    where: { shortId },
    select: { ...FLIP_SELECT, title: true, needsReview: true, githubSha: true },
  });
  if (!article) return { ok: false, reason: "not_found" };
  if (updateOnly && (hidden || article.draft || !article.githubSha)) return { ok: false, reason: "not_public" };
  if (!hidden && article.needsReview) return { ok: false, reason: "needs_review" };
  const flipped = article.draft !== hidden;
  const after = flipped
    ? await prisma.article.update({ where: { shortId }, data: { draft: hidden, dirty: true, editedAt: new Date() }, select: { updatedAt: true } })
    : null;
  // push できなかったら draft を元に戻す。画面が「隠した」と表示したまま、次に誰かが push したときに
  // 黙って切り替わるのを防ぐ (dirty / editedAt は他の未 push 編集と区別できないので残す)
  const revert = async () => {
    if (flipped) await prisma.article.update({ where: { shortId }, data: { draft: article.draft } });
  };
  // 絵文字は付けない (buildCommitMessage が既定の絵文字を前に付ける)
  const subject = `${hidden ? "サイトから隠す" : "サイトに公開"}: ${article.title || shortId}`;
  let push: PushArticlesResult;
  try {
    push = await pushDirtyArticles(subject, { shortId }, { includeDrafts: true, expect, allowed, images });
  } catch (e) {
    if (!(isStop(e) && after && (await undoFlip(article, after.updatedAt)))) await revert();
    throw e;
  }
  if (push.conflicts || push.blocked) {
    await revert();
    return { ok: true, push };
  }
  const answered = !hidden && !!images && Object.keys(images).length > 0;
  if (flipped || push.talkAllowed.length || answered) {
    await auditArticle(actor, {
      action: "article.visibility",
      targetType: "Article",
      targetId: shortId,
      metadata: { hidden, commit: push.commit?.commitSha ?? null, talkAllowed: push.talkAllowed, ...(answered ? { images } : {}) },
    });
  }
  return { ok: true, push };
}

export type SaveArticleRelatedResult =
  | { ok: true; changed: boolean; updatedAt: Date }
  | { ok: false; reason: "not_found" | "conflict" };

/**
 * 関連記事 (frontmatter の `related`) を保存する (#319)。編集画面の保存から、本文などの保存の
 * 後に返ってきた `updatedAt` で続けて呼ぶ (聖地の保存と同じ楽観ロック)。
 *
 * 中身が変わったときだけ `frontmatterExtra.related` を書き換えて `dirty` を立てる。
 * 空要素だけの `related` (`[null]`) は空と同じに扱い、触らない記事に push の差分を出さない。
 * 実在しないタイトルも弾かない (公開サイトは一致しないものを無視する。改題前の名前を残す運用もある)
 */
export async function saveArticleRelated(
  shortId: string,
  expectedUpdatedAt: Date,
  related: string[],
  actor: ArticleActor,
): Promise<SaveArticleRelatedResult> {
  const current = await prisma.article.findUnique({
    where: { shortId },
    select: { frontmatterExtra: true, updatedAt: true },
  });
  if (!current) return { ok: false, reason: "not_found" };
  if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) return { ok: false, reason: "conflict" };

  const before = readRelated(current.frontmatterExtra);
  const after = normalizeRelated(related);
  if (sameRelated(before, after)) return { ok: true, changed: false, updatedAt: current.updatedAt };

  const [row] = await prisma.article.updateManyAndReturn({
    where: { shortId, updatedAt: expectedUpdatedAt },
    data: {
      frontmatterExtra: withRelated(current.frontmatterExtra, after) as Prisma.InputJsonObject,
      dirty: true,
      editedAt: new Date(),
    },
    select: { updatedAt: true },
  });
  if (!row) return { ok: false, reason: "conflict" };
  await auditArticle(actor, {
    action: "article.related.update",
    targetType: "Article",
    targetId: shortId,
    metadata: { before, after },
  });
  return { ok: true, changed: true, updatedAt: row.updatedAt };
}

/**
 * コラムの著者を保存する。`frontmatterExtra` の `author` / `author_icon` だけを変え、ほかの値は残す。空は「なし」。
 * アイコンは、これまでのコラムで同じ名前に付いているもの。楽観ロックと、変わらなければ書かないのは関連記事と同じ。
 */
export async function saveArticleAuthor(shortId: string, expectedUpdatedAt: Date, name: string, actor: ArticleActor): Promise<SaveArticleRelatedResult> {
  const [current, authors] = await Promise.all([
    prisma.article.findUnique({ where: { shortId }, select: { frontmatterExtra: true, updatedAt: true } }),
    listArticleAuthors(),
  ]);
  if (!current) return { ok: false, reason: "not_found" };
  if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) return { ok: false, reason: "conflict" };

  const before = readAuthor(current.frontmatterExtra);
  const clean = cleanAuthor(name);
  if (clean === (before?.name ?? "")) return { ok: true, changed: false, updatedAt: current.updatedAt };
  const after = clean ? { name: clean, icon: authors.find((a) => a.name === clean)?.icon ?? null } : null;

  const [row] = await prisma.article.updateManyAndReturn({
    where: { shortId, updatedAt: expectedUpdatedAt },
    data: { frontmatterExtra: withAuthor(current.frontmatterExtra, after) as Prisma.InputJsonObject, dirty: true, editedAt: new Date() },
    select: { updatedAt: true },
  });
  if (!row) return { ok: false, reason: "conflict" };
  await auditArticle(actor, { action: "article.author.update", targetType: "Article", targetId: shortId, metadata: { before, after } });
  return { ok: true, changed: true, updatedAt: row.updatedAt };
}

/**
 * 記事出典の予約 (#320) を、本文などを保存する前に確かめる。保存後に断ると本文の `^[n]` だけが
 * 宛先の無いまま残るので、先に分かる理由 (参照先が無い・番号が埋まっている) はここで返す。
 * 確定 (`saveArticleSourceArticles`) でも同じ検査を楽観ロックの下でやり直す
 */
export async function checkReservedArticleSources(
  shortId: string,
  reserved: ReservedArticleSource[],
  clearance: string,
): Promise<"invalid_article" | "number_taken" | null> {
  if (!reserved.length) return null;
  const targets = await prisma.article.findMany({
    where: { shortId: { in: reserved.map((r) => r.shortId) } },
    select: { shortId: true },
  });
  const found = new Set(targets.map((t) => t.shortId));
  if (reserved.some((r) => !found.has(r.shortId) || r.shortId === shortId)) return "invalid_article";
  const taken = await withClearance(clearance, (tx) =>
    tx.articleSource.count({
      where: {
        article: { shortId },
        status: { not: ArticleSourceStatus.pending },
        sourceNo: { in: reserved.map((r) => r.sourceNo) },
      },
    }),
  );
  return taken ? "number_taken" : null;
}

/**
 * 編集画面で番号を予約した未反映の出典 (`NumberedSource`) を、本文を保存する前に確かめる。
 * 後で断ると本文の `^[n]` だけが宛先なしで残るため (`checkReservedArticleSources` と同じ考え)。
 *
 * - この記事の未反映 (pending) の行で、操作者に見えるものだけ → それ以外は `not_pending`
 * - 番号が既存の出典 (pending 以外) か、同じ保存で予約した記事出典と重なる → `number_taken`
 */
export async function checkNumberedSources(
  shortId: string,
  numbered: NumberedSource[],
  reservedArticleNos: number[],
  clearance: string,
): Promise<"not_pending" | "number_taken" | null> {
  if (!numbered.length) return null;
  if (numbered.some((n) => reservedArticleNos.includes(n.sourceNo))) return "number_taken";
  const [pending, taken] = await withClearance(clearance, (tx) =>
    Promise.all([
      tx.articleSource.count({
        where: { id: { in: numbered.map((n) => n.id) }, article: { shortId }, status: ArticleSourceStatus.pending },
      }),
      tx.articleSource.count({
        where: {
          article: { shortId },
          status: { not: ArticleSourceStatus.pending },
          sourceNo: { in: numbered.map((n) => n.sourceNo) },
        },
      }),
    ]),
  );
  if (pending !== numbered.length) return "not_pending";
  return taken ? "number_taken" : null;
}

/**
 * 番号を予約した未反映の出典を、指定の番号で反映済みにする。編集画面の保存から、
 * 本文 (`^[n]` 入り) などの保存の後に返ってきた `updatedAt` で続けて呼ぶ。
 * 1 件ずつ `applyArticleSource` を通す (classification のガード・監査ログ・dirty が同じに効く)。
 * 途中で失敗したら、そこまでの分は反映済みのまま失敗を返す
 */
export async function applyNumberedSources(
  shortId: string,
  expectedUpdatedAt: Date,
  numbered: NumberedSource[],
  actor: ArticleActor,
  clearance: string,
): Promise<{ ok: true; applied: number; updatedAt: Date } | { ok: false; applied: number; updatedAt: Date; reason: ApplyFailure["reason"] }> {
  let updatedAt = expectedUpdatedAt;
  let applied = 0;
  for (const n of numbered) {
    const r = await applyArticleSource(
      { shortId, sourceId: n.id, expectedUpdatedAt: updatedAt, sourceNo: n.sourceNo, actor },
      clearance,
    );
    if (!r.ok) return { ok: false, applied, updatedAt, reason: r.reason };
    updatedAt = r.updatedAt;
    applied++;
  }
  return { ok: true, applied, updatedAt };
}

export type SaveArticleSourceArticlesResult =
  | { ok: true; changed: boolean; updatedAt: Date }
  | { ok: false; reason: "not_found" | "conflict" | "invalid_article" | "number_taken" };

/**
 * 記事パネルの「出典に追加」で予約した記事出典を確定する (#320)。編集画面の保存から、
 * 本文などの保存の後に返ってきた `updatedAt` で続けて呼ぶ (関連記事・聖地と同じ楽観ロック)。
 *
 * 本文の `^[n]` は保存済みの本文に入っている前提で、行は applied / public で作る
 * (記事は公開リポジトリのミラーなので公開してよい。pending → 反映の 2 段階は踏まない)。
 * frontmatter には `url: /articles/<shortId>` だけが出る (label は空)。
 *
 * - 参照先が無い・自分自身 → invalid_article
 * - 番号が既存の出典と重なる (別の保存で埋まった) → number_taken。本文だけ保存済みになる
 */
export async function saveArticleSourceArticles(
  shortId: string,
  expectedUpdatedAt: Date,
  reserved: ReservedArticleSource[],
  actor: ArticleActor,
  clearance: string,
): Promise<SaveArticleSourceArticlesResult> {
  if (!reserved.length) {
    const a = await prisma.article.findUnique({ where: { shortId }, select: { updatedAt: true } });
    return a ? { ok: true, changed: false, updatedAt: a.updatedAt } : { ok: false, reason: "not_found" };
  }
  type Abort = Exclude<SaveArticleSourceArticlesResult, { ok: true }>["reason"];
  class SaveAbort extends Error {
    constructor(readonly reason: Abort) {
      super(reason);
    }
  }
  try {
    const result = await withClearance(clearance, async (tx) => {
      const article = await tx.article.findUnique({
        where: { shortId },
        select: {
          id: true,
          updatedAt: true,
          sources: { where: { status: { not: ArticleSourceStatus.pending } }, select: { sourceNo: true, sortOrder: true } },
        },
      });
      if (!article) throw new SaveAbort("not_found");
      if (article.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new SaveAbort("conflict");

      const taken = new Set(article.sources.map((x) => x.sourceNo).filter((n): n is number => n != null));
      if (reserved.some((r) => taken.has(r.sourceNo))) throw new SaveAbort("number_taken");

      const targets = await tx.article.findMany({
        where: { shortId: { in: reserved.map((r) => r.shortId) } },
        select: { id: true, shortId: true },
      });
      const idOf = new Map(targets.map((t) => [t.shortId, t.id]));
      if (reserved.some((r) => !idOf.has(r.shortId) || r.shortId === shortId)) throw new SaveAbort("invalid_article");

      let sortOrder = nextSortOrder(article.sources.map((x) => x.sortOrder));
      const created: { id: string }[] = [];
      for (const r of [...reserved].sort((a, b) => a.sourceNo - b.sourceNo)) {
        created.push(
          await tx.articleSource.create({
            data: {
              articleId: article.id,
              refArticleId: idOf.get(r.shortId)!,
              status: ArticleSourceStatus.applied,
              classification: ClearanceLevel.public,
              sourceNo: r.sourceNo,
              sortOrder: sortOrder++,
              url: articleSourceUrl(r.shortId),
              label: "",
            },
            select: { id: true },
          }),
        );
      }
      const [after] = await tx.article.updateManyAndReturn({
        where: { id: article.id, updatedAt: expectedUpdatedAt },
        data: { dirty: true, editedAt: new Date() },
        select: { updatedAt: true },
      });
      if (!after) throw new SaveAbort("conflict");
      return { articleId: article.id, created, updatedAt: after.updatedAt };
    });
    for (const c of result.created) {
      await auditArticle(actor, {
        action: "article.source.add",
        targetType: "ArticleSource",
        targetId: c.id,
        metadata: { articleId: result.articleId, refArticle: true },
      });
    }
    return { ok: true, changed: true, updatedAt: result.updatedAt };
  } catch (e) {
    if (e instanceof SaveAbort) return { ok: false, reason: e.reason };
    throw e;
  }
}

/**
 * タイトル `title` の記事を参照している記事 (被リンク) (#319)。本文の `[[題]]` / `[[題|表示]]` /
 * `[[題\|表示]]` と、他記事の `related` の両方を拾う。
 *
 * Article は非保護テーブルなので withClearance は不要。`contains` は Seq Scan だが 300 行台なので構わない
 */
export async function listArticleBacklinks(
  target: { shortId: string; title: string },
  clearance: string,
): Promise<ArticleBacklink[]> {
  const { title, shortId: excludeShortId } = target;
  // 出典にしている記事 (#320)。ArticleSource は保護テーブルなので RLS 越しに引く (記事出典は public)
  const citing = await withClearance(clearance, (tx) =>
    tx.articleSource.findMany({
      where: { refArticle: { shortId: excludeShortId }, article: { shortId: { not: excludeShortId } } },
      select: { article: { select: { shortId: true, title: true, draft: true } } },
    }),
  );
  const bySource = new Map(citing.map((c) => [c.article.shortId, c.article]));
  if (!title && !bySource.size) return [];
  const rows = !title ? [] : await prisma.article.findMany({
    where: {
      shortId: { not: excludeShortId },
      // 本文は `[[題` で粗く拾い、形 (`]]` / `|` / `\|`) は下の bodyLinksTo で確かめる。
      // Prisma の contains は LIKE のワイルドカードを逃がさないので自前で逃がす
      // (タイトルの `%` / `_` が任意の文字に一致し、テーブル内の `\|` の `\` がエスケープ文字になる)
      OR: [
        { body: { contains: escapeLike(`[[${title}`) } },
        { frontmatterExtra: { path: ["related"], array_contains: [title] } },
      ],
    },
    select: { shortId: true, title: true, draft: true, body: true, frontmatterExtra: true },
    orderBy: { title: "asc" },
  });
  const out = new Map<string, ArticleBacklink>();
  for (const r of rows) {
    const via: ArticleBacklink["via"] = [];
    if (bodyLinksTo(r.body, title)) via.push("body");
    if (readRelated(r.frontmatterExtra).includes(title)) via.push("related");
    if (bySource.has(r.shortId)) via.push("source");
    // `[[題名]]` のような前方一致だけの行は落とす
    if (via.length) out.set(r.shortId, { shortId: r.shortId, title: r.title, draft: r.draft, via });
  }
  for (const [sid, a] of bySource) {
    if (!out.has(sid)) out.set(sid, { shortId: sid, title: a.title, draft: a.draft, via: ["source"] });
  }
  return [...out.values()].sort((a, b) => a.title.localeCompare(b.title, "ja"));
}

/** LIKE のパターンに埋める文字列を逃がす (Postgres の既定のエスケープ文字は `\`) */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * push (GitHub への書き出し) で記事を読むときのクリアランス。**public 固定。**
 *
 * 操作者の clearance で読むと、RLS は高クリアランスほど多く返すので
 * 「restricted の担当者が push したときだけ機密アセットの label が公開リポジトリに
 * 出る」経路になる。誰が押しても同じ出力になるよう、読み出しは固定の最低
 * クリアランスで行い、`buildFrontmatter` の絞り込み (pending 以外かつ public) と
 * 二重にする。
 */
export const PUSH_CLEARANCE = ClearanceLevel.public;

/**
 * 聖地 (`ArticlePlace`) を push 用に読むクリアランス。公開サイトに出す聖地の上限と同じ
 * (`isPublishablePlace`)。出典と違って internal なのは、サイトの聖地マップが internal の
 * キーで `GET /places` を読み、internal の聖地を公開しているため
 */
const PLACE_PUSH_CLEARANCE = ClearanceLevel.internal;
const PUBLISHABLE_PLACE_CLEARANCES = [ClearanceLevel.public, ClearanceLevel.internal] as const;

/** 記事に書かれた場所と突き合わせるための、聖地の値 */
export const PLACE_IDENTITY_SELECT = {
  id: true,
  googleMapsUrl: true,
  latitude: true,
  longitude: true,
  address: true,
  entity: { select: { canonicalName: true } },
} satisfies Prisma.PlaceSelect;

export function toPlaceIdentity(p: Prisma.PlaceGetPayload<{ select: typeof PLACE_IDENTITY_SELECT }>): PlaceIdentity {
  return { id: p.id, name: p.entity.canonicalName, googleMapsUrl: p.googleMapsUrl, latitude: p.latitude, longitude: p.longitude, address: p.address };
}

export type { RenderedArticle } from "@/lib/articles/push";

/**
 * 条件に合う記事をまとめて push 用の Markdown に組み立てる。
 *
 * `PUSH_CLEARANCE` で読むので、RLS が非 public の ArticleSource を落とす。
 * それだけだと「applied なのに internal」の矛盾行が黙って消えて脚注が壊れた記事が
 * 公開されるため、矛盾の検出は **最高クリアランス (restricted)** で行う。
 * `prismaInternal` で数えない理由: `DIRECT_URL` 未設定だと `DATABASE_URL` に
 * 無言でフォールバックし、RLS で常に 0 件 = 「矛盾なし」になる (fail-open)。
 * `withClearance` なら環境変数に依らず全行が見える。
 *
 * restricted 側では記事ごとの「pending 以外の総数」も数え、public で見えた行数 +
 * blocked と一致することを確かめる。RLS はここでは「public 行が返ってくる」方向に
 * 頼っているので、`app.clearance` が効いていない等で行が落ちると、脚注を全部失った
 * 記事を 1 コミットで公開してしまう。件数が合わなければ黙って進めず止める。
 *
 * 読み出しと矛盾検出は別トランザクションなので、同時に `addAssetToArticle` が
 * 走ると別時点のスナップショットになる。push は人手の低頻度操作なので許容する
 * (`pushDirtyArticles` は commit 直前にこの関数を呼び直す)。
 *
 * 記事数ぶんトランザクションを張らない (334 本を `Promise.all` で投げると
 * pooler の接続を記事数ぶん占有する)。条件に合う記事を 3 トランザクションで引いて
 * メモリ上で組み立てる。
 *
 * 聖地 (`ArticlePlace` → `locations`) だけは `PLACE_PUSH_CLEARANCE` (internal) で読む。
 * 公開サイトの聖地マップは internal の聖地まで出すので、public で読むと既存の
 * locations が全部消える。confidential 以上は RLS と明示の classification 条件の
 * 二重で落とし、`buildFrontmatter` の `isPublishablePlace` でもう一度絞る。
 */
export async function renderArticlesForPush(
  where: Prisma.ArticleWhereInput,
  /** 公開・非公開を切り替えたあとの姿で組み立てる (shortId → draft)。DB は変えない */
  draftAs?: ReadonlyMap<string, boolean>,
  /** ひとことを入れたあとの姿で組み立てる (shortId → 列)。まとめて入れる前の下見に使う。DB は変えない */
  hitokotoAs?: ReadonlyMap<string, StoredHitokoto>,
): Promise<RenderedArticle[]> {
  const rows = await withClearance(PUSH_CLEARANCE, (tx) =>
    tx.article.findMany({
      where,
      orderBy: { path: "asc" },
      include: {
        sources: {
          orderBy: [{ sortOrder: "asc" }],
          select: {
            assetId: true,
            status: true,
            classification: true,
            sourceNo: true,
            label: true,
            url: true,
            date: true,
            originalRef: true,
            sortOrder: true,
          },
        },
      },
    }),
  );
  const articles = rows.map((a) => ({ ...a, ...hitokotoAs?.get(a.shortId) }));
  if (!articles.length) return [];

  const ids = articles.map((a) => a.id);
  const [placeRows, publishablePlaces] = await withClearance(PLACE_PUSH_CLEARANCE, (tx) =>
    Promise.all([
      tx.articlePlace.findMany({
        where: { articleId: { in: ids }, place: { classification: { in: [...PUBLISHABLE_PLACE_CLEARANCES] } } },
        orderBy: [{ sortOrder: "asc" }, { placeId: "asc" }],
        select: {
          articleId: true,
          placeId: true,
          sortOrder: true,
          certainty: true,
          certaintyNote: true,
          place: { select: { ...PLACE_IDENTITY_SELECT, classification: true } },
        },
      }),
      // 記事に直書きされた場所・本文のカードを書き出してよいか (allowlist = fail-closed。未登録の候補は出さない)
      tx.place.findMany({
        where: { classification: { in: [...PUBLISHABLE_PLACE_CLEARANCES] } },
        select: PLACE_IDENTITY_SELECT,
      }),
    ]),
  );
  const publishedPlaces = publishablePlaces.map(toPlaceIdentity);
  const placesByArticle = new Map<string, ArticlePlaceRow[]>();
  const linkedByArticle = new Map<string, PlaceIdentity[]>();
  for (const row of placeRows) {
    const item: ArticlePlaceRow = {
      placeId: row.placeId,
      name: row.place.entity.canonicalName,
      classification: row.place.classification,
      sortOrder: row.sortOrder,
      certainty: row.certainty,
      certaintyNote: row.certaintyNote,
    };
    const list = placesByArticle.get(row.articleId);
    if (list) list.push(item);
    else placesByArticle.set(row.articleId, [item]);
    linkedByArticle.set(row.articleId, [...(linkedByArticle.get(row.articleId) ?? []), toPlaceIdentity(row.place)]);
  }

  const [blockedRows, totals, hiddenRows] = await withClearance(ClearanceLevel.restricted, (tx) =>
    Promise.all([
      tx.articleSource.findMany({
        where: {
          articleId: { in: ids },
          status: { not: ArticleSourceStatus.pending },
          classification: { not: ClearanceLevel.public },
        },
        orderBy: [{ sortOrder: "asc" }],
        select: { articleId: true, sourceNo: true },
      }),
      tx.articleSource.groupBy({
        by: ["articleId"],
        where: { articleId: { in: ids }, status: { not: ArticleSourceStatus.pending } },
        _count: { _all: true },
      }),
      // サイトに出さない聖地。記事に ID なしで書かれた座標・カードを突き合わせて落とす (書き出しには出ない)
      tx.place.findMany({
        where: { classification: { notIn: [...PUBLISHABLE_PLACE_CLEARANCES] } },
        select: PLACE_IDENTITY_SELECT,
      }),
    ]),
  );
  const hiddenPlaces = hiddenRows.map(toPlaceIdentity);
  const blockedByArticle = new Map<string, (number | null)[]>();
  for (const row of blockedRows) {
    const list = blockedByArticle.get(row.articleId);
    if (list) list.push(row.sourceNo);
    else blockedByArticle.set(row.articleId, [row.sourceNo]);
  }
  const totalByArticle = new Map(totals.map((t) => [t.articleId, t._count._all]));

  return articles.map((article) => {
    const base = {
      id: article.id,
      shortId: article.shortId,
      path: article.path,
      title: article.title,
      githubSha: article.githubSha,
      updatedAt: article.updatedAt,
    };
    const blockedSourceNos = blockedByArticle.get(article.id) ?? [];

    // public で見えた行 (pending を除く) + 非 public の行 = 全行、でなければ RLS が
    // 期待どおりに効いていない。**バッチ全体を止める** (1 本だけ飛ばして続けると、
    // 同じ原因で他の記事も脚注が欠けている可能性が高い)
    const visible = article.sources.filter((s) => s.status !== ArticleSourceStatus.pending).length;
    const total = totalByArticle.get(article.id) ?? 0;
    if (visible + blockedSourceNos.length !== total) {
      throw new Error(
        `ArticleSource の行数が合いません (${article.path}: public ${visible} + blocked ${blockedSourceNos.length} ≠ ${total})。RLS の設定を確認してください`,
      );
    }
    if (blockedSourceNos.length) return { ...base, ok: false as const, blockedSourceNos };

    const draft = draftAs?.get(article.shortId) ?? article.draft;
    const { markdown, blocked } = renderArticleMarkdown({
      ...article,
      draft,
      places: placesByArticle.get(article.id) ?? [],
      publishedPlaces,
      hiddenPlaces,
      linkedPlaces: linkedByArticle.get(article.id) ?? [],
    });
    // PUSH_CLEARANCE が public なら RLS が先に落とすので、ここに非 public 行が
    // 残っているのは RLS が効いていない証拠。上と同じくバッチ全体を止める
    if (blocked.length) {
      throw new Error(`RLS を通過した非 public の ArticleSource があります (${article.path})`);
    }
    return { ...base, ok: true as const, markdown, blobSha: gitBlobSha(markdown), body: article.body, hitokoto: publishableHitokoto(article), draft, untaggedSnap: isUntaggedSnap(article), noAuthor: isColumnWithoutAuthor(article) };
  });
}

/** 記事 1 本を push 用の Markdown に組み立てる (`renderArticlesForPush` の単体版) */
export async function renderArticleForPush(shortId: string): Promise<RenderedArticle | null> {
  const [rendered] = await renderArticlesForPush({ shortId });
  return rendered ?? null;
}

/** GitHub の先頭と tree をまとめて読む (計画と実行で同じ形を使う) */
export async function readUpstream(): Promise<{ head: BranchHead; tree: Map<string, string> }> {
  const head = await getBranchHead();
  return { head, tree: await getTreeBlobs(head.treeSha) };
}

/** `/articles/push` の表示用。GitHub の状態によって 3 通り */
/**
 * まとめて送る (push) 対象。未 push の編集があり、**公開している**記事だけ。
 * 非公開 (`draft`) の記事は「公開する」(`setArticleSiteVisibility`) を押すまで公開リポジトリに送らない
 */
export const PUSHABLE_WHERE = { dirty: true, draft: false } satisfies Prisma.ArticleWhereInput;

export type PushPreview =
  | { state: "unconfigured"; repo: string; dirtyCount: number }
  | { state: "error"; repo: string; dirtyCount: number; message: string }
  | {
      state: "ready";
      repo: string;
      head: BranchHead;
      plan: PushPlan;
      /** 未 push の非公開の記事。push 画面でチェックを入れると公開して一緒に送る */
      drafts: PushPlan;
      /** タグが空で、送ると新しくサイトに出るスナップ (shortId)。選ばせない */
      untagged: string[];
    };

/**
 * dirty な記事を全件組み立て、GitHub 側の tree と突き合わせて計画を作る (書き込まない)。
 *
 * 実行 (`pushDirtyArticles`) はこの結果を使い回さず、commit 直前にもう一度
 * 読み直す。表示と実行の間に編集や別経路の push が入っても古い計画で書かないため。
 */
export async function previewArticlePush(): Promise<PushPreview> {
  const repo = getArticlesRepo();
  if (!isGithubConfigured()) {
    return { state: "unconfigured", repo, dirtyCount: await prisma.article.count({ where: PUSHABLE_WHERE }) };
  }
  // DB の組み立てと GitHub の読みは独立なので並べる。GitHub 側の失敗 (トークン無効・
  // 接続不可) は画面に出す情報なので値として受け、それ以外はそのまま投げる
  const [rendered, drafts, upstream] = await Promise.all([
    renderArticlesForPush(PUSHABLE_WHERE),
    renderArticlesForPush({ dirty: true, draft: true }),
    readUpstream().then(
      (u) => ({ ok: true as const, ...u }),
      (e: unknown) => {
        if (e instanceof GithubApiError) return { ok: false as const, error: e };
        throw e;
      },
    ),
  ]);
  if (!upstream.ok) return { state: "error", repo, dirtyCount: rendered.length, message: upstream.error.message };
  const plan = planPush(rendered, upstream.tree);
  const draftPlan = planPush(drafts, upstream.tree);
  let untagged: string[];
  try {
    untagged = (await findUntaggedSnaps([...plan.ok, ...draftPlan.ok, ...draftPlan.unchanged])).map((a) => a.shortId);
  } catch (e) {
    if (e instanceof GithubApiError) return { state: "error", repo, dirtyCount: rendered.length, message: e.message };
    throw e;
  }
  return {
    state: "ready",
    repo,
    head: upstream.head,
    plan,
    drafts: draftPlan,
    untagged,
  };
}

/**
 * 渡した記事を、公開・非公開を切り替えたあとの姿で組み立てて GitHub と突き合わせる (書き込まない)。
 * ふぃたんの確認カードが「押したら何が送られるか」を先に出すのに使う。ここで得た blob SHA を
 * push に `expect` で渡すと、その中身のときだけ送る。`untagged` は、タグが空で新しくサイトに出るスナップ (送れない)
 */
export async function planArticlesAs(draftAs: ReadonlyMap<string, boolean>): Promise<PushPlan & { untagged: string[] }> {
  if (!isGithubConfigured()) throw new GithubApiError(0, "ARTICLES_GITHUB_TOKEN が設定されていません");
  const [rendered, { tree }] = await Promise.all([
    renderArticlesForPush({ shortId: { in: [...draftAs.keys()] } }, draftAs),
    readUpstream(),
  ]);
  const plan = planPush(rendered, tree);
  const untagged = await findUntaggedSnaps(plan.ok.filter((i) => !i.article.draft));
  return { ...plan, untagged: untagged.map((a) => a.shortId) };
}

const FLIP_SELECT = { id: true, draft: true, dirty: true, editedAt: true, updatedAt: true } as const;

/** 人が直してから押し直す止まり方 (トークと同じ文・タグが空のスナップ・確かめていない画像)。何も送っていない */
const isStop = (e: unknown) => e instanceof TalkStopError || e instanceof UntaggedSnapError || e instanceof ImageStopError;

/**
 * 直してもらうために止まったとき (`isStop`)、公開にしかけた記事を、更新日時まで元のとおりに戻す。
 * このあと開いている編集画面で直して保存するので、更新日時が動いたままだと「ほかで変わった」と断られる。
 * 間にほかの編集が入っていたら何もせず false
 */
async function undoFlip(before: Prisma.ArticleGetPayload<{ select: typeof FLIP_SELECT }>, flippedAt: Date): Promise<boolean> {
  const { id, ...data } = before;
  const { count } = await prisma.article.updateMany({ where: { id, updatedAt: flippedAt }, data });
  return count > 0;
}

/** 送ってよい中身 (shortId → blob SHA)。確認カードで人が見たもの */
export type ExpectedPush = Readonly<Record<string, string>>;

/** 確認したあとで中身が変わっていた。何も送っていない */
export class PushChangedError extends Error {
  constructor() {
    super("確認したあとで記事の中身が変わったので、送っていません");
  }
}

/** コミットの直前に、送る記事と中身が確認したものと同じか確かめる。違えば何も送らない */
function assertExpected(plan: PushPlan, expect: ExpectedPush): void {
  const sending = [...plan.ok, ...plan.unchanged];
  if (sending.length !== Object.keys(expect).length || sending.some((i) => expect[i.article.shortId] !== i.article.blobSha)) {
    throw new PushChangedError();
  }
}

export interface PushedArticleItem {
  shortId: string;
  title: string;
  outcome: "published" | "new" | "updated" | "unchanged";
}

export interface PushArticlesResult {
  /** コミットに載せた記事数 */
  pushed: number;
  /** GitHub 側と同じ内容だったので dirty だけ落とした記事数 */
  unchanged: number;
  /** 非 public の出典があり除外した記事数 */
  blocked: number;
  /** 衝突で除外した記事数 */
  conflicts: number;
  /** トークと同じ文があるまま「それでも出す」で送った記事 (shortId)。記録に残す */
  talkAllowed: string[];
  /** push 画面で非公開から公開にして送った記事数 (`pushArticlesPublishing` だけが数える) */
  published?: number;
  /**
   * 送った記事 1 本ずつ (画面がタイトルで「何が起きたか」を出す)。
   * `published` = 非公開から公開にした / `new` = GitHub に初めて載せた (サイトに初めて出る) /
   * `updated` = 載っている記事の更新 / `unchanged` = 内容が同じで未 push の印だけ外した
   */
  items: PushedArticleItem[];
  /** 1 本も push しなかったときは null */
  commit: CommitResult | null;
  /**
   * commit は GitHub に載ったが、その後の DB 更新 (dirty / githubSha) に失敗した。
   * 呼び出し側はコミット URL と一緒に必ず見せる (次回の push は該当記事が全て
   * 衝突扱いになるので、再取り込みで解消する)
   */
  dbError: string | null;
}

type PushedItem = { id: string; updatedAt: Date; blobSha: string };

/**
 * push 後の DB 更新。
 *
 * 1 文の `UPDATE … FROM (VALUES …)` で、組み立てた時点から `updatedAt` が変わっていない
 * 行だけ `dirty` を落とす (commit 中に編集された記事は、GitHub には古い内容が載ったので
 * dirty のまま残す)。334 行を `updateMany` で回すと往復が記事数ぶん要るので 1 文にする。
 * 素の SQL なので `@updatedAt` は動かない = push は編集ではないので `updatedAt` を進めない。
 *
 * - `pushed` (コミットに載せた): `githubSha` を新しい blob に、`lastPushedAt` を今にする。
 *   編集の有無に依らず全件 (GitHub 側の blob はどちらにせよ新しい方になった)
 * - `unchanged` (GitHub 側と同じだった): dirty だけ落とす。`githubSha` は一致しているので触らない
 *
 * `editedAt` (未 push の akashic 編集がある印) は **dirty を落とす行と同時に null に戻す**。
 * commit 中に編集された行は dirty と一緒に残す (その編集はまだ GitHub に無い)。
 *
 * Article は非保護テーブルなので素の prisma でよい。2 文は 1 トランザクションにまとめる。
 */
export async function markPushed(pushed: PushedItem[], unchanged: PushedItem[]): Promise<void> {
  const values = (items: PushedItem[]) =>
    Prisma.join(items.map((i) => Prisma.sql`(${i.id}, ${i.updatedAt}::timestamp(3), ${i.blobSha})`));
  const now = new Date();
  const statements: Prisma.PrismaPromise<number>[] = [];
  if (pushed.length) {
    statements.push(prisma.$executeRaw`
      UPDATE "Article" AS a
      SET "githubSha" = v.sha,
          "lastPushedAt" = ${now},
          "dirty" = (a."updatedAt" <> v."updatedAt"),
          "editedAt" = CASE WHEN a."updatedAt" <> v."updatedAt" THEN a."editedAt" ELSE NULL END
      FROM (VALUES ${values(pushed)}) AS v(id, "updatedAt", sha)
      WHERE a.id = v.id`);
  }
  if (unchanged.length) {
    statements.push(prisma.$executeRaw`
      UPDATE "Article" AS a
      SET "dirty" = false, "editedAt" = NULL
      FROM (VALUES ${values(unchanged)}) AS v(id, "updatedAt", sha)
      WHERE a.id = v.id AND a."updatedAt" = v."updatedAt"`);
  }
  if (statements.length) await prisma.$transaction(statements);
}

/**
 * dirty な記事のうち push 可能なものを 1 コミットで GitHub に書き、DB を更新する。
 *
 * 1. GitHub の HEAD と tree を読み、dirty な記事を組み立て直して計画を作る (衝突・非 public は除外)
 * 2. 1 コミットで書く (ref 更新は non-force。1 の後にブランチが進んでいれば 422 で失敗する)
 * 3. push した記事の `githubSha` を新しい blob SHA に、`lastPushedAt` を今にする。
 *    `dirty = false` (と `editedAt = null`) は 1 の時点から `updatedAt` が変わっていない行だけ
 *    (`markPushed`)。GitHub 側と同じ内容だった記事 (`unchanged`) もここで dirty を落とす
 *
 * DB の更新は commit の **後** にまとめる (commit が 422 で失敗したら DB は何も変わらない)。
 * 2 が成功して 3 が失敗した場合は例外にせず `dbError` で返す。GitHub には載っているので、
 * 呼び出し側がコミット URL と一緒に見せる。次回の push は `githubSha` (古い) ≠ tree の SHA
 * (新しい) で衝突扱いになり、再取り込みで解消する (二重に書くことはない)。
 */
/**
 * push 画面の「選んだ記事を push」。`publishShortIds` の非公開の記事は**公開にしてから**一緒に 1 コミットで送る。
 *
 * - 公開にするのは未 push (dirty) の非公開の記事だけ。「AI 書きたて (未確認)」は公開させない (呼び出し側で弾く)
 * - push が失敗したとき・その記事が衝突や公開以外の出典で外れたときは非公開に戻す
 *   (`setArticleSiteVisibility` と同じ。次に誰かが push したときに黙って公開されるのを防ぐ)
 */
export async function pushArticlesPublishing(
  subject: string | null | undefined,
  shortIds: string[],
  publishShortIds: string[],
  actor: ArticleActor,
  expect?: ExpectedPush,
  allowed?: TalkAllowed,
  images?: ImageAnswers,
): Promise<PushArticlesResult> {
  const targets = publishShortIds.length
    ? await prisma.article.findMany({
        where: { shortId: { in: publishShortIds }, dirty: true, draft: true, needsReview: false },
        select: { ...FLIP_SELECT, shortId: true },
      })
    : [];
  const ids = targets.map((t) => t.id);
  const flipped = ids.length
    ? await prisma.article.updateManyAndReturn({ where: { id: { in: ids } }, data: { draft: false, editedAt: new Date() }, select: { id: true, updatedAt: true } })
    : [];
  const revert = async (articleIds: string[]) => {
    if (articleIds.length) await prisma.article.updateMany({ where: { id: { in: articleIds } }, data: { draft: true } });
  };
  // 計画で送る側 (push 可 / 内容が同じ) に入った公開予定の記事
  let publishedIds: string[] = [];
  let push: PushArticlesResult;
  try {
    push = await pushDirtyArticles(subject, { shortIds: [...new Set([...shortIds, ...targets.map((t) => t.shortId)])] }, {
      expect,
      allowed,
      images,
      onPlan: (plan) => {
        const sent = new Set([...plan.ok, ...plan.unchanged].map((i) => i.article.id));
        publishedIds = ids.filter((id) => sent.has(id));
      },
    });
  } catch (e) {
    const undone = new Set<string>();
    if (isStop(e)) {
      for (const { shortId: _, ...t } of targets) {
        const after = flipped.find((f) => f.id === t.id);
        if (after && (await undoFlip(t, after.updatedAt))) undone.add(t.id);
      }
    }
    await revert(ids.filter((id) => !undone.has(id)));
    throw e;
  }
  // 衝突・公開以外の出典で外れた記事は非公開に戻す
  await revert(ids.filter((id) => !publishedIds.includes(id)));
  await Promise.all(
    targets
      .filter((t) => publishedIds.includes(t.id))
      .map((t) =>
        auditArticle(actor, {
          action: "article.visibility",
          targetType: "Article",
          targetId: t.shortId,
          metadata: { hidden: false, commit: push.commit?.commitSha ?? null, via: "push" },
        }),
      ),
  );
  return {
    ...push,
    published: publishedIds.length,
    items: push.items.map((i) =>
      targets.some((t) => t.shortId === i.shortId && publishedIds.includes(t.id)) ? { ...i, outcome: "published" } : i,
    ),
  };
}

export async function pushDirtyArticles(
  subject?: string | null,
  /**
   * 絞り込み。省略で dirty 全部。
   * - `shortId`: 1 本だけ (bot が自分の書いた記事だけを出す。#209)
   * - `shortIds`: push 画面で選んだ記事だけ (#328)。dirty でないものは混ざっても無視される
   */
  only?: { shortId: string } | { shortIds: string[] },
  /**
   * `includeDrafts`: 非公開の記事も送る (公開・非公開の切り替えだけが使う)。
   * `onPlan`: commit の前に、作った計画を受け取る (どの記事が送られたかを呼び出し側が知るため)。
   * `expect`: 送る中身がこれと違えば、何も送らずに PushChangedError。
   * `allowed`: トークと同じ文があっても送ってよいと人が選んだ記事。印の無い記事があれば、何も送らずに TalkStopError。
   *
   * `images`: 端末から入れた写真について、人が選んだもの (自分で撮った・引用)。
   *
   * タグが空のスナップが新しくサイトに出るときは、何も送らずに UntaggedSnapError (`allowed` では通らない)。
   * 本文に、入れられない素材の画像や、まだ選んでいない写真があれば、何も送らずに ImageStopError
   */
  options: { includeDrafts?: boolean; onPlan?: (plan: PushPlan) => void; expect?: ExpectedPush; allowed?: TalkAllowed; images?: ImageAnswers } = {},
): Promise<PushArticlesResult> {
  if (!isGithubConfigured()) throw new Error("ARTICLES_GITHUB_TOKEN が設定されていません");

  // **非公開 (draft) の記事は送らない。** 公開リポジトリに出すのは「公開する」を押したときだけ。
  // 例外は公開・非公開の切り替えそのもの (`setArticleSiteVisibility`)。隠すときは draft: true を載せないと
  // サイトに出たままになる
  const base: Prisma.ArticleWhereInput = options.includeDrafts ? { dirty: true } : PUSHABLE_WHERE;
  const where: Prisma.ArticleWhereInput = !only
    ? base
    : "shortId" in only
      ? { ...base, shortId: only.shortId }
      : { ...base, shortId: { in: only.shortIds } };
  const [rendered, { head, tree }] = await Promise.all([renderArticlesForPush(where), readUpstream()]);
  const plan = planPush(rendered, tree);
  if (options.expect) assertExpected(plan, options.expect);
  // 隠す記事 (draft) は止めない。内容が同じ記事 (unchanged) は何も送らないので見ない
  const showing = plan.ok.filter((i) => !i.article.draft);
  const untagged = await findUntaggedSnaps(showing);
  if (untagged.length) throw new UntaggedSnapError(untagged);
  await assertImagesReady(showing, options.images);
  const passed = await assertNoTalkStops(showing.map((i) => i.article), options.allowed);
  options.onPlan?.(plan);
  const result: PushArticlesResult = {
    pushed: 0,
    unchanged: plan.unchanged.length,
    items: [
      ...plan.ok.map((i) => ({
        shortId: i.article.shortId,
        title: i.article.title || i.article.path,
        outcome: i.isNew ? ("new" as const) : ("updated" as const),
      })),
      ...plan.unchanged.map((i) => ({
        shortId: i.article.shortId,
        title: i.article.title || i.article.path,
        outcome: "unchanged" as const,
      })),
    ],
    blocked: plan.blocked.length,
    conflicts: plan.conflicts.length,
    commit: null,
    dbError: null,
    talkAllowed: passed.map((s) => s.shortId),
  };

  if (plan.ok.length) {
    const files = plan.ok.map((item) => ({ path: item.article.path, content: item.article.markdown }));
    result.commit = await commitFiles({
      head,
      message: buildCommitMessage(subject, files.map((f) => f.path)),
      files,
    });
    result.pushed = plan.ok.length;
  }

  try {
    await markPushed(
      plan.ok.map((item) => item.article),
      plan.unchanged.map((item) => item.article),
    );
  } catch (e) {
    if (!result.commit) throw e;
    result.dbError = e instanceof Error ? e.message : String(e);
  }

  // 初めて公開状態で push された記事を告知ツイートのキューに入れる (#463)。
  // push は済んでいるので、失敗しても push の結果は変えずにログだけ残す
  if (result.commit) {
    await enqueueArticleTweets(plan.ok.map((item) => item.article.id)).catch((e) =>
      console.error(`[article-tweets] キューに入れられませんでした: ${e instanceof Error ? e.message : e}`),
    );
  }
  return result;
}
