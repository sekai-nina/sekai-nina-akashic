import { Fragment } from "react";
import { ArticleSetlist } from "@/components/live/article-setlist";
import { readArticleLive, splitAtFirstH2 } from "@/lib/live/site-setlist";
import { listArticlePlaces, toRenderLocations } from "@/lib/domain/article-places";
import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { countArticlesLinkingTo, getArticleByShortId, getArticleTitleIndex } from "@/lib/domain/articles";
import { getDossierSummary } from "@/lib/domain/dossiers";
import {
  ARTICLE_FLAG_LABELS,
  ARTICLE_REVIEW_LABELS,
  ARTICLE_TYPE_LABELS,
  ARTICLE_SOURCE_STATUS_LABELS,
  ASSET_KIND_LABELS,
  formatDate,
} from "@/lib/utils";
import { frontmatterExtraKeys } from "@/lib/articles/edit";
import { auditFootnotes, footnoteRefsInBody, footnoteTimesInBody, unreferencedSourceIds } from "@/lib/articles/footnotes";
import { FootnotePopover, SourceTimes } from "@/components/footnote-popover";
import { FootnoteAuditWarnings } from "./footnote-audit-warnings";
import { ApplySource } from "./apply-source";
import { RemoveSource } from "./remove-source";
import { RemoveUnreferenced } from "./remove-unreferenced";
import { UnpushedBadge } from "./unpushed-badge";
import { SiteVisibility } from "./site-visibility";
import { ArticleDossier } from "./article-dossier";
import { renderArticleBody } from "@/lib/articles/render";
import { isUntaggedSnap } from "@/lib/articles/push";
import { isListArticle } from "@/lib/articles/list-article";
import { PageBackLink } from "@/components/page-back-link";
import "../article-content.css";
import "katex/dist/katex.min.css";

const STATUS_STYLE: Record<string, string> = {
  applied: "bg-emerald-100 text-emerald-700",
  pending: "bg-white text-slate-700 ring-1 ring-inset ring-slate-300",
  unresolved: "bg-amber-100 text-amber-800",
};

export default async function ArticleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ shortId: string }>;
  searchParams: Promise<{ renamedFrom?: string | string[]; applied?: string | string[] }>;
}) {
  const session = await auth();
  if (!session?.user) notFound();

  const { shortId } = await params;
  // 編集でタイトルを変えた直後だけ付く。旧タイトルを [[ ]] で参照している記事を数えて警告する。
  // 同じキーが複数付くと配列で来るので、文字列のときだけ扱う
  const sp = await searchParams;
  const renamedFrom = typeof sp.renamedFrom === "string" ? sp.renamedFrom : undefined;
  // 「反映済みにする」の直後だけ付く。採番した脚注番号を本文に書くよう促す
  const appliedParam = typeof sp.applied === "string" && /^\d+$/.test(sp.applied) ? Number(sp.applied) : undefined;
  const [article, titleIndex, inboundLinks] = await Promise.all([
    getArticleByShortId(shortId, session.user.clearance),
    getArticleTitleIndex(),
    renamedFrom ? countArticlesLinkingTo(renamedFrom, shortId) : Promise.resolve(0),
  ]);
  if (!article) notFound();
  const canEdit = ["admin", "member"].includes(session.user.role);

  // 素材ドシエ (#41)。Dossier は所有者判定のある保護テーブルなので withSession で引き直す。
  // private にされていて見えなければ null (= 無いのと同じ表示にはせず、作るボタンも出さない)
  const dossierId = article.dossierId;
  const dossier = dossierId ? await getDossierSummary(session.user, dossierId) : null;

  const tags = Array.isArray(article.tags) ? (article.tags as unknown[]).map(String) : [];
  const extraKeys = frontmatterExtraKeys(article);
  const unresolvedCount = article.sources.filter((s) => s.status === "unresolved").length;
  // 本文のどこからも参照されていない出典 (反映済み・未解決)。外す操作の候補。
  // 未反映 (pending) は番号が無いので入らない (別のボタンで外す)
  const unreferenced = new Set(
    unreferencedSourceIds(
      article.body,
      article.sources.filter((s) => s.status !== "pending"),
    ),
  );
  const articleUpdatedAt = article.updatedAt.toISOString();
  const visits = await listArticlePlaces(article.id, session.user.clearance);
  const bodyHtml = await renderArticleBody(article.body, {
    wikilinks: titleIndex,
    sourceUrls: article.sources.map((s) => s.url),
    sourceNos: article.sources.map((s) => s.sourceNo),
    locations: toRenderLocations(visits.map((v) => ({ ...v, placeId: v.id }))),
  });
  /** ライブの記事のセットリストと衣装 (本文に無く、サイトが並べる) */
  const live = readArticleLive(article.frontmatterExtra);
  const hasTweets = bodyHtml.includes('class="twitter-tweet"');
  // 本文の時刻つきの脚注 (^[n@27:39])。出典の行の下に時刻を並べる
  const timesByNo = footnoteTimesInBody(article.body);
  const popoverSources = article.sources.flatMap((s) =>
    s.sourceNo == null ? [] : [{ no: s.sourceNo, label: s.asset?.title || s.refArticle?.title || s.label, url: s.url }]
  );

  // 本文の ^[n] と出典の対応。描画側でリンクにするのとは別に、対応の壊れを出す
  const sourceNumbers = article.sources.map((s) => s.sourceNo);
  const audit = auditFootnotes(article.body, sourceNumbers, new Set(titleIndex.keys()));
  // バナーは URL に残るので、実データで gate する (renamedFrom と同じ): その番号の出典が
  // まだあり、本文がまだ参照していないときだけ出す
  const applied =
    appliedParam != null &&
    sourceNumbers.includes(appliedParam) &&
    !footnoteRefsInBody(article.body).includes(appliedParam)
      ? appliedParam
      : undefined;

  return (
    <div className="max-w-4xl mx-auto">
      <PageBackLink href="/articles" className="text-sm text-slate-500 hover:underline">
        ← 記事一覧
      </PageBackLink>

      <div className="mt-3 mb-6">
        <div className="flex items-baseline gap-2 flex-wrap">
          <h1 className="text-2xl font-bold text-slate-900">{article.title}</h1>
          {article.type && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
              {ARTICLE_TYPE_LABELS[article.type]}
            </span>
          )}
          {article.draft && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">
              {ARTICLE_FLAG_LABELS.draft}
            </span>
          )}
          {article.needsReview && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-violet-100 text-violet-700">
              {ARTICLE_REVIEW_LABELS.needsReview}
            </span>
          )}
          {article.dirty && <UnpushedBadge editedAt={article.editedAt} />}
          {canEdit && (
            <Link
              href={`/articles/${article.shortId}/edit`}
              className="ml-auto border border-slate-300 text-slate-700 px-3 py-1.5 rounded-full text-sm hover:bg-slate-50 transition-colors"
            >
              編集
            </Link>
          )}
        </div>
        <p className="text-slate-500 text-sm mt-1">
          {article.path} ・ short_id {article.shortId}
          {article.publishedAt && <> ・ 公開 {formatDate(article.publishedAt)}</>}
          {article.articleUpdatedAt && <> ・ 更新 {formatDate(article.articleUpdatedAt)}</>}
        </p>
        <SiteVisibility
          shortId={article.shortId}
          draft={article.draft}
          pushed={article.githubSha != null}
          dirty={article.dirty}
          needsReview={article.needsReview}
          untaggedSnap={isUntaggedSnap(article)}
          canPush={session.user.role === "admin"}
        />
        {renamedFrom && inboundLinks > 0 && (
          <div className="mt-3 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            {inboundLinks} 本の記事が旧タイトル [[{renamedFrom}]] でこの記事にリンクしています。
            そのままだと宛先を失うので、参照元の本文を書き換えてください（
            <Link href={`/articles?q=${encodeURIComponent(`[[${renamedFrom}`)}`} className="underline">
              参照元を検索
            </Link>
            ）
          </div>
        )}
        {applied != null && (
          <div className="mt-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
            出典 [{applied}] を{ARTICLE_SOURCE_STATUS_LABELS.applied}にしました（次の push で公開されます）。本文の該当箇所に ^[{applied}] を書いてください（
            <Link href={`/articles/${article.shortId}/edit`} className="underline">
              編集
            </Link>
            ）
          </div>
        )}
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-2">
            {tags.map((t) => (
              <span key={t} className="text-xs px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                {t}
              </span>
            ))}
          </div>
        )}
        {(dossier || !dossierId) && (
          <div className="mt-3">
            <ArticleDossier
              articleId={article.id}
              shortId={article.shortId}
              dossier={dossier ? { id: dossier.id, title: dossier.title, itemCount: dossier._count.items } : null}
              canEdit={canEdit}
            />
          </div>
        )}
      </div>

      {/* 出典 */}
      <section className="mb-6">
        <h2 className="text-sm font-semibold text-slate-700 mb-2">
          出典 {article.sources.length} 件
          {unresolvedCount > 0 && (
            <span className="ml-2 text-amber-700 font-normal">未解決 {unresolvedCount} 件</span>
          )}
          {unreferenced.size > 0 && (
            <span className="ml-2 text-orange-700 font-normal">本文で使われていない {unreferenced.size} 件</span>
          )}
        </h2>
        {canEdit && unreferenced.size > 1 && (
          <div className="mb-2">
            <RemoveUnreferenced shortId={article.shortId} ids={[...unreferenced]} updatedAt={articleUpdatedAt} bulk />
          </div>
        )}
        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          {article.sources.length === 0 && (
            <p className="px-4 py-6 text-center text-slate-400 text-sm">出典なし</p>
          )}
          {article.sources.map((s) => (
            <div
              key={s.id}
              id={s.sourceNo != null ? `src-${s.sourceNo}` : undefined}
              className="px-4 py-3 target:bg-amber-50 scroll-mt-4"
            >
              <div className="flex items-baseline gap-2 flex-wrap">
                {s.sourceNo != null && (
                  <span className="text-xs text-slate-400 font-mono">[{s.sourceNo}]</span>
                )}
                <span
                  className={`text-xs px-1.5 py-0.5 rounded ${STATUS_STYLE[s.status] ?? "bg-slate-100 text-slate-600"}`}
                >
                  {ARTICLE_SOURCE_STATUS_LABELS[s.status]}
                </span>
                {s.asset ? (
                  <Link
                    href={`/assets/${s.asset.id}`}
                    className="text-sm text-slate-900 hover:underline"
                  >
                    {s.asset.title || s.label || "(無題)"}
                  </Link>
                ) : s.refArticle ? (
                  // 記事を出典にした行 (#320)。表示はその時のタイトル
                  <Link
                    href={`/articles/${s.refArticle.shortId}`}
                    className="text-sm text-slate-900 hover:underline"
                  >
                    {s.refArticle.title || s.label || "(無題)"}
                  </Link>
                ) : (
                  <span className="text-sm text-slate-700">{s.label || "(ラベルなし)"}</span>
                )}
                {s.asset && (
                  <span className="text-xs text-slate-400">
                    {ASSET_KIND_LABELS[s.asset.kind] ?? s.asset.kind}
                  </span>
                )}
                {/* 解除・反映できるのは akashic 側で付けた未反映の紐づけだけ。
                    取り込み由来の applied を消すと記事の出典が壊れる。
                    反映は公開を決める操作なので、確認を挟む (ApplySource) */}
                {canEdit && s.status === "pending" && (
                  <>
                    <ApplySource id={s.id} shortId={article.shortId} updatedAt={articleUpdatedAt} />
                    <RemoveSource id={s.id} shortId={article.shortId} />
                  </>
                )}
                {unreferenced.has(s.id) && (
                  <span className="text-xs px-1.5 py-0.5 rounded bg-orange-100 text-orange-800">本文で使われていません</span>
                )}
              </div>
              {/* 反映済みの出典は本文の ^[n] と対応しているので、外せるのは本文が参照していないものだけ
                  (サーバーが保存済みの本文で判定し直す) */}
              {canEdit && unreferenced.has(s.id) && (
                <div className="mt-2">
                  <RemoveUnreferenced shortId={article.shortId} ids={[s.id]} updatedAt={articleUpdatedAt} />
                </div>
              )}

              {s.sourceNo != null && <SourceTimes no={s.sourceNo} url={s.url} times={timesByNo.get(s.sourceNo) ?? []} />}

              {s.excerpt && (
                <blockquote className="mt-2 pl-3 border-l-2 border-slate-200 text-sm text-slate-600">
                  {s.excerpt}
                </blockquote>
              )}

              <div className="text-xs text-slate-400 mt-1 space-x-2">
                {s.date && <span>{formatDate(s.date)}</span>}
                {s.url && (
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:underline break-all"
                  >
                    {s.url}
                  </a>
                )}
                {s.status === "unresolved" && s.originalRef && (
                  <span className="text-amber-700">元 ref: {s.originalRef}（Asset 不在）</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 本文 — sekai-nina-site と同じ remark/rehype パイプラインで HTML 化する。
          プラグインが生 HTML ノードを吐くので dangerouslySetInnerHTML で出す。
          中身は自リポジトリの記事 Markdown なので入力は信頼できる。 */}
      <section>
        <h2 className="text-sm font-semibold text-slate-700 mb-2">本文</h2>
        <FootnoteAuditWarnings audit={audit} className="mb-2" />
        {/* 地の色は公開サイトの --color-bg。本文は白いカードではなく地の上に載っている */}
        <div className="bg-[#f8f7f4] border border-slate-200 rounded-lg p-5">
          <FootnotePopover sources={popoverSources}>
            {(live ? splitAtFirstH2(bodyHtml) : [bodyHtml]).map((html, i) => (
              <Fragment key={i}>
                {i === 1 && live && <ArticleSetlist live={live} dossierId={canEdit && dossier ? dossier.id : null} className="my-6" />}
                <div className="article-content" data-list-article={isListArticle(article.title) ? "" : undefined} dangerouslySetInnerHTML={{ __html: html }} />
              </Fragment>
            ))}
          </FootnotePopover>
        </div>
        {/* X の埋め込みは remarkTweets が blockquote.twitter-tweet を出しておき、
            widgets.js がそれを見つけて描画する。クライアント部品を挟まないのは、
            dangerouslySetInnerHTML の div がハイドレーション対象にならず
            useEffect が走らなかったため。 */}
        {hasTweets && (
          <script async src="https://platform.twitter.com/widgets.js" charSet="utf-8" />
        )}
      </section>

      {extraKeys.length > 0 && (
        <p className="text-xs text-slate-400 mt-4">
          モデル外の frontmatter: {extraKeys.join(", ")}（push 時に復元されます）
        </p>
      )}
    </div>
  );
}
