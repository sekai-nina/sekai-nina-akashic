"use server";

import { revalidatePath } from "next/cache";
import { redirect, RedirectType } from "next/navigation";
import { requireRole } from "@/lib/auth/require-role";
import { withClearance } from "@/lib/db";
import {
  applyNumberedSources,
  checkNumberedSources,
  checkReservedArticleSources,
  markArticleReviewed,
  getArticleByShortId,
  getArticleTitleIndex,
  saveArticleAuthor,
  saveArticleRelated,
  saveArticleSourceArticles,
  updateArticle,
} from "@/lib/domain/articles";
import { parseReservedArticleSources } from "@/lib/articles/source-article";
import { parseNumberedSources } from "@/lib/articles/source-numbering";
import { listArticlePlaces, saveArticlePlaces, toRenderLocations } from "@/lib/domain/article-places";
import type { ArticleType } from "@prisma/client";
import {
  BODY_MAX_LENGTH,
  normalizeBody,
  parseArticleEditForm,
  toDateInputValue,
  type ArticleEditField,
} from "@/lib/articles/edit";
import { auditFootnotes, type FootnoteAudit } from "@/lib/articles/footnotes";
import { renderArticleBody } from "@/lib/articles/render";
import { authorError, cleanAuthor, hasAuthorField } from "@/lib/articles/author";
import { cleanHitokoto, hitokotoError } from "@/lib/articles/hitokoto";
import { saveHitokoto } from "@/lib/domain/article-hitokoto";
import { suggestHitokoto, type HitokotoTarget, type SuggestHitokotoResult } from "@/lib/domain/article-hitokoto-ai";
import { getArticleSourceContent, type ArticleSourceContent } from "@/lib/domain/article-source-content";

/**
 * 記事編集 (`/articles/[shortId]/edit`) の Server Action。出典の操作は `../../actions.ts`。
 */

export type UpdateArticleState =
  | {
      error: string;
      fieldErrors?: Partial<Record<ArticleEditField, string>>;
      saved?: undefined;
      /** 途中まで保存できたときの版。もう一度の保存が、自分の保存とぶつからないように返す */
      updatedAt?: string;
      /** そのうち、もう入った出典の番号。画面の予約から外す (残すと「番号が重なった」と断られ続ける) */
      savedSourceNos?: number[];
    }
  /** 作業台 (`/studio`) から保存したとき。redirect せずに返す */
  | { error?: undefined; fieldErrors?: undefined; saved: true; renamedFrom: string | null }
  | null;

/**
 * 記事の編集を保存する。admin / member のみ。
 *
 * 成功したら詳細へ redirect する (ここでは何も返さない)。作業台 (`stay=1`) からの保存は redirect せず
 * `saved` を返し、作業台を描き直す (保存しても作業台に残る)。失敗は throw せず state で返す
 * (楽観ロックの衝突で入力を消したくない)。タイトルを変えたときは `?renamedFrom=` を付けて
 * 飛び、詳細側で `[[旧タイトル]]` の参照元を数えて警告する (ブロックはしない)。
 *
 * 関連記事 (`related`)・コラムの著者・記事出典 (`articleSources`、#320)・ひとこと・「確認済みにする」・聖地 (`placeIds`) は本文・frontmatter の保存の後に、
 * 返ってきた `updatedAt` でこの順に続けて保存する (同じ楽観ロックに乗せる)。後段だけ失敗したら、前段は保存済みであることを添えて返す。
 */
export async function updateArticleAction(
  shortId: string,
  _prev: UpdateArticleState,
  formData: FormData,
): Promise<UpdateArticleState> {
  const user = await requireRole(["admin", "member"]);

  const text = (name: string) => {
    const v = formData.get(name);
    return typeof v === "string" ? v : null;
  };
  // 記事パネルで予約した記事出典 (#320)。形が壊れていたら何も書く前に断る
  const reservedSources = parseReservedArticleSources(text("articleSources"));
  if (!reservedSources) return { error: "フォームが古いか壊れています。再読み込みしてください" };
  // 未反映の出典に付けた番号。保存で反映済みにする
  const numberedSources = parseNumberedSources(text("numberedSources"));
  if (!numberedSources) return { error: "フォームが古いか壊れています。再読み込みしてください" };

  const parsed = parseArticleEditForm({
    title: text("title"),
    type: text("type"),
    tags: formData.getAll("tags").filter((t): t is string => typeof t === "string"),
    body: text("body"),
    date: text("date"),
    dateDisplay: text("dateDisplay"),
    dateMode: text("dateMode"),
    publishedAt: text("publishedAt"),
    articleUpdatedAt: text("articleUpdatedAt"),
    draft: formData.get("draft") === "on",
    unlisted: formData.get("unlisted") === "on",
    ongoing: formData.get("ongoing") === "on",
  });
  if (!parsed.ok) return { error: "入力に誤りがあります", fieldErrors: parsed.errors };

  // スナップのひとこと。`hitokoto` が無いのは「まだ書いていない」。使えない形なら何も書く前に断る
  const hitokoto = formData.get("hitokotoField") === "1" ? { value: text("hitokoto") } : null;
  const hitokotoProblem = hitokoto?.value ? hitokotoError(cleanHitokoto(hitokoto.value)) : null;
  if (hitokotoProblem) return { error: hitokotoProblem };

  // コラムの著者。欄を直したときだけ来る。コラムでない記事では触らない
  const author = hasAuthorField(parsed.values.type) ? text("author") : null;
  const authorProblem = author === null ? null : authorError(cleanAuthor(author));
  if (authorProblem) return { error: authorProblem };

  // 楽観ロック用。フォームが読み込んだ時点の updatedAt (ISO)
  const expected = new Date(text("updatedAt") ?? "");
  if (Number.isNaN(expected.getTime())) return { error: "フォームが古いか壊れています。再読み込みしてください" };

  // 記事出典の予約は本文を保存する前に確かめる (後で断ると ^[n] だけが宛先なしで残る)
  const reservedProblem = await checkReservedArticleSources(shortId, reservedSources, user.clearance);
  if (reservedProblem) {
    return {
      error:
        reservedProblem === "number_taken"
          ? "出典の番号が別の出典と重なりました。予約を取り消して、出典に追加し直してください"
          : "出典にできない記事が含まれています (削除された記事か、この記事自身)",
    };
  }

  const numberedProblem = await checkNumberedSources(
    shortId,
    numberedSources,
    reservedSources.map((r) => r.sourceNo),
    user.clearance,
  );
  if (numberedProblem) {
    return {
      error:
        numberedProblem === "number_taken"
          ? "付けた番号が別の出典と重なりました。番号を取り消して、付け直してください"
          : "番号を付けた出典が見つからないか、もう反映済みです。再読み込みしてください",
    };
  }

  const result = await updateArticle(shortId, expected, parsed.values, { id: user.id });
  if (!result.ok) {
    return {
      error:
        result.reason === "conflict"
          ? "別の保存か取り込みが先に入りました。内容を控えて再読み込みしてください"
          : "記事が見つかりません",
    };
  }

  // 関連記事 (#319)。本文などの保存で進んだ updatedAt で続けて保存する
  let updatedAt = result.updatedAt;
  let extraChanged = false;
  if (formData.get("relatedField") === "1") {
    const related = formData.getAll("related").filter((v): v is string => typeof v === "string");
    const saved = await saveArticleRelated(shortId, updatedAt, related, { id: user.id });
    if (!saved.ok) {
      if (result.changed.length) revalidatePath("/articles", "layout");
      const why = saved.reason === "conflict" ? "別の保存か取り込みが先に入りました" : "記事が見つかりません";
      return {
        error: `関連記事を保存できませんでした (${why})。${result.changed.length ? "本文などは保存済みです。" : ""}再読み込みしてください`,
        updatedAt: updatedAt.toISOString(),
      };
    }
    updatedAt = saved.updatedAt;
    extraChanged = saved.changed;
  }

  // コラムの著者 (frontmatterExtra の author / author_icon だけ)
  if (author !== null) {
    const saved = await saveArticleAuthor(shortId, updatedAt, author, { id: user.id });
    if (!saved.ok) {
      if (result.changed.length || extraChanged) revalidatePath("/articles", "layout");
      const why = saved.reason === "conflict" ? "別の保存か取り込みが先に入りました" : "記事が見つかりません";
      return {
        error: `著者を保存できませんでした (${why})。${result.changed.length || extraChanged ? "本文などは保存済みです。" : ""}再読み込みしてください`,
        updatedAt: updatedAt.toISOString(),
      };
    }
    updatedAt = saved.updatedAt;
    extraChanged ||= saved.changed;
  }

  // 記事出典 (#320)。本文 (^[n] 入り) の保存の後に確定する
  let sourcesChanged = false;
  const savedSourceNos: number[] = [];
  if (reservedSources.length) {
    const saved = await saveArticleSourceArticles(shortId, updatedAt, reservedSources, { id: user.id }, user.clearance);
    if (!saved.ok) {
      if (result.changed.length || extraChanged) revalidatePath("/articles", "layout");
      const why =
        saved.reason === "conflict"
          ? "別の保存か取り込みが先に入りました"
          : saved.reason === "number_taken"
            ? "出典の番号が別の出典と重なりました"
            : saved.reason === "invalid_article"
              ? "出典にできない記事が含まれています"
              : "記事が見つかりません";
      return {
        error: `出典を保存できませんでした (${why})。${result.changed.length || extraChanged ? "本文などは保存済みです。" : ""}再読み込みしてください`,
        updatedAt: updatedAt.toISOString(),
      };
    }
    updatedAt = saved.updatedAt;
    sourcesChanged = saved.changed;
    savedSourceNos.push(...reservedSources.map((r) => r.sourceNo));
  }

  // 番号を付けた未反映の出典 (本文の ^[n] を保存した後に反映済みにする)
  let numberedChanged = false;
  if (numberedSources.length) {
    const saved = await applyNumberedSources(shortId, updatedAt, numberedSources, { id: user.id }, user.clearance);
    if (saved.applied > 0) numberedChanged = true;
    updatedAt = saved.updatedAt;
    savedSourceNos.push(...numberedSources.slice(0, saved.applied).map((n) => n.sourceNo));
    if (!saved.ok) {
      revalidatePath("/articles", "layout");
      const why =
        saved.reason === "conflict"
          ? "別の保存か取り込みが先に入りました"
          : saved.reason === "number_taken"
            ? "番号が別の出典と重なりました"
            : saved.reason === "above_limit"
              ? "この経路では反映できません"
              : saved.reason === "asset_missing"
                ? "元のアセットが削除されています"
                : "出典が見つからないか、もう反映済みです";
      return { error: `出典に番号を付けられませんでした (${why})。本文などは保存済みです。再読み込みしてください`, updatedAt: updatedAt.toISOString(), savedSourceNos };
    }
  }

  // ひとことと「確認済みにする」(#327)。題と本文の指紋で確かめるので、本文の保存のあと。
  // 聖地の保存は記事をもう一度書くことがある (公開リポジトリから抜く) ので、その前
  let reviewedChanged = false;
  const failReview = (what: string, reason: string) => {
    revalidatePath("/articles", "layout");
    const why = reason === "conflict" ? "別の保存か取り込みが先に入りました" : reason === "not_found" ? "記事が見つかりません" : "スナップではありません";
    return { error: `${what} (${why})。本文などは保存済みです。再読み込みしてください`, updatedAt: updatedAt.toISOString(), savedSourceNos };
  };
  if (hitokoto) {
    // 手で書いた言葉は、書いた人が確かめたもの。AI の案のままなら「確認済みにする」を待つ
    const saved = await saveHitokoto(shortId, updatedAt, { value: hitokoto.value, confirmed: formData.get("hitokotoByHand") === "1" }, { id: user.id });
    if (!saved.ok) return failReview("ひとことを保存できませんでした", saved.reason);
    updatedAt = saved.updatedAt;
    reviewedChanged = saved.changed;
  }
  if (formData.get("reviewed") === "1") {
    const saved = await markArticleReviewed(shortId, { id: user.id }, updatedAt);
    if (!saved.ok) return failReview("確認済みにできませんでした", saved.reason);
    updatedAt = saved.updatedAt;
    reviewedChanged ||= saved.changed;
  }

  let placesChanged = false;
  if (formData.get("placesField") === "1") {
    // placeIds / placeCertainty / placeCertaintyNote は同じ並び (place-picker.tsx が 1 訪問ぶんずつ出す)
    const ids = formData.getAll("placeIds");
    const certainties = formData.getAll("placeCertainty");
    const notes = formData.getAll("placeCertaintyNote");
    const visits = ids.flatMap((id, i) =>
      typeof id === "string" && id !== ""
        ? [{
            placeId: id,
            certainty: certainties[i] === "likely" ? ("likely" as const) : ("confirmed" as const),
            certaintyNote: typeof notes[i] === "string" ? (notes[i] as string) : "",
          }]
        : [],
    );
    const saved = await saveArticlePlaces(shortId, updatedAt, visits, { id: user.id }, user.clearance);
    if (!saved.ok) {
      if (result.changed.length || extraChanged || sourcesChanged || numberedChanged || reviewedChanged) revalidatePath("/articles", "layout");
      const why =
        saved.reason === "conflict"
          ? "別の保存か取り込みが先に入りました"
          : saved.reason === "invalid_place"
            ? "選べない聖地が含まれています"
            : "記事が見つかりません";
      return {
        error: `聖地を保存できませんでした (${why})。${result.changed.length || extraChanged || sourcesChanged || numberedChanged || reviewedChanged ? "本文などは保存済みです。" : ""}再読み込みしてください`,
        updatedAt: updatedAt.toISOString(),
        savedSourceNos,
      };
    }
    placesChanged = saved.changed;
  }

  // 監査ログ (article.update) は domain が書く。一覧・詳細・push 画面の「未 push」表示を
  // まとめて更新する (配下を丸ごと)
  if (result.changed.length || extraChanged || sourcesChanged || numberedChanged || placesChanged || reviewedChanged) {
    revalidatePath("/articles", "layout");
  }
  if (placesChanged) revalidatePath("/places", "layout");

  if (formData.get("stay") === "1") {
    // 何も変わっていなくても描き直す (楽観ロックの updatedAt を作業台に渡し直すため)
    revalidatePath("/studio", "layout");
    return { saved: true, renamedFrom: result.changed.includes("title") ? result.previousTitle : null };
  }
  const renamed = result.changed.includes("title") ? `?renamedFrom=${encodeURIComponent(result.previousTitle)}` : "";
  redirect(`/articles/${shortId}${renamed}`, RedirectType.replace);
}

export interface ArticlePreview {
  html: string;
  audit: FootnoteAudit;
}

/**
 * 編集中の本文をプレビューする (保存しない)。詳細ページと同じパイプライン
 * (`renderArticleBody` + `auditFootnotes`) なので、保存後の見た目と警告がそのまま出る。
 * 出典の番号は RLS 下で引く (見えない出典は詳細でも出ないので、警告も同じ基準になる)。
 *
 * 読むだけだが、編集ページ専用なので役割も保存と同じに絞る (remark + KaTeX は CPU を食うので、
 * 誰でも任意の Markdown を投げられる経路にしない)。長さの上限も保存と同じ。
 */
/**
 * `reservedSourceNos` は記事パネルで予約した記事出典の番号 (#320)。まだ DB に無いが、
 * 本文の `^[n]` を「宛先なし」と警告しないよう数に入れる
 */
export async function previewArticleAction(
  shortId: string,
  body: string,
  reservedSourceNos: number[] = [],
  /** 編集中 (未保存) の聖地の訪問。カードのほぼ確定の印に使う (#333) */
  places: { placeId: string; certainty: "confirmed" | "likely"; certaintyNote: string }[] = [],
): Promise<ArticlePreview> {
  const user = await requireRole(["admin", "member"]);
  const normalized = normalizeBody(body);
  if (normalized.length > BODY_MAX_LENGTH) throw new Error(`本文が長すぎます (${BODY_MAX_LENGTH} 文字まで)`);
  const [titleIndex, sources] = await Promise.all([
    getArticleTitleIndex(),
    withClearance(user.clearance, (tx) =>
      tx.articleSource.findMany({ where: { article: { shortId } }, select: { sourceNo: true, url: true } }),
    ),
  ]);
  const sourceNos = [...sources.map((s) => s.sourceNo), ...reservedSourceNos.filter((n) => Number.isInteger(n))];
  const html = await renderArticleBody(normalized, {
    wikilinks: titleIndex,
    sourceUrls: sources.map((s) => s.url),
    sourceNos,
    locations: toRenderLocations(places.map((p) => ({ ...p, certaintyNote: String(p.certaintyNote ?? "").slice(0, 300) }))),
  });
  const audit = auditFootnotes(
    normalized,
    sourceNos,
    new Set(titleIndex.keys()),
  );
  return { html, audit };
}

/** スナップのひとことを、編集中の題と本文から AI に書き直させる (保存しない。1 回 1 円くらい)。記事がまだ無いときは企画で頼む */
export async function suggestHitokotoAction(target: HitokotoTarget, input: { type: string; title: string; body: string }): Promise<SuggestHitokotoResult> {
  const user = await requireRole(["admin", "member"]);
  const to: HitokotoTarget = "dossierId" in target ? { dossierId: String(target.dossierId) } : { shortId: String(target.shortId) };
  return suggestHitokoto(user, to, { type: String(input.type), title: String(input.title), body: String(input.body) });
}

/** 編集しながら横で読む出典の中身。見つからなければ null */
export async function getSourceContentAction(shortId: string, sourceId: string): Promise<ArticleSourceContent | null> {
  const user = await requireRole(["admin", "member"]);
  return getArticleSourceContent(user.clearance, shortId, sourceId);
}

export interface ArticlePeek {
  shortId: string;
  title: string;
  type: ArticleType | null;
  /** 記事の日付 (表示用。date_display があればそれ) */
  dateLabel: string | null;
  draft: boolean;
  html: string;
}

/**
 * 記事パネルで別の記事の中身を読む (#320)。詳細ページと同じパイプラインで本文を描く。
 * 見つからなければ null
 */
export async function getArticlePeekAction(targetShortId: string): Promise<ArticlePeek | null> {
  const user = await requireRole(["admin", "member"]);
  const [article, titleIndex] = await Promise.all([
    getArticleByShortId(targetShortId, user.clearance),
    getArticleTitleIndex(),
  ]);
  if (!article) return null;
  const visits = await listArticlePlaces(article.id, user.clearance);
  const html = await renderArticleBody(article.body, {
    wikilinks: titleIndex,
    sourceUrls: article.sources.map((s) => s.url),
    sourceNos: article.sources.map((s) => s.sourceNo),
    locations: toRenderLocations(visits.map((v) => ({ ...v, placeId: v.id }))),
  });
  return {
    shortId: article.shortId,
    title: article.title,
    type: article.type,
    dateLabel: article.dateDisplay || toDateInputValue(article.date) || null,
    draft: article.draft,
    html,
  };
}
