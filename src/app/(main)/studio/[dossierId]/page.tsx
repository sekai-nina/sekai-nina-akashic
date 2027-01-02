import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getDossierPage } from "@/lib/domain/dossiers";
import { getDossierArticleWorkflow } from "@/lib/domain/dossier-article-workflow";
import { WorkflowInputError } from "@/lib/domain/article-workflow";
import { suggestTemplate } from "@/lib/domain/dossier-article";
import { getTemplate, selectableTemplates } from "@/lib/article-workflow/templates";
import {
  getArticleByShortId,
  listArticleAuthors,
  listArticleBacklinks,
  listArticleLinkCandidates,
  listArticleTags,
} from "@/lib/domain/articles";
import { listArticlePlaces } from "@/lib/domain/article-places";
import { listPlaces } from "@/lib/domain/places";
import { isColumnWithoutAuthor, readAuthor } from "@/lib/articles/author";
import { readRelated } from "@/lib/articles/related";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { frontmatterExtraKeys, toArticleEditFormValues, toArticleEditValues } from "@/lib/articles/edit";
import { getR2PublicUrl } from "@/lib/r2";
import type { ClearanceLevel } from "@prisma/client";
import { accessibleClassifications } from "@/lib/classification";
import { deriveAssetPlaceSuggestions, isTalkAsset } from "@/lib/domain/dossier-view";
import { linkUrls, originalImageUrl, previewFor, tweetIdOf } from "@/lib/material/preview";
import { toVisibleCandidate } from "@/lib/domain/place-candidate-location";
import { PlaceCandidateList } from "@/app/(main)/dossiers/[id]/place-candidate-list";
import { ItemLinksTab } from "./item-links-tab";
import { StudioAiAssist } from "./ai-assist";
import { loadOutingSearchDefaults } from "./search-defaults-load";
import { StudioExcerptPanel } from "./excerpt-panel";
import { StudioSameTopicPanel } from "./same-topic-panel";
import { ARTICLE_TEMPLATE_LABELS, ARTICLE_WORKFLOW_LABELS as L } from "@/lib/utils";
import { isUntaggedSnap } from "@/lib/articles/push";
import { ArticleEditor } from "@/app/(main)/articles/[shortId]/edit/article-editor";
import { StudioShell } from "./studio-shell";
import { StudioDraft } from "./studio-draft";
import { MachineStart } from "./machine-start";
import { TypeBar } from "./type-bar";
import { hasMachineRows, NO_FACTS } from "@/lib/article-workflow/shape-guide";
import { loadGuideFacts } from "@/lib/domain/shape-facts";
import { withSession } from "@/lib/db";
import { canUseFitan, isFitanEnabled } from "@/lib/fitan/config";
import { readBudget } from "@/lib/fitan/ledger";
import { SiteVisibility } from "@/app/(main)/articles/[shortId]/site-visibility";
import { GenerationPanel, StudioHeader } from "./studio-panels";
import { StudioMaterialStrip, StudioPendingQueue, StudioSkippedMaterials } from "./pending-queue";
import { TemplatePicker } from "@/app/(main)/dossiers/[id]/article/template-picker";
import { StudioContainerInfo, StudioLiveStale, StudioSetlistPanel, StudioSketchPanel } from "./container-panels";
import { readArticleLive } from "@/lib/live/site-setlist";
import { MaterialsPane, type StudioMaterial } from "./materials-pane";
import { watchKindOf } from "@/lib/video/watch";
import "@/app/(main)/articles/article-content.css";
import "katex/dist/katex.min.css";

interface Props {
  params: Promise<{ dossierId: string }>;
  searchParams: Promise<{ article?: string; tab?: string; outfit?: string; open?: string }>;
}

/** AI の下書き・組み込みを含む (記事の生成画面と同じ) */
export const maxDuration = 300;

/**
 * 記事の作業台 (`docs/article-studio-design.md`)。企画の素材・本文・出典・AI を 1 画面で扱う。
 * 一般の企画・ミーグリ・ライブの記事化を `getDossierArticleWorkflow` で解決する (見えない器の検査も同じ)。
 * 書き込みはすべて既存の Server Action を通す。
 */
export default async function StudioPage({ params, searchParams }: Props) {
  const { dossierId } = await params;
  const { article: chosen, tab, outfit, open } = await searchParams;
  const session = await auth();
  if (!session?.user) notFound();
  const user = session.user;

  // 企画の中身・記事の解決・編集画面の選択肢は互いに依らないので並べて引く
  const [workflow, page, tagOptions, places, fitan] = await Promise.all([
    getDossierArticleWorkflow(user, dossierId, chosen ?? null).catch((error: unknown) => {
      if (error instanceof WorkflowInputError) return { error: error.message };
      throw error;
    }),
    getDossierPage(user, dossierId, { withNinaMedia: false, previews: true }),
    listArticleTags(),
    listPlaces(user.clearance),
    // 「ふぃたんに頼む」を出せるか。読めなければ「AI に頼む」を出す
    isFitanEnabled() && canUseFitan(user) ? withSession(user, (tx) => readBudget(tx)).catch(() => null) : null,
  ]);
  if (!page) notFound();
  if (page.kind === "clips") redirect("/clips");
  if (!workflow) notFound();
  if ("error" in workflow) {
    return (
      <div className="max-w-3xl mx-auto py-6">
        <Link href={`/studio/${dossierId}/materials`} className="text-xs text-indigo-700 hover:underline">
          {L.backToDossier}
        </Link>
        <p role="alert" className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          {workflow.error}
        </p>
      </div>
    );
  }
  // 閲覧だけの人は企画の中身 (読み取り表示) へ。記事は記事の詳細で読める
  if (!workflow.editable) redirect(`/studio/${dossierId}/materials`);

  const { dossier } = page;
  const { article: target, articleId, template: current, needsChoice, preparation } = workflow;
  const editing = !!target && !!articleId && !needsChoice;

  // 記事がまだ無ければ、記事の形の案内に出す今の準備を読む (灰色の行のある種類だけ)
  const [article, linkCandidates, facts, authorOptions] = editing
    ? await Promise.all([getArticleByShortId(target.shortId, user.clearance), listArticleLinkCandidates(target.shortId), null, listArticleAuthors()])
    : [null, [], !target && !needsChoice && current && hasMachineRows(current) ? await loadGuideFacts(user, workflow) : null, []];
  if (editing && !article) notFound();
  const [articlePlaces, backlinks] = article
    ? await Promise.all([listArticlePlaces(article.id, user.clearance), listArticleBacklinks(article, user.clearance)])
    : [[], []];

  const materialSources = (article?.sources ?? []).map((s) => ({
    id: s.id,
    assetId: s.assetId,
    url: s.url,
    sourceNo: s.sourceNo,
    status: s.status,
    excerpt: s.excerpt,
  }));

  const materials: StudioMaterial[] = dossier.items.map((i) => ({
    id: i.id,
    kind: i.kind,
    caption: i.caption,
    note: i.note,
    // 見えないアセットの抜粋は、そのアセットの中身なので出さない
    excerpt: i.kind === "asset_ref" && !i.asset ? "" : i.excerpt,
    excerptType: i.excerptType,
    excerptStart: i.excerptStart,
    excerptEnd: i.excerptEnd,
    mediaStartSec: i.asset ? i.mediaStartSec : null,
    mediaEndSec: i.asset ? i.mediaEndSec : null,
    externalUrl: i.externalUrl,
    imageUrl: i.externalImageThumbKey
      ? getR2PublicUrl(i.externalImageThumbKey)
      : i.externalImageKey
        ? getR2PublicUrl(i.externalImageKey)
        : null,
    fullImageUrl: i.externalImageKey ? getR2PublicUrl(i.externalImageKey) : i.asset ? originalImageUrl(i.asset) : null,
    preview: i.asset ? previewFor(isTalkAsset(i.asset), page.previews.get(i.asset.id) ?? [], i.excerpt) : null,
    tweets: linkUrls(i.externalUrl).flatMap((u) => page.tweets.get(tweetIdOf(u) ?? "") ?? []),
    asset: i.asset
      ? {
          id: i.asset.id,
          kind: i.asset.kind,
          title: i.asset.title,
          date: i.asset.canonicalDate?.toISOString() ?? null,
          thumbnailUrl: i.asset.thumbnailUrl,
          replacedBy: page.replaced.get(i.asset.id),
          watchable: watchKindOf({ kind: i.asset.kind, url: i.asset.sourceRecords[0]?.url ?? null }) !== null,
        }
      : null,
  }));
  // おでかけの検索の既定 (同じ時期・同行者)。素材の人物を 1 回で引く
  const searchDefaults = current === "outing" ? await loadOutingSearchDefaults(user.clearance, materials) : null;

  // ミーグリ・ライブの器 (左のタブと右の開催情報が変わる)
  const container = workflow.dossier.container
    ? { kind: workflow.dossier.container.kind, id: workflow.dossier.container.id }
    : null;
  const templates = selectableTemplates().map((t) => ({ key: t.key, label: ARTICLE_TEMPLATE_LABELS[t.key] }));
  const supported = !!preparation || templates.some((t) => t.key === current);
  // 本文を AI が書くテンプレートの追記は、案をエディタに差し込む (合意 4)
  const canAiMerge = editing && !!current && !!getTemplate(current)?.needsAi;
  // 本文を AI が書くテンプレートは、記事がまだ無くても最初から本文のエディタを出す。最初の保存で記事 (非公開) を作る
  // (種類を選ぶ前も同じエディタ。選んでも作り直さないので、書いた文が残る)
  const canDraft = !target && (!current || !!getTemplate(current)?.needsAi);
  const unsavedEditor = canDraft && !preparation && (supported || !current) && !needsChoice;
  const typeBar = !target && !preparation && !needsChoice;
  const typeOptions = current && !supported ? [{ key: current, label: ARTICLE_TEMPLATE_LABELS[current] }, ...templates] : templates;
  // コラムは決まった形が無いので、題と本文だけの画面にする
  const writing = !!article && current === "column";
  const header = (
    <StudioHeader
      writing={writing}
      dossierId={dossierId}
      dossierTitle={dossier.title}
      template={current}
      preparation={preparation}
      article={article ? { shortId: article.shortId, title: article.title, dirty: article.dirty && !article.draft, editedAt: article.editedAt, needsReview: article.needsReview } : null}
      isAdmin={user.role === "admin"}
      visibility={
        article ? (
          <SiteVisibility
            shortId={article.shortId}
            draft={article.draft}
            pushed={article.githubSha != null}
            dirty={article.dirty}
            needsReview={article.needsReview}
            untaggedSnap={isUntaggedSnap(article)}
            noAuthor={isColumnWithoutAuthor(article)}
            canPush={user.role === "admin"}
            ask={open === "publish" && article.draft}
          />
        ) : undefined
      }
    />
  );

  const generation = (
    <GenerationPanel
      workflow={workflow}
      dossierId={dossierId}
      templates={templates}
      suggested={suggestTemplate(workflow.dossier)}
      supported={supported}
      canAiMerge={canAiMerge}
      canDraft={canDraft}
      ninaBlogs={materials.filter((m) => m.asset?.title.startsWith("坂井新奈ブログ")).length}
      extra={
        <>
          {container && (
            <Suspense fallback={null}>
              <StudioContainerInfo user={user} kind={container.kind} id={container.id} />
            </Suspense>
          )}
          <Suspense fallback={null}>
            <StudioSkippedMaterials user={user} dossierId={dossierId} />
          </Suspense>
          <Suspense fallback={null}>
            <StudioPendingQueue user={user} dossierId={dossierId} />
          </Suspense>
          {current === "attribute" && (
            <Suspense fallback={null}>
              <StudioSameTopicPanel
                dossierTitle={dossier.title}
                article={article ? { id: article.id, title: article.title, tags: article.tags } : null}
              />
            </Suspense>
          )}
        </>
      }
    />
  );

  return (
    <StudioShell
      writing={writing}
      initialOpen={open === "materials" || open === "side" ? open : null}
      studio={{ dossierId, title: dossier.title || "(無題の企画)", articleId: chosen && article ? article.id : null }}
      header={header}
      notice={
        article && container?.kind === "live" ? (
          <Suspense fallback={null}>
            <StudioLiveStale user={user} id={container.id} frontmatterExtra={article.frontmatterExtra} />
          </Suspense>
        ) : undefined
      }
      hasSide={!!article || unsavedEditor}
      fitan={fitan}
      initialTab={container && tab === "sketch" ? "sketch" : container?.kind === "live" && tab === "setlist" ? "setlist" : null}
      materials={
        <MaterialsPane
          dossierId={dossierId}
          articleId={article?.id ?? null}
          items={materials}
          sources={materialSources}
          editable={workflow.editable}
          container={container}
          searchDefaults={searchDefaults}
          slots={
            container
              ? {
                  sketch: (
                    <Suspense fallback={<p className="text-xs text-slate-400">スケッチを読み込み中…</p>}>
                      <StudioSketchPanel user={user} kind={container.kind} id={container.id} outfitId={outfit} />
                    </Suspense>
                  ),
                  setlist:
                    container.kind === "live" ? (
                      <Suspense fallback={<p className="text-xs text-slate-400">公演を読み込み中…</p>}>
                        <StudioSetlistPanel user={user} id={container.id} />
                      </Suspense>
                    ) : undefined,
                }
              : current === "outing"
                ? {
                    places: (
                      <div className="space-y-2">
                        <p className="text-[0.72rem] text-slate-500">
                          行った場所。記事の作成・追記で Google マップのカードと地図 (locations) になります。サイトに出るのは、聖地に登録した場所だけです。場所の無い出来事 (観た作品など) は空のままで構いません
                        </p>
                        <PlaceCandidateList
                          dossierId={dossierId}
                          candidates={dossier.placeCandidates.map(toVisibleCandidate)}
                          suggestions={deriveAssetPlaceSuggestions(dossier.items, dossier.placeCandidates)}
                          hasArticles={dossier.articles.length > 0}
                          editable={workflow.editable}
                          classifications={
                            user.role === "admin" || user.role === "member"
                              ? accessibleClassifications(user.clearance as ClearanceLevel)
                              : []
                          }
                        />
                      </div>
                    ),
                  }
                : current === "item"
                  ? {
                      links: (
                        <ItemLinksTab
                          dossierId={dossierId}
                          dossierTitle={dossier.title}
                          articleId={article?.id ?? null}
                          items={materials}
                          sources={materialSources}
                          editable={workflow.editable}
                        />
                      ),
                    }
                  : current === "quote_blog"
                    ? {
                        excerpt: (
                          <Suspense fallback={<p className="text-xs text-slate-400">本文を読み込み中…</p>}>
                            <StudioExcerptPanel
                              clearance={user.clearance as ClearanceLevel}
                              dossierId={dossierId}
                              items={materials}
                              article={article ? { id: article.id, shortId: article.shortId } : null}
                              editable={workflow.editable}
                            />
                          </Suspense>
                        ),
                      }
                    : undefined
          }
        />
      }
    >
      {article && article.githubSha != null && !article.draft && (
        <SiteVisibility
          update
          shortId={article.shortId}
          draft={false}
          pushed
          dirty={article.dirty}
          needsReview={article.needsReview}
          untaggedSnap={isUntaggedSnap(article)}
          canPush={user.role === "admin"}
        />
      )}
      {(article || workflow.dossier.articles.length > 0) && (
        <Suspense fallback={null}>
          <StudioMaterialStrip
            user={user}
            dossierId={dossierId}
            articleId={articleId}
            mode={!editing || !supported ? "choose" : canAiMerge ? "merge" : "append"}
            live={container?.kind === "live"}
            nina={current === "outing" || current === "item"}
            chooser={
              !current && !preparation ? (
                <TemplatePicker dossierId={dossierId} current={null} suggested={suggestTemplate(workflow.dossier)} options={templates} locked={false} editable />
              ) : undefined
            }
          />
        </Suspense>
      )}
      {typeBar && <TypeBar dossierId={dossierId} current={current} options={typeOptions} />}
      {article ? (
        <ArticleEditor
          // 保存 (本文・AI の組み込み・差分の保存) で updatedAt が進んだら、保存済みの値で組み直す
          key={article.updatedAt.toISOString()}
          shortId={article.shortId}
          updatedAt={article.updatedAt.toISOString()}
          initial={toArticleEditFormValues(toArticleEditValues(article))}
          tagOptions={tagOptions}
          extraKeys={frontmatterExtraKeys(article).filter((k) => k !== "related")}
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
          live={container?.kind === "live" ? readArticleLive(article.frontmatterExtra) : null}
          initialAuthor={readAuthor(article.frontmatterExtra)}
          authorOptions={authorOptions}
          initialHitokoto={{ hitokoto: article.hitokoto, hitokotoBodyHash: article.hitokotoBodyHash }}
          studio={{
            dossierId,
            articleId: article.id,
            side: generation,
            shape: article.draft && workflow.editable ? current : null,
            writing,
            aboveBody: workflow.editable ? (
              <StudioAiAssist dossierId={dossierId} articleId={article.id} articleTitle={article.title} sources={materialSources} savedBody={article.body} template={current} materials={materials.length} />
            ) : undefined,
          }}
        />
      ) : unsavedEditor ? (
        <StudioDraft dossierId={dossierId} title={dossier.title} template={current} facts={facts ?? { ...NO_FACTS, materials: materials.length }} side={generation} />
      ) : (
        <div className="studio-body max-w-2xl space-y-3">
          {current && supported && !target && !needsChoice && (
            <MachineStart dossierId={dossierId} title={dossier.title} template={current} facts={facts ?? { ...NO_FACTS, materials: materials.length }} />
          )}
          {generation}
        </div>
      )}
    </StudioShell>
  );
}
