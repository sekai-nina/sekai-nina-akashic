import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import {
  getArticleByShortId,
  listArticleAuthors,
  listArticleBacklinks,
  listArticleLinkCandidates,
  listArticleTags,
} from "@/lib/domain/articles";
import { canEditDossierInStudio } from "@/lib/domain/dossiers";
import { readAuthor } from "@/lib/articles/author";
import { readRelated } from "@/lib/articles/related";
import { readArticleLive } from "@/lib/live/site-setlist";
import { listArticlePlaces } from "@/lib/domain/article-places";
import { listPlaces } from "@/lib/domain/places";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { frontmatterExtraKeys, toArticleEditFormValues, toArticleEditValues } from "@/lib/articles/edit";
import { UnpushedBadge } from "../unpushed-badge";
import { ArticleEditor } from "./article-editor";
import { PageBackLink } from "@/components/page-back-link";
import "../../article-content.css";
import "katex/dist/katex.min.css";

/**
 * 記事の編集。本文 (Markdown) と、モデル化済みの frontmatter (title / type / tags /
 * 日付系 / draft / unlisted / ongoing) を直せる。保存で `dirty` が立ち、`/articles/push`
 * から GitHub に書き出す (保存ごとに commit はしない)。
 *
 * 聖地 (ArticlePlace = locations の place_id) もここで付け外しする (#283)。非公開の聖地は
 * akashic の中だけの紐づけになり、push の locations には出ない。
 *
 * 関連記事 (`frontmatterExtra.related`) は記事パネルで編集する (#319)。
 * コラムの著者 (`author` / `author_icon`) は「著者」の欄で編集する。
 * それ以外の `frontmatterExtra` (featured_quotes / 座標直書きの locations / dossier 等) と出典 (ArticleSource) は
 * ここでは触らせない。前者は push 時にそのまま復元され、後者は pending → applied の遷移と
 * 一緒に別の画面 (PR3) で扱う。
 *
 * 書き込みは admin / member。viewer は詳細へ返す (push 画面と同じ流儀)。
 */
/** 「AI に書き直してもらう」の返事を待つ */
export const maxDuration = 120;

export default async function ArticleEditPage({
  params,
  searchParams,
}: {
  params: Promise<{ shortId: string }>;
  /** `focus=tags`: 開いたらタグの欄へ移る */
  searchParams: Promise<{ focus?: string }>;
}) {
  const session = await auth();
  if (!session?.user) notFound();
  const { shortId } = await params;
  if (!["admin", "member"].includes(session.user.role)) redirect(`/articles/${shortId}`);

  // 記事を先に見て作業台へ転送するか決める。ほかの読み取りは待たずに走らせておく
  const rest = Promise.all([listArticleTags(), listPlaces(session.user.clearance), listArticleLinkCandidates(shortId), listArticleAuthors()]);
  rest.catch(() => {});
  const article = await getArticleByShortId(shortId, session.user.clearance);
  if (!article) notFound();
  // 企画のある記事は作業台で編集する (段階 4)。企画の無い記事 (取り込んだ古い記事など) と、
  // 企画を編集できない人はこの画面のまま
  if (article.dossierId && (await canEditDossierInStudio(session.user, article.dossierId))) {
    const focus = (await searchParams).focus === "tags" ? "&focus=tags" : "";
    redirect(`/studio/${article.dossierId}?article=${article.id}${focus}`);
  }
  const [tagOptions, places, linkCandidates, authorOptions] = await rest;
  const [articlePlaces, backlinks] = await Promise.all([
    listArticlePlaces(article.id, session.user.clearance),
    listArticleBacklinks(article, session.user.clearance),
  ]);

  // related は記事パネルで編集できるので「触れない」一覧から外す
  const extraKeys = frontmatterExtraKeys(article).filter((k) => k !== "related");

  return (
    <div className="max-w-6xl mx-auto">
      <PageBackLink href={`/articles/${shortId}`} className="text-sm text-slate-500 hover:underline">
        ← {article.title || "(無題)"}
      </PageBackLink>
      <div className="mt-3 mb-6">
        <div className="flex items-baseline gap-2 flex-wrap">
          <h1 className="text-2xl font-bold text-slate-900">記事を編集</h1>
          {article.dirty && <UnpushedBadge editedAt={article.editedAt} />}
        </div>
        <p className="text-slate-500 text-sm mt-1">
          <span className="font-mono">{article.path}</span> ・ short_id {article.shortId}
        </p>
      </div>

      <ArticleEditor
        shortId={article.shortId}
        updatedAt={article.updatedAt.toISOString()}
        initial={toArticleEditFormValues(toArticleEditValues(article))}
        tagOptions={tagOptions}
        extraKeys={extraKeys}
        sources={article.sources.map((s) => ({
          id: s.id,
          sourceNo: s.sourceNo,
          status: s.status,
          label: s.asset?.title || s.refArticle?.title || s.label,
          url: s.url,
        }))}
        initialPlaces={articlePlaces.map((p) => ({ placeId: p.id, certainty: p.certainty, certaintyNote: p.certaintyNote }))}
        placeOptions={places.map((p) => ({
          id: p.id,
          name: p.entity.canonicalName,
          area: p.area,
          published: isPublishablePlace(p),
        }))}
        linkCandidates={linkCandidates}
        initialRelated={readRelated(article.frontmatterExtra)}
        backlinks={backlinks}
        needsReview={article.needsReview}
        live={readArticleLive(article.frontmatterExtra)}
        initialAuthor={readAuthor(article.frontmatterExtra)}
        authorOptions={authorOptions}
        initialHitokoto={{ hitokoto: article.hitokoto, hitokotoBodyHash: article.hitokotoBodyHash }}
      />
    </div>
  );
}
