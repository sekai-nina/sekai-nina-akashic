import { isMap, isSeq, parseDocument } from "yaml";

/**
 * 公開サイトに出さない場所を、書き出す記事から除く (純粋関数)。**出すのは、登録済みで公開の聖地だけ。**
 *
 * 聖地の情報が記事に載る形は 3 つある。
 * 1. frontmatter の `locations` の `place_id` つきの要素 (正は ArticlePlace。`buildFrontmatter` が公開範囲で絞る)
 * 2. `locations` の座標の直書き。**企画の候補が聖地になる前に記事を作ると、この形で入る。** 聖地の ID を持たない
 * 3. 本文の Google マップのカード (```cardlink)。ID を持つものと持たないものがある
 *
 * 2 と 3 は公開範囲を持たないので、聖地と URL・名前・座標で突き合わせる。限定の聖地と、まだ聖地に登録していない
 * 候補を除く (`isShownPlace`)。DB の記事は変えないので、あとで公開の聖地に登録すれば次の push で出る。
 * 地の文には触らない (`placeTraces` で知らせるだけ)
 */

/** 聖地を突き合わせるための値 */
export interface PlaceIdentity {
  id: string;
  name: string;
  googleMapsUrl: string | null;
  latitude: number;
  longitude: number;
  address?: string | null;
}

/** 記事に書かれた場所 (直書きの要素・カード) */
interface WrittenPlace {
  placeId?: string;
  name?: string;
  url?: string;
  lat?: number;
  lng?: number;
}

const nameKey = (s: string) => s.normalize("NFKC").replace(/"/g, "'").replace(/\s+/g, "").toLowerCase();

/** Google マップの URL の比べ方。同じ店でも後ろの引数が違うことがあるので、cid があればそれで見る */
function urlKey(url: string | null | undefined): string | null {
  const t = (url ?? "").trim();
  const cid = t.match(/[?&]cid=(\d+)/)?.[1];
  if (cid) return `cid:${cid}`;
  // 短縮 URL の頭だけ (場所を指していない) は使わない
  if (!t || /^https?:\/\/[^/]+\/?$/.test(t)) return null;
  return t.replace(/\/$/, "");
}

/** URL の無い聖地のカードに書く URL (`place-cards.ts` の placeMapUrl と同じ形) */
const coordUrl = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

const samePoint = (w: WrittenPlace, p: PlaceIdentity) =>
  w.lat != null && w.lng != null && Math.abs(w.lat - p.latitude) < 1e-6 && Math.abs(w.lng - p.longitude) < 1e-6;

/** 記事に書かれた場所が、この聖地か。ID があれば ID だけで決める */
function isSamePlace(w: WrittenPlace, p: PlaceIdentity): boolean {
  if (w.placeId) return w.placeId === p.id;
  const url = urlKey(w.url);
  if (url && (url === urlKey(p.googleMapsUrl) || url === urlKey(coordUrl(p.latitude, p.longitude)))) return true;
  if (w.name && nameKey(w.name) !== "" && nameKey(w.name) === nameKey(p.name)) return true;
  // 同じ建物の別の店は座標が同じことがあるので、座標だけで決めるのは URL で見分けられないときだけ
  return (!url || !urlKey(p.googleMapsUrl)) && samePoint(w, p);
}

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : undefined);
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function locationOf(loc: unknown): WrittenPlace | null {
  if (!loc || typeof loc !== "object") return null;
  const o = loc as Record<string, unknown>;
  return { placeId: text(o.place_id), name: text(o.name), url: text(o.google_maps_url), lat: num(o.lat), lng: num(o.lng) };
}

/** `locations` の要素が、渡した聖地のどれかか */
export function locationMatches(loc: unknown, places: readonly PlaceIdentity[]): boolean {
  const w = locationOf(loc);
  return !!w && places.some((p) => isSamePlace(w, p));
}

/**
 * サイトに出してよい場所か。限定の聖地 (`hidden`) は出さない。`published` (登録済みで公開の聖地の全部) を渡すと、
 * そのどれとも合わない場所 = 未登録の候補・消された聖地も出さない
 */
function isShownPlace(w: WrittenPlace, hidden: readonly PlaceIdentity[], published?: readonly PlaceIdentity[]): boolean {
  if (hidden.some((p) => isSamePlace(w, p))) return false;
  return !published || published.some((p) => isSamePlace(w, p));
}

/**
 * `locations` の要素を書き出してよいか。名前も ID も無い要素 (ひな形の空の行など) はサイトが読み飛ばすので、
 * 限定の聖地と合うときだけ落とす
 */
export function isShownLocation(loc: unknown, hidden: readonly PlaceIdentity[], published?: readonly PlaceIdentity[]): boolean {
  const w = locationOf(loc);
  return !w || isShownPlace(w, hidden, w.name || w.placeId ? published : undefined);
}

/** `frontmatterExtra` の `locations` に、この聖地が ID なしの直書きで残っているか */
export function hasInlineLocation(extra: unknown, place: PlaceIdentity): boolean {
  return extraLocations(extra).some((l) => !text((l as Record<string, unknown> | null)?.place_id) && locationMatches(l, [place]));
}

/**
 * ファイルの `locations` に無いのが、サイトに出さない場所 (`isShownLocation`) だけなら、DB の `locations` を残した
 * `frontmatterExtra` を返す (取り込みでファイルに合わせて消すと、あとで登録しても出なくなる)。ほかの違いがあれば null
 */
export function keepUnshownLocations(
  db: unknown,
  file: Record<string, unknown>,
  hidden: readonly PlaceIdentity[],
  published: readonly PlaceIdentity[],
): Record<string, unknown> | null {
  const all = extraLocations(db);
  const shown = all.filter((l) => isShownLocation(l, hidden, published));
  const key = (list: unknown[]) => JSON.stringify(list.map((l) => (l && typeof l === "object" ? Object.entries(l).sort(([a], [b]) => (a < b ? -1 : 1)) : l)));
  return shown.length < all.length && key(shown) === key(extraLocations(file)) ? { ...file, locations: all } : null;
}

/** `frontmatterExtra` から、この聖地の要素を除く。無ければ null */
export function dropExtraLocation(extra: unknown, place: PlaceIdentity): Record<string, unknown> | null {
  const list = extraLocations(extra);
  const rest = list.filter((l) => !locationMatches(l, [place]));
  if (rest.length === list.length) return null;
  const { locations: _, ...others } = extra as Record<string, unknown>;
  return rest.length ? { ...others, locations: rest } : others;
}

function extraLocations(extra: unknown): unknown[] {
  const list = extra && typeof extra === "object" && !Array.isArray(extra) ? (extra as Record<string, unknown>).locations : null;
  return Array.isArray(list) ? list : [];
}

const CARD = /((?:\r?\n)*)^```cardlink[ \t]*\r?\n((?:(?!```)[^\n]*\n)*?)```[ \t]*$((?:\r?\n)*)/gm;
const newlines = (s: string) => s.split("\n").length - 1;
const field = (inner: string, key: string) => inner.match(new RegExp(`^${key}:[ \\t]*"?(.+?)"?[ \\t]*$`, "m"))?.[1];

function cardOf(inner: string): WrittenPlace {
  return { placeId: field(inner, "place_id"), name: field(inner, "title"), url: field(inner, "url"), lat: num(field(inner, "lat")), lng: num(field(inner, "lng")) };
}

/** 場所のカードか (商品などのリンクのカードは、題名が聖地と同じでも触らない) */
const isPlaceCard = (inner: string, w: WrittenPlace) =>
  !!w.placeId || w.lat != null || /^url:[ \t]*["']?https?:\/\/(?:maps\.|(?:www\.)?google\.[a-z.]+\/maps|goo\.gl\/maps)/m.test(inner);

function dropCards(body: string, drop: (w: WrittenPlace) => boolean): string {
  let dropped = false;
  const out = body.replace(CARD, (whole, before: string, inner: string, after: string) => {
    const w = cardOf(inner);
    if (!isPlaceCard(inner, w) || !drop(w)) return whole;
    dropped = true;
    return before && after ? (Math.max(newlines(before), newlines(after)) > 1 ? "\n\n" : "\n") : "";
  });
  // カードだけを集めた「## 場所」の章 (`autoPlaceCards` が作る) は、空になったら見出しも消す
  return dropped ? out.replace(/(^|\n)## 場所[ \t]*(?:\n+(?=## )|\s*$(?![\s\S]))/g, "$1") : body;
}

/** 本文から、サイトに出さない場所のカードを除く。`published` を渡すと、登録済みで公開の聖地のカードだけが残る */
export function redactBody(body: string, hidden: readonly PlaceIdentity[], published?: readonly PlaceIdentity[]): string {
  if (!body.includes("```cardlink")) return body;
  return dropCards(body, (w) => !isShownPlace(w, hidden, published));
}

const FILE = /^(---\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$)\s*)([\s\S]*)$/;

/**
 * 公開リポジトリにある記事のファイルから、サイトに出さない場所だけを除く。ほかは 1 文字も変えない
 * (Akashic で書きかけの変更を混ぜない)。無ければ元の文字列をそのまま返す。
 * `published` を渡すと、登録済みで公開のどの聖地とも合わない場所も除く (名前と URL を直してから限定にした聖地の、
 * 古い値のままの写しもこれで消える)
 */
export function redactMarkdown(raw: string, hidden: readonly PlaceIdentity[], published?: readonly PlaceIdentity[]): string {
  const m = raw.match(FILE);
  if (!m) return redactBody(raw, hidden, published);
  const [, open, yaml, close, body] = m;
  return `${open}${redactYaml(yaml, hidden, published)}${close}${redactBody(body, hidden, published)}`;
}

function redactYaml(yaml: string, hidden: readonly PlaceIdentity[], published?: readonly PlaceIdentity[]): string {
  const doc = parseDocument(yaml);
  const locations = doc.get("locations");
  if (!isSeq(locations)) return yaml;
  const gone = locations.items.filter((i) => !isShownLocation(isMap(i) ? i.toJSON() : null, hidden, published));
  if (gone.length === 0) return yaml;
  if (gone.length === locations.items.length) doc.delete("locations");
  else locations.items = locations.items.filter((i) => !gone.includes(i));
  return doc.toString({ lineWidth: 0 }).trimEnd();
}

/** 住所の比べ方。「見本台1丁目7−1」も「見本台1-7-1」も同じにする */
const addressText = (s: string) =>
  s.normalize("NFKC").replace(/\s+/g, "").replace(/[‐-―−ー](?=\d)/g, "-").replace(/(\d)(?:丁目|番地?の?|号)(?=\d)/g, "$1-");

/** 住所のうち、町名と番地。都道府県・市区町村は書かれないことがあるので外す。番地の無い住所は使わない */
function addressKey(address: string | null | undefined): string | null {
  const m = addressText(address ?? "").match(/([^\d,、〒-]{2,}?)(\d+(?:-\d+)+)/);
  return m ? `${m[1].replace(/^.*[都道府県市区町村郡](?=.{2})/, "")}${m[2]}` : null;
}

/**
 * 除いたあとの記事に、聖地のことがまだ書いてあるか (地の文・題名・脚注。人が直す)。
 * `where` = どこにあるか分かるもの (地図の URL・住所・座標) がある / `name` = 正式名だけ (場所を隠す目的なら問題ない)
 */
export function placeTraces(markdown: string, place: PlaceIdentity): "where" | "name" | null {
  const url = urlKey(place.googleMapsUrl);
  const cid = url?.startsWith("cid:") ? url.slice(4) : null;
  const address = addressKey(place.address);
  // 座標は小数 4 桁 (約 10 m) まで見る。埋め込みの地図の URL にも入る
  const near = (n: number) => markdown.includes(String(n).match(/^-?\d+(?:\.\d{1,4})?/)![0]);
  if ((!!url && markdown.includes(cid ?? url)) || (!!address && addressText(markdown).includes(address)) || (near(place.latitude) && near(place.longitude))) {
    return "where";
  }
  return nameKey(markdown).includes(nameKey(place.name)) ? "name" : null;
}

/**
 * 聖地の名前・URL・位置を直したとき、本文のカードも合わせる。前の値のままの行だけを新しくする
 * (人が書き換えた行は触らない)。ID の無いカードには `place_id` を足し、あとから聖地をたどれるようにする。
 * URL が変わったら、前の店の写真 (`image`) は外す (サイトは地図のサムネイルを出す)
 */
export function syncCards(
  body: string,
  before: PlaceIdentity & { address: string | null },
  after: PlaceIdentity & { address: string | null },
): string {
  if (!body.includes("```cardlink")) return body;
  const urlOf = (p: PlaceIdentity) => p.googleMapsUrl ?? coordUrl(p.latitude, p.longitude);
  const quote = (s: string) => s.replace(/"/g, "'").trim();
  return body.replace(CARD, (whole, head: string, inner: string, tail: string) => {
    const w = cardOf(inner);
    if (!isPlaceCard(inner, w) || !isSamePlace(w, before)) return whole;
    const urlChanged = urlOf(before) !== urlOf(after) && !!w.url && urlKey(w.url) === urlKey(urlOf(before));
    const lines = inner.split("\n").filter(Boolean).flatMap((line) => {
      if (line.startsWith("title:") && nameKey(w.name ?? "") === nameKey(before.name) && before.name !== after.name) return [`title: "${quote(after.name)}"`];
      if (urlChanged && line.startsWith("url:")) return [`url: ${urlOf(after)}`];
      if (urlChanged && line.startsWith("host:")) return [`host: ${hostOf(urlOf(after))}`];
      if (urlChanged && line.startsWith("image:")) return [];
      if (line.startsWith("lat:") && w.lat === before.latitude) return [`lat: ${after.latitude}`];
      if (line.startsWith("lng:") && w.lng === before.longitude) return [`lng: ${after.longitude}`];
      if (line.startsWith("description:") && before.address && after.address !== before.address && field(inner, "description") === quote(before.address)) {
        return after.address ? [`description: "${quote(after.address)}"`] : [];
      }
      return [line];
    });
    if (!w.placeId) lines.push(`place_id: ${after.id}`);
    return `${head}\`\`\`cardlink\n${lines.join("\n")}\n\`\`\`${tail}`;
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "www.google.com";
  }
}
