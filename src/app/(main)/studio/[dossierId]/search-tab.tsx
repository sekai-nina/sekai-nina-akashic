"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Check, FolderPlus, Loader2, Play, Plus, Search, X } from "lucide-react";
import { addAssetToDossierAction } from "@/app/(main)/dossiers/actions";
import { FoldingMaterial, ZoomImage } from "@/components/material-preview";
import { ASSET_KIND_LABELS } from "@/lib/utils";
import { pickMaterialSource, type MaterialSourceRef } from "./material-source";
import { studioSearchAction, type StudioSearchFilters, type StudioSearchItem } from "./actions";
import type { StudioSearchDefaults } from "./search-defaults";
import type { StudioInsert, StudioMaterial } from "./materials-pane";
import type { WatchTarget } from "./watch-tab";

/**
 * 作業台の検索タブ。検索ページと同じ検索で探し、「＋素材に」で企画へ、「＋本文に」で本文のカーソル位置に ^[n] を入れる
 * (本文に入れたものは出典になり、企画にも写る #337)。絞り込みの細かい条件は検索ページで。
 * おでかけは既定で「同じ時期・本人か同行者」に絞る (`defaults`)。条件は押して外せる (外すと今の語で引き直す)
 */
export function SearchTab({
  dossierId,
  articleId,
  sources,
  items,
  editable,
  insert,
  load = studioSearchAction,
  defaults = null,
  onWatch,
  autoFocus = false,
}: {
  dossierId: string;
  articleId: string | null;
  sources: MaterialSourceRef[];
  items: StudioMaterial[];
  editable: boolean;
  insert: StudioInsert;
  load?: typeof studioSearchAction;
  /** 既定の絞り込み (おでかけ: 同じ時期・同行者) */
  defaults?: StudioSearchDefaults | null;
  /** 動画の結果の「▶ 動画を見る」 */
  onWatch?: (target: WatchTarget) => void;
  /** 素材が無い企画で開いたら、すぐ打てるように */
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  const hasPeriod = !!(defaults?.dateFrom && defaults?.dateTo);
  const [usePeriod, setUsePeriod] = useState(hasPeriod);
  const [people, setPeople] = useState<Set<string>>(new Set(defaults?.people.map((p) => p.id) ?? []));
  const filters = (): StudioSearchFilters => ({
    ...(usePeriod && hasPeriod ? { dateFrom: defaults!.dateFrom, dateTo: defaults!.dateTo } : {}),
    ...(people.size ? { personIds: [...people] } : {}),
  });
  const [result, setResult] = useState<{ q: string; filters: StudioSearchFilters; items: StudioSearchItem[]; total: number; hasMore: boolean; page: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [, startAdd] = useTransition();
  const inDossier = new Set(items.flatMap((i) => (i.asset ? [i.asset.id] : [])));

  function run(page: number, override?: StudioSearchFilters) {
    const query = page === 1 ? q.trim() : result?.q ?? "";
    // 「もっと見る」は最初に引いたときの条件で続ける
    const f = page === 1 ? (override ?? filters()) : (result?.filters ?? {});
    if (!query) return;
    setError(null);
    startSearch(async () => {
      try {
        const res = await load(query, page, f);
        setResult((prev) => ({
          q: query,
          filters: f,
          total: res.total,
          hasMore: res.hasMore,
          page,
          items: page === 1 || !prev ? res.items : [...prev.items, ...res.items.filter((x) => !prev.items.some((p) => p.assetId === x.assetId))],
        }));
      } catch (e) {
        setError(e instanceof Error ? e.message : "検索できませんでした");
      }
    });
  }

  /** 条件を変えたら、今の語で引き直す */
  function rerun(next: { usePeriod?: boolean; people?: Set<string> }) {
    const period = next.usePeriod ?? usePeriod;
    const ppl = next.people ?? people;
    const f: StudioSearchFilters = {
      ...(period && hasPeriod ? { dateFrom: defaults!.dateFrom, dateTo: defaults!.dateTo } : {}),
      ...(ppl.size ? { personIds: [...ppl] } : {}),
    };
    if (q.trim()) run(1, f);
  }

  function addToDossier(item: StudioSearchItem) {
    setAdding(item.assetId);
    setError(null);
    startAdd(async () => {
      try {
        await addAssetToDossierAction(dossierId, item.assetId, { caption: item.title });
        setAdded((prev) => new Set([...prev, item.assetId]));
      } catch (e) {
        setError(e instanceof Error ? e.message : "企画に入れられませんでした");
      } finally {
        setAdding(null);
      }
    });
  }

  return (
    <div className="space-y-2">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(1);
        }}
        className="flex gap-1"
      >
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="題・うろ覚えの言葉で検索 (本文・題)"
          autoFocus={autoFocus}
          aria-label="素材を検索"
          className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-400"
        />
        <button type="submit" disabled={searching || !q.trim()} className="shrink-0 rounded-full bg-slate-900 px-2 text-white disabled:opacity-50" aria-label="検索">
          {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
        </button>
      </form>
      {defaults && (hasPeriod || defaults.people.length > 0) && (
        <div className="flex flex-wrap items-center gap-1 text-[0.72rem]">
          <span className="text-slate-500">絞り込み (押すと外す):</span>
          {hasPeriod && (
            <Chip
              on={usePeriod}
              label={`時期 ${defaults.dateFrom!.slice(5).replace("-", "/")}〜${defaults.dateTo!.slice(5).replace("-", "/")}`}
              onToggle={() => {
                setUsePeriod(!usePeriod);
                rerun({ usePeriod: !usePeriod });
              }}
            />
          )}
          {defaults.people.length > 0 && <span className="text-slate-500">本人か</span>}
          {defaults.people.map((p) => (
            <Chip
              key={p.id}
              on={people.has(p.id)}
              label={p.name}
              onToggle={() => {
                const next = new Set(people);
                if (next.has(p.id)) next.delete(p.id);
                else next.add(p.id);
                setPeople(next);
                rerun({ people: next });
              }}
            />
          ))}
        </div>
      )}
      {error && <p className="text-[0.72rem] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">{error}</p>}
      {result && (
        <p className="text-[0.72rem] text-slate-500">
          「{result.q}」{result.filters.dateFrom ? "・同じ時期" : ""}
          {result.filters.personIds?.length ? "・本人か同行者" : ""} {result.total.toLocaleString("ja-JP")} 件
          <Link href={`/search?q=${encodeURIComponent(result.q)}${result.filters.dateFrom ? `&dateFrom=${result.filters.dateFrom}&dateTo=${result.filters.dateTo}` : ""}`} target="_blank" className="ml-2 hover:underline">
            検索ページで絞り込む →
          </Link>
        </p>
      )}
      <ul className="space-y-2">
        {result?.items.map((item) => {
          const source = pickMaterialSource({ asset: { id: item.assetId }, excerpt: "" }, sources);
          const isIn = inDossier.has(item.assetId) || added.has(item.assetId);
          return (
            <li key={item.assetId} className="rounded-lg border border-slate-200 bg-white p-2 text-xs">
              <div className="flex gap-2">
                {item.thumbnailUrl && (
                  <div className="shrink-0">
                    <ZoomImage src={item.thumbnailUrl} fullSrc={item.fullImageUrl} alt={item.title} className="h-20 w-20 bg-slate-100 object-cover object-center" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-[0.72rem] text-slate-400">
                    {ASSET_KIND_LABELS[item.kind] ?? item.kind}
                    {item.date ? ` · ${item.date.slice(0, 10)}` : ""}
                  </div>
                  <Link href={`/assets/${item.assetId}`} target="_blank" className="font-medium text-slate-800 line-clamp-2 break-all hover:underline">
                    {item.title || "(無題)"}
                  </Link>
                </div>
              </div>
              {item.reason && <p className="mt-1 break-all text-[0.72rem] text-slate-500">{item.reason}</p>}
              <FoldingMaterial assetId={item.assetId} preview={item.preview} excerpt={item.excerpt} excerptLabel="見つかった所" bare dense />
              {item.watchable && onWatch && (
                <button
                  type="button"
                  onClick={() => onWatch({ assetId: item.assetId, title: item.title })}
                  className="mt-1.5 inline-flex items-center gap-0.5 rounded-full bg-indigo-600 px-2 py-0.5 text-[0.72rem] text-white hover:bg-indigo-700"
                >
                  <Play size={10} /> 動画を見る
                </button>
              )}
              {editable && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {isIn ? (
                    <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[0.72rem] text-emerald-700">
                      <Check size={10} /> 企画の素材
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={adding !== null}
                      onClick={() => addToDossier(item)}
                      className="inline-flex items-center gap-0.5 rounded-full border border-slate-300 px-2 py-0.5 text-[0.72rem] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {adding === item.assetId ? <Loader2 size={10} className="animate-spin" /> : <FolderPlus size={10} />}
                      素材に
                    </button>
                  )}
                  {(articleId || insert.unsaved) && (
                    <button
                      type="button"
                      disabled={!insert.canInsert}
                      onClick={() => insert.insert({ key: `s:${item.assetId}`, assetId: item.assetId, label: item.title })}
                      className="ml-auto inline-flex items-center gap-0.5 rounded-full border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[0.72rem] text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                    >
                      {insert.pendingKey === `s:${item.assetId}` ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
                      {source?.sourceNo != null ? `本文に ^[${source.sourceNo}]` : "本文に ^[n]"}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {result?.hasMore && (
        <button
          type="button"
          onClick={() => run(result.page + 1)}
          disabled={searching}
          className="w-full rounded-full border border-slate-200 bg-white py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          {searching ? "読み込み中…" : "もっと見る"}
        </button>
      )}
      {result && result.items.length === 0 && !searching && <p className="text-xs text-slate-400">見つかりませんでした</p>}
    </div>
  );
}

/** 絞り込みの条件 1 つ。押すと付け外しする */
function Chip({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={on}
      className={
        on
          ? "inline-flex items-center gap-0.5 rounded-full border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-indigo-800"
          : "inline-flex items-center gap-0.5 rounded-full border border-slate-200 px-2 py-0.5 text-slate-400 line-through"
      }
    >
      {label}
      {on && <X size={10} />}
    </button>
  );
}
