/**
 * 項目の語釈・補説・別の書き方の組み立て (純粋関数)。docs/nina-dictionary-design.md の 13
 *
 * - **①は `meaning`。** `moreSenses` は②以降だけを持つ (同じ文を 2 か所に持たない)
 * - 使用例は `senseId` で付ける先を指す。null = ①、`supplement` = 補説、ほかは②以降の id。
 *   指す先がもう無い (語釈を消した・補説を空にした) 使用例は①として読む
 */
export type Sense = { id: string; text: string };

export const SUPPLEMENT = "supplement";

/** DB の Json から読む。形の違うものは落とす */
export function readSenses(v: unknown): Sense[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((s) => (s && typeof s.id === "string" && typeof s.text === "string" ? [{ id: s.id, text: s.text }] : []));
}

/**
 * 書きかけの②以降 (`mine`) に、外で保存された変更 (`base` → `saved`) を id ごとに合わせる。
 * 人が触った語釈は人の値、触っていない語釈は保存された値。どちらかが足したものは両方残る
 */
export function mergeSenses(base: Sense[], saved: Sense[], mine: Sense[]): Sense[] {
  const get = (list: Sense[], id: string) => list.find((s) => s.id === id);
  const touched = (s: Sense) => get(base, s.id)?.text !== s.text;
  return [
    ...saved.flatMap((s) => {
      const m = get(mine, s.id);
      if (!m) return get(base, s.id) ? [] : [s];
      return [touched(m) ? m : s];
    }),
    ...mine.filter((m) => !get(saved, m.id) && touched(m)),
  ];
}

/** 1 → ①。20 より先は (21) */
export const senseMark = (no: number) => (no >= 1 && no <= 20 ? String.fromCharCode(0x2460 + no - 1) : `(${no})`);

export interface SenseFields {
  meaning: string;
  moreSenses: Sense[];
  supplement: string;
}

/** 使用例を付ける先。指す先が無ければ null (①) */
export function placeOf(senseId: string | null | undefined, e: SenseFields): string | null {
  if (!senseId) return null;
  if (senseId === SUPPLEMENT) return e.supplement.trim() ? SUPPLEMENT : null;
  return e.moreSenses.some((s) => s.id === senseId && s.text.trim()) ? senseId : null;
}

export interface SenseLayout<T> {
  senses: { text: string; examples: T[] }[];
  supplement: { text: string; examples: T[] } | null;
}

/**
 * サイトに出す形に組む (API と編集画面の「サイトでの見え方」が同じものを使う)。
 * 意味がまだ空なら `senses` は空で、使用例はどこにも分けない (読む側が今までどおり全部を並べる)
 */
export function layoutSenses<T>(e: SenseFields, examples: T[], senseIdOf: (x: T) => string | null | undefined): SenseLayout<T> {
  const written = !!e.meaning.trim();
  const at = (place: string | null) => (written ? examples.filter((x) => placeOf(senseIdOf(x), e) === place) : []);
  return {
    senses: written ? [{ text: e.meaning, examples: at(null) }, ...e.moreSenses.filter((s) => s.text.trim()).map((s) => ({ text: s.text, examples: at(s.id) }))] : [],
    supplement: e.supplement.trim() ? { text: e.supplement, examples: at(SUPPLEMENT) } : null,
  };
}

/**
 * 「数える書き方」(正規表現) のうち、ふつうの文字だけでできた書き方を取り出す。`にぃたん|にーたん` は 2 つに分ける。
 * 記号の意味を持つ式 (`ぽ+わ` など) は、読んで引ける言葉ではないので出さない
 */
export function literalSpellings(pattern: string): string[] {
  const out: string[] = [];
  let word: string | null = "";
  const push = () => {
    const w = word?.trim();
    if (w) out.push(w);
    word = "";
  };
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    // かっこの中の `|` で分けると、かけらが言葉に見えてしまう
    if ("()[]".includes(c)) return [];
    if (c === "|") push();
    else if (c === "\\") {
      const next = pattern[++i];
      // `\(` は文字、`\d` `\p` などは式
      if (next === undefined || /[A-Za-z0-9]/.test(next)) word = null;
      else if (word !== null) word += next;
    } else if (".*+?^${}".includes(c)) word = null;
    else if (word !== null) word += c;
  }
  push();
  return out;
}

/** 見出し語のほかに引ける言葉: 数える書き方 (ふつうの文字のもの) + 検索だけに使う言葉 */
export function lookupWords(e: { headword: string; patterns: string[]; aliases: string[] }): string[] {
  return [...new Set([...e.patterns.flatMap(literalSpellings), ...e.aliases])].filter((w) => w !== e.headword);
}
