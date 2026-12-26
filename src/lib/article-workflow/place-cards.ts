import { stripRelatedMedia } from "./templates/shared";
import type { DossierPlace } from "./templates/types";

/**
 * 本文に置く、場所の Google マップのカード。純粋関数で、画面 (保存の前の案内) と記事を作る側の両方が使う。
 * 編集メモ (`note`) は「本人の自宅近く」のような内部の注意書きが入りうるので、ここでは受け取らない
 */
export type CardPlace = Omit<DossierPlace, "note">;

/** Google マップのリンク。候補の URL、無ければ座標、どちらも無ければ名前 + 住所で検索。住所も無ければ作らない */
function placeMapUrl(p: CardPlace): string | null {
  if (p.googleMapsUrl) return p.googleMapsUrl;
  if (p.lat != null && p.lng != null) return `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;
  if (p.address) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${p.name} ${p.address}`)}`;
  return null;
}

/** カードを置ける場所候補 (`{{場所:K}}` の K は 1 始まり。`placesText` と `expandPlaceCards` で共通) */
export function cardPlaces(places: CardPlace[]): { no: number; place: CardPlace; url: string }[] {
  const out: { no: number; place: CardPlace; url: string }[] = [];
  for (const place of places) {
    const url = placeMapUrl(place);
    if (url) out.push({ no: out.length + 1, place, url });
  }
  return out;
}

/**
 * カードに書く聖地の行。`place_id:` は frontmatter の訪問と突き合わせてほぼ確定の印を出すため (#333)、
 * `lat:` / `lng:` は写真が無いときの地図サムネイル用 (remark/cardlink.ts)。持っていないものは書かない
 */
function placeFieldLines(place: CardPlace): string[] {
  return [
    ...(place.placeId ? [`place_id: ${place.placeId}`] : []),
    ...(place.lat != null && place.lng != null ? [`lat: ${place.lat}`, `lng: ${place.lng}`] : []),
  ];
}

function placeCard(place: CardPlace, url: string): string {
  let host = "www.google.com";
  try {
    host = new URL(url).hostname;
  } catch {
    // 壊れた URL でもカードは出す (host は既定)
  }
  return ["```cardlink", `url: ${url}`, `title: "${place.name.replace(/"/g, "'")}"`, `host: ${host}`, ...placeFieldLines(place), "```"].join(
    "\n",
  );
}

const CARD_BLOCK = /^```cardlink\n((?:(?!```)[^\n]*\n)*?)```$/gm;

/** カードの名前の比べ方 (placeCard は " を ' にして書く) */
const cardName = (name: string) => name.replace(/"/g, "'").trim();

/**
 * 本文に既にあるカードの URL と名前。同じ場所のカードかは URL か名前で見る
 * (企画の候補の URL と聖地の URL が違うことがある。聖地に URL が無いと座標の検索 URL になる)
 */
function existingCards(body: string): { urls: Set<string>; names: Set<string> } {
  const urls = new Set<string>();
  const names = new Set<string>();
  for (const m of body.matchAll(CARD_BLOCK)) {
    const url = m[1].match(/^url:\s*(\S+)/m)?.[1];
    const title = m[1].match(/^title:\s*"?(.+?)"?\s*$/m)?.[1];
    if (url) urls.add(url);
    if (title) names.add(cardName(title));
  }
  return { urls, names };
}

const hasCardFor = (cards: { urls: Set<string>; names: Set<string> }, c: { url: string; place: CardPlace }) =>
  cards.urls.has(c.url) || cards.names.has(cardName(c.place.name));

/**
 * 前に置いた場所のカードへ、まだ無い `place_id:` / `lat:` / `lng:` の行を足す。
 * 同じ URL か同じ名前の場所のカードだけ。ほかの行と、カード以外の本文は触らない。`names` は足した場所
 */
export function addCardPlaceFields(body: string, places: CardPlace[]): { body: string; names: string[] } {
  const all = cardPlaces(places);
  const byUrl = new Map(all.map((c) => [c.url, c.place]));
  const byName = new Map(all.map((c) => [cardName(c.place.name), c.place]));
  const names: string[] = [];
  const out = body.replace(CARD_BLOCK, (whole, inner: string) => {
    const url = inner.match(/^url:\s*(\S+)/m)?.[1];
    const title = inner.match(/^title:\s*"?(.+?)"?\s*$/m)?.[1];
    const place = (url ? byUrl.get(url) : undefined) ?? (title ? byName.get(cardName(title)) : undefined);
    if (!place) return whole;
    const missing = placeFieldLines(place).filter((line) => !new RegExp(`^${line.split(":")[0]}:`, "m").test(inner));
    if (missing.length === 0) return whole;
    names.push(place.name);
    return `\`\`\`cardlink\n${inner}${missing.join("\n")}\n\`\`\``;
  });
  return { body: out, names };
}

const PLACE_MARKER = /^[ \t]*\{\{場所:(\d+)\}\}[ \t]*$/gm;

/**
 * AI が置いた `{{場所:K}}` の行を Google マップのリンクカードに置き換える。知らない番号の行と、
 * 本文にもうカードがある場所 (同じ URL の cardlink。追記の組み込みで二重にしない) の行は落とす
 */
export function expandPlaceCards(body: string, places: CardPlace[]): string {
  const byNo = new Map(cardPlaces(places).map((c) => [c.no, c]));
  const placed = existingCards(body);
  return body
    .replace(PLACE_MARKER, (_whole, k: string) => {
      const c = byNo.get(Number(k));
      if (!c || hasCardFor(placed, c)) return "";
      placed.urls.add(c.url);
      placed.names.add(cardName(c.place.name));
      return placeCard(c.place, c.url);
    })
    .replace(/\n{3,}/g, "\n\n");
}

/** 行番号 → 差し込むかたまり。前後にだけ空行を足す (本文のほかの空行は触らない。push の差分をカードだけにする) */
function insertBlocks(lines: string[], inserts: Map<number, string[]>): string {
  const out: string[] = [];
  for (let i = 0; i <= lines.length; i++) {
    for (const block of inserts.get(i) ?? []) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      out.push(block, "");
    }
    if (i < lines.length && !(lines[i] === "" && out[out.length - 1] === "" && inserts.has(i))) out.push(lines[i]);
  }
  return out.join("\n");
}

/** 本文の後ろに付く節。カードはこれより前に置く */
const TAIL_HEADING = /^## (関連メディア|補足|おまけ)\s*$/;

/**
 * 本文から場所を探す言い方。正式名、空白抜き、「前」「付近」を落とした名前 (「クイーンズスクエア前」)、
 * 先頭の語 (「鵬天閣 新館」→「鵬天閣」。英字だけの短い語は誤爆するので使わない)
 */
function placeKeys(name: string): string[] {
  const keys = new Set([name, name.replace(/\s+/g, "")]);
  const near = name.replace(/\s*(前|付近|周辺)$/, "");
  if (near !== name && near.length >= 2) keys.add(near);
  const head = name.split(/\s+/)[0];
  if (head !== name && (/[^\x00-\x7f]/.test(head) ? head.length >= 2 : head.length >= 5)) keys.add(head);
  return [...keys].map((k) => k.toLowerCase());
}

/**
 * ワークフローの外で書いた・#313 より前の記事に、場所のカードを後から置く (#324)。
 * 場所の名前が出てくる最初の `##` の末尾。出てこなければ訪問順で前後の場所と同じ節、どれも出てこなければ
 * 本文の最後 (`## 関連メディア` / `## 補足` / `## おまけ` の前)。
 * カードは `expandPlaceCards` と同じ形。同じ URL のカードが本文にあれば足さない。
 * `placements` は置いた場所と、その節の見出し (本文の最後に回したものは null)
 */
export function insertPlaceCards(
  body: string,
  places: CardPlace[],
): { body: string; placements: { name: string; heading: string | null }[] } {
  const lines = body.split("\n");
  const headings: number[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("```")) inFence = !inFence;
    else if (!inFence && lines[i].startsWith("## ")) headings.push(i);
  }
  const tailAt = headings.find((i) => TAIL_HEADING.test(lines[i])) ?? lines.length;
  const sections = headings
    .filter((i) => i < tailAt)
    .map((start, n, arr) => {
      const end = arr[n + 1] ?? tailAt;
      return { heading: lines[start].slice(3).trim(), end, text: lines.slice(start, end).join("\n").toLowerCase() };
    });

  const placed = existingCards(body);
  /** 差し込む行番号 → カード (同じ行番号は場所の順) */
  const inserts = new Map<number, string[]>();
  const placements: { name: string; heading: string | null }[] = [];
  const all = cardPlaces(places);
  const hits = all.map((c) => sections.find((s) => placeKeys(c.place.name).some((k) => s.text.includes(k))));
  for (const [n, c] of all.entries()) {
    if (hasCardFor(placed, c)) continue;
    placed.urls.add(c.url);
    placed.names.add(cardName(c.place.name));
    // 名前が出てこない場所 (「コロッケを食べた場所」等) は、訪問順で直前、無ければ直後の場所と同じ節
    const hit = hits[n] ?? hits.slice(0, n).findLast(Boolean) ?? hits.slice(n + 1).find(Boolean);
    const at = hit?.end ?? tailAt;
    inserts.set(at, [...(inserts.get(at) ?? []), placeCard(c.place, c.url)]);
    placements.push({ name: c.place.name, heading: hit?.heading ?? null });
  }
  if (inserts.size === 0) return { body, placements };

  return { body: insertBlocks(lines, inserts), placements };
}

// ------------------------------------------------------------
// 記事を作るときの自動の差し込み
// ------------------------------------------------------------

/** どの章の話か決められない場所を集める章 */
export const PLACE_CHAPTER = "場所";

/** 画面が見せた場所と、人が「入れない」にした場所 (どちらも名前) */
export interface PlaceCardChoice {
  shown: string[];
  skip: string[];
}

/** 場所 1 つの行き先 */
export interface PlaceCardPlan {
  name: string;
  /** `{{場所:K}}` の番号。カードにできない場所は null */
  no: number | null;
  /**
   * body = 本文にもうある (印・カード・地図へのリンク) / chapter = その場所の話が出る章の下 /
   * end = 章の無い本文の最後 / own = どの章か決められないので「場所」の章 / skip = 人が外した /
   * map = 本文に地図の埋め込みがあり、同じ場所かもしれない / none = 地図を開ける値が無い
   */
  where: "body" | "chapter" | "end" | "own" | "skip" | "map" | "none";
  /** where = chapter のときの見出し */
  heading?: string;
}

const MAP_EMBED = /<iframe[^>]*src=["']https:\/\/(?:www\.google\.[a-z.]+\/maps|maps\.google\.)/i;
const norm = (s: string) => s.normalize("NFKC").toLowerCase();
const KATAKANA = /[\u30a1-\u30fa\u30fc]/;
const LATIN = /[a-z0-9]/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 本文から場所を探す言い方。**間違った章に入れないため、`placeKeys` より狭い。**
 * 正式名と、「前・付近・周辺」や支店名 (本店・新館・住所にある地名の「〜店」) を落とした名前だけ
 */
function strictKeys(place: CardPlace): { full: string[]; short: string[] } {
  const name = norm(place.name).trim();
  const full = [name, name.replace(/\s+/g, "")].filter((k) => k.length >= 2);
  const base = name.replace(/\s*(?:前|付近|周辺)$/, "").replace(/\s*(?:本店|支店|[0-9]+号店|本館|新館|別館)$/, "");
  const short = [base];
  const branch = name.match(/^(.+?)\s+(\S{2,})店$/);
  if (branch && norm(place.address ?? "").includes(branch[2])) short.push(branch[1]);
  return { full, short: short.map((k) => k.trim()).filter((k) => k.length >= 3 && !full.includes(k)) };
}

/** 本文のうち、場所の名前を探してよい所 (カード・URL・HTML・脚注は見ない) */
const readable = (text: string) =>
  norm(
    text
      .replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>\n]+>/g, " ")
      .replace(/https?:\/\/[^\s)）\]]+/g, " ")
      .replace(/\^\[[^\]]*\]/g, " "),
  );

/** 名前 → その名前が指す場所 (候補の並びの番号)。2 つの場所に当てはまる短い名前は使わない。長い名前から見る */
function keyOwners(places: CardPlace[]): { re: RegExp; owner: number }[] {
  const full = new Map<string, number>();
  const short = new Map<string, number | null>();
  places.forEach((p, i) => {
    const keys = strictKeys(p);
    for (const k of keys.full) if (!full.has(k)) full.set(k, i);
    for (const k of new Set(keys.short)) short.set(k, short.has(k) ? null : i);
  });
  const all: [string, number][] = [...full];
  for (const [k, i] of short) if (i !== null && !full.has(k)) all.push([k, i]);
  return all
    .sort(([a], [b]) => b.length - a.length)
    .map(([k, owner]) => {
      // 長い語の一部 (「マルイ」と「マルイシティ」、英字の店名) と、同じ名前の駅は、その場所の話ではない
      const edge = (c: string) => (KATAKANA.test(c) ? KATAKANA.source : LATIN.test(c) ? LATIN.source : null);
      const [head, tail] = [edge(k[0]), edge(k[k.length - 1])];
      return { re: new RegExp(`${head ? `(?<!${head})` : ""}${escapeRe(k)}${tail ? `(?!${tail})` : ""}(?!前?駅)`, "g"), owner };
    });
}

/** 文に出てくる場所。長い名前から消していくので、「〇〇ホテル」の話を「〇〇」の話と数えない */
function mentioned(text: string, owners: { re: RegExp; owner: number }[]): Set<number> {
  const found = new Set<number>();
  let rest = readable(text);
  for (const { re, owner } of owners) {
    rest = rest.replace(re, () => {
      found.add(owner);
      return "\u0000";
    });
  }
  return found;
}

/**
 * 記事を作るとき (最初の保存) に、本文へ場所のカードを入れる。`plan` は場所ごとの行き先で、
 * 保存の前の案内も同じ関数で出す (見せたものと、できる記事がずれない)。
 *
 * 置き場所: 見出しに名前がある章が 1 つ → その章。無ければ、名前が出る章が 1 つ → その章の最後。
 * 章の無い本文 → 本文の最後。どの章にも出ない・2 つ以上の章に出る → 「場所」の章を最後に作って入れる
 * (近くの章に入れると、違う店の話に地図が付く)。本文に `{{場所:K}}` があれば、その行が優先
 */
export function autoPlaceCards(
  body: string,
  places: CardPlace[],
  skip: readonly string[] = [],
): { body: string; plan: PlaceCardPlan[] } {
  const { lines, inserts, plan } = planPlaceCards(body, places, skip);
  return { body: insertBlocks(lines, inserts), plan };
}

/**
 * いまの本文に、1 つの場所のカードを足すならどこか。置き場所の決め方は `autoPlaceCards` と同じ。
 * `insert` は足す文と直前の行 (0 = 先頭)。足さないとき (もうある・地図を開けない) は null
 */
export function placeCardInsert(
  body: string,
  places: CardPlace[],
  target: CardPlace,
): { plan: PlaceCardPlan; insert: { line: number; anchor: string | null; text: string } | null } {
  // `{{場所:K}}` の番号がずれないよう、並びは変えない。ほかの場所は、名前の取り違えを防ぐためだけに見る
  const known = places.findIndex((p) => p === target || p.name === target.name);
  const all = known < 0 ? [...places, target] : places;
  const { lines, inserts, plan: plans } = planPlaceCards(body, all, all.flatMap((p) => (p.name === target.name ? [] : [p.name])));
  const plan = plans[known < 0 ? places.length : known];
  const at = [...inserts][0];
  if (!at) return { plan, insert: null };
  let line = at[0];
  while (line > 0 && lines[line - 1].trim() === "") line--;
  const anchor = body.trim() === "" ? null : line === 0 ? "" : lines[line - 1];
  return { plan, insert: { line, anchor, text: at[1].join("\n\n") } };
}

function planPlaceCards(
  body: string,
  places: CardPlace[],
  skip: readonly string[],
): { lines: string[]; inserts: Map<number, string[]>; plan: PlaceCardPlan[] } {
  const text = stripRelatedMedia(body.replace(/\r\n?/g, "\n"));
  const expanded = expandPlaceCards(text, places);
  const lines = expanded.split("\n");
  const headings: number[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("```")) inFence = !inFence;
    else if (!inFence && lines[i].startsWith("## ")) headings.push(i);
  }
  const tailAt = headings.find((i) => TAIL_HEADING.test(lines[i])) ?? lines.length;
  const starts = headings.filter((i) => i < tailAt);
  const owners = keyOwners(places);
  const chapters = starts.map((start, n) => {
    const end = starts[n + 1] ?? tailAt;
    return {
      heading: lines[start].slice(3).trim(),
      end,
      inHeading: mentioned(lines[start].slice(3), owners),
      inText: mentioned(lines.slice(start, end).join("\n"), owners),
    };
  });

  const placed = existingCards(expanded);
  const hasMap = MAP_EMBED.test(expanded);
  const numbers = new Map(cardPlaces(places).map((c) => [c.place, c]));
  const inserts = new Map<number, string[]>();
  const own: string[] = [];
  const plan = places.map((place, i): PlaceCardPlan => {
    const c = numbers.get(place);
    if (!c) return { name: place.name, no: null, where: "none" };
    const at = { name: place.name, no: c.no };
    const linked = !!place.googleMapsUrl && expanded.split(/[\s()<>"']+/).includes(place.googleMapsUrl);
    if (hasCardFor(placed, c) || linked) return { ...at, where: "body" };
    if (skip.includes(place.name)) return { ...at, where: "skip" };
    if (hasMap) return { ...at, where: "map" };
    // 名前だけ覚える (同じ建物の 2 つの店は座標が同じことがある。どちらも入れる)
    placed.names.add(cardName(place.name));
    const card = placeCard(place, c.url);
    if (chapters.length === 0) {
      inserts.set(tailAt, [...(inserts.get(tailAt) ?? []), card]);
      return { ...at, where: "end" };
    }
    const byHeading = chapters.filter((ch) => ch.inHeading.has(i));
    const byText = chapters.filter((ch) => ch.inText.has(i));
    const hit = byHeading.length === 1 ? byHeading[0] : byHeading.length === 0 && byText.length === 1 ? byText[0] : null;
    if (!hit) {
      own.push(card);
      return { ...at, where: "own" };
    }
    inserts.set(hit.end, [...(inserts.get(hit.end) ?? []), card]);
    return { ...at, where: "chapter", heading: hit.heading };
  });
  if (own.length) {
    // 人が「## 場所」を書いていれば、そこに足す
    const chapter = chapters.find((ch) => ch.heading === PLACE_CHAPTER);
    const at = chapter?.end ?? tailAt;
    inserts.set(at, [...(inserts.get(at) ?? []), ...(chapter ? [] : [`## ${PLACE_CHAPTER}`]), ...own]);
  }
  return { lines, inserts, plan };
}
