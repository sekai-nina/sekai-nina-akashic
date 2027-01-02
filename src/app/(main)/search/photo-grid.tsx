"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { Play } from "lucide-react";
import { AddToDossier } from "@/components/add-to-dossier";
import { FitanPick } from "@/components/fitan/pick";
import { ReplacedBadge } from "@/components/replaced-photo";
import { SendToStudio } from "@/components/send-to-studio";
import type { AssetDossierMembership } from "@/lib/domain/dossiers";
import { ASSET_KIND_LABELS, cn } from "@/lib/utils";
import { smallThumb, type PhotoSize } from "./look";
import { KindLabel, MembershipBadges } from "./result-parts";
import { usePhotoSize } from "./use-look";

export interface PhotoItem {
  id: string;
  title: string;
  kind: string;
  date: string;
  thumb: string | null;
  membership?: AssetDossierMembership;
  /** 公式のブログで別の写真に差し替わった、前の写真 */
  replaced?: boolean;
}

/** 列の数は 1 ページの件数 (60) を割り切れる数にして、最後の段を半端にしない */
const COLUMNS: Record<PhotoSize, string> = {
  s: "grid-cols-5 gap-1 sm:grid-cols-6 md:grid-cols-10 md:gap-1.5",
  m: "grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 md:gap-3",
  l: "grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4",
};

/** 「2026年11月28日」を「2026/11/28」に。3 列のスマホで 2 行に折れないように */
const shortDate = (date: string) => date.replace(/[年月]/g, "/").replace("日", "");

export function PhotoGrid({ id, items, initialSize, dossiers }: { id: string; items: PhotoItem[]; initialSize: PhotoSize; dossiers: { id: string; title: string }[] }) {
  const size = usePhotoSize(initialSize);
  return (
    <div id={id} className={cn("grid", COLUMNS[size])}>
      {items.map((item) => (
        <PhotoCard key={item.id} item={item} size={size} dossiers={dossiers} />
      ))}
    </div>
  );
}

function PhotoCard({ item, size, dossiers }: { item: PhotoItem; size: PhotoSize; dossiers: { id: string; title: string }[] }) {
  const kindLabel = ASSET_KIND_LABELS[item.kind] ?? item.kind;
  return (
    <div data-result={item.id} className={cn("card group relative overflow-hidden", size === "s" && "rounded-md")}>
      <Link href={`/assets/${item.id}`} className="block" title={size === "s" ? `${item.title}\n${kindLabel}・${item.date}` : undefined}>
        <div className="relative">
          {item.thumb ? (
            <Photo url={item.thumb} video={item.kind === "video"} size={size} alt={item.title} />
          ) : (
            <div className="meta flex aspect-[4/5] w-full items-center justify-center bg-slate-100">{kindLabel}</div>
          )}
          {/* 右上は「企画に追加」のボタンが出るので左下に置く */}
          {size === "s" && item.replaced && <ReplacedBadge className="absolute bottom-0.5 left-0.5" />}
          {size !== "s" && (
            <div className={cn("absolute flex flex-wrap gap-1", size === "m" ? "bottom-1 left-1" : "bottom-2 left-2", size === "m" && (item.kind === "video" ? "right-8" : "right-1"))}>
              {item.replaced && <ReplacedBadge />}
              <MembershipBadges membership={item.membership} overlay />
            </div>
          )}
          {/* 大は下の「動画」の文字で分かる */}
          {size !== "l" && item.kind === "video" && (
            <span className={cn("absolute flex items-center justify-center rounded-full bg-slate-950/75 text-white", size === "s" ? "bottom-1 right-1 h-5 w-5" : "bottom-1.5 right-1.5 h-6 w-6")}>
              <Play aria-hidden size={size === "s" ? 10 : 12} fill="currentColor" />
              <span className="sr-only">動画</span>
            </span>
          )}
        </div>
        {size !== "s" && (
          <div className={size === "m" ? "p-1.5 md:p-2" : "p-3"}>
            <p className={cn("line-clamp-2 font-semibold", size === "m" ? "text-xs leading-snug" : "text-sm")}>{item.title}</p>
            <p className={cn("flex flex-wrap items-baseline gap-x-2", size === "m" ? "mt-0.5 leading-snug" : "mt-1")}>
              {/* スマホの中は幅が無い。動画は画像の印で分かる */}
              <KindLabel kind={item.kind} className={size === "m" ? "max-md:hidden" : undefined} />
              <span className={cn("meta", size === "m" && "text-xs")}>{size === "m" ? shortDate(item.date) : item.date}</span>
            </p>
          </div>
        )}
      </Link>
      <FitanPick id={item.id} title={item.title} onPhoto className="absolute left-0 top-0" />
      {/* 小は探すための並び。ボタンを重ねると写真が隠れて押し間違えるので、開いた先で入れる */}
      {size !== "s" && dossiers.length > 0 && (
        // ホバーで出すのはマウスのある端末だけ。スマホはホバーが無いので常に出す
        <div
          className={cn(
            "absolute right-2 top-2 max-md:right-0 max-md:top-0 flex items-center gap-1 max-md:gap-0 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100",
            // 3 列だと横に 2 つ並べた幅で写真の上が埋まる
            size === "m" && "max-md:flex-col max-md:items-end"
          )}
        >
          <SendToStudio assetId={item.id} caption={item.title} />
          <AddToDossier assetId={item.id} dossiers={dossiers} defaultCaption={item.title} />
        </div>
      )}
    </div>
  );
}

/**
 * 小と中は横 200px の画像 (約 6KB。640px のものは約 46KB)。
 * 横長の写真は縦の画素が足りずにぼやけるので、中では 640px に替える (動画は 640px でも約 8KB なので初めから)
 */
function Photo({ url, video, size, alt }: { url: string; video: boolean; size: PhotoSize; alt: string }) {
  const small = smallThumb(url);
  const [wide, setWide] = useState(false);
  const [missing, setMissing] = useState(false);
  const full = !small || missing || size === "l" || (size === "m" && (video || wide));

  const check = (img: HTMLImageElement) => {
    // 200px のものは、まれに無い (`src/cli/backfill-blog-images.ts` は 640px だけを置く)
    if (img.naturalWidth === 0) setMissing(true);
    else if (img.naturalWidth > img.naturalHeight) setWide(true);
  };
  // 画面が動き出す前に読み終わった・失敗した画像は、onLoad も onError も来ない
  const ref = useCallback((img: HTMLImageElement | null) => {
    if (img?.complete && img.currentSrc) check(img);
  }, []);

  return (
    <img
      ref={ref}
      loading="lazy"
      src={full ? url : small}
      alt={alt}
      onLoad={(e) => check(e.currentTarget)}
      onError={() => setMissing(true)}
      className="aspect-[4/5] w-full object-cover"
    />
  );
}
