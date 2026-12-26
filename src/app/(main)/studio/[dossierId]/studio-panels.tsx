import type { ReactNode } from "react";
import Link from "next/link";
import { ExternalLink, FolderSearch, Hammer } from "lucide-react";
import type { ArticleTemplate } from "@prisma/client";
import type { DossierArticleWorkflow } from "@/lib/domain/dossier-article-workflow";
import { ARTICLE_REVIEW_LABELS, ARTICLE_TEMPLATE_LABELS, ARTICLE_WORKFLOW_LABELS as L, cn } from "@/lib/utils";
import { ArticleStep } from "@/components/workflow/article-step";
import { UnpushedBadge } from "@/app/(main)/articles/[shortId]/unpushed-badge";
import {
  previewDossierArticleAction,
  restoreDossierExclusionsAction,
  saveDossierArticleAction,
} from "@/app/(main)/dossiers/[id]/article/actions";
import { TemplatePicker } from "@/app/(main)/dossiers/[id]/article/template-picker";
import { StudioAiMerge, StudioUnsavedGuard } from "./studio-ai-merge";
import { ContainerReadiness } from "./container-readiness";

/** 作業台の見出しと「AI・準備」の欄 (サーバー部品) */

export function StudioHeader({
  dossierId,
  dossierTitle,
  template,
  preparation,
  article,
  isAdmin,
  visibility,
}: {
  dossierId: string;
  dossierTitle: string;
  template: ArticleTemplate | null;
  preparation: DossierArticleWorkflow["preparation"];
  article: { shortId: string; title: string; dirty: boolean; editedAt: Date | null; needsReview: boolean } | null;
  isAdmin: boolean;
  /** 公開・非公開と「公開する」(記事があるとき) */
  visibility?: ReactNode;
}) {
  return (
    <header className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
      <h1 className="flex items-center gap-1.5 text-base font-bold text-slate-900">
        <Hammer className="h-4 w-4 text-indigo-600" />
        記事の作業台
      </h1>
      <p className="min-w-0 text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5">
        <Link href={`/studio/${dossierId}/materials`} className="inline-flex items-center gap-0.5 hover:underline">
          <FolderSearch size={12} />
          {dossierTitle || "(無題の企画)"}
        </Link>
        <span>›</span>
        <span className="text-slate-800">{article ? article.title || article.shortId : "記事はまだありません"}</span>
        {template && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px]">{ARTICLE_TEMPLATE_LABELS[template]}</span>}
      </p>
      {article?.dirty && <UnpushedBadge editedAt={article.editedAt} />}
      {article?.needsReview && (
        <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[10px] text-violet-800">{ARTICLE_REVIEW_LABELS.needsReview}</span>
      )}
      <nav className="ml-auto flex flex-wrap items-center gap-3 text-xs">
        {preparation && (
          <Link href={preparation.href} className="text-slate-600 hover:underline">
            {L.backToPreparation} →
          </Link>
        )}
        {article && (
          <Link href={`/articles/${article.shortId}`} target="_blank" className="inline-flex items-center gap-0.5 text-slate-600 hover:underline">
            記事の詳細 <ExternalLink size={11} />
          </Link>
        )}
        {article && template === "quote_blog" && (
          <Link href={`/quotes/${article.shortId}`} className="text-emerald-700 hover:underline">
            {L.selectQuote} →
          </Link>
        )}
        {article && isAdmin && (
          <Link href="/articles/push" className="text-slate-600 hover:underline">
            {L.publish}
          </Link>
        )}
      </nav>
      {visibility && <div className="basis-full">{visibility}</div>}
    </header>
  );
}

/**
 * 「AI・準備」の欄。記事が無いときは本文の枠に出す。
 * テンプレートの選択・追記先の選択・ミーグリ / ライブの準備状況・差分の確認 (`ArticleStep`)・AI の組み込み
 */
export function GenerationPanel({
  workflow,
  dossierId,
  templates,
  suggested,
  supported,
  canAiMerge,
  canDraft = false,
  ninaBlogs = 0,
  extra,
}: {
  workflow: DossierArticleWorkflow;
  dossierId: string;
  templates: { key: ArticleTemplate; label: string }[];
  suggested: ArticleTemplate | null;
  supported: boolean;
  canAiMerge: boolean;
  /** 本文を AI が書くテンプレート。記事がまだ無ければ、下書きをエディタで直してから作る */
  canDraft?: boolean;
  /** 素材にある本人のブログの数 (ミーグリ・ライブの「揃っているもの」) */
  ninaBlogs?: number;
  /** 下に足す欄 (反映待ちなど。重いものは呼ぶ側で Suspense に包む) */
  extra?: ReactNode;
}) {
  const { dossier, preparation, template: current, article: target, articleId, needsChoice } = workflow;
  const box = "rounded-lg border border-slate-200 bg-white p-3";
  return (
    <div className="space-y-3">
      {preparation && (
        <section className={box}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-xs font-semibold text-slate-600">
              {ARTICLE_TEMPLATE_LABELS[preparation.kind]} · {L.preparation}
            </h2>
            <Link href={preparation.href} className="text-xs text-indigo-700 hover:underline">
              {L.backToPreparation} →
            </Link>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {preparation.title} · {preparation.period}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {L.materials} {preparation.materialCount}
          </p>
          <ContainerReadiness
            kind={preparation.kind}
            ninaBlogs={ninaBlogs}
            keptReports={preparation.keptReports}
            hasSketch={preparation.hasSketch}
          />
          {preparation.needsSync && (
            <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">{L.needsSync}</p>
          )}
        </section>
      )}

      {/* 記事がまだ無いときの種類は、本文の上の `TypeBar` で選ぶ */}
      {!preparation && !target && !needsChoice && current && !supported && <p className={cn(box, "text-xs text-amber-800")}>{L.unsupportedTemplate}</p>}
      {!preparation && (target ? !current : needsChoice) && (
        <section className={box}>
          <h2 className="mb-2 text-xs font-semibold text-slate-600">{L.template}</h2>
          <TemplatePicker
            dossierId={dossierId}
            current={current}
            suggested={suggested}
            options={templates}
            locked={!!current && dossier.articles.length > 0}
            editable
          />
          {current && !supported && <p className="mt-2 text-xs text-amber-800">{L.unsupportedTemplate}</p>}
        </section>
      )}

      {!preparation && dossier.articles.length > 1 && (
        <section className={box}>
          <p className="mb-2 text-xs text-slate-500">{L.chooseArticle}</p>
          <ul className="flex flex-wrap gap-2">
            {dossier.articles.map((a) => (
              <li key={a.id}>
                <Link
                  href={`/studio/${dossierId}?article=${a.id}`}
                  className={cn(
                    "inline-flex rounded-md border px-3 py-1.5 text-xs",
                    a.id === articleId ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 text-slate-700 hover:bg-slate-50"
                  )}
                >
                  {a.title || a.shortId}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={box}>
        <h2 className="mb-2 text-xs font-semibold text-slate-600">
          {canAiMerge ? L.aiMerge : target ? L.appendArticle : canDraft ? L.writeDraft : L.makeArticle}
        </h2>
        {preparation?.kind === "live" && <p className="mb-2 text-xs text-slate-500">{L.liveAppendHelp}</p>}
        {!current ? (
          <p className="text-xs text-slate-500">{L.chooseTemplate}</p>
        ) : needsChoice ? (
          <p className="text-xs text-slate-500">{L.chooseTarget}</p>
        ) : canAiMerge && articleId ? (
          <StudioAiMerge dossierId={dossierId} articleId={articleId} />
        ) : canDraft && !target && !preparation && supported ? (
          <p className="text-xs text-slate-500">
            本文を書いて「保存」すると、記事（非公開）ができます。種類は保存の前なら変えられます
          </p>
        ) : supported ? (
          <StudioUnsavedGuard>
            <ArticleStep
              key={JSON.stringify([dossierId, current, articleId])}
              hasArticle={!!target}
              hasDossier
              onPreview={previewDossierArticleAction.bind(null, dossierId, articleId)}
              onSave={saveDossierArticleAction.bind(null, dossierId, articleId)}
              onRestore={restoreDossierExclusionsAction.bind(null, dossierId, articleId)}
            />
          </StudioUnsavedGuard>
        ) : null}
      </section>
      {extra}
    </div>
  );
}
