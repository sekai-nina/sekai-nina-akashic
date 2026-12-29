"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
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

  // 閉じていても、くわしい条件が効いていることが分かるように数を出す
  const dates = [searchParams.get("dateFrom"), searchParams.get("dateTo"), searchParams.get("nina")].filter(Boolean).length;
  const generationOnly = generationActive ? generationAuthorIds.length : 0;
  const detailCount =
    dates +
    filterAppearingIds.size +
    [...filterEntityIds].filter((id) => !textSubEntities.some((e) => e.id === id)).length +
    [...filterAuthorIds].filter((id) => id !== NINA_ENTITY_ID).length -
    Math.max(0, generationOnly - 1);

  return (
    <form onSubmit={handleSubmit} className="mb-8">
      {/* 公開サイトのトップの検索と同じ形。Enter でも右端のボタンでも送れる */}
      <div className="search-box">
        <Search aria-hidden size={20} strokeWidth={1.8} />
        <input
          ref={qInputRef}
          type="text"
          name="q"
          defaultValue={initialQ}
          aria-label="キーワード"
          placeholder="題名・本文をさがす"
          enterKeyHint="search"
          autoComplete="off"
        />
        <button type="submit" disabled={searching}>
          {searching ? "検索中" : "検索"}
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <div className="contents" role="group" aria-label="種類で絞り込み">
        <button type="button" className="chip" aria-pressed={kinds.size === 0} onClick={() => setKinds(new Set())}>
          すべて
        </button>
        {KIND_CHIPS.map((k) => (
          <button key={k} type="button" className="chip" aria-pressed={kinds.has(k)} onClick={() => toggleKind(k)}>
            {ASSET_KIND_LABELS[k]}
          </button>
        ))}
      </div>
        <span aria-hidden className="mx-1 h-5 w-px bg-slate-300 max-sm:hidden" />
  <div className="contents" role="group" aria-label="書いた人・出ている人で絞り込み">
        <button type="button" className="chip" aria-pressed={ninaOnly} onClick={handleNinaToggle}>
          坂井新奈
        </button>
        {generationAuthorIds.length > 0 && (
          <button type="button" className="chip" aria-pressed={generationActive} onClick={handleGenerationToggle}>
            {GENERATION_LABELS[FEATURED_GENERATION]}
          </button>
        )}
      </div>
      </div>

      {/* テキスト種別: ブログ/トークのサブフィルタ */}
      {kinds.has("text") && textSubEntities.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="テキストの種類">
          {textSubEntities.map((e) => (
            <button key={e.id} type="button" className="chip" aria-pressed={filterEntityIds.has(e.id)} onClick={() => handleTextSubFilter(e.id)}>
              {e.canonicalName}
            </button>
          ))}
        </div>
      )}

      <details className="fold mt-1">
        <summary>
          日付・人・場所・タグで絞り込む
          {detailCount > 0 && <span className="tabular-nums">（{detailCount}）</span>}
        </summary>
        <div className="space-y-5 pb-4 pt-2">
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="block">
              <span className="label">開始日</span>
              <input ref={dateFromRef} type="date" name="dateFrom" defaultValue={searchParams.get("dateFrom") ?? ""} className="input" />
            </label>
            <label className="block">
              <span className="label">終了日</span>
              <input ref={dateToRef} type="date" name="dateTo" defaultValue={searchParams.get("dateTo") ?? ""} className="input" />
            </label>
            <label className="block">
              {/* 出演一覧の更新で「まだ誰も確認していない動画」を出す (#261) */}
              <span className="label">坂井新奈の出演</span>
              <select
                // 保存した検索を router.replace で復元したときも表示を URL に合わせる (非制御なので key で作り直す)
                key={searchParams.get("nina") ?? ""}
                ref={ninaRef}
                name="nina"
                defaultValue={searchParams.get("nina") ?? ""}
                className="input"
              >
                <option value="">指定しない</option>
                {Object.entries(NINA_APPEARANCE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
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
          </div>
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
          <button type="button" onClick={handleReset} className="section-link">
            条件をすべて外す
          </button>
        </div>
      </details>
    </form>
  );
}
