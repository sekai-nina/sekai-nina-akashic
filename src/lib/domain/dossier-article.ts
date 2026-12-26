/**
 * 器を持たないドシエ (言葉・スナップ・おでかけ・物) から記事を組み立てる (#170)。
 *
 * ミーグリ (`meetgreet-article.ts`) の対になるもので、構造化メタは無く、ドシエの中身と
 * `Dossier.articleTemplate` だけで決まる。組み立てはテンプレートの `render` (純粋関数)。
 */

import type { ArticleTemplate, ArticleType, ClearanceLevel, DossierAccessMode, DossierKind } from "@prisma/client";
import { prisma, withSession } from "@/lib/db";
import { ARTICLE_TEMPLATE_LABELS, todayJst } from "@/lib/utils";
import { canEditDossier } from "@/lib/auth/dossier-permissions";
import { fetchPageTitle } from "@/lib/pages/page-title";
import { isStoreOnlyCaption } from "@/lib/pages/store-caption";
import { MAX_ARTICLE_CLEARANCE, MAX_EXTERNAL_AI_CLEARANCE } from "@/lib/meetgreet/config";
import type { PlaceCardChoice } from "@/lib/article-workflow/place-cards";
import type { RenderedArticle } from "@/lib/article-workflow/render";
import {
  getTemplate,
  type AiDraft,
  type AiPrompt,
  type ArticleAiStatus,
  type ArticleTemplateDef,
  type DossierRenderInput,
} from "@/lib/article-workflow/templates";
import { isQuoteBlogTitle } from "@/lib/article-workflow/templates/quote-blog";
import { TemplateInputError } from "@/lib/article-workflow/errors";
import {
  ARTICLE_AI_FEATURE,
  ARTICLE_MERGE_AI_MODEL,
  ArticleAiError,
  isArticleAiConfigured,
} from "@/lib/article-workflow/llm";
import { generateWithoutTalkCopies } from "@/lib/article-workflow/talk-guard";
import { TALK_COPY_MESSAGE, type TalkCopy } from "@/lib/article-workflow/talk-copy";
import { recordUsage } from "@/lib/costs/usage";
import { listArticleTags } from "./articles";
import { WorkflowInputError, type ActingUser } from "./article-workflow";
import { getArticlePromptRules } from "./article-prompt-setting";
import { logAudit } from "./audit";
import { findTalkCopies, talkTextsOf, type TalkCopyScope } from "./talk-copy";
import {
  EXTERNAL_AI_OK,
  linkUrl,
  loadDossierForArticle,
  PUBLISHABLE,
  resolveTiktoks,
  shapeDossierMaterials,
} from "./dossier-materials";

/** 記事の器としてのドシエ (`getDossierForArticle` が返す) */
export interface DossierForArticle {
  id: string;
  title: string;
  classification: ClearanceLevel;
  kind: DossierKind;
  /** 編集権限の判定に使う (`canEditDossier`)。保存のたびに読み直さない */
  ownerId: string;
  viewMode: DossierAccessMode;
  editMode: DossierAccessMode;
  /**
   * 器 (MeetGreet / Live) に使われているか。共通記事画面は対応する ArticleTarget に解決する。
   * **器が自分より上の機密だと見えない** (RLS) ので、器の有無だけでなく `articleTemplate` も見る
   * (`assertPlainDossier`)
   */
  container: { kind: "meetgreet" | "live"; id: string } | null;
  articleTemplate: ArticleTemplate | null;
  /** 「足さない」と決めたもののキー (#134) */
  articleExclusions: unknown;
  /** このドシエを素材にした記事 (`Article.dossierId`)。追記先の候補 */
  articles: { id: string; shortId: string; title: string; type: ArticleType | null; draft: boolean }[];
}

/** ドシエを記事の器として読む。見えなければ null */
export async function getDossierForArticle(
  user: ActingUser,
  id: string
): Promise<DossierForArticle | null> {
  const row = await withSession(user, (tx) =>
    tx.dossier.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        classification: true,
        kind: true,
        ownerId: true,
        viewMode: true,
        editMode: true,
        articleTemplate: true,
        articleExclusions: true,
        meetGreet: { select: { id: true } },
        live: { select: { id: true } },
        // Article は非保護なので RLS で落ちない
        articles: {
          select: { id: true, shortId: true, title: true, type: true, draft: true },
          orderBy: { createdAt: "asc" },
        },
      },
    })
  );
  if (!row) return null;
  const { meetGreet, live, ...rest } = row;
  return {
    ...rest,
    container: meetGreet
      ? { kind: "meetgreet", id: meetGreet.id }
      : live
        ? { kind: "live", id: live.id }
        : null,
  };
}

/** 器 (MeetGreet / Live) が組むテンプレートか (= `render` を持たない) */
export function isContainerTemplate(template: ArticleTemplate | null): boolean {
  return template !== null && getTemplate(template)?.render === null;
}

/**
 * 器 (MeetGreet / Live) に使われているドシエはそちらの画面で記事にする。
 * クリップのプールは記事にしない (#41: 全員共有のプール)。
 *
 * 器が自分より上の機密だと `container` は null に見える (RLS) ので、**`articleTemplate` も見る**。
 * 器は作成時にテンプレートを書く (`claimDossierTemplate`) ので、見えなくても型で分かる
 */
export function assertPlainDossier(dossier: DossierForArticle): void {
  if (dossier.kind === "clips") throw new WorkflowInputError("クリップのプールは記事にできません");
  const container = dossier.container?.kind ?? (isContainerTemplate(dossier.articleTemplate) ? dossier.articleTemplate : null);
  if (container === "meetgreet") {
    throw new WorkflowInputError("この企画はミーグリの素材です。記事は /meetgreets から作ってください");
  }
  if (container === "live") {
    throw new WorkflowInputError("この企画はライブの素材です。記事は /lives から作ってください");
  }
}

/** 実装済みで、素のドシエから組めるテンプレート。それ以外は入力エラー */
export function requireRenderableTemplate(template: ArticleTemplate): ArticleTemplateDef {
  const def = getTemplate(template);
  if (!def || !def.render) {
    throw new WorkflowInputError(`テンプレート「${ARTICLE_TEMPLATE_LABELS[template]}」はまだ使えません`);
  }
  return def;
}

/**
 * テンプレートを決める。器のドシエには書かせない (器が決める)。
 * 既に別のテンプレートで記事を作っていたら、記事の型が変わるので付け替えさせない
 */
export async function setDossierTemplate(
  user: ActingUser,
  dossier: DossierForArticle,
  template: ArticleTemplate
): Promise<void> {
  assertPlainDossier(dossier);
  requireRenderableTemplate(template);
  if (dossier.articleTemplate === template) return;
  if (dossier.articleTemplate && dossier.articles.length > 0) {
    throw new WorkflowInputError(
      "既にこの企画から記事を作っているのでテンプレートは変えられません (別の企画を作ってください)"
    );
  }
  if (!canEditDossier(user, dossier)) {
    throw new Error("Access denied: insufficient permission to edit this dossier");
  }
  // `updatedAt` を進めない (素の SQL)。frontmatter の `dossier.updated_at` と比べる「要反映」の判定を
  // 素材が変わっていないのに動かさないため。RLS は素の SQL にも効く (0 行なら権限が変わった)
  const written = await withSession(user, (tx) =>
    tx.$executeRaw`UPDATE "Dossier" SET "articleTemplate" = ${template}::"ArticleTemplate" WHERE "id" = ${dossier.id}`
  );
  if (written === 0) throw new WorkflowInputError("企画を更新できませんでした (権限が変わったか削除されています)");
  await logAudit({
    actorId: user.id,
    action: "dossier.template.set",
    targetType: "Dossier",
    targetId: dossier.id,
    metadata: { template, previous: dossier.articleTemplate },
  });
}

/**
 * 紐づく記事の型から既定のテンプレートを推す。推せなければ null (画面で選ばせる)
 */
export function suggestTemplate(dossier: DossierForArticle): ArticleTemplate | null {
  // 器のドシエ (ミーグリの記事も type: event なので、見ないと outing を推してしまう)
  if (dossier.container || isContainerTemplate(dossier.articleTemplate)) return null;
  const types = new Set(dossier.articles.map((a) => a.type));
  if (types.size !== 1) return null;
  const [type] = types;
  if (type === "attribute") return "attribute";
  // 出来事の記事 (観た作品・思い出なども) はおでかけで作る。ただし一覧の記事 (出演・ブログの表) は
  // 別の仕組みで作るので勧めない
  if (type === "event") return dossier.articles.some((a) => a.title.includes("一覧")) ? null : "outing";
  if (type === "item") return "item";
  if (type === "quote") {
    return dossier.articles.every((a) => isQuoteBlogTitle(a.title)) ? "quote_blog" : "quote_situational";
  }
  return null;
}

export interface BuiltDossierArticle extends RenderedArticle {
  droppedByClearance: number;
  /** `needsAi` のテンプレートだけ。それ以外は null */
  ai: ArticleAiStatus | null;
  /** 保存に渡す下書き。AI が使えなかったときは null (骨組みで保存する) */
  aiDraft: AiDraft | null | undefined;
}

/**
 * ドシエの素材からテンプレートで記事を組み立てる。DB には書かない。
 *
 * 本文を AI が書くテンプレートは、`aiDraft` が渡されていればそれを差し込み (保存時)、
 * `undefined` なら Claude に書かせる (プレビュー時)、`null` なら骨組みだけにする。
 * AI が失敗したら**止めずに骨組みに落とす** (`ai.status = "unavailable"`)。Vercel Preview には
 * キーが無く、人が本文を書く道も残しておきたいため
 */
export async function buildDossierArticle(
  user: ActingUser,
  dossier: { id: string; title: string; classification: string },
  template: ArticleTemplateDef,
  options: { today?: string; aiDraft?: AiDraft | null; placeCards?: PlaceCardChoice } = {}
): Promise<BuiltDossierArticle> {
  if (!template.render) throw new TemplateInputError(`テンプレート ${template.key} は器が要ります`);
  // 生成するときだけ本文全文を読む。画像しか無いブログの本文アセットは出典の宛先になるので、
  // 保存時 (下書きを持っている) も同じに読んで、プレビューと出典がずれないようにする
  const generating = template.needsAi && options.aiDraft === undefined;
  const { input, droppedByClearance } = await loadRenderInput(user, dossier, template, {
    withTexts: generating,
    today: options.today,
  });

  if (!template.needsAi) {
    return { ...template.render(input), droppedByClearance, ai: null, aiDraft: undefined };
  }

  const { draft, ai } = await draftForTemplate(user, template, input, options.aiDraft);
  return {
    ...template.render({ ...input, placeCards: options.placeCards }, draft),
    droppedByClearance,
    ai,
    aiDraft: draft,
  };
}

/**
 * 題の無い購入リンクに、リンク先のページのタイトルをキャプションとして書く。
 *
 * **組み立ての中で取らない。** 取るたびに結果が変わると、プレビューと保存の本文が食い違って保存が止まる。
 * DB に書いておけば保存は同じ題を読み、人が企画でキャプションを直すこともできる。
 * 店の名前だけのキャプション (「アマゾン」など) も空と同じに扱う。
 * 1 アイテムに複数の URL があるものは題を 1 つに決められないので触らない。取れなければ空のまま (物の名前になる)
 */
export async function fillDossierLinkTitles(
  user: ActingUser,
  dossier: { id: string; classification: string }
): Promise<void> {
  // 記事にできない企画の URL は外に問い合わせない
  if (!PUBLISHABLE.has(dossier.classification)) return;
  // 題は補助の情報なので、失敗で組み立てを止めない (空なら物の名前になる)
  try {
    await writeLinkTitles(user, dossier.id);
  } catch (e) {
    console.error("購入リンクの題を埋められませんでした", e);
  }
}

async function writeLinkTitles(user: ActingUser, dossierId: string): Promise<void> {
  const items = await withSession(user, (tx) =>
    tx.dossierItem.findMany({
      where: { dossierId, kind: "external_link" },
      select: { id: true, externalUrl: true, caption: true },
    })
  );
  const targets = items.flatMap((item) => {
    const caption = item.caption.trim();
    if (caption && !isStoreOnlyCaption(caption)) return [];
    const lines = (item.externalUrl ?? "").split("\n").filter((l) => l.trim());
    const url = lines.length === 1 && !lines[0].includes("tiktok.com") ? linkUrl(lines[0].trim()) : null;
    return url ? [{ id: item.id, caption: item.caption, url }] : [];
  });
  if (targets.length === 0) return;
  const titled = await Promise.all(targets.map(async (t) => ({ ...t, title: await fetchPageTitle(t.url) })));
  // ロボットチェックのページは題が「Amazon.co.jp」だけになる。店の名前だけの題は書かない (毎回取り直しになる)
  const updates = titled.filter((t): t is typeof t & { title: string } => !!t.title && !isStoreOnlyCaption(t.title));
  if (updates.length === 0) return;
  // 取っている間に人がキャプションを書き換えたら、そちらを残す (読んだときのキャプションのままの行だけ書く)
  await withSession(user, async (tx) => {
    for (const { id, caption, title } of updates) {
      await tx.dossierItem.updateMany({ where: { id, caption }, data: { caption: title } });
    }
  });
}

/**
 * 組み立ての入力を読む (機密の入口の検査込み)。`withTexts` は本文全文 (AI に渡す) を読むか。
 * 既存の記事に AI で組み込む (#275) ときも同じ入力を使う
 */
export async function loadRenderInput(
  user: ActingUser,
  dossier: { id: string; title: string; classification: string },
  template: ArticleTemplateDef,
  options: { withTexts: boolean; today?: string }
): Promise<{ input: DossierRenderInput; droppedByClearance: number }> {
  // **記事の本文は公開リポジトリに載る。** アセット単位の絞り込み (PUBLISHABLE) だけでは
  // ドシエのサムネ・外部リンクが素通りするので、ドシエの機密も入口で見る
  if (!PUBLISHABLE.has(dossier.classification)) {
    throw new TemplateInputError(
      `企画が ${dossier.classification} なので記事にできません (公開リポジトリに載るため ${MAX_ARTICLE_CLEARANCE} 以下のみ)`
    );
  }
  // 本文を AI が書くテンプレートは、ドシエの中身 (タイトル・抜粋・キャプション) を外部に出す
  if (template.needsAi && !EXTERNAL_AI_OK.has(dossier.classification)) {
    throw new TemplateInputError(
      `企画が ${dossier.classification} なので AI に渡せません (${MAX_EXTERNAL_AI_CLEARANCE} 以下のみ)`
    );
  }

  const loaded = await withSession(user, (tx) =>
    loadDossierForArticle(tx, dossier.id, { withTexts: options.withTexts, withExtraBlogTexts: template.needsAi })
  );
  if (!loaded) throw new TemplateInputError("企画が見つかりません (権限がないか削除されています)");
  // 上の判定は呼び出し側のスナップショット。読み直した行でもう一度見る (機密を上げられた直後)
  if (!PUBLISHABLE.has(loaded.classification)) {
    throw new TemplateInputError(`企画が ${loaded.classification} なので記事にできません`);
  }

  const materials = shapeDossierMaterials(loaded);
  const tiktoks = await resolveTiktoks(materials.tiktoks);
  const input: DossierRenderInput = {
    dossier: {
      id: loaded.id,
      title: loaded.title,
      updatedAt: loaded.updatedAt.toISOString(),
      itemCount: loaded.itemCount,
    },
    assets: materials.assets,
    reports: materials.reports,
    tiktoks,
    links: materials.links,
    thumbnailUrl: materials.dossierThumb ?? materials.firstImage,
    places: materials.places,
    linkedPlaceIds: materials.linkedPlaceIds,
    // 候補の確度・理由を訪問に引き継ぐ (#333)
    placeCertainties: materials.placeCertainties,
    today: options.today ?? todayJst(),
  };
  return { input, droppedByClearance: materials.droppedByClearance };
}

/** `ArticleAiStatus` を組む (null の項目を毎回書かない) */
function aiStatus(
  status: ArticleAiStatus["status"],
  over: Partial<ArticleAiStatus> & { included: number; truncated: number }
): ArticleAiStatus {
  return { status, model: null, reason: null, usage: null, costUsd: null, talkBlocked: null, ...over };
}

/** 下書きを用意する: 渡されたものを使う / Claude に書かせる / 使えなければ null */
async function draftForTemplate(
  user: ActingUser,
  template: ArticleTemplateDef & { needsAi: true },
  input: DossierRenderInput,
  given: AiDraft | null | undefined
): Promise<{ draft: AiDraft | null; ai: ArticleAiStatus }> {
  // 渡された下書き (保存時) は素材を読み直していないので件数は分からない
  if (given !== undefined) {
    const counts = { included: 0, truncated: 0 };
    return {
      draft: given,
      ai: given
        ? aiStatus("given", counts)
        : aiStatus("unavailable", { ...counts, reason: "AI を使わずに骨組みだけで保存します" }),
    };
  }

  // 語彙は記事 (非保護テーブル) から。wikilink は公開済みの記事にだけ張らせる (下書きへの
  // リンクは公開サイトで宛先が無い)
  const [titles, tags, rules] = await Promise.all([
    listPublishedTitles(),
    listArticleTags(),
    getArticlePromptRules(template.key),
  ]);
  // ルール文は画面 (`/admin/article-prompts`) で直したものがあればそれを使う
  const prompt = template.prompt(input, { existingTitles: titles, tagVocabulary: tags, rules });
  const counts = { included: prompt.included, truncated: prompt.truncated };

  if (!isArticleAiConfigured()) {
    return { draft: null, ai: aiStatus("unavailable", { ...counts, reason: "ANTHROPIC_API_KEY が未設定です" }) };
  }
  if (prompt.included === 0) {
    return {
      draft: null,
      ai: aiStatus("unavailable", { ...counts, reason: "本文のある素材 (ブログ / トーク) が企画にありません" }),
    };
  }

  let generated;
  try {
    generated = await generateWithoutTalkCopies(prompt, undefined, (draft) =>
      findTalkCopies(user, draft.title ? `${draft.title}\n${draft.body}` : draft.body, {
        assetIds: input.assets.map((a) => a.id),
        talks: talkTextsOf(input.assets),
        // 企画の題は人が付けたもの。AI がそのまま題に使っても写しにしない
        baseline: input.dossier.title,
      })
    );
  } catch (e) {
    if (e instanceof ArticleAiError) {
      return { draft: null, ai: aiStatus("unavailable", { ...counts, reason: e.message }) };
    }
    throw e;
  }

  // **費用と監査は落ちても生成結果を返す** (払ったぶんを捨ててもう 1 回払わせない)。
  // プロバイダの内訳はキー単位なので、機能名を付けるにはこちらで積む
  let costUsd: number | null = null;
  try {
    const recorded = await recordUsage({
      provider: "anthropic",
      model: generated.model,
      feature: ARTICLE_AI_FEATURE,
      inputTokens: generated.usage.inputTokens,
      cachedInputTokens: generated.usage.cachedInputTokens,
      outputTokens: generated.usage.outputTokens,
      requests: generated.requests,
    });
    costUsd = recorded.costUsd;
  } catch (e) {
    console.error("[dossier-article] recordUsage failed", e);
  }
  try {
    await logAudit({
      actorId: user.id,
      action: "dossier.article.ai",
      targetType: "Dossier",
      targetId: input.dossier.id,
      metadata: { template: template.key, model: generated.model, ...generated.usage, costUsd, ...counts, requests: generated.requests, talkCopies: generated.copies?.length ?? null },
    });
  } catch (e) {
    console.error("[dossier-article] logAudit failed", e);
  }
  // トークの文の写しが残った案は使わせない。下書きを返さないので、保存しても骨組みにしかならない (REST も同じ)
  if (!generated.copies || generated.copies.length > 0) {
    return {
      draft: null,
      ai: aiStatus("unavailable", {
        ...counts,
        model: generated.model,
        usage: generated.usage,
        costUsd,
        reason: generated.copies
          ? `言い直させても${TALK_COPY_MESSAGE.replace("です", "")}所が ${generated.copies.length} か所残りました`
          : "トークの文の写しが無いかを確かめられませんでした",
        talkBlocked: generated.copies
          ? {
              body: generated.draft.title ? `${generated.draft.title}\n${generated.draft.body}` : generated.draft.body,
              copies: generated.copies,
            }
          : null,
      }),
    };
  }
  return {
    draft: generated.draft,
    ai: aiStatus("generated", { ...counts, model: generated.model, usage: generated.usage, costUsd }),
  };
}

/**
 * 既存の記事に AI で組み込む (#275) ときのシステムプロンプト。テンプレートの形・鉄則・見本・語彙を
 * 新規作成と同じに使う (キャッシュも共有される)。作業の指示はユーザーメッセージ側 (`mergePrompt`) で差し替える
 */
export async function mergeSystemPrompt(
  template: ArticleTemplateDef & { needsAi: true },
  input: DossierRenderInput
): Promise<string[]> {
  const [titles, tags, rules] = await Promise.all([
    listPublishedTitles(),
    listArticleTags(),
    getArticlePromptRules(template.key),
  ]);
  return template.prompt(input, { existingTitles: titles, tagVocabulary: tags, rules }).system;
}

/**
 * 組み込みの案を Claude に書かせる (#275)。費用は `/costs` に、呼んだことは監査ログに残す
 * (落ちても結果は返す。払ったぶんを捨てない)。失敗は `ArticleAiError` (文言は画面に出してよい)
 */
export async function generateMergeDraft(
  user: ActingUser,
  dossierId: string,
  template: ArticleTemplateDef,
  prompt: AiPrompt,
  /** 写しを探す相手 (企画の素材) と、足す前の本文 */
  talk: TalkCopyScope
): Promise<{ body: string; ai: ArticleAiStatus; talkCopies: TalkCopy[] }> {
  const counts = { included: prompt.included, truncated: prompt.truncated };
  if (!isArticleAiConfigured()) throw new ArticleAiError("ANTHROPIC_API_KEY が未設定です");
  const generated = await generateWithoutTalkCopies(prompt, ARTICLE_MERGE_AI_MODEL, (draft) =>
    findTalkCopies(user, draft.body, talk)
  );
  let costUsd: number | null = null;
  try {
    const recorded = await recordUsage({
      provider: "anthropic",
      model: generated.model,
      feature: ARTICLE_AI_FEATURE,
      inputTokens: generated.usage.inputTokens,
      cachedInputTokens: generated.usage.cachedInputTokens,
      outputTokens: generated.usage.outputTokens,
      requests: generated.requests,
    });
    costUsd = recorded.costUsd;
  } catch (e) {
    console.error("[dossier-article] recordUsage failed", e);
  }
  try {
    await logAudit({
      actorId: user.id,
      action: "dossier.article.ai_merge",
      targetType: "Dossier",
      targetId: dossierId,
      metadata: { template: template.key, model: generated.model, ...generated.usage, costUsd, ...counts, requests: generated.requests, talkCopies: generated.copies?.length ?? null },
    });
  } catch (e) {
    console.error("[dossier-article] logAudit failed", e);
  }
  if (!generated.copies) throw new ArticleAiError("トークの文の写しが無いかを確かめられませんでした。もう一度試してください");
  return {
    talkCopies: generated.copies,
    body: generated.draft.body,
    ai: aiStatus("generated", { ...counts, model: generated.model, usage: generated.usage, costUsd }),
  };
}

/** 公開済み記事のタイトル (wikilink の宛先候補)。Article は非保護なので素の prisma */
async function listPublishedTitles(): Promise<string[]> {
  const rows = await prisma.article.findMany({
    where: { draft: false },
    select: { title: true },
    orderBy: { shortId: "asc" },
  });
  return [...new Set(rows.map((r) => r.title).filter((t) => t.length > 0))];
}
