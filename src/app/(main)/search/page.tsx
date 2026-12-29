import { notFound } from "next/navigation";
import { Suspense } from "react";
import { search, splitQueryTerms, SearchTooBroadError, type SearchResult } from "@/lib/search";
import { auth } from "@/lib/auth";
import { getCachedEntityList } from "@/lib/cache";
import { listDossierMembershipForAssets, listEditableDossiers, type AssetDossierMembership } from "@/lib/domain/dossiers";
import { isNinaAppearance } from "@/lib/nina";
import { AddToDossier } from "@/components/add-to-dossier";
import { FitanPick } from "@/components/fitan/pick";
import { SendToStudio } from "@/components/send-to-studio";
import { listWatchEpisodes } from "@/lib/domain/watch-episodes";
import { ASSET_KIND_LABELS, cn, formatDateJa, todayJst } from "@/lib/utils";
import { listChildThumbnails } from "@/lib/domain/child-thumbnails";
import { PageIcons } from "./page-icons";
import { SearchForm } from "./search-form";
import { WatchShows } from "./watch-shows";
import { LinkPending } from "./link-pending";
import { SEARCH_PARAM_KEYS } from "./params";
import Link from "next/link";
import type { AssetKind, ClearanceLevel, SourceType } from "@prisma/client";

interface EditableDossier { id: string; title: string }
interface SessionUser { id: string; role: string; clearance: string }

/** ページ送りで戻る先。ページの頭ではなく結果の頭に飛ばす (検索フォームが長いので) */
const RESULTS_ANCHOR = "search-results";

/** Kinds that are best browsed as a grid — selecting only these defaults to gallery view. */
const VISUAL_KINDS: AssetKind[] = ["image", "video"];

const PER_PAGE = 20;

/** これより長くかかる検索は打ち切り、画面ごと落とさない */
const SEARCH_TIMEOUT_MS = 20_000;

function parseKinds(raw: string | undefined): AssetKind[] {
  if (!raw) return [];
  const valid = new Set(Object.keys(ASSET_KIND_LABELS));
  return raw.split(",").filter((k) => valid.has(k)) as AssetKind[];
}

/** Gallery is the natural default when every selected kind is visual. */
function defaultView(kinds: AssetKind[]): "list" | "gallery" {
  return kinds.length > 0 && kinds.every((k) => VISUAL_KINDS.includes(k)) ? "gallery" : "list";
}

/** 種類は文字の色だけで分ける (公開サイトの記事の種別と同じ) */
function KindLabel({ kind }: { kind: string }) {
  return <span className={cn("kind", `kind-${kind}`)}>{ASSET_KIND_LABELS[kind] ?? kind}</span>;
}

function stripPlaceholders(text: string): string {
  // 区切りの線 (「―――」「-----」) は、短い抜粋では場所を取るだけなので落とす
  return text.replace(/\{\{IMG:[a-zA-Z0-9_-]+\}\}/g, "").replace(/([^\p{L}\p{N}\s])\1{4,}/gu, " ").replace(/[ \t]{2,}/g, " ");
}

function HighlightedSnippet({ text, query }: { text: string; query: string }) {
  const cleaned = stripPlaceholders(text);
  if (!query.trim()) return <>{cleaned}</>;
  const terms = splitQueryTerms(query);
  if (terms.length === 0) return <>{cleaned}</>;
  const pattern = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const regex = new RegExp(`(${pattern})`, "gi");
  const parts = cleaned.split(regex);
  const termsLower = new Set(terms.map((t) => t.toLowerCase()));
  return (
    <>
      {parts.map((part, i) =>
        termsLower.has(part.toLowerCase()) ? (
          <mark key={i}>{part}</mark>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

const MATCH_FIELD_LABELS: Record<string, string> = {
  title: "タイトル", description: "説明", messageBodyPreview: "メッセージ",
  entity: "エンティティ", note: "メモ", body: "本文", sourceUrl: "URL",
  ocr: "OCR", transcript: "文字起こし", extracted: "抽出テキスト",
  message_body: "メッセージ", annotation: "注釈",
};

/** 企画・クリップに入っている数。ギャラリーでは画像に重ねる (overlay) */
function MembershipBadges({ membership, overlay }: { membership?: AssetDossierMembership; overlay?: boolean }) {
  if (!membership) return null;
  const { dossiers, clipCount } = membership;
  if (dossiers.length === 0 && clipCount === 0) return null;
  const base = overlay
    ? "rounded-full bg-white/95 px-2 py-0.5 text-xs font-semibold text-teal-700 shadow-sm"
    : "text-xs font-semibold text-teal-700";
  return (
    <>
      {dossiers.length > 0 && (
        <span className={base} title={`入っている企画: ${dossiers.map((d) => d.title).join("、")}`}>
          企画 {dossiers.length}
        </span>
      )}
      {clipCount > 0 && (
        <span className={base} title={`クリップ ${clipCount} 件`}>
          クリップ {clipCount}
        </span>
      )}
    </>
  );
}

function Pagination({ page, hasNextPage, buildUrl, className }: {
  page: number;
  hasNextPage: boolean;
  buildUrl: (overrides: Record<string, string | undefined>) => string;
  className?: string;
}) {
  if (page <= 1 && !hasNextPage) return null;
  const linkClass = "btn-secondary";
  const disabledClass = "btn-secondary cursor-default opacity-45";
  // 押すたびにボタンの位置がずれないよう、押せない側も枠だけ残す
  return (
    <div className={`flex items-center justify-between ${className ?? ""}`}>
      <span className="meta">{page} ページ目</span>
      <div className="flex gap-2">
        {page > 1 ? (
          <Link href={`${buildUrl({ page: String(page - 1) })}#${RESULTS_ANCHOR}`} className={linkClass}><LinkPending>前へ</LinkPending></Link>
        ) : (
          <span className={disabledClass} aria-disabled="true">前へ</span>
        )}
        {hasNextPage ? (
          <Link href={`${buildUrl({ page: String(page + 1) })}#${RESULTS_ANCHOR}`} className={linkClass}><LinkPending>次へ</LinkPending></Link>
        ) : (
          <span className={disabledClass} aria-disabled="true">次へ</span>
        )}
      </div>
    </div>
  );
}

function SearchResultsSkeleton() {
  return (
    <div className="space-y-3 animate-pulse">
      <div className="flex items-center justify-between">
        <div className="h-4 w-16 bg-slate-200 rounded" />
        <div className="flex gap-1">
          <div className="h-7 w-14 bg-slate-200 rounded" />
          <div className="h-7 w-20 bg-slate-200 rounded" />
        </div>
      </div>
      <div className="space-y-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="card flex items-start gap-4 p-5">
            <div className="flex-1 space-y-2">
              <div className="h-4 w-3/4 bg-slate-100 rounded" />
              <div className="h-3 w-full bg-slate-50 rounded" />
              <div className="h-3 w-1/2 bg-slate-50 rounded" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 条件が空のときに出す「番組」。読めなくても検索は使えるように、失敗したら案内の文だけにする */
async function Watch({ clearance }: { clearance: ClearanceLevel }) {
  const list = await listWatchEpisodes(clearance).catch((e: unknown) => {
    console.error("番組の一覧の取得に失敗:", e);
    return null;
  });
  if (!list?.latest.length) {
    return (
      <div className="empty">
        <p>キーワードを入力するか、種別を選択して検索してください</p>
      </div>
    );
  }
  return <WatchShows list={list} thisYear={todayJst().slice(0, 4)} />;
}

function WatchSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 pt-10 animate-pulse sm:gap-4">
      <div className="h-60 rounded-lg bg-slate-100 sm:h-96" />
      <div className="h-60 rounded-lg bg-slate-100 sm:h-96" />
    </div>
  );
}

async function SearchResults({
  params,
  user,
  editableDossiers,
}: {
  params: { [key: string]: string | undefined };
  user: SessionUser;
  editableDossiers: EditableDossier[];
}) {
  const clearance = user.clearance as ClearanceLevel;
  const q = params.q ?? "";
  const page = Math.max(1, parseInt(params.page ?? "1"));

  const effectiveTarget = (params.target as "all" | "assets" | "texts") || "all";
  const effectiveSourceType = params.sourceType as SourceType | undefined;
  const effectiveKinds = parseKinds(params.kind);
  const effectiveView = params.view ? (params.view as "list" | "gallery") : defaultView(effectiveKinds);

  const effectiveEntityIds: string[] = params.entityIds
    ? params.entityIds.split(",").filter(Boolean)
    : [];
  // 既定は OR（いずれかを含む）。すべてを含む絞り込みは entityMatch=all で明示する。
  const effectiveEntityMatch = params.entityMatch === "all" ? "all" : "any";

  const selectedAuthorIds: string[] = params.authorIds
    ? params.authorIds.split(",").filter(Boolean)
    : [];

  const ninaAppearance = isNinaAppearance(params.nina) ? params.nina : undefined;
  // 顔認識で写っている人 (#409)。全員が同じ画像に写っているもの
  const appearingIds: string[] = params.appearingIds ? params.appearingIds.split(",").filter(Boolean) : [];

  const hasFilters = !!(effectiveKinds.length > 0 || effectiveSourceType || params.dateFrom || params.dateTo || effectiveEntityIds.length > 0 || selectedAuthorIds.length > 0 || ninaAppearance || appearingIds.length > 0);

  // ギャラリーは画像・動画だけを並べる。件数とページ送りが合うよう、表示側ではなく検索条件で絞る
  const isGallery = effectiveView === "gallery";

  // 条件が空でも、ギャラリーなら画像・動画の新しい順の一覧として意味があるので検索する
  if (!q.trim() && !hasFilters && !isGallery) {
    return (
      <div className="empty">
        <p>キーワードを入力するか、種別を選択して検索してください</p>
        <Link scroll={false} href={buildUrl({ view: "gallery", page: "1" })} className="section-link">
          画像・動画を一覧する
        </Link>
      </div>
    );
  }

  const searchKinds = isGallery
    ? (effectiveKinds.length > 0 ? effectiveKinds.filter((k) => VISUAL_KINDS.includes(k)) : VISUAL_KINDS)
    : effectiveKinds;
  const noVisualKinds = isGallery && searchKinds.length === 0;

  const results: SearchResult | null = noVisualKinds
    ? { items: [], total: 0, page, perPage: PER_PAGE }
    : await search({
        q, target: effectiveTarget, sourceType: effectiveSourceType,
        kinds: searchKinds.length > 0 ? searchKinds : undefined,
        entityIds: effectiveEntityIds.length > 0 ? effectiveEntityIds : undefined,
        entityMatch: effectiveEntityMatch,
        authorIds: selectedAuthorIds.length > 0 ? selectedAuthorIds : undefined,
        appearingIds: appearingIds.length > 0 ? appearingIds : undefined,
        dateFrom: params.dateFrom ? new Date(params.dateFrom) : undefined,
        dateTo: params.dateTo ? new Date(params.dateTo) : undefined,
        ninaAppearance,
        page, perPage: PER_PAGE,
      }, clearance, { statementTimeoutMs: SEARCH_TIMEOUT_MS }).catch((e: unknown) => {
        if (e instanceof SearchTooBroadError) return null;
        throw e;
      });
  if (!results) {
    return (
      <p role="alert" className="empty">
        時間がかかりすぎたため、検索を止めました。画面を読み込み直すか、条件を絞ってください
      </p>
    );
  }

  // 企画・クリップのバッジ。失敗しても結果は出す
  const [memberships, childThumbs] = await Promise.all([
    listDossierMembershipForAssets(user, [...new Set(results.items.map((i) => i.assetId))]).catch((e: unknown) => {
      console.error("企画・クリップの件数の取得に失敗:", e);
      return new Map<string, AssetDossierMembership>();
    }),
    // ブログなど文の素材は、添えられた写真を先頭から少しだけ見せる
    listChildThumbnails(
      isGallery ? [] : results.items.filter((i) => i.assetKind === "text").map((i) => i.assetId),
      clearance,
    ).catch((e: unknown) => {
      console.error("添えられた写真の取得に失敗:", e);
      return new Map<string, string[]>();
    }),
  ]);

  // 件数が正確になったので、最終ページで「次へ」が空振りしないよう total で判定する
  const hasNextPage = page * results.perPage < results.total;

  // 表示切替やページ送りで絞り込みが落ちないよう、既知のパラメータはすべて引き継ぐ
  function buildUrl(overrides: Record<string, string | undefined>) {
    const p = new URLSearchParams();
    const merged = { ...params, ...overrides };
    for (const key of SEARCH_PARAM_KEYS) {
      const value = merged[key];
      if (!value) continue;
      if (key === "page" && value === "1") continue;
      p.set(key, value);
    }
    return `/search?${p.toString()}`;
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="meta">
          結果: {results.total.toLocaleString()}件
          {isGallery && <span className="ml-2">画像と動画だけを並べています</span>}
        </p>
        <div className="flex gap-1.5" role="group" aria-label="並べ方">
          <Link scroll={false} href={buildUrl({ view: "list", page: "1" })} className="chip" aria-current={effectiveView === "list" ? "true" : undefined}>
            <LinkPending>一覧</LinkPending>
          </Link>
          <Link scroll={false} href={buildUrl({ view: "gallery", page: "1" })} className="chip" aria-current={effectiveView === "gallery" ? "true" : undefined}>
            <LinkPending>写真で見る</LinkPending>
          </Link>
        </div>
      </div>

      {page > 1 && <Pagination page={page} hasNextPage={hasNextPage} buildUrl={buildUrl} className="mb-4" />}

      {results.items.length === 0 ? (
        <div className="empty">
          {noVisualKinds ? (
            <p>
              選んだ種別に画像・動画が無いため、写真では何も出ません。
              <Link scroll={false} href={buildUrl({ view: "list", page: "1" })} className="text-blue-500 hover:underline">一覧</Link>
              に切り替えてください
            </p>
          ) : (
            <p>{q ? `「${q}」に一致するアセットが見つかりませんでした` : "条件に一致するアセットが見つかりませんでした"}</p>
          )}
        </div>
      ) : effectiveView === "gallery" ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
          {results.items.map((item, idx) => (
            <div key={`${item.assetId}-${idx}`} className="card group relative overflow-hidden">
              <Link href={`/assets/${item.assetId}`} className="block">
                {/* storageUrl は Drive の閲覧ページ (HTML) の URL なので <img> には使えない。
                    サムネイルが無ければ kind ラベルのプレースホルダを出す */}
                <div className="relative">
                  {item.thumbnailUrl ? (
                    <img loading="lazy" src={item.thumbnailUrl} alt={item.assetTitle} className="aspect-[4/5] w-full object-cover" />
                  ) : (
                    <div className="meta flex aspect-[4/5] w-full items-center justify-center bg-slate-100">
                      {ASSET_KIND_LABELS[item.assetKind] ?? item.assetKind}
                    </div>
                  )}
                  {/* 右上は「企画に追加」のボタンが出るので左下に置く */}
                  <div className="absolute bottom-2 left-2 flex gap-1">
                    <MembershipBadges membership={memberships.get(item.assetId)} overlay />
                  </div>
                </div>
                <div className="p-3">
                  <p className="line-clamp-2 text-sm font-semibold">{item.assetTitle}</p>
                  <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
                    <KindLabel kind={item.assetKind} />
                    <span className="meta">{formatDateJa(item.canonicalDate ?? item.createdAt)}</span>
                  </p>
                </div>
              </Link>
              <FitanPick id={item.assetId} title={item.assetTitle} className="absolute left-0 top-0" />
              {editableDossiers.length > 0 && (
                // ホバーで出すのはマウスのある端末だけ。スマホはホバーが無いので常に出す
                <div className="absolute right-2 top-2 max-md:right-0 max-md:top-0 flex items-center gap-1 max-md:gap-0 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100">
                  <SendToStudio assetId={item.assetId} caption={item.assetTitle} />
                  <AddToDossier assetId={item.assetId} dossiers={editableDossiers} defaultCaption={item.assetTitle} />
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {results.items.map((item, idx) => {
            const snippet = item.snippets[0] ?? item.bodyPreview;
            const thumbs = childThumbs.get(item.assetId) ?? [];
            return (
              <article key={`${item.assetId}-${idx}`} className="card result relative p-4 sm:p-5">
                <div className="flex items-start gap-4">
                  {item.thumbnailUrl && (
                    <Link href={`/assets/${item.assetId}`} tabIndex={-1} aria-hidden className="shrink-0">
                      <img loading="lazy" src={item.thumbnailUrl} alt="" className="h-24 w-24 rounded-md object-cover" />
                    </Link>
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="text-lg font-bold">
                      <Link href={`/assets/${item.assetId}`} className="text-teal-600 underline decoration-teal-500/35 underline-offset-[0.18em] hover:decoration-teal-600">
                        {item.assetTitle}
                      </Link>
                    </h2>
                    {snippet && (
                      <p className="mt-1.5 line-clamp-2 text-sm text-slate-500">
                        <HighlightedSnippet text={snippet.replace(/\s+/g, " ").trim()} query={q} />
                      </p>
                    )}
                    {thumbs.length > 0 && (
                      <Link href={`/assets/${item.assetId}`} tabIndex={-1} aria-hidden className="mt-3 flex gap-2">
                        {thumbs.map((src) => (
                          <img key={src} src={src} alt="" loading="lazy" className="h-20 w-20 min-w-0 rounded-md object-cover object-[50%_25%] sm:h-24 sm:w-24" />
                        ))}
                      </Link>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                  <KindLabel kind={item.assetKind} />
                  <span className="meta">{formatDateJa(item.canonicalDate ?? item.createdAt)}</span>
                  {item.matchCount > 1 && <span className="meta">{item.matchCount}か所</span>}
                  {!["title", "body"].includes(item.matchField) && <span className="meta">{MATCH_FIELD_LABELS[item.matchField] ?? item.matchField}</span>}
                  <MembershipBadges membership={memberships.get(item.assetId)} />
                  {item.tagNames.slice(0, 3).map((tag, ti) => (
                    <span key={tag} className={cn("text-xs text-slate-500", ti > 0 && "max-sm:hidden")}>#{tag}</span>
                  ))}
                  <div className="ml-auto flex items-center gap-2">
                    <FitanPick id={item.assetId} title={item.assetTitle} className="shrink-0" />
                    {item.storageUrl && (
                      <a href={item.storageUrl} target="_blank" rel="noopener noreferrer" className="section-link">
                        Drive ↗
                      </a>
                    )}
                    {editableDossiers.length > 0 && (
                      <>
                        <SendToStudio assetId={item.assetId} caption={item.assetTitle} />
                        <AddToDossier assetId={item.assetId} dossiers={editableDossiers} defaultCaption={item.assetTitle} />
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Pagination page={page} hasNextPage={hasNextPage} buildUrl={buildUrl} className="mt-6" />
    </>
  );
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | undefined }>;
}) {
  const session = await auth();
  // middleware がログインへ飛ばすが、レンダリングはそれと競合して走る。
  // ガードしないと未認証リクエストのたびにサーバー側で例外になる
  if (!session?.user) notFound();
  const userClearance = session.user.clearance as ClearanceLevel;
  const [entities, editableDossiers] = await Promise.all([
    getCachedEntityList(userClearance),
    listEditableDossiers(session.user).then((ds) => ds.map((d) => ({ id: d.id, title: d.title }))),
  ]);

  const params = await searchParams;
  const q = params.q ?? "";
  const selectedKinds = parseKinds(params.kind);

  const selectedEntityIds: string[] = params.entityIds
    ? params.entityIds.split(",").filter(Boolean)
    : [];
  const selectedAuthorIds: string[] = params.authorIds
    ? params.authorIds.split(",").filter(Boolean)
    : [];

  const selectedAppearingIds: string[] = params.appearingIds ? params.appearingIds.split(",").filter(Boolean) : [];

  const hasQuery = !!(q.trim() || selectedKinds.length > 0 || params.dateFrom || params.dateTo || selectedEntityIds.length > 0 || selectedAuthorIds.length > 0 || selectedAppearingIds.length > 0 || isNinaAppearance(params.nina));

  return (
    <div className="tap-scope measure-page">
      <header className="page-header">
        <h1>検索</h1>
      </header>

      <Suspense>
        <SearchForm
          initialQ={q}
          initialKinds={selectedKinds}
          initialEntityIds={selectedEntityIds}
          initialEntityMatch={params.entityMatch === "all" ? "all" : "any"}
          initialAuthorIds={selectedAuthorIds}
          initialAppearingIds={selectedAppearingIds}
          entities={entities}
        />
      </Suspense>

      {hasQuery ? (
        <div id={RESULTS_ANCHOR} className="scroll-mt-4">
          <Suspense fallback={<SearchResultsSkeleton />}>
            <SearchResults params={params} user={session.user} editableDossiers={editableDossiers} />
          </Suspense>
        </div>
      ) : (
        <>
          <PageIcons role={session.user.role} />
          <Suspense fallback={<WatchSkeleton />}>
            <Watch clearance={userClearance} />
          </Suspense>
        </>
      )}
    </div>
  );
}
