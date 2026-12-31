"use server";

import { revalidatePath } from "next/cache";
import { redirect, RedirectType } from "next/navigation";
import { requireRole } from "@/lib/auth/require-role";
import {
  addAssetToArticle,
  addWebSourceToArticle,
  applyArticleSource,
  ArticleDossierError,
  ensureArticleDossier,
  removeArticleSource,
  removeUnreferencedArticleSources,
} from "@/lib/domain/articles";
import { runSiteVisibility } from "@/lib/domain/article-push-run";
import { parseTalkAllowed, type TalkAllowed, type TalkStop } from "@/lib/domain/article-talk-stop";
import { parseImageAnswers, reviewImages, type CheckedImage, type ImageAnswers, type ImageStop } from "@/lib/domain/article-image-stop";
import { invalidateDossiers } from "@/lib/cache";
import { prisma } from "@/lib/db";
import { toTextType } from "@/lib/utils";

/**
 * 出典 (ArticleSource) の紐づけ・解除・反映。記事本文の編集は `[shortId]/edit/actions.ts`。
 */

/**
 * アセット (と抜粋) を記事に紐づける。status は pending 固定。
 * 記事本文への反映は別工程 (AI / 人) が行い、そこで applied に遷移させる。
 */
export async function addAssetToArticleAction(
  articleId: string,
  assetId: string,
  options?: {
    label?: string;
    excerpt?: string;
    /** クライアント由来なので信用せず、ここで enum に絞り込む */
    excerptType?: string;
    excerptStart?: number;
    excerptEnd?: number;
    /** 出典の URL (動画の時刻付き)。サーバーで http(s) か確かめる */
    url?: string;
  },
) {
  const user = await requireRole(["admin", "member"]);
  const created = await addAssetToArticle(
    {
      articleId,
      assetId,
      label: options?.label,
      excerpt: options?.excerpt,
      excerptType: toTextType(options?.excerptType),
      excerptStart: options?.excerptStart,
      excerptEnd: options?.excerptEnd,
      url: typeof options?.url === "string" ? options.url : undefined,
      actor: { id: user.id },
    },
    user.clearance,
  );
  revalidatePath("/articles");
  // 作業台の素材から「出典にして挿入」したとき、出典の一覧を描き直す
  revalidatePath("/studio", "layout");
  return { id: created.id, articleId: created.articleId };
}

/**
 * ネットのページを URL だけの出典として紐づける (ふぃたんの案の「本文に入れる」)。status は pending 固定。
 * URL は画面から来るので、サーバーで http(s) か確かめる
 */
export async function addWebSourceToArticleAction(articleId: string, page: { url: string; label: string }) {
  const user = await requireRole(["admin", "member"]);
  if (typeof articleId !== "string" || typeof page?.url !== "string" || typeof page?.label !== "string") throw new Error("入力が正しくありません");
  const created = await addWebSourceToArticle({ articleId, url: page.url, label: page.label, actor: { id: user.id } }, user.clearance);
  revalidatePath("/articles");
  revalidatePath("/studio", "layout");
  return { id: created.id };
}

export async function removeArticleSourceAction(id: string, shortId: string) {
  const user = await requireRole(["admin", "member"]);
  await removeArticleSource(id, user.clearance);
  revalidatePath("/articles");
  revalidatePath(`/articles/${shortId}`);
}

export type RemoveUnreferencedSourcesState = { error: string } | null;

/**
 * 本文で使われていない出典 (反映済み・未解決) を記事から外す。1 件でもまとめてでも同じ口。
 * 参照されているかはサーバーが保存済みの本文で判定し直す (`removeUnreferencedArticleSources`)。
 * 失敗は state で返す (本番の Server Action は throw した文言を伏せるため)
 */
export async function removeUnreferencedSourcesAction(
  shortId: string,
  ids: string[],
  updatedAt: string,
): Promise<RemoveUnreferencedSourcesState> {
  const user = await requireRole(["admin", "member"]);
  const expected = new Date(updatedAt);
  if (Number.isNaN(expected.getTime()) || !Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
    return { error: "ページが古いか壊れています。再読み込みしてください" };
  }
  const result = await removeUnreferencedArticleSources(
    { shortId, ids, expectedUpdatedAt: expected, actor: { id: user.id } },
    user.clearance,
  );
  if (!result.ok) {
    const messages: Record<typeof result.reason, string> = {
      not_found: "出典が見つかりません (削除されたか、クリアランスが足りません)。再読み込みしてください",
      conflict: "別の保存か取り込みが先に入りました。再読み込みしてください",
      referenced: "本文で使われている出典が含まれています。再読み込みしてください",
    };
    return { error: messages[result.reason] };
  }
  // 一覧・詳細・push 画面の「未 push」表示をまとめて更新する。企画の写しも片付くので企画も
  revalidatePath("/articles", "layout");
  invalidateDossiers();
  return null;
}

export type ApplyArticleSourceState = { error: string };

/**
 * 紐づけ (pending) を「本文に反映済み」にする。**公開を決める操作** (詳細は `applyArticleSource`)。
 *
 * 画面は人間が押すので classification の上限は掛けない (confidential 以上も可。API キー経路は
 * internal 以下のみ)。楽観ロックの `updatedAt` はページ描画時の値をそのまま渡す。
 * 失敗は throw せず state で返す (衝突は「再読み込み」を促す文言にする)。成功したら
 * `?applied=<sourceNo>` を付けて詳細へ redirect し、ページ側が「本文に ^[n] を書く」バナーを出す
 * (revalidate で行が applied に描き直されるとボタン側の表示は消えるため、URL で運ぶ)。
 */
export async function applyArticleSourceAction(
  sourceId: string,
  shortId: string,
  updatedAt: string,
): Promise<ApplyArticleSourceState> {
  const user = await requireRole(["admin", "member"]);
  const expected = new Date(updatedAt);
  if (Number.isNaN(expected.getTime())) return { error: "ページが古いか壊れています。再読み込みしてください" };

  const result = await applyArticleSource(
    { shortId, sourceId, expectedUpdatedAt: expected, actor: { id: user.id } },
    user.clearance,
  );
  if (!result.ok) {
    const messages: Record<typeof result.reason, string> = {
      not_found: "紐づけが見つかりません (削除されたか、クリアランスが足りません)",
      not_pending: "この紐づけは既に反映済みです",
      asset_missing: "元のアセットが削除されているため反映できません",
      number_taken: "脚注番号が別の出典と重なりました。再読み込みしてください",
      above_limit: "この経路では反映できません",
      conflict: "別の保存か取り込みが先に入りました。再読み込みしてください",
    };
    return { error: messages[result.reason] };
  }

  // 一覧・詳細・push 画面の「未 push」表示をまとめて更新する (監査ログは domain が書く)
  revalidatePath("/articles", "layout");
  redirect(`/articles/${shortId}?applied=${result.sourceNo}`, RedirectType.replace);
}

export type EnsureArticleDossierResult =
  | { ok: true; dossierId: string; created: boolean }
  | { ok: false; error: string };

/**
 * 記事の素材ドシエを作ってリンクする (#41)。既にあればそれを返す。
 * クリップを「この記事に足す」ときの移動先になる。
 *
 * 入力起因の失敗は state で返す (本番の Server Action は throw した文言を伏せるので、
 * 画面に出したい文言は返り値で運ぶ)。
 */
export async function ensureArticleDossierAction(
  articleId: string,
  shortId: string
): Promise<EnsureArticleDossierResult> {
  const user = await requireRole(["admin", "member"]);
  try {
    const result = await ensureArticleDossier(user, articleId);
    if (result.created) {
      invalidateDossiers();
      revalidatePath("/studio");
      revalidatePath(`/articles/${shortId}`);
    }
    return { ok: true, ...result };
  } catch (e) {
    if (e instanceof ArticleDossierError) return { ok: false, error: e.message };
    throw e;
  }
}

export type SiteVisibilityState = { ok: true; message: string } | { ok: false; error: string; stops?: TalkStop[]; imageStops?: ImageStop[] } | null;

/**
 * 記事をサイトから隠す / サイトに公開する (#327)。その 1 本だけをすぐ push する。
 * **admin のみ** (push と同じ。公開リポジトリへの書き込み)。
 * トークと同じ文があれば何もせずに `stops` を返す。`talkAllowed` は「それでも出す」を選んだ印。
 * 確かめていない画像があれば何もせずに `imageStops` を返す。`images` は画面で選んだもの。
 * `updateOnly` は「サイトに出す」(公開中の記事の直し)。今サイトに出ていない記事なら何もしない
 */
export async function setSiteVisibilityAction(shortId: string, hidden: boolean, talkAllowed: TalkAllowed = {}, images: ImageAnswers = {}, updateOnly = false): Promise<SiteVisibilityState> {
  const user = await requireRole(["admin"]);
  const r = await runSiteVisibility({ id: user.id }, shortId, hidden, undefined, parseTalkAllowed(talkAllowed), parseImageAnswers(images), updateOnly === true);
  if (!r.ok && (r.stops || r.imageStops)) return r;
  revalidatePath("/articles", "layout");
  revalidatePath("/studio", "layout");
  revalidatePath("/quotes", "layout");
  if (!r.ok) return r;
  return { ok: true, message: hidden ? "サイトから隠しました（数分でサイトに反映されます）" : "サイトに公開しました（数分でサイトに反映されます）" };
}

/** 「公開する」を押したときに、本文の画像を 1 枚ずつ見せる。送る直前にもう一度確かめる */
export async function reviewArticleImagesAction(shortId: string): Promise<CheckedImage[]> {
  await requireRole(["admin"]);
  const article = await prisma.article.findUnique({ where: { shortId }, select: { shortId: true, title: true, body: true, githubSha: true, path: true } });
  return article ? reviewImages(article) : [];
}
