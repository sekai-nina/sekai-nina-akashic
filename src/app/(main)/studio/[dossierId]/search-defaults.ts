/**
 * おでかけの作業台の検索の既定 (同じ時期・同行者)。純粋関数 (テストあり)。
 *
 * おでかけの素材は、当日〜数日後のブログ・トークと、同行したメンバーの投稿。
 * 素材がいちばん多く集まる 2 週間 (`CLUSTER_DAYS`。何か月も後に振り返ったトークなどの外れ値で期間が延びないように) を
 * 前 3 日・後ろ 7 日広げた期間と、素材に紐づく人物 (坂井新奈を除く) を既定にする
 */

import { addDaysToDateString } from "@/lib/utils";

export interface StudioSearchDefaults {
  /** "YYYY-MM-DD" (JST)。どちらも無ければ時期で絞らない */
  dateFrom: string | null;
  dateTo: string | null;
  /** 同行者 (多く紐づいている順、最大 `MAX_PEOPLE`) */
  people: { id: string; name: string }[];
}

/** 素材の日付より前に広げる日数 (前日の告知など) */
export const DAYS_BEFORE = 3;
/** 素材の日付より後ろに広げる日数 (数日後のブログ・トーク) */
export const DAYS_AFTER = 7;
const MAX_PEOPLE = 5;
/** 期間の軸にする幅 (日)。この幅でいちばん素材が多い区間を取る */
export const CLUSTER_DAYS = 14;

const dayNo = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

/** 日付 (昇順) のうち、`CLUSTER_DAYS` 日の幅に最も多く入る区間の最初と最後 (同数なら早い方) */
export function densestRange(sorted: string[]): [string, string] {
  let best: [number, number] = [0, 0];
  let j = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (j < i) j = i;
    while (j + 1 < sorted.length && dayNo(sorted[j + 1]) - dayNo(sorted[i]) <= CLUSTER_DAYS) j++;
    if (j - i > best[1] - best[0]) best = [i, j];
  }
  return [sorted[best[0]], sorted[best[1]]];
}

export function outingSearchDefaults(
  materials: { date: string | null; people: { id: string; name: string }[] }[],
  excludePersonId: string
): StudioSearchDefaults | null {
  const dates = materials.flatMap((m) => (m.date && /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? [m.date] : [])).sort();
  const count = new Map<string, { id: string; name: string; n: number }>();
  for (const m of materials) {
    // 同じ素材に同じ人が二重に付いていても 1 と数える
    for (const p of new Map(m.people.map((x) => [x.id, x])).values()) {
      if (p.id === excludePersonId) continue;
      const c = count.get(p.id) ?? { ...p, n: 0 };
      c.n++;
      count.set(p.id, c);
    }
  }
  const people = [...count.values()]
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, "ja"))
    .slice(0, MAX_PEOPLE)
    .map(({ id, name }) => ({ id, name }));
  if (dates.length === 0 && people.length === 0) return null;
  const range = dates.length ? densestRange(dates) : null;
  return {
    dateFrom: range ? addDaysToDateString(range[0], -DAYS_BEFORE) : null,
    dateTo: range ? addDaysToDateString(range[1], DAYS_AFTER) : null,
    people,
  };
}
