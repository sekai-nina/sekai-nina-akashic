"use client";

import { MomentLink } from "@/components/moment-link";
import { rangeText } from "@/lib/look-back/media-time";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronsDownUp, ChevronsUpDown, ExternalLink, FileText, Image as ImageIcon, Link2, Loader2, Play, Plus, Search } from "lucide-react";
import { MaterialBody, TweetBody, ZoomImage } from "@/components/material-preview";
import { ReplacedBadge, ReplacedNote } from "@/components/replaced-photo";
import { footnoteRefsInBody } from "@/lib/articles/footnotes";
import type { WatchNoteGroup } from "@/lib/domain/watch-notes";
import { linkUrls, materialDate, talkFlows, tweetIdOf } from "@/lib/material/preview";
import { ASSET_KIND_LABELS, cn } from "@/lib/utils";
import { useStudio } from "../studio-context";
import { pickMaterialSource, type MaterialSourceRef } from "./material-source";
import type { StudioInsert, StudioMaterial } from "./materials-pane";
import type { WatchTarget } from "./watch-tab";

/** これより多い企画 (ミーグリ・ライブなど) は、切る行数を減らし、小さい画像を文の横に置く */
const DENSE_FROM = 16;

/** 1 つのアイテムに貼った URL のうち、畳んでいるときに出す数 */
const CLOSED_LINKS = 3;

/** 企画の素材 (アイテム) の中身と、記事の出典との対応 */
export function DossierMaterials({
  dossierId,
  articleId,
  items,
  sources,
  editable,
  insert,
  notes,
  onWatch,
  onSearch,
}: {
  dossierId: string;
  articleId: string | null;
  items: StudioMaterial[];
  sources: MaterialSourceRef[];
  editable: boolean;
  insert: StudioInsert;
  /** 見返しメモ (動画のカードに、場面の時刻と字幕を出す) */
  notes: WatchNoteGroup[] | null;
  onWatch: (target: WatchTarget) => void;
  /** 検索タブへ (器の無い企画だけ。素材が少ないときの入口) */
  onSearch: (() => void) | null;
}) {
  const studio = useStudio();
  const editor = studio?.editor ?? null;
  const activeNo = studio?.activeNo ?? null;
  const used = useMemo(() => new Set(footnoteRefsInBody(editor?.body ?? "")), [editor?.body]);
  const listRef = useRef<HTMLUListElement>(null);
  // 「まとめて開く」の状態と、そこから 1 枚ずつ変えたもの
  const [fold, setFold] = useState<{ all: boolean; except: ReadonlySet<string> }>({ all: false, except: new Set() });
  const setOpen = (id: string, open: boolean) =>
    setFold((f) => {
      const except = new Set(f.except);
      if (open === f.all) except.delete(id);
      else except.add(id);
      return { ...f, except };
    });
  const dense = items.length >= DENSE_FROM && !fold.all;
  const flows = useMemo(() => talkFlows(items), [items]);
  const excerptLabels = useMemo(() => labelExcerpts(items), [items]);
  const scenes = useMemo(() => new Map((notes ?? []).map((g) => [g.assetId, g.notes])), [notes]);
  // 同じ動画を何度も入れていても、場面は最初の 1 枚にだけ出す
  const firstOfAsset = useMemo(() => {
    const first = new Map<string, string>();
    for (const i of items) if (i.asset && !first.has(i.asset.id)) first.set(i.asset.id, i.id);
    return first;
  }, [items]);

  // 本文で ^[n] にカーソルを置いた・[n] を押したら、その素材まで送る
  useEffect(() => {
    if (activeNo == null) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-source-no="${activeNo}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeNo]);

  const card = (item: StudioMaterial, inFlow: boolean) => {
    const source = item.asset ? pickMaterialSource(item, sources) : null;
    const no = source ? source.sourceNo ?? editor?.numbered[source.id] ?? null : null;
    const active = no != null && no === activeNo;
    const open = fold.all !== fold.except.has(item.id);
    const image = <MaterialImage item={item} small={dense && !open} />;
    const beside = dense && !open;
    const own = item.asset && firstOfAsset.get(item.asset.id) === item.id ? scenes.get(item.asset.id) : undefined;
    return (
      <li
        key={item.id}
        data-source-no={no ?? undefined}
        className={cn(
          "text-sm transition-colors", inFlow ? "py-2" : "py-4",
          active && "bg-amber-100/60"
        )}
      >
        <div className={beside ? "flex gap-2" : undefined}>
          {beside && image}
          <div className="min-w-0 flex-1">
            <MaterialHead item={item} inFlow={inFlow} />
            {!beside && image}
            {item.asset?.replacedBy && <ReplacedNote now={item.asset.replacedBy} className="mt-1" />}
            <MaterialContent
              item={item}
              excerptLabel={excerptLabels.get(item.id)}
              scenes={own}
              dense={dense}
              open={open}
              onOpenChange={(open) => setOpen(item.id, open)}
              onSeek={
                item.asset?.watchable
                  ? (sec) => onWatch({ assetId: item.asset!.id, title: item.caption || item.asset!.title, startAt: sec, nonce: Date.now() })
                  : undefined
              }
            />
            {item.asset?.watchable && (
              <button
                type="button"
                onClick={() => onWatch({ assetId: item.asset!.id, title: item.caption || item.asset!.title })}
                className="chip mt-2"
              >
                <Play size={10} /> 動画を見る
              </button>
            )}
            {(articleId || insert.unsaved) && item.asset && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {!articleId ? null : no != null ? (
                  <button
                    type="button"
                    onClick={() => studio?.setActiveNo(active ? null : no)}
                    title="本文と出典で光らせる"
                    className={cn("inline-flex min-h-6 items-center text-xs font-semibold", used.has(no) ? "text-indigo-700" : "text-orange-700")}
                  >
                    ^[{no}] {used.has(no) ? "本文で使用" : "本文で未使用"}
                  </button>
                ) : source ? (
                  <span className="text-xs font-semibold text-amber-800">未反映の出典</span>
                ) : (
                  <span className="text-xs text-slate-500">出典なし</span>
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
                    className="chip chip-tag ml-auto disabled:opacity-50"
                  >
                    {insert.pendingKey === item.id ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
                    {no != null ? `^[${no}] を挿入` : source ? "番号を付けて挿入" : "出典にして挿入"}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h2 className="label !mb-0">企画の素材 {items.length}</h2>
        <Link href={`/studio/${dossierId}/materials`} className="text-xs text-slate-500 hover:underline">
          並べ替え・メモは企画で →
        </Link>
      </div>
      {items.length > 1 && (
        <button
          type="button"
          onClick={() => setFold({ all: !fold.all, except: new Set() })}
          className="inline-flex min-h-6 items-center gap-1 text-xs text-indigo-700 hover:underline"
        >
          {fold.all ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
          {fold.all ? "まとめて閉じる" : "まとめて開く"}
        </button>
      )}
      {!articleId && !insert.unsaved && items.length > 0 && (
        <p className="text-xs text-slate-500">記事を作ると、ここから本文に ^[n] を入れられます</p>
      )}
      {articleId && editor?.merging && (
        <p className="text-xs text-indigo-700">素材を本文に入れる途中は挿入できません（保存か取り消しの後で）</p>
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
            <span className="block text-xs text-indigo-800/80">題・日付・うろ覚えの言葉で探し、動画は「▶ 動画を見る」で作業台の中で再生して、場面を時刻つきの出典にできます</span>
          </span>
        </button>
      )}
      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center text-xs text-slate-500">
          素材はまだありません。{onSearch ? "上の「探す」から入れられます" : "「検索」のタブで探して入れられます"}
        </div>
      ) : (
        <ul ref={listRef} className="divide-y divide-slate-200 border-t border-slate-200">
          {flows.flatMap((flow) =>
            flow.head ? [
              <li key={flow.items[0].id} className="py-4">
                <h3 className="text-xs font-semibold text-slate-600">
                  {flow.head.speaker}のトーク <span className="font-normal text-slate-500">{flow.head.day}・{flow.items.length} 件</span>
                </h3>
                <ul>{flow.items.map((i) => card(i, true))}</ul>
              </li>,
            ] : flow.items.map((i) => card(i, false))
          )}
        </ul>
      )}
    </div>
  );
}

/** 同じアセットを抜粋ごとに何度も入れているとき、いくつ目の抜粋か (「抜粋 2/3」) */
function labelExcerpts(items: StudioMaterial[]): Map<string, string> {
  const byAsset = new Map<string, string[]>();
  for (const i of items) if (i.asset && i.excerpt) byAsset.set(i.asset.id, [...(byAsset.get(i.asset.id) ?? []), i.id]);
  return new Map([...byAsset.values()].flatMap((ids) => (ids.length > 1 ? ids.map((id, n) => [id, `抜粋 ${n + 1}/${ids.length}`] as const) : [])));
}

/** 種類・日付・題。続けて読むトークの中では、人と日付は上に出ているので時刻だけ */
function MaterialHead({ item, inFlow }: { item: StudioMaterial; inFlow: boolean }) {
  const { asset } = item;
  const date = materialDate(asset?.date ?? null);
  const urls = linkUrls(item.externalUrl);
  const Icon = item.kind === "external_link" ? Link2 : item.kind === "external_image" || asset?.kind === "image" ? ImageIcon : FileText;
  const custom = item.caption && item.caption !== asset?.title ? item.caption : "";
  if (inFlow && asset) {
    return (
      <div className="flex items-baseline gap-1.5 text-xs text-slate-500">
        <Link href={`/assets/${asset.id}`} target="_blank" title={asset.title} className="shrink-0 font-medium tabular-nums hover:underline">
          {date?.time}
        </Link>
        {custom && <span className="min-w-0 break-words text-slate-800">{custom}</span>}
      </div>
    );
  }
  return (
    <div className="min-w-0">
      <div className="meta flex items-center gap-1">
        <Icon size={10} />
        <span>
          {asset
            ? `${ASSET_KIND_LABELS[asset.kind] ?? asset.kind}${date ? ` · ${date.day}` : ""}`
            : item.kind === "external_link"
              ? "外部リンク"
              : item.kind === "external_image"
                ? "外部画像"
                : "見えない素材"}
        </span>
      </div>
      <div className="font-semibold leading-normal line-clamp-2">
        {asset ? (
          <Link href={`/assets/${asset.id}`} target="_blank" className="hover:underline">
            {item.caption || asset.title || "(無題)"}
          </Link>
        ) : urls.length === 1 ? (
          <a href={urls[0]} target="_blank" rel="noreferrer" className="hover:underline inline-flex items-center gap-0.5">
            {item.caption || (tweetIdOf(urls[0]) ? "X のポスト" : urls[0])}
            <ExternalLink size={10} className="shrink-0" />
          </a>
        ) : (
          item.caption || (urls.length ? `リンク ${urls.length} 件` : "(無題)")
        )}
      </div>
    </div>
  );
}

/** 一覧に出す画像。サムネイルが無くても元の画像には落とさない (Drive の元画像は関数が中継するので、押したときだけ読む) */
const imageOf = ({ asset, imageUrl }: StudioMaterial) => asset?.thumbnailUrl ?? imageUrl;

function MaterialImage({ item, small }: { item: StudioMaterial; small: boolean }) {
  const src = imageOf(item);
  if (!src) return null;
  return (
    <div className={cn("relative w-fit", small ? "shrink-0" : "mt-1")}>
      <ZoomImage src={src} fullSrc={item.fullImageUrl} alt={item.caption || item.asset?.title || "外部画像"} className={small ? "h-20 w-20 bg-slate-100 object-cover object-center" : "h-40"} />
      {item.asset?.replacedBy && <ReplacedBadge className="absolute bottom-1 left-1" />}
    </div>
  );
}

function MaterialContent({
  item,
  excerptLabel,
  scenes,
  dense,
  open,
  onOpenChange,
  onSeek,
}: {
  item: StudioMaterial;
  excerptLabel?: string;
  scenes?: WatchNoteGroup["notes"];
  dense: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSeek?: (sec: number) => void;
}) {
  const { asset } = item;
  const urls = linkUrls(item.externalUrl);
  const tweetByUrl = new Map(item.tweets.map((t) => [tweetIdOf(t.url), t]));
  const { mediaStartSec: start, mediaEndSec: end } = item;
  return (
    <>
      {asset &&
        start !== null &&
        (onSeek ? (
          <button type="button" onClick={() => onSeek(start)} title="この時刻から見る" className="mt-1 inline-flex min-h-6 items-center gap-1 text-xs font-bold tabular-nums text-teal-700 hover:underline">
            <Play size={10} fill="currentColor" aria-hidden /> {rangeText({ start, end })}
          </button>
        ) : (
          <MomentLink assetId={asset.id} start={start} end={end} className="mt-1 text-xs" />
        ))}
      <MaterialBody
        assetId={asset?.id ?? null}
        preview={item.preview}
        excerpt={item.excerpt}
        excerptLabel={excerptLabel}
        note={item.note}
        scenes={scenes}
        onSeek={onSeek}
        dense={dense}
        open={open}
        onOpenChange={onOpenChange}
        emptyText={!asset || imageOf(item) ? null : asset.kind === "image" ? "一覧用の画像がまだありません（題を押すと開けます）" : "文・説明・字幕はまだありません"}
      />
      {(open ? urls : urls.slice(0, CLOSED_LINKS)).map((url) => {
        const tweet = tweetByUrl.get(tweetIdOf(url));
        if (!tweet && urls.length === 1) return null;
        return (
          <div key={url} className={urls.length > 1 ? "mt-1.5 border-t border-slate-100 pt-1" : undefined}>
            {urls.length > 1 && (
              <a href={url} target="_blank" rel="noreferrer" className="block text-xs text-indigo-700 line-clamp-1 break-all hover:underline">
                {url}
              </a>
            )}
            {tweet && <TweetBody tweet={tweet} dense={dense} open={open} />}
          </div>
        );
      })}
      {urls.length > CLOSED_LINKS && (
        <button type="button" aria-expanded={open} onClick={() => onOpenChange(!open)} className="mt-1 min-h-6 text-xs text-indigo-700 hover:underline">
          {open ? "リンクを閉じる" : `ほか ${urls.length - CLOSED_LINKS} 件のリンク`}
        </button>
      )}
    </>
  );
}
