"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ExternalLink, FileText, Image as ImageIcon, Link2, Loader2, Play, Plus, Search } from "lucide-react";
import { footnoteRefsInBody } from "@/lib/articles/footnotes";
import { ASSET_KIND_LABELS, cn } from "@/lib/utils";
import { useStudio } from "../studio-context";
import { pickMaterialSource, type MaterialSourceRef } from "./material-source";
import { useStudioInsert } from "./use-studio-insert";
import { SearchTab } from "./search-tab";
import type { StudioSearchDefaults } from "./search-defaults";
import { ClipsTab } from "./clips-tab";
import { CandidatesTab } from "./candidates-tab";
import { QuotesTab, type StudioContainer } from "./quotes-tab";
import { ReportsTab } from "./reports-tab";
import type { studioClipsAction, studioQuotesAction, studioReportsAction, studioSearchAction, studioWatchAction } from "./actions";
import { WatchTab, type WatchTarget } from "./watch-tab";
import { NotesTab } from "./notes-tab";
import { useWatchNotes, type WatchNoteActions } from "./use-watch-notes";

export interface StudioMaterial {
  id: string;
  kind: "asset_ref" | "external_link" | "external_image";
  caption: string;
  note: string;
  excerpt: string;
  excerptType: string | null;
  excerptStart: number | null;
  excerptEnd: number | null;
  externalUrl: string | null;
  imageUrl: string | null;
  asset: {
    id: string;
    kind: string;
    title: string;
    date: string | null;
    thumbnailUrl: string | null;
    /** 作業台で見返せる動画 (YouTube の URL がある・動画か音声) */
    watchable?: boolean;
  } | null;
}

type Tab = "watch" | "notes" | "materials" | "search" | "clips" | "places" | "links" | "excerpt" | "candidates" | "quotes" | "reports" | "sketch" | "setlist";

/**
 * 作業台の左の欄。テンプレートでタブが変わる:
 * - 一般の企画: 素材 / 検索 / クリップ (+ おでかけは場所、物は画像・リンク)
 * - ミーグリ: 素材 / 候補 / 感想 / レポ / スケッチ (準備画面に戻らずに 1 本作れるように)
 * - ライブ: ミーグリと同じ + 公演 (公演と披露曲)
 * タブは外さずに隠す (検索結果・候補のチェックを保つ)。検索・クリップ・候補・感想・レポは開いたときに引く。
 * スケッチ・公演は準備画面の部品をサーバーで描いたもの (`container-panels.tsx`) を受け取る
 */
export function MaterialsPane({
  dossierId,
  articleId,
  items,
  sources,
  editable,
  container,
  loaders,
  slots,
  searchDefaults,
}: {
  dossierId: string;
  /** 記事がまだ無ければ null (本文に入れられない) */
  articleId: string | null;
  items: StudioMaterial[];
  sources: MaterialSourceRef[];
  editable: boolean;
  /** ミーグリ・ライブの企画なら器 (タブが変わる) */
  container: StudioContainer | null;
  /**
   * テンプレートごとの欄: ミーグリ・ライブのスケッチ・公演、おでかけの場所候補 (`places`。渡したときだけ「場所」タブが出る)、
   * 物の画像・購入リンク (`links`。「画像・リンク」タブ)、言葉記事の本文の範囲選択 (`excerpt`。「抜粋」タブ。最初に開く)
   */
  slots?: { sketch?: ReactNode; setlist?: ReactNode; places?: ReactNode; links?: ReactNode; excerpt?: ReactNode };
  /** 検索・クリップの読み込みの差し替え (画面の確認用。既定は Server Action) */
  loaders?: StudioLoaders;
  /** 検索タブの既定の絞り込み (おでかけ: 同じ時期・同行者) */
  searchDefaults?: StudioSearchDefaults | null;
}) {
  const first: Tab = !container && slots?.excerpt ? "excerpt" : "materials";
  const [tab, setTab] = useState<Tab>(first);
  const [opened, setOpened] = useState<Set<Tab>>(new Set([first]));
  const insert = useStudioInsert(editable ? articleId : null, sources);
  /** 見返している動画 (「▶ 見返す」で開く。閉じるまで「見返す」のタブが出る) */
  const [watching, setWatching] = useState<WatchTarget | null>(null);
  /** 見返しメモ (「見返す」と「メモ」が同じ一覧を見る)。最初から読む (タブの件数を出すため) */
  const notes = useWatchNotes(dossierId, { enabled: true, editable, actions: loaders?.notes });
  const watchTab: { key: Tab; label: string }[] = [
    ...(watching ? [{ key: "watch" as const, label: "▶ 見返す" }] : []),
    ...(watching || notes.count > 0 ? [{ key: "notes" as const, label: `メモ ${notes.count}` }] : []),
  ];
  const tabs: { key: Tab; label: string }[] = container
    ? [
        ...watchTab,
        { key: "materials", label: `素材 ${items.length}` },
        { key: "candidates", label: "候補" },
        { key: "quotes", label: "感想" },
        { key: "reports", label: "レポ" },
        { key: "sketch", label: "スケッチ" },
        ...(container.kind === "live" ? [{ key: "setlist" as const, label: "公演" }] : []),
      ]
    : [
        ...watchTab,
        ...(slots?.excerpt ? [{ key: "excerpt" as const, label: "抜粋" }] : []),
        { key: "materials", label: `素材 ${items.length}` },
        { key: "search", label: "検索" },
        { key: "clips", label: "クリップ" },
        ...(slots?.places ? [{ key: "places" as const, label: "場所" }] : []),
        ...(slots?.links ? [{ key: "links" as const, label: "画像・リンク" }] : []),
      ];
  const open = (t: Tab) => {
    setTab(t);
    setOpened((prev) => (prev.has(t) ? prev : new Set([...prev, t])));
  };
  // 見返している間は、PC で素材の欄を広げる (作業台の枠に伝える)
  const studioCtx = useStudio();
  const setStudioWatching = studioCtx?.setWatching;
  // 形の案内の「抜粋を開く」など
  const request = studioCtx?.tabRequest ?? null;
  const tabKeys = useRef<Tab[]>([]);
  tabKeys.current = tabs.map((t) => t.key);
  useEffect(() => {
    if (request && tabKeys.current.includes(request.tab)) open(request.tab);
  }, [request]);
  const watchingNow = !!watching && tab === "watch";
  useEffect(() => {
    setStudioWatching?.(watchingNow);
  }, [setStudioWatching, watchingNow]);
  useEffect(() => () => setStudioWatching?.(false), [setStudioWatching]);
  const watch = (target: WatchTarget) => {
    setWatching(target);
    open("watch");
  };

  return (
    <div className="space-y-2 pb-4">
      <div className="flex overflow-x-auto rounded-lg border border-slate-200 bg-white p-0.5 text-xs" role="tablist" aria-label="素材の欄">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => open(t.key)}
            className={cn(
              "flex-1 shrink-0 rounded-md px-2 py-1.5 whitespace-nowrap",
              tab === t.key ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50"
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {insert.error && (
        <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">{insert.error}</p>
      )}
      {watching && (
        <div hidden={tab !== "watch"}>
          <WatchTab
            key={watching.assetId}
            target={watching}
            editable={editable}
            notes={notes}
            insert={editable ? insert : undefined}
            load={loaders?.watch}
            onClose={() => {
              setWatching(null);
              open("materials");
            }}
          />
        </div>
      )}
      {opened.has("notes") && (
        <div hidden={tab !== "notes"}>
          <NotesTab notes={notes} articleId={articleId} editable={editable} insert={insert} onWatch={watch} />
        </div>
      )}
      <div hidden={tab !== "materials"}>
        <DossierMaterials
          dossierId={dossierId}
          articleId={articleId}
          items={items}
          sources={sources}
          editable={editable}
          insert={insert}
          onWatch={watch}
          onSearch={container ? null : () => open("search")}
        />
      </div>
      {opened.has("search") && (
        <div hidden={tab !== "search"}>
          <SearchTab dossierId={dossierId} articleId={articleId} sources={sources} items={items} editable={editable} insert={insert} load={loaders?.search} defaults={searchDefaults ?? null} onWatch={watch} autoFocus={items.length === 0} />
        </div>
      )}
      {opened.has("clips") && (
        <div hidden={tab !== "clips"}>
          <ClipsTab dossierId={dossierId} articleId={articleId} editable={editable} insert={insert} load={loaders?.clips} />
        </div>
      )}
      {/* 地図は見えている状態で作らないと大きさを取れない (灰色になる) ので、開いたときに入れる。
          欄が狭いのでカードは 1 列にする */}
      {!container && slots?.places && opened.has("places") && (
        <div hidden={tab !== "places"} className="[&_.grid]:!grid-cols-1">
          {slots.places}
        </div>
      )}
      {!container && slots?.links && <div hidden={tab !== "links"}>{slots.links}</div>}
      {!container && slots?.excerpt && <div hidden={tab !== "excerpt"}>{slots.excerpt}</div>}
      {container && opened.has("candidates") && (
        <div hidden={tab !== "candidates"}>
          <CandidatesTab dossierId={dossierId} />
        </div>
      )}
      {container && opened.has("quotes") && (
        <div hidden={tab !== "quotes"}>
          <QuotesTab dossierId={dossierId} articleId={editable ? articleId : null} container={container} sources={sources} load={loaders?.quotes} />
        </div>
      )}
      {container && opened.has("reports") && (
        <div hidden={tab !== "reports"}>
          <ReportsTab dossierId={dossierId} container={container} hasArticle={editable && !!articleId} load={loaders?.reports} />
        </div>
      )}
      {container && (
        <div hidden={tab !== "sketch"}>{slots?.sketch}</div>
      )}
      {container?.kind === "live" && (
        <div hidden={tab !== "setlist"}>{slots?.setlist}</div>
      )}
    </div>
  );
}

export type StudioInsert = ReturnType<typeof useStudioInsert>;

export interface StudioLoaders {
  search?: typeof studioSearchAction;
  clips?: typeof studioClipsAction;
  quotes?: typeof studioQuotesAction;
  reports?: typeof studioReportsAction;
  watch?: typeof studioWatchAction;
  /** 見返しメモの読み書き */
  notes?: Partial<WatchNoteActions>;
}

/** 企画の素材 (アイテム) と、記事の出典との対応 */
function DossierMaterials({
  dossierId,
  articleId,
  items,
  sources,
  editable,
  insert,
  onWatch,
  onSearch,
}: {
  dossierId: string;
  articleId: string | null;
  items: StudioMaterial[];
  sources: MaterialSourceRef[];
  editable: boolean;
  insert: StudioInsert;
  onWatch: (target: WatchTarget) => void;
  /** 検索タブへ (器の無い企画だけ。素材が少ないときの入口) */
  onSearch: (() => void) | null;
}) {
  const studio = useStudio();
  const editor = studio?.editor ?? null;
  const activeNo = studio?.activeNo ?? null;
  const used = new Set(footnoteRefsInBody(editor?.body ?? ""));
  const listRef = useRef<HTMLUListElement>(null);

  // 本文で ^[n] にカーソルを置いた・[n] を押したら、その素材まで送る
  useEffect(() => {
    if (activeNo == null) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-source-no="${activeNo}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeNo]);

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-semibold text-slate-500">企画の素材 {items.length}</h2>
        <Link href={`/studio/${dossierId}/materials`} className="text-[11px] text-slate-500 hover:underline">
          並べ替え・メモは企画で →
        </Link>
      </div>
      {!articleId && !insert.unsaved && items.length > 0 && (
        <p className="text-[11px] text-slate-500">記事を作ると、ここから本文に ^[n] を入れられます</p>
      )}
      {articleId && editor?.merging && (
        <p className="text-[11px] text-indigo-700">AI の差し込み中は挿入できません（保存か取り消しの後で）</p>
      )}
      {onSearch && items.length <= 2 && (
        // トップダウン (先に企画を立て、あとで「あの動画で言ってた」を探す) の入口。クリップが無くても始められる
        <button
          type="button"
          onClick={onSearch}
          className="flex w-full items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 text-left text-xs text-indigo-900 hover:bg-indigo-50"
        >
          <Search size={16} className="shrink-0 text-indigo-600" />
          <span className="min-w-0">
            <span className="block font-semibold">覚えている動画や記事を探す</span>
            <span className="block text-[11px] text-indigo-800/80">題・日付・うろ覚えの言葉で探し、動画は「▶ 見返す」で作業台の中で再生して、場面を時刻つきの出典にできます</span>
          </span>
        </button>
      )}
      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center text-xs text-slate-500">
          素材はまだありません。{onSearch ? "上の「探す」から入れられます" : "「検索」のタブで探して入れられます"}
        </div>
      ) : (
        <ul ref={listRef} className="space-y-2">
          {items.map((item) => {
            const source = item.asset ? pickMaterialSource(item, sources) : null;
            const no = source ? source.sourceNo ?? editor?.numbered[source.id] ?? null : null;
            const inBody = no != null && used.has(no);
            const active = no != null && no === activeNo;
            return (
              <li
                key={item.id}
                data-source-no={no ?? undefined}
                className={cn(
                  "rounded-lg border bg-white p-2 text-xs transition-colors",
                  active ? "border-indigo-400 ring-2 ring-indigo-200 bg-indigo-50/40" : "border-slate-200"
                )}
              >
                <div className="flex gap-2">
                  {(item.asset?.thumbnailUrl || item.imageUrl) && (
                    // eslint-disable-next-line @next/next/no-img-element -- R2 のサムネイル。最適化の中継を通さない
                    <img
                      src={item.asset?.thumbnailUrl ?? item.imageUrl ?? ""}
                      alt=""
                      loading="lazy"
                      className="h-12 w-12 shrink-0 rounded object-cover bg-slate-100"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 text-[10px] text-slate-400">
                      {item.kind === "external_link" ? <Link2 size={10} /> : item.kind === "external_image" ? <ImageIcon size={10} /> : <FileText size={10} />}
                      <span>
                        {item.asset
                          ? `${ASSET_KIND_LABELS[item.asset.kind] ?? item.asset.kind}${item.asset.date ? ` · ${item.asset.date.slice(0, 10)}` : ""}`
                          : item.kind === "external_link"
                            ? "外部リンク"
                            : "外部画像"}
                      </span>
                    </div>
                    <div className="font-medium text-slate-800 line-clamp-2 break-all">
                      {item.asset ? (
                        <Link href={`/assets/${item.asset.id}`} target="_blank" className="hover:underline">
                          {item.caption || item.asset.title || "(無題)"}
                        </Link>
                      ) : item.externalUrl ? (
                        <a href={item.externalUrl} target="_blank" rel="noreferrer" className="hover:underline inline-flex items-center gap-0.5">
                          {item.caption || item.externalUrl}
                          <ExternalLink size={10} />
                        </a>
                      ) : (
                        item.caption || "(無題)"
                      )}
                    </div>
                  </div>
                </div>
                {item.excerpt && (
                  <p className="mt-1 border-l-2 border-slate-200 pl-1.5 text-slate-600 line-clamp-4 whitespace-pre-wrap">{item.excerpt}</p>
                )}
                {item.note && <p className="mt-1 text-slate-500 line-clamp-3 whitespace-pre-wrap">メモ: {item.note}</p>}
                {item.asset?.watchable && (
                  <button
                    type="button"
                    onClick={() => onWatch({ assetId: item.asset!.id, title: item.caption || item.asset!.title })}
                    className="mt-1.5 inline-flex items-center gap-0.5 rounded bg-indigo-600 px-2 py-0.5 text-[11px] text-white hover:bg-indigo-700"
                  >
                    <Play size={10} /> 見返す
                  </button>
                )}
                {(articleId || insert.unsaved) && item.asset && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {!articleId ? null : no != null ? (
                      <button
                        type="button"
                        onClick={() => studio?.setActiveNo(active ? null : no)}
                        title="本文と出典で光らせる"
                        className={cn("rounded px-1.5 py-0.5 text-[10px]", inBody ? "bg-indigo-50 text-indigo-700" : "bg-orange-50 text-orange-700")}
                      >
                        ^[{no}] {inBody ? "本文で使用" : "本文で未使用"}
                      </button>
                    ) : source ? (
                      <span className="rounded px-1.5 py-0.5 text-[10px] bg-amber-50 text-amber-800">未反映の出典</span>
                    ) : (
                      <span className="rounded px-1.5 py-0.5 text-[10px] bg-slate-100 text-slate-500">出典なし</span>
                    )}
                    {editable && (
                      <button
                        type="button"
                        disabled={!insert.canInsert}
                        onClick={() =>
                          insert.insert({
                            key: item.id,
                            assetId: item.asset!.id,
                            label: item.caption || item.asset!.title,
                            excerpt: item.excerpt,
                            excerptType: item.excerptType,
                            excerptStart: item.excerptStart,
                            excerptEnd: item.excerptEnd,
                          })
                        }
                        className="ml-auto inline-flex items-center gap-0.5 rounded border border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {insert.pendingKey === item.id ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
                        {no != null ? `^[${no}] を挿入` : source ? "番号を付けて挿入" : "出典にして挿入"}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
