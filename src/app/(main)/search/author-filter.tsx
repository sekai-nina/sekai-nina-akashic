"use client";

import { GENERATION_LABELS } from "@/lib/members";

interface Person {
  id: string;
  canonicalName: string;
  generation?: number | null;
  reading?: string | null;
}

interface AuthorFilterProps {
  persons: Person[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  /** 隠しフィールドの名前 (既定は authorIds) */
  name?: string;
  /** 見出し (既定は「著者」) */
  label?: string;
  /** 見出しの横の注記 (既定は「複数選択でOR」) */
  hint?: string;
  /** 選ぶメニューの先頭の文言 (既定は「著者を追加...」) */
  placeholder?: string;
}

/** 期別 → 五十音順。期が未設定の人は最後にまとめる。 */
function groupByGeneration(persons: Person[]) {
  const groups = new Map<number, Person[]>();
  const ungrouped: Person[] = [];

  for (const p of persons) {
    if (p.generation == null) {
      ungrouped.push(p);
      continue;
    }
    const list = groups.get(p.generation) ?? [];
    list.push(p);
    groups.set(p.generation, list);
  }

  // 読みが無い人は名前で比較するしかないので、読みのある人の後ろに置く
  const byReading = (a: Person, b: Person) => {
    if (!a.reading && !b.reading) return a.canonicalName.localeCompare(b.canonicalName, "ja");
    if (!a.reading) return 1;
    if (!b.reading) return -1;
    return a.reading.localeCompare(b.reading, "ja");
  };

  const ordered = [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([generation, members]) => ({
      label: GENERATION_LABELS[generation] ?? `${generation}期生`,
      members: [...members].sort(byReading),
    }));

  if (ungrouped.length > 0) {
    ordered.push({ label: "その他", members: [...ungrouped].sort(byReading) });
  }
  return ordered;
}

export function AuthorFilter({
  persons,
  selected,
  onToggle,
  name = "authorIds",
  label = "著者",
  hint = "複数選択でOR",
  placeholder = "著者を追加...",
}: AuthorFilterProps) {
  const personMap = new Map(persons.map((p) => [p.id, p]));
  const value = [...selected].join(",");
  const groups = groupByGeneration(persons);

  return (
    <>
      <input type="hidden" name={name} value={value} />
      <div>
        <label className="label">
          {label}<span className="ml-1 font-normal tracking-normal">{hint}</span>
        </label>

        {selected.size > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {[...selected].map((id) => {
              const p = personMap.get(id);
              if (!p) return null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onToggle(id)}
                  className="chip" aria-pressed="true"
                >
                  {p.canonicalName}
                  <span aria-hidden>&times;</span>
                </button>
              );
            })}
          </div>
        )}

        <select
          value=""
          onChange={(e) => {
            if (e.target.value) onToggle(e.target.value);
          }}
          className="input"
        >
          <option value="">
            {selected.size > 0 ? `${selected.size}名選択中` : placeholder}
          </option>
          {groups.map((group) => {
            const options = group.members.filter((p) => !selected.has(p.id));
            if (options.length === 0) return null;
            return (
              <optgroup key={group.label} label={group.label}>
                {options.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.canonicalName}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>
      </div>
    </>
  );
}
