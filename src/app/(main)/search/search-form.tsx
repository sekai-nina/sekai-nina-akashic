"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, RotateCcw } from "lucide-react";
import { ASSET_KIND_LABELS, NINA_APPEARANCE_LABELS, groupEntitiesByKey } from "@/lib/utils";
import { EntityFilter } from "./entity-filter";
import { AuthorFilter } from "./author-filter";
import { CARRIED_PARAM_KEYS } from "./params";
import { readSavedQuery, saveQuery, clearSavedQuery } from "./saved-query";
import { GENERATION_LABELS } from "@/lib/members";
import { NINA_ENTITY_ID } from "@/lib/nina";

/** チップで一括選択できるようにしている期 */
const FEATURED_GENERATION = 5;

// チップの並び順（よく使う種別を先頭に）
const KIND_CHIPS = ["text", "image", "video", "audio", "document", "other"] as const;

// テキスト種別のサブフィルタ用タグ名
const TEXT_SUB_TAGS = ["ブログ", "トーク"];

interface SearchFormProps {
  initialQ: string;
  initialKinds: string[];
  initialEntityIds: string[];
  initialEntityMatch: "any" | "all";
  initialAuthorIds: string[];
  /** 顔認識で写っている人 (#409) */
  initialAppearingIds: string[];
  entities: {
    id: string;
    canonicalName: string;
    type: string;
    generation?: number | null;
    reading?: string | null;
    tagGroup?: string | null;
  }[];
}

export function SearchForm({
  initialQ,
  initialKinds,
  initialEntityIds,
  initialEntityMatch,
  initialAuthorIds,
  initialAppearingIds,
  entities,
}: SearchFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [kinds, setKinds] = useState<Set<string>>(new Set(initialKinds));
  const [ninaOnly, setNinaOnly] = useState(initialAuthorIds.includes(NINA_ENTITY_ID));
  const [searching, setSearching] = useState(false);

  const [filterEntityIds, setFilterEntityIds] = useState<Set<string>>(
    new Set(initialEntityIds)
  );
  const [entityMatch, setEntityMatch] = useState<"any" | "all">(initialEntityMatch);
  const [filterAuthorIds, setFilterAuthorIds] = useState<Set<string>>(
    new Set(initialAuthorIds)
  );
  const [filterAppearingIds, setFilterAppearingIds] = useState<Set<string>>(new Set(initialAppearingIds));
  const qInputRef = useRef<HTMLInputElement>(null);
  const dateFromRef = useRef<HTMLInputElement>(null);
  const dateToRef = useRef<HTMLInputElement>(null);
  const ninaRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    setSearching(false);
  }, [searchParams]);

  // 結果を見に行って戻ってきたときにフィルタを復元するため、直近の検索 URL を覚えておく
  // （保存の方針は saved-query.ts）
  const hydratedRef = useRef(false);
  // 復元で差し替えた URL。これ由来の searchParams 変化は「検索した」に数えず、TTL を延ばさない
  const restoredQsRef = useRef<string | null>(null);

  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    // パラメータ無しで /search に来たときだけ復元する
    if (searchParams.toString().length > 0) return;
    const saved = readSavedQuery();
    if (saved) {
      restoredQsRef.current = saved;
      router.replace(`/search${saved}`, { scroll: false });
    }
    // 初回マウント時のみ。以降の router/searchParams の変化は意図的に無視する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // パラメータが変わるたびに保存する（検索・ページ送り・表示切替を覚える）
  useEffect(() => {
    const qs = searchParams.toString();
    if (qs.length === 0) return;
    if (`?${qs}` === restoredQsRef.current) {
      restoredQsRef.current = null;
      return;
    }
    saveQuery(`?${qs}`);
  }, [searchParams]);

  const handleReset = useCallback(() => {
    setKinds(new Set());
    setNinaOnly(false);
    setFilterEntityIds(new Set());
    setFilterAuthorIds(new Set());
    setFilterAppearingIds(new Set());
    setEntityMatch("any");
    // 日付は非制御 input なので、明示的に消さないと次の検索に持ち越される
    for (const ref of [qInputRef, dateFromRef, dateToRef]) {
      if (ref.current) ref.current.value = "";
    }
    if (ninaRef.current) ninaRef.current.value = "";
    clearSavedQuery();
    router.push("/search", { scroll: false });
  }, [router]);

  // ゲームのカード名タグ (tag:<区分>) は絞り込みに使わないので出さない。
  // エンティティ詳細の「検索」リンクから来たときは選択中チップとしてだけ出る
  const entityGroups = groupEntitiesByKey(entities).filter(
    (g) => g.key !== "source" && !g.key.startsWith("tag:")
  );
  const entityTypes = entityGroups.map((g) => g.key);
  const entitiesByType = Object.fromEntries(entityGroups.map((g) => [g.key, g.items]));
  const filterLabels = Object.fromEntries(entityGroups.map((g) => [g.key, g.label]));

  // テキスト種別のサブフィルタ用エンティティ
  const textSubEntities = TEXT_SUB_TAGS
    .map((name) => entities.find((e) => e.canonicalName === name && e.type === "tag"))
    .filter((e): e is NonNullable<typeof e> => e != null);

  const toggleKind = useCallback((kind: string) => {
    setKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  }, []);

  // 「五期生」チップ: その期のメンバー全員を著者フィルタに入れる (OR)
  const generationAuthorIds = useMemo(() => {
    const ids = entities
      .filter((e) => e.type === "person" && e.generation === FEATURED_GENERATION)
      .map((e) => e.id);
    return ids;
  }, [entities]);

  const generationActive =
    generationAuthorIds.length > 0 &&
    generationAuthorIds.every((id) => filterAuthorIds.has(id));

  const handleGenerationToggle = useCallback(() => {
    setFilterAuthorIds((prev) => {
      const next = new Set(prev);
      const alreadyOn = generationAuthorIds.every((id) => next.has(id));
      for (const id of generationAuthorIds) {
        if (alreadyOn) next.delete(id);
        else next.add(id);
      }
      // 坂井新奈トグルの見た目を著者フィルタの実態に合わせる
      setNinaOnly(alreadyOn ? false : next.has(NINA_ENTITY_ID));
      return next;
    });
  }, [generationAuthorIds]);

  const handleNinaToggle = useCallback(() => {
    setNinaOnly((prev) => {
      const next = !prev;
      setFilterAuthorIds((ids) => {
        const updated = new Set(ids);
        if (next) updated.add(NINA_ENTITY_ID);
        else updated.delete(NINA_ENTITY_ID);
        return updated;
      });
      return next;
    });
  }, []);

  const handleTextSubFilter = useCallback((entityId: string) => {
    setFilterEntityIds((prev) => {
      const next = new Set(prev);
      // 他のテキストサブフィルタを外す（排他選択）
      for (const e of textSubEntities) {
        next.delete(e.id);
      }
      // 同じものをクリックした場合はトグルオフ（すべて）
      if (!prev.has(entityId)) {
        next.add(entityId);
      }
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textSubEntities.map((e) => e.id).join(",")]);

  const toggleFilterAuthor = useCallback((id: string) => {
    if (id === NINA_ENTITY_ID) {
      setNinaOnly((prev) => !prev);
    }
    setFilterAuthorIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleFilterEntity = useCallback((id: string) => {
    setFilterEntityIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSearching(true);
    const formData = new FormData(e.currentTarget);
    const p = new URLSearchParams();

    const q = formData.get("q") as string;
    if (q) p.set("q", q);
    // チップ順に正規化して、同じ選択なら常に同じ URL になるようにする
    const orderedKinds = KIND_CHIPS.filter((k) => kinds.has(k));
    if (orderedKinds.length > 0) p.set("kind", orderedKinds.join(","));

    if (filterEntityIds.size > 0) {
      p.set("entityIds", [...filterEntityIds].join(","));
      // OR が既定なので、AND のときだけ URL に出す
      if (entityMatch === "all") p.set("entityMatch", "all");
    }
    if (filterAuthorIds.size > 0) {
      p.set("authorIds", [...filterAuthorIds].join(","));
    }
    if (filterAppearingIds.size > 0) {
      p.set("appearingIds", [...filterAppearingIds].join(","));
    }

    const dateFrom = formData.get("dateFrom") as string;
    const dateTo = formData.get("dateTo") as string;
    if (dateFrom) p.set("dateFrom", dateFrom);
    if (dateTo) p.set("dateTo", dateTo);
    const nina = formData.get("nina") as string;
    if (nina) p.set("nina", nina);

    // フォームに UI が無いパラメータ（表示形式・テキスト分析からの絞り込み）は引き継ぐ
    for (const key of CARRIED_PARAM_KEYS) {
      const value = searchParams.get(key);
      if (value) p.set(key, value);
    }

    router.push(`/search?${p.toString()}`, { scroll: false });
  }

  // テキスト種別で選択中のサブフィルタ
  const activeTextSub = textSubEntities.find((e) => filterEntityIds.has(e.id));

  return (
    <form onSubmit={handleSubmit} className="space-y-3 mb-4">
      {/* Search bar */}
      <div className="flex gap-3">
        <input
          ref={qInputRef}
          type="text"
          name="q"
          defaultValue={initialQ}
          placeholder="キーワードを入力..."
          className="min-w-0 flex-1 border border-slate-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
        />
        <button
          type="submit"
          disabled={searching}
          className="shrink-0 bg-blue-600 text-white px-5 py-2 rounded text-sm font-medium hover:bg-blue-700 transition-colors disabled:opacity-50 inline-flex items-center gap-1.5"
        >
          {searching ? <><Loader2 size={14} className="animate-spin" />検索中</> : "検索"}
        </button>
      </div>

      {/* 種別チップ（複数選択・OR）+ 坂井新奈トグル */}
      <div className="flex gap-1.5 flex-wrap items-center">
        <button
          type="button"
          onClick={() => setKinds(new Set())}
          className={`px-3 py-1.5 rounded-full text-sm transition-colors ${
            kinds.size === 0
              ? "bg-blue-600 text-white"
              : "bg-slate-100 text-slate-600 hover:bg-slate-200"
          }`}
        >
          すべて
        </button>
        {KIND_CHIPS.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => toggleKind(k)}
            className={`px-3 py-1.5 rounded-full text-sm transition-colors ${
              kinds.has(k)
                ? "bg-blue-600 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            {ASSET_KIND_LABELS[k]}
          </button>
        ))}
        <span className="text-slate-300 mx-0.5">|</span>
        <button
          type="button"
          onClick={handleNinaToggle}
          className={`px-3 py-1.5 rounded-full text-sm transition-colors ${
            ninaOnly
              ? "bg-purple-600 text-white"
              : "bg-slate-100 text-slate-600 hover:bg-slate-200"
          }`}
        >
          坂井新奈
        </button>
        {generationAuthorIds.length > 0 && (
          <button
            type="button"
            onClick={handleGenerationToggle}
            className={`px-3 py-1.5 rounded-full text-sm transition-colors ${
              generationActive
                ? "bg-purple-600 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            {GENERATION_LABELS[FEATURED_GENERATION]}
          </button>
        )}
        <button
          type="button"
          onClick={handleReset}
          title="検索条件をリセット"
          className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs text-slate-500 hover:text-slate-700 hover:bg-slate-100 transition-colors"
        >
          <RotateCcw size={12} />
          リセット
        </button>
      </div>

      {/* テキスト種別: ブログ/トークのサブフィルタ */}
      {kinds.has("text") && textSubEntities.length > 0 && (
        <div className="flex gap-1 flex-wrap pl-1">
          <button
            type="button"
            onClick={() => {
              setFilterEntityIds((prev) => {
                const next = new Set(prev);
                for (const e of textSubEntities) next.delete(e.id);
                return next;
              });
            }}
            className={`px-2.5 py-1 rounded-full text-xs transition-colors ${
              !activeTextSub
                ? "bg-blue-100 text-blue-700"
                : "text-slate-500 hover:bg-slate-100 hover:text-slate-700"
            }`}
          >
            すべて
          </button>
          {textSubEntities.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => handleTextSubFilter(e.id)}
              className={`px-2.5 py-1 rounded-full text-xs transition-colors ${
                filterEntityIds.has(e.id)
                  ? "bg-blue-100 text-blue-700"
                  : "text-slate-500 hover:bg-slate-100 hover:text-slate-700"
              }`}
            >
              {e.canonicalName}
            </button>
          ))}
        </div>
      )}

      {/* Filters */}
      <details className="bg-white border border-slate-200 rounded-lg">
        <summary className="px-4 py-2.5 text-sm text-slate-500 cursor-pointer hover:text-slate-700">
          フィルタ
        </summary>
        <div className="px-4 pb-4 pt-1 space-y-3">
          <div className="flex flex-wrap gap-3 items-end">
            <div>
              <label className="block text-xs text-slate-500 mb-1">開始日</label>
              <input
                ref={dateFromRef}
                type="date"
                name="dateFrom"
                defaultValue={searchParams.get("dateFrom") ?? ""}
                className="border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">終了日</label>
              <input
                ref={dateToRef}
                type="date"
                name="dateTo"
                defaultValue={searchParams.get("dateTo") ?? ""}
                className="border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              {/* 出演一覧の更新で「まだ誰も確認していない動画」を出す (#261) */}
              <label className="block text-xs text-slate-500 mb-1">坂井新奈の出演</label>
              <select
                // 保存した検索を router.replace で復元したときも表示を URL に合わせる (非制御なので key で作り直す)
                key={searchParams.get("nina") ?? ""}
                ref={ninaRef}
                name="nina"
                defaultValue={searchParams.get("nina") ?? ""}
                className="border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
              >
                <option value="">指定しない</option>
                {Object.entries(NINA_APPEARANCE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
          </div>
          <AuthorFilter
            persons={entities.filter((e) => e.type === "person")}
            selected={filterAuthorIds}
            onToggle={toggleFilterAuthor}
          />
          <AuthorFilter
            persons={entities.filter((e) => e.type === "person" && e.generation != null)}
            selected={filterAppearingIds}
            onToggle={(id) =>
              setFilterAppearingIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            name="appearingIds"
            label="写っている人 (顔認識)"
            hint="複数選択で全員が同じ画像に写っているもの"
            placeholder="写っている人を追加..."
          />
          <EntityFilter
            entities={entities}
            match={entityMatch}
            onMatchChange={setEntityMatch}
            entityTypes={entityTypes}
            entitiesByType={entitiesByType}
            typeLabels={filterLabels}
            selected={filterEntityIds}
            onToggle={toggleFilterEntity}
          />
        </div>
      </details>
    </form>
  );
}
