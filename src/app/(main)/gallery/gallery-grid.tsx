"use client";

import { ReplacedBadge } from "@/components/replaced-photo";
import { memo, useState, useRef, useCallback, useEffect } from "react";
import { Loader2, MonitorPlay, Play, ScanFace } from "lucide-react";
import { markGalleryNinaAbsent, setGalleryClipNinaAbsent, undoGalleryNinaAbsent } from "./actions";
import type { NinaAbsentUndo } from "@/lib/domain/nina-appearance";
import { useReturnState } from "@/components/use-return-state";
import { GalleryViewer } from "./gallery-viewer";
import { GallerySlideshow } from "./gallery-slideshow";
import { unlockSlideshowMedia } from "./slideshow-media";
import type { GalleryItem, NotNinaScope } from "./gallery-types";

type FilterKey = "all" | "blog" | "talk" | "image" | "video" | "clips";

interface FilterOptions {
  blogEntityId: string | null;
  talkEntityId: string | null;
}

const FILTER_CHIPS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "すべて" },
  { key: "blog", label: "ブログ" },
  { key: "talk", label: "トーク" },
  { key: "image", label: "画像" },
  { key: "video", label: "動画" },
  { key: "clips", label: "切り抜きだけ" },
];

function formatMonth(dateStr: string): string {
  const d = new Date(dateStr);
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

function groupByMonth(items: GalleryItem[]): Map<string, GalleryItem[]> {
  const groups = new Map<string, GalleryItem[]>();
  for (const item of items) {
    const key = formatMonth(item.canonicalDate ?? item.createdAt);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return groups;
}

interface EditableDossier { id: string; title: string }

export function GalleryGrid({
  initialItems,
  initialCursor,
  entityId,
  editableDossiers = [],
  filterOptions,
  canEdit = false,
}: {
  initialItems: GalleryItem[];
  initialCursor: string | null;
  entityId?: string;
  editableDossiers?: EditableDossier[];
  filterOptions: FilterOptions;
  /** 「坂井新奈は写っていない」を付けられる (admin / member。アセット詳細の「出ていない」と同じ) */
  canEdit?: boolean;
}) {
  // 素材の詳細などから戻ったら、続きを読んだ一覧と絞り込みをそのまま使う (読み直さない)
  const [items, setItems] = useReturnState("/gallery", "items", initialItems);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const [cursor, setCursor] = useReturnState("/gallery", "cursor", initialCursor);
  const [loading, setLoading] = useState(false);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [filter, setFilter] = useReturnState<FilterKey>("/gallery", "filter", "all");
  // 顔認識で判定した顔があるものだけ。既定でオン (ページの初回の一覧も同じ条件で読んでいる)
  const [faceOnly, setFaceOnly] = useReturnState("/gallery", "faceOnly", true);
  const observerRef = useRef<HTMLDivElement>(null);

  const buildParams = useCallback(
    (extra?: Record<string, string>) => {
      const params = new URLSearchParams();
      const entityIds: string[] = [];
      if (entityId) entityIds.push(entityId);
      if (filter === "blog" && filterOptions.blogEntityId) entityIds.push(filterOptions.blogEntityId);
      if (filter === "talk" && filterOptions.talkEntityId) entityIds.push(filterOptions.talkEntityId);
      if (entityIds.length > 0) params.set("entityIds", entityIds.join(","));
      if (filter === "image") params.set("kind", "image");
      if (filter === "video") params.set("kind", "video");
      // 動画の自動の切り抜きだけ (顔認識の絞り込みの代わりになるので、顔認識のボタンは効かない)
      if (filter === "clips") params.set("clips", "1");
      if (faceOnly && entityId) params.set("face", entityId);
      if (extra) {
        for (const [k, v] of Object.entries(extra)) params.set(k, v);
      }
      return params;
    },
    [entityId, faceOnly, filter, filterOptions.blogEntityId, filterOptions.talkEntityId]
  );

  /** いまの一覧を読んだときの条件 */
  const [loadedFor, setLoadedFor] = useReturnState("/gallery", "loadedFor", buildParams().toString());
  /** 条件を変えるたびに進む。前の条件で頼んだ続きが、あとから届いて混ざらないように */
  const generation = useRef(0);
  const reloading = useRef(false);
  const [retry, setRetry] = useState(0);

  const loadMore = useCallback(async () => {
    if (loading) return;
    if (loadedFor !== buildParams().toString()) {
      // 条件を変えたときの読み込みに失敗している。続きではなく、初めから読み直す
      if (!reloading.current) setRetry((n) => n + 1);
      return;
    }
    if (!cursor) return;
    const mine = generation.current;
    setLoading(true);
    try {
      const params = buildParams({ cursor });
      const res = await fetch(`/api/gallery?${params}`);
      const data = await res.json();
      if (generation.current !== mine) return;
      setItems((prev) => [...prev, ...data.items]);
      setCursor(data.nextCursor);
    } catch {
      // Ignore
    } finally {
      if (generation.current === mine) setLoading(false);
    }
  }, [buildParams, cursor, loadedFor, loading]);

  // Re-fetch from scratch when filter changes (開いたとき・戻ったときの一覧は、もう読んである)
  useEffect(() => {
    generation.current++;
    if (loadedFor === buildParams().toString()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    reloading.current = true;
    setLoading(true);
    (async () => {
      const params = buildParams();
      try {
        const res = await fetch(`/api/gallery?${params}`);
        const data = await res.json();
        if (cancelled) return;
        setLoadedFor(params.toString());
        setItems(data.items);
        setCursor(data.nextCursor);
      } catch {
        // Ignore
      } finally {
        if (!cancelled) {
          reloading.current = false;
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      reloading.current = false;
    };
  }, [buildParams, retry]);

  // Infinite scroll
  useEffect(() => {
    const el = observerRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMore();
      },
      { rootMargin: "200px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore]);

  // ビューアは履歴を 1 つ積んで開く。戻る (Android の戻る・iOS のスワイプバック) で閉じるため。
  // 積んだかどうかは ref で覚える: 企画への追加 (Server Action) の後は Next が履歴の state を書き換えるので、
  // history.state の目印は当てにならない
  const pushedHistory = useRef(false);
  const openViewer = useCallback((i: number) => {
    window.history.pushState({ akashicGalleryViewer: true }, "");
    pushedHistory.current = true;
    setLightbox(i);
  }, []);
  const closeViewer = useCallback(() => {
    if (pushedHistory.current) {
      window.history.back(); // popstate で閉じる
    } else {
      setLightbox(null);
    }
  }, []);
  const viewerOpen = lightbox !== null;
  useEffect(() => {
    if (!viewerOpen) return;
    const onPop = () => {
      pushedHistory.current = false;
      setLightbox(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [viewerOpen]);

  // スライドショーもビューアと同じく履歴を 1 つ積んで開き、戻るで閉じる
  const [slideshowQuery, setSlideshowQuery] = useState<string | null>(null);
  const slideshowPushed = useRef(false);
  const openSlideshow = useCallback(() => {
    // 押したその場で動画・音声の要素を触っておく (iOS は操作の外で音付きの再生をさせない)
    unlockSlideshowMedia();
    window.history.pushState({ akashicGallerySlideshow: true }, "");
    slideshowPushed.current = true;
    setSlideshowQuery(buildParams().toString());
  }, [buildParams]);
  const closeSlideshow = useCallback(() => {
    if (slideshowPushed.current) window.history.back();
    else setSlideshowQuery(null);
  }, []);
  const slideshowOpen = slideshowQuery !== null;
  useEffect(() => {
    if (!slideshowOpen) return;
    const onPop = () => {
      slideshowPushed.current = false;
      setSlideshowQuery(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [slideshowOpen]);

  // 「坂井新奈は写っていない」(ビューア)。押したらその場で一覧から外し、数秒「取り消す」を出す
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback((n: { text: string; undo?: () => void }, ms = 8000) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(n);
    noticeTimer.current = setTimeout(() => setNotice(null), ms);
  }, []);
  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  const markNotNina = useCallback(
    async (target: GalleryItem, scope: NotNinaScope) => {
      // 元動画ごと (asset) なら同じアセットの項目 (同じ動画の切り抜き) をまとめて外す。clip はその切り抜きだけ
      const hit = (it: GalleryItem) => (scope === "clip" ? it.id === target.id : it.assetId === target.assetId);
      const removed: { index: number; item: GalleryItem }[] = [];
      itemsRef.current.forEach((it, index) => {
        if (hit(it)) removed.push({ index, item: it });
      });
      setItems((prev) => prev.filter((it) => !hit(it)));
      const left = itemsRef.current.length - removed.length;
      if (left === 0) closeViewer();
      else setLightbox((i) => (i === null ? i : Math.min(left - 1, Math.max(0, i - removed.filter((r) => r.index < i).length))));
      const restore = () =>
        setItems((prev) => {
          const next = [...prev];
          for (const r of removed) next.splice(Math.min(r.index, next.length), 0, r.item);
          return next;
        });
      if (scope === "clip") {
        const fileId = target.id.replace(/^clip:/, "");
        const res = await setGalleryClipNinaAbsent(fileId, true).catch(() => ({ error: "保存できませんでした" }));
        if (res.error) {
          restore();
          showNotice({ text: res.error });
          return;
        }
        showNotice({
          text: "この切り抜きを「写っていない」にしました",
          undo: async () => {
            setNotice(null);
            const r = await setGalleryClipNinaAbsent(fileId, false).catch(() => ({ error: "取り消せませんでした" }));
            if (r.error) {
              showNotice({ text: r.error });
              return;
            }
            restore();
            showNotice({ text: "取り消しました" }, 3000);
          },
        });
        return;
      }
      const res = await markGalleryNinaAbsent(target.assetId).catch(() => ({ error: "保存できませんでした" }) as { error: string; undo?: NinaAbsentUndo });
      if (res.error || !res.undo) {
        restore();
        showNotice({ text: res.error ?? "保存できませんでした" });
        return;
      }
      const undo = res.undo;
      showNotice({
        text: target.clip ? "元動画ごと「写っていない」にしました" : "「写っていない」にしました",
        undo: async () => {
          setNotice(null);
          const r = await undoGalleryNinaAbsent(target.assetId, undo).catch(() => ({ error: "取り消せませんでした" }));
          if (r.error) {
            showNotice({ text: r.error });
            return;
          }
          restore();
          showNotice({ text: "取り消しました" }, 3000);
        },
      });
    },
    [closeViewer, showNotice]
  );

  const hasBlog = !!filterOptions.blogEntityId;
  const hasTalk = !!filterOptions.talkEntityId;
  const visibleChips = FILTER_CHIPS.filter((c) => {
    if (c.key === "blog") return hasBlog;
    if (c.key === "talk") return hasTalk;
    return true;
  });

  return (
    <>
      {/* Filter chips */}
      <div className="tap-scope mb-3 -mx-4 px-4 flex gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] md:mx-0 md:px-0 md:flex-wrap">
        <button
          type="button"
          onClick={openSlideshow}
          disabled={items.length === 0}
          title="今の絞り込みを順番かランダムで流し続ける"
          className="chip shrink-0 text-teal-600 disabled:opacity-40"
        >
          <MonitorPlay size={15} />
          スライドショー
        </button>
        <span aria-hidden className="mx-1 my-1.5 w-px shrink-0 bg-slate-300" />
        {entityId && (
          <>
            <button
              type="button"
              onClick={() => setFaceOnly((v) => !v)}
              aria-pressed={faceOnly}
              title={faceOnly ? "顔認識で判定したものだけ表示中 (押すとタグの付いたものすべて)" : "タグの付いたものすべてを表示中 (押すと顔認識で判定したものだけ)"}
              className="chip shrink-0"
            >
              <ScanFace size={15} />
              顔認識
            </button>
            <span aria-hidden className="mx-1 my-1.5 w-px shrink-0 bg-slate-300" />
          </>
        )}
        {visibleChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            onClick={() => setFilter(chip.key)}
            aria-pressed={filter === chip.key}
            className="chip shrink-0"
          >
            {chip.label}
          </button>
        ))}
      </div>

      {loading && items.length === 0 ? (
        <div className="py-16 flex justify-center">
          <Loader2 size={24} className="animate-spin text-slate-400" />
        </div>
      ) : items.length === 0 ? (
        <div className="text-center py-16 text-slate-400">
          <p>画像がありません</p>
        </div>
      ) : (
        <MonthGrid items={items} onOpen={openViewer} />
      )}

      {/* Load more trigger */}
      <div ref={observerRef} className="py-8 flex justify-center">
        {loading && items.length > 0 && <Loader2 size={20} className="animate-spin text-slate-400" />}
      </div>

      {lightbox !== null && items[lightbox] && (
        <GalleryViewer
          items={items}
          index={lightbox}
          onIndexChange={setLightbox}
          onClose={closeViewer}
          onNearEnd={loadMore}
          editableDossiers={editableDossiers}
          onNotNina={canEdit ? markNotNina : undefined}
        />
      )}

      {notice && (
        <div
          role="status"
          className="fixed inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-[60] flex justify-center px-4 pointer-events-none"
        >
          <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-slate-950/95 text-white text-sm pl-5 pr-2 py-2 shadow-lg ring-1 ring-white/10">
            <span>{notice.text}</span>
            {notice.undo && (
              <button
                type="button"
                onClick={notice.undo}
                className="min-h-10 rounded-full bg-white/15 px-4 font-medium active:bg-white/30 [@media(hover:hover)]:hover:bg-white/25"
              >
                取り消す
              </button>
            )}
          </div>
        </div>
      )}

      {slideshowQuery !== null && <GallerySlideshow filterQuery={slideshowQuery} faceEntityId={entityId ?? null} onClose={closeSlideshow} />}
    </>
  );
}

/**
 * 月ごとのサムネイルの一覧。ビューアで写真を送るたびに親が描き直されても、
 * items が変わらなければ何千枚のタイルを描き直さない
 */
const MonthGrid = memo(function MonthGrid({
  items,
  onOpen,
}: {
  items: GalleryItem[];
  onOpen: (index: number) => void;
}) {
  const groups = groupByMonth(items);
  const indexById = new Map(items.map((it, i) => [it.id, i]));
  return (
    // スマホでは左右の余白を詰めて端まで写真を並べる (写真アプリと同じ)
    <div className="-mx-4 md:mx-0 space-y-4 md:space-y-8">
      {[...groups.entries()].map(([month, groupItems]) => (
        // 画面外の月は描画を省く (枚数が増えてもスクロールが重くならない)
        <section key={month} className="[content-visibility:auto] [contain-intrinsic-size:auto_320px]">
          <h2 className="text-sm font-semibold text-slate-600 sticky top-0 z-[1] px-4 md:px-0 py-1.5 mb-1 md:mb-3 bg-slate-50/85 backdrop-blur-md">
            {month}
          </h2>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-0.5 md:gap-1.5">
            {groupItems.map((item) => {
              const idx = indexById.get(item.id) ?? 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-gallery-tile
                  data-scroll-key={item.id}
                  onClick={() => onOpen(idx)}
                  aria-label={`${item.title || "写真を開く"}${item.replaced ? "（前の写真）" : ""}`}
                  className="aspect-square overflow-hidden md:rounded bg-slate-200 relative transition-[opacity,transform] duration-150 active:opacity-70 [@media(hover:hover)]:hover:opacity-85 [-webkit-touch-callout:none]"
                >
                  {item.thumbnailUrl && (
                    <img
                      src={item.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      className="w-full h-full object-cover"
                    />
                  )}
                  {item.replaced && <ReplacedBadge className="absolute bottom-1 left-1" />}
                  {item.kind === "video" && (
                    <span className="absolute bottom-1 right-1 flex items-center gap-0.5 bg-black/55 text-white text-[0.72rem] leading-none px-1.5 py-1 rounded-full">
                      <Play size={10} className="fill-current" />
                      {item.clip ? "切り抜き" : "動画"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
});
