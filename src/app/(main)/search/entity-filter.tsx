"use client";

interface Entity {
  id: string;
  canonicalName: string;
  type: string;
}

interface EntityFilterProps {
  /** 選択中チップの名前引き用。プルダウンに出さないエンティティ (ゲームのカード名タグ等) も含める */
  entities: Entity[];
  entityTypes: string[];
  entitiesByType: Record<string, Entity[]>;
  typeLabels: Record<string, string>;
  selected: Set<string>;
  onToggle: (id: string) => void;
  /** "any" = いずれかを含む (OR、既定) / "all" = すべてを含む (AND) */
  match: "any" | "all";
  onMatchChange: (match: "any" | "all") => void;
}

export function EntityFilter({
  entities,
  entityTypes,
  entitiesByType,
  typeLabels,
  selected,
  onToggle,
  match,
  onMatchChange,
}: EntityFilterProps) {
  const value = [...selected].join(",");

  const entityMap = new Map(entities.map((e) => [e.id, e]));

  return (
    <>
      <input type="hidden" name="entityIds" value={value} />

      {selected.size > 1 && (
        <div className="flex items-center gap-1.5 mb-2">
          <span className="label !mb-0">絞り込み方</span>
          {([
            { key: "any", label: "いずれかを含む" },
            { key: "all", label: "すべてを含む" },
          ] as const).map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onMatchChange(opt.key)}
              className="chip"
              aria-pressed={match === opt.key}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}

      {selected.size > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {[...selected].map((id) => {
            const ent = entityMap.get(id);
            if (!ent) return null;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onToggle(id)}
                className="chip max-w-full" aria-pressed="true"
              >
                <span className="truncate">{ent.canonicalName}</span>
                <span aria-hidden>&times;</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        {entityTypes.map((t) => (
          <div key={t}>
            <label className="label">
              {typeLabels[t] ?? t}
            </label>
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) onToggle(e.target.value);
              }}
              className="input"
            >
              <option value="">
                {entitiesByType[t].some((e) => selected.has(e.id))
                  ? `${entitiesByType[t].filter((e) => selected.has(e.id)).length}件選択中`
                  : "すべて"}
              </option>
              {entitiesByType[t]
                .filter((e) => !selected.has(e.id))
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.canonicalName}
                  </option>
                ))}
            </select>
          </div>
        ))}
      </div>
    </>
  );
}
