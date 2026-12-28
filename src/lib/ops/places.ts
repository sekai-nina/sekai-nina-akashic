import { createHash } from "node:crypto";
import * as z from "zod";
import { PlaceCertainty, Prisma, type PlaceKind } from "@prisma/client";
import { prismaInternal, withClearance, withSession, type TransactionClient } from "@/lib/db";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { linkPlaceToArticles, linkPlaceToDossierArticles } from "@/lib/domain/article-places";
import { takeDownIfHidden } from "@/lib/domain/place-takedown";
import { insertPlaceCandidate } from "@/lib/domain/dossiers";
import { applyPlaceUpdate, articlesOfPlace, insertPlace, listAreaHints, removePlace, takeDownRemovedPlace } from "@/lib/domain/places";
import { distanceKm, nearestArea } from "@/lib/places/area-hints";
import { fetchGoogleMapsPreview } from "@/lib/places/google-maps-preview";
import { resolveGoogleMapsUrl } from "@/lib/places/resolve-google-maps-url";
import { PlacesSearchError, searchGooglePlaces } from "@/lib/places/search-google";
import { normalizeText, PLACE_KIND_LABELS } from "@/lib/utils";
import { assertNoCopy } from "./copy";
import { assertSeen, CardStale, defineOp, ID, NeedsConfirm, OpError, titleLines, type CardDraft, type CardResult, type CardRow, type OpContext, type OpUser, type Seen, type SeenSpot, type WriteContext } from "./define";
import { mentions, placeNames, pointsAsset, pointsTarget } from "./picked";
import { backupLater } from "./tags";
import { ASSET_IDS, assertDossierAsked, assertStillEditable, audit, editableDossier, visibleAssets, WRITERS } from "./write";

/**
 * 聖地マップ (docs/fitan-pane-design.md の 14)。
 *
 * - **座標と住所は AI に書かせない。** 地図の検索の結果か、頼んだ人・素材が示した Google マップの URL から
 *   サーバーが取ったもの (`seen.spots`) を番号で選ばせる
 * - 候補が 1 つに決まらなければ登録しない。選ぶのは頼んだ人
 * - 登録・つなぐ・直すは、すぐ戻せるので聞かずにする。**公開中の記事につなぐ・公開中の記事に載っている聖地を直す・消すは確認カード。**
 *   公開サイトの地図は、公開中の記事につないだ聖地だけで作られる (聖地の登録だけでは出ない)
 * - 公開範囲は変えさせない。サイトに出したくない場所 (生活圏など) は画面で「限定」にする
 */
const KINDS = Object.keys(PLACE_KIND_LABELS) as [PlaceKind, ...PlaceKind[]];
const KIND_NOTE = KINDS.map((k) => `${k}=${PLACE_KIND_LABELS[k]}`).join("・");
const ON_SCREEN = "聖地マップの画面 (/places) で確かめてください";
/** 1 回の頼みで地図を検索する回数の上限 (Google の Text Search Pro。無料の分を超えると 1 回 $0.032) */
export const MAX_MAP_SEARCHES = 5;
const MAP_RESULTS = 6;
const LIST_LIMIT = 20;
/** 同じ名前で、これより近ければ同じ場所とみなす */
const SAME_NAME_KM = 1;
/** 名前の片方がもう片方を含み、これより近ければ、同じ場所かもしれないので確かめる */
const SAME_SPOT_KM = 0.03;
const NEAR_KM = 0.05;

const href = (id: string) => `/places/${id}`;
export { href as placeHref };
const key = (s: string) => normalizeText(s).replace(/[\s・、,。.()（）「」\-‐－]/g, "");

const PLACE = {
  id: true, entityId: true, latitude: true, longitude: true, googleMapsUrl: true, address: true, kind: true, area: true, classification: true,
  entity: { select: { canonicalName: true, description: true, aliases: true } },
} as const satisfies Prisma.PlaceSelect;
export type PlaceRow = Prisma.PlaceGetPayload<{ select: typeof PLACE }>;

export const metaOf = (p: { address: string | null; kind: PlaceKind | null; area: string | null }) =>
  [p.area, p.kind && PLACE_KIND_LABELS[p.kind], p.address].filter(Boolean).join(" ・ ") || "聖地";
const note = (seen: Seen, p: PlaceRow) => seen.places.set(p.id, { title: p.entity.canonicalName, meta: metaOf(p) });

/** 公開サイトの地図に出ているか (公開中の記事につながっていて、公開範囲が internal まで) */
async function publishedArticles(tx: TransactionClient, p: PlaceRow): Promise<string[]> {
  if (!isPublishablePlace(p)) return [];
  const rows = await tx.article.findMany({ where: { AND: [articlesOfPlace(p.id), { draft: false }] }, orderBy: { date: "desc" }, select: { title: true } });
  return rows.map((a) => a.title);
}

/** 今、公開サイトの地図に出ているか */
export const placeOnSite = (user: OpUser, placeId: string) =>
  withSession(user, async (tx) => {
    const p = await tx.place.findUnique({ where: { id: placeId }, select: PLACE });
    return !!p && (await publishedArticles(tx, p)).length > 0;
  });

async function describe(tx: TransactionClient, p: PlaceRow) {
  const [articles, assets, live] = await Promise.all([
    tx.articlePlace.findMany({ where: { placeId: p.id }, take: 10, select: { article: { select: { shortId: true, title: true, draft: true } } } }),
    tx.assetEntity.count({ where: { entityId: p.entityId } }),
    publishedArticles(tx, p),
  ]);
  return {
    id: p.id, name: p.entity.canonicalName, address: p.address, kind: p.kind && PLACE_KIND_LABELS[p.kind], area: p.area, description: p.entity.description.slice(0, 300),
    onSite: live.length > 0, linkedAssets: assets, articles: articles.map((a) => a.article),
  };
}

/** いま開いている聖地 (`/places/[id]`)。見えなければ null */
export async function placeForAi(user: OpUser, seen: Seen, id: string) {
  return withSession(user, async (tx) => {
    const p = await tx.place.findUnique({ where: { id }, select: PLACE });
    if (!p) return null;
    note(seen, p);
    return describe(tx, p);
  });
}

export async function findPlace(ctx: OpContext, tx: TransactionClient, id: string): Promise<PlaceRow> {
  assertSeen(ctx, "places", [id]);
  const p = await tx.place.findUnique({ where: { id }, select: PLACE });
  if (!p) throw new OpError("その聖地は見つからないか、ここでは変えられません");
  return p;
}

export const searchPlacesOp = defineOp({
  name: "place.list",
  tool: "search_places",
  label: "登録済みの聖地を探す",
  risk: "read",
  roles: WRITERS,
  notWhileWriting: true,
  step: (i) => (i.q ? `聖地マップで「${i.q.slice(0, 20)}」を探しています` : "聖地マップを見ています"),
  description: "聖地マップに登録済みの場所を、名前・住所・エリアの一部で探す。登録済みの聖地を直す・素材や記事につなぐ・消す前に、これで id を確かめる。",
  input: z.object({ q: z.string().trim().max(60).default("") }),
  async run({ user, seen }, i) {
    return withSession(user, async (tx) => {
      const all = await tx.place.findMany({ orderBy: { createdAt: "desc" }, select: PLACE });
      const words = normalizeText(i.q).split(" ").filter(Boolean).map(key);
      const hit = all.filter((p) => {
        const hay = key([p.entity.canonicalName, JSON.stringify(p.entity.aliases), p.address, p.area].join(" "));
        return words.every((w) => hay.includes(w));
      });
      const shown = hit.slice(0, LIST_LIMIT);
      const live = new Set(
        (await tx.articlePlace.findMany({ where: { placeId: { in: shown.map((p) => p.id) }, article: { draft: false } }, select: { placeId: true } })).map((r) => r.placeId),
      );
      for (const p of shown) note(seen, p);
      return {
        total: hit.length,
        items: shown.map((p) => ({ id: p.id, name: p.entity.canonicalName, address: p.address, kind: p.kind && PLACE_KIND_LABELS[p.kind], area: p.area, onSite: live.has(p.id) })),
      };
    });
  },
});

// ------------------------------------------------------------
// 地図で探す
// ------------------------------------------------------------

type Match = { kind: "same" | "samename" | "similar"; place: PlaceRow } | { kind: "hidden" } | null;

/** 別名。API・画面から作った聖地では、JSON の文字列として入っている */
export function aliasesOf(p: PlaceRow): string[] {
  let raw: unknown = p.entity.aliases;
  try {
    if (typeof raw === "string") raw = JSON.parse(raw);
  } catch {
    return [];
  }
  return Array.isArray(raw) ? raw.filter((a): a is string => typeof a === "string") : [];
}

/**
 * もう登録がある場所か。**機密が上の聖地も含めて全部見る** (見えないものと二重にしないため)。
 * 見えないものに当たったときは、あることを言わずに断る (`hidden`)
 */
async function loadRegistered(user: OpUser) {
  const [all, visible] = await Promise.all([
    withClearance("restricted", (tx) => tx.place.findMany({ select: PLACE })),
    withSession(user, (tx) => tx.place.findMany({ select: { id: true } })),
  ]);
  const mine = new Set(visible.map((p) => p.id));
  return {
    match(spot: Pick<SeenSpot, "lat" | "lng" | "url">, names: readonly string[], except?: string): Match {
      const keys = names.map(key).filter(Boolean);
      const rows = all.filter((p) => p.id !== except).map((p) => ({ p, km: distanceKm(spot.lat, spot.lng, p.latitude, p.longitude), names: [p.entity.canonicalName, cleanPlaceName(p.entity.canonicalName, p.address), ...aliasesOf(p)].map(key).filter(Boolean) }));
      const same = rows.find(
        ({ p, km, names: have }) =>
          (km <= SAME_NAME_KM && have.some((n) => keys.includes(n))) ||
          (!!p.googleMapsUrl && p.googleMapsUrl === spot.url),
      );
      const samename = rows.find(({ p }) => names.some((n) => p.entity.canonicalName === n));
      // 「とびっちょ」と「とびっちょ 本店」は同じ店かもしれないが、建物とその中の店のこともある
      const similar = rows.find(({ p, km, names: have }) => mine.has(p.id) && km <= SAME_SPOT_KM && have.some((n) => keys.some((k) => n.includes(k) || k.includes(n))));
      const hit = same ?? samename ?? similar;
      if (!hit) return null;
      if (!mine.has(hit.p.id)) return { kind: "hidden" };
      return { kind: same ? "same" : samename ? "samename" : "similar", place: hit.p };
    },
    near: (spot: Pick<SeenSpot, "lat" | "lng">) => all.filter((p) => mine.has(p.id) && distanceKm(spot.lat, spot.lng, p.latitude, p.longitude) <= NEAR_KM).map((p) => p.entity.canonicalName),
  };
}

const spotId = (s: { name: string; lat: number; lng: number }) => `s_${createHash("sha256").update(`${s.name}|${s.lat.toFixed(6)}|${s.lng.toFixed(6)}`).digest("base64url").slice(0, 12)}`;

async function searchMap(ctx: Pick<OpContext, "maps">, q: string, options: Parameters<typeof searchGooglePlaces>[1]) {
  if (ctx.maps.left <= 0) throw new OpError(`地図の検索は 1 回の頼みで ${MAX_MAP_SEARCHES} 回までです。見つかった分で答えて、残りはもう一度頼んでもらってください`);
  ctx.maps.left--;
  ctx.maps.used++;
  try {
    return (await searchGooglePlaces(q, options)).filter((h) => h.name.trim());
  } catch (e) {
    console.error("[fitan] 地図を検索できませんでした", e instanceof PlacesSearchError ? `${e.status}` : e instanceof Error ? e.message : e);
    if (e instanceof PlacesSearchError && e.status === 400) throw new OpError("その言葉では地図を検索できませんでした。店や施設の名前で探してください");
    throw new OpError(e instanceof PlacesSearchError && e.status === null ? `地図の検索が使えない設定です。${ON_SCREEN}` : "いま地図を検索できません。少し待って、もう一度頼んでもらってください");
  }
}

/** 文の中にその URL があるか。途中で切った URL (座標がずれる) は認めない */
export function hasUrl(text: string, url: string): boolean {
  for (let at = text.indexOf(url); at >= 0; at = text.indexOf(url, at + 1)) {
    if (!/^(?:[\w%/=&@!~#+-]|[.,:;?][\w%/=&@!~#+-])/.test(text.slice(at + url.length))) return true;
  }
  return false;
}

/** URL は、頼んだ人の文か、この会話で中身を開いた素材・記事にあるものだけ (AI が作った URL を使わせない) */
async function assertGivenUrl(ctx: Pick<OpContext, "user" | "seen" | "said">, url: string) {
  if (hasUrl(ctx.said, url)) return;
  const opened = { in: [...ctx.seen.opened] };
  const texts = await withSession(ctx.user, async (tx) => {
    const [assets, bodies, sources, articles] = await Promise.all([
      tx.asset.findMany({ where: { id: opened }, select: { description: true } }),
      tx.assetText.findMany({ where: { assetId: opened, content: { contains: url } }, take: 20, select: { content: true } }),
      tx.sourceRecord.findMany({ where: { assetId: opened, url }, take: 1, select: { url: true } }),
      tx.article.findMany({ where: { shortId: { in: [...ctx.seen.articles.keys()] }, body: { contains: url } }, take: 20, select: { body: true } }),
    ]);
    return [...assets.map((a) => a.description), ...bodies.map((b) => b.content), ...sources.map((x) => x.url), ...articles.map((a) => a.body)];
  });
  if (!texts.some((t) => hasUrl(t ?? "", url))) throw new OpError("その URL は、頼んだ人の文にも、開いた素材・記事にもありません。query で場所の名前を探してください");
}

const ADDRESS_PART = /丁目|番地|\d\s*[番号](?![館店棟街])|\d\s*[-‐‑–—−ー]\s*\d/;
const FLOOR = /^(?:B?\d+F|(?:地下)?\d+階)$/i;

/**
 * 地図の名前に番地が混じっていることがある (「押上１丁目１−２ スカイアリーナ」)。住所にもある番地の部分だけを、前後から落とす。
 * 住所に無い数字は店の名前かもしれないので残す
 */
export function cleanPlaceName(name: string, address: string | null): string {
  const parts = name.trim().split(/[\s、,]+/);
  const where = key(address ?? "");
  const isAddress = (x: string) => ADDRESS_PART.test(x.normalize("NFKC")) && where.includes(key(x));
  const isFloor = (x: string) => FLOOR.test(x.normalize("NFKC"));
  let from = 0;
  let to = parts.length;
  while (from < to && (isAddress(parts[from]) || (from > 0 && isFloor(parts[from])))) from++;
  while (to > from && isAddress(parts[to - 1])) to--;
  if (from === 0 && to === parts.length) return name.trim();
  const rest = parts.slice(from, to).join(" ");
  return rest.length >= 2 ? rest : name.trim();
}

/** 片方の住所がもう片方の続きか。「1−1」と「1−12」は別の番地 */
function sameAddress(a: string, b: string): boolean {
  const [short, long] = [key(a), key(b)].sort((x, y) => x.length - y.length);
  const at = short ? long.indexOf(short) : -1;
  return at >= 0 && !(/\d$/.test(short) && /^\d/.test(long.slice(at + short.length)));
}

/** 同じ建物の同じ名前が、住所の細かさだけ違って 2 つ以上返ることがある。細かいほうを 1 つ残す */
function mergeSame(spots: FoundSpot[]): FoundSpot[] {
  const out: FoundSpot[] = [];
  for (const s of spots) {
    const i = out.findIndex((o) => key(o.name) === key(s.name) && distanceKm(o.lat, o.lng, s.lat, s.lng) <= 0.1 && sameAddress(o.address, s.address));
    if (i < 0) out.push(s);
    else if (key(s.address).length > key(out[i].address).length) out[i] = s;
  }
  return out;
}

type FoundSpot = Omit<SeenSpot, "rivals" | "offered" | "registered">;

async function spotFromUrl(ctx: Pick<OpContext, "user" | "seen" | "said" | "maps">, url: string): Promise<FoundSpot[]> {
  await assertGivenUrl(ctx, url);
  const r = await resolveGoogleMapsUrl(url);
  if (!r.ok) {
    // 座標の無い URL (?q=店の名前) は、その名前で探し直す
    let name = "";
    try {
      const u = new URL(r.expanded ?? url);
      name = r.error === "no_coordinates" ? (u.searchParams.get("q") ?? u.searchParams.get("query") ?? "").trim() : "";
    } catch {
      // 下で断る
    }
    if (!name) throw new OpError(r.error === "no_coordinates" ? "その URL からは場所が分かりませんでした。店や施設の名前を聞いてください" : "Google マップの URL ではありません");
    return fromSearch(ctx, name.slice(0, 100));
  }
  const [preview, hits] = await Promise.all([
    fetchGoogleMapsPreview(r.googleMapsUrl),
    // ページから住所が取れないことが多いので、同じ場所を地図の検索でも引く
    r.name && ctx.maps.left > 0 ? searchMap(ctx, r.name, { limit: 3, near: { lat: r.lat, lng: r.lng } }).catch(() => []) : [],
  ]);
  const hit = hits.find((h) => distanceKm(h.lat, h.lng, r.lat, r.lng) <= 0.1 && (key(h.name).includes(key(r.name)) || key(r.name).includes(key(h.name))));
  const address = hit?.address || preview?.address || "";
  return [{ name: r.name ? cleanPlaceName(r.name, address) : "名前の無い地点", address, lat: r.lat, lng: r.lng, url: r.googleMapsUrl, query: null }];
}

async function fromSearch(ctx: Pick<OpContext, "maps">, query: string): Promise<FoundSpot[]> {
  const hits = await searchMap(ctx, query, { limit: MAP_RESULTS });
  return mergeSame(hits.map((h) => ({ name: cleanPlaceName(h.name, h.address), address: h.address, lat: h.lat, lng: h.lng, url: h.googleMapsUrl || `https://www.google.com/maps/search/?api=1&query=${h.lat},${h.lng}`, query })));
}

export const searchMapOp = defineOp({
  name: "place.find",
  tool: "search_map",
  label: "地図で場所を探す",
  risk: "read",
  // 探す言葉が外に出て料金もかかるので、ネット検索と同じく、ペーンをほかの人に開いても admin だけのまま
  roles: ["admin"],
  notWhileWriting: true,
  step: (i) => (i.url ? "Google マップの URL を確かめています" : `地図で「${(i.query ?? "").slice(0, 20)}」を探しています`),
  description:
    "Google マップで店・施設・公園などの場所を探し、住所つきの候補を返す (spotId)。聖地に登録する前に必ず使う。query は店や施設の名前と、分かっていれば地名 (「江ノ島 とびっちょ」)。" +
    "支店名や地名を推測で足さない。頼んだ人か素材が Google マップの URL を示していれば、query でなく url にそのまま入れる。registered があれば、もう聖地に登録がある。",
  input: z
    .object({ query: z.string().trim().min(1).max(100).optional(), url: z.string().trim().min(1).max(2_000).optional() })
    .refine((i) => !!i.query !== !!i.url, "query か url のどちらか 1 つを入れてください"),
  async run(ctx, i) {
    const [found, registered] = await Promise.all([i.url ? spotFromUrl(ctx, i.url) : fromSearch(ctx, i.query!), loadRegistered(ctx.user)]);
    const byId = new Map(found.map((s) => [spotId(s), s]));
    const ids = [...byId.keys()];
    const earlier = refinedFrom(ctx, found);
    const rivals = [...new Set([...ids, ...earlier])];
    const items = ids.map((id) => {
      const s = byId.get(id)!;
      const m = registered.match(s, [s.name]);
      if (m && m.kind !== "hidden") note(ctx.seen, m.place);
      const next: SeenSpot = { ...s, rivals: rivals.filter((x) => x !== id), offered: ctx.seen.spots.get(id)?.offered ?? 0, registered: m?.kind === "same" ? m.place.id : null };
      ctx.seen.spots.delete(id);
      ctx.seen.spots.set(id, next);
      return {
        spotId: id, name: s.name, address: s.address || "(住所は取れなかった)",
        ...(m?.kind === "same" ? { registered: { placeId: m.place.id, name: m.place.entity.canonicalName } } : {}),
        ...(registered.near(s).length ? { registeredNearby: registered.near(s).slice(0, 5) } : {}),
      };
    });
    if (rivals.length > 1) ctx.maps.open = [...new Set([...ctx.maps.open, ...ids])];
    return {
      items,
      ...(ids.length && rivals.length > 1 ? { note: "候補が複数ある。どれか 1 つに決まる手がかりが頼みの文に無ければ、登録せずに、合いそうな候補を [[spot:ID]] で見せて選んでもらう" } : {}),
      ...(ids.length === 0 ? { note: "見つからない。言い方を変えて探し直すか、Google マップの URL を貼ってもらう" } : {}),
    };
  },
});

/**
 * 前の検索で割れた候補を、言葉を足して探し直しただけなら、その候補も残す。
 * AI が推測の支店名を足して 1 件に絞っても、決まったことにはしない
 */
function refinedFrom(ctx: Pick<OpContext, "seen" | "maps">, found: FoundSpot[]): string[] {
  const open = ctx.maps.open.flatMap((id) => {
    const s = ctx.seen.spots.get(id);
    return s ? [{ id, s }] : [];
  });
  const groups = Map.groupBy(open, ({ s }) => s.query);
  return [...groups].flatMap(([query, group]) => {
    const shared = (query ?? "").split(/\s+/).map(key).filter((w) => w.length >= 2 && group.every(({ s }) => key(s.name).includes(w)));
    const again = found.some((f) => group.some(({ id }) => id === spotId(f)) || shared.some((w) => key(f.name).includes(w)));
    return again ? group.map(({ id }) => id) : [];
  });
}

/** 決まった場所と、一緒に出ていた候補を、返事に付ける候補から外す */
function settle(ctx: OpContext, id: string, s: SeenSpot) {
  ctx.maps.open = ctx.maps.open.filter((x) => x !== id && !s.rivals.includes(x));
}

const ORDINALS = ["一", "二", "三", "四", "五", "六"];
/** 「2 つ目」「二番」「最初の」。言っていなければ null */
function ordinalIn(text: string): number | null {
  const t = text.normalize("NFKC").trim();
  if (/最初|いちばん上|一番上/.test(t)) return 1;
  const m = t.match(/([1-6一二三四五六])\s*(?:番|つ目|つめ|件目|個目|こめ|枚目)/) ?? t.match(/^([1-6])(?:で|の|が|を|$)/);
  return m ? (ORDINALS.indexOf(m[1]) + 1 || Number(m[1])) : null;
}

const pairs = (s: string) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));

/** 見せた候補のうち、返事がこれを指しているか。「はい」「お願い」だけでは選んだことにならない */
function picked(ctx: OpContext, s: SeenSpot, others: SeenSpot[]): boolean {
  const shown = others.filter((o) => o.offered);
  if (!shown.length) return true;
  const n = ordinalIn(ctx.request);
  if (n !== null) return n === s.offered;
  const textOf = (x: SeenSpot) => pairs(key(`${x.name}/${x.address}`));
  const asked = key(ctx.request);
  /** その候補にだけある言葉が、返事に入っている */
  const points = (x: SeenSpot) => {
    const rest = new Set([s, ...shown].filter((o) => o !== x).flatMap((o) => [...textOf(o)]));
    return [...textOf(x)].some((w) => !rest.has(w) && asked.includes(w));
  };
  return points(s) && !shown.some(points);
}

/** 1 つに決まっている場所か。候補が割れたら、頼んだ人の文だけを見て決める */
function assertDecided(ctx: OpContext, id: string, s: SeenSpot) {
  if (s.rivals.length === 0) return;
  const asked = key(ctx.request);
  const others = s.rivals.flatMap((r) => ctx.seen.spots.get(r) ?? []);
  if (s.offered && picked(ctx, s, others)) return;
  if (namedExactly(ctx, s)) return;
  // 「とびっちょの本店を登録して」: 探した言葉がすべて頼みの文にあり、それで 1 件に絞れた
  const words = (s.query ?? "").split(/\s+/).map(key).filter(Boolean);
  if (words.length && words.every((w) => asked.includes(w)) && !others.some((o) => o.query === s.query)) return;
  const mine = key(s.name);
  if (mine.length >= 2 && asked.includes(mine) && !others.some((o) => key(o.name).includes(mine) || asked.includes(key(o.name)))) return;
  ctx.maps.open = [...new Set([...ctx.maps.open, id, ...s.rivals])];
  throw new OpError(`候補が ${s.rivals.length + 1} 件あり、どれかを頼んだ人が決めていません。登録せずに、合いそうな候補を [[spot:ID]] で見せて選んでもらってください`);
}

/** 頼みの文に、その場所の住所がそのままある (候補のボタンを押した) */
const namedExactly = (ctx: OpContext, s: SeenSpot) => !!s.address && key(ctx.request).includes(key(s.address));

// ------------------------------------------------------------
// 登録
// ------------------------------------------------------------

const DESCRIPTION = z.string().trim().max(500);
const NAME = z.string().trim().min(1).max(80);
const AREA = z.string().trim().min(1).max(30);
const REASON = z.string().trim().min(1).max(300);

interface Evidence {
  assets: string[];
  articles: string[];
  pages: { title: string; url: string }[];
}

/** 名前は、頼んだ人が言ったものだけ (言われなければ地図の名前) */
function assertGivenName(ctx: OpContext, name: string | undefined, spot?: SeenSpot) {
  if (!name || (spot && key(name) === key(spot.name)) || key(ctx.said).includes(key(name))) return;
  throw new OpError("name に使えるのは、頼んだ人が言った名前だけです。言われていなければ name を省き、地図の名前で登録してください");
}

/** エリアは、すでにあるものか、頼んだ人が言ったものだけ。無ければ一番近いエリア */
async function areaFor(ctx: OpContext, area: string | undefined, spot: SeenSpot | null): Promise<string | null | undefined> {
  if (!area && !spot) return undefined;
  const hints = await listAreaHints(ctx.user.clearance);
  const known = area && hints.find((h) => key(h.area) === key(area));
  if (known) return known.area;
  if (area && key(ctx.said).includes(key(area))) return area;
  if (!spot) throw new OpError(`エリア「${area}」はまだありません。今あるのは ${hints.slice(0, 30).map((h) => h.area).join("、")}`);
  return nearestArea(hints, spot.lat, spot.lng);
}

const REGISTER = z.object({
  spotId: ID.describe("search_map の結果"),
  name: NAME.optional().describe("頼んだ人が名前を指定したときだけ"),
  kind: z.enum(KINDS).optional(),
  area: AREA.optional().describe("頼んだ人がエリアを指定したときだけ"),
  description: DESCRIPTION.optional(),
  assetIds: ASSET_IDS.optional().describe("場所の根拠にした素材。聖地につなぐ"),
  articleId: ID.optional().describe("場所の根拠にした記事か、つなぐよう頼まれた記事の shortId"),
  dossierId: ID.optional().describe("つなぐよう頼まれた企画"),
  webIds: z.array(ID).max(5).optional().describe("場所の根拠にしたネットのページ"),
});
type Register = z.output<typeof REGISTER> & {
  spot?: SeenSpot;
  evidence?: Evidence;
  /** 根拠と確かめられず、つながなかったもの */
  dropped?: string[];
  /** 本文が保存前なので、開いている企画・記事にはつながなかった */
  saveFirst?: boolean;
};

/** 作業台での登録は、断られなければ開いている企画にもつなぐ。本文が保存前なら、登録だけにする */
function deskTarget(ctx: OpContext, i: Register): Pick<Register, "articleId" | "dossierId" | "saveFirst"> {
  const { desk } = ctx;
  const given = { articleId: i.articleId, dossierId: i.dossierId };
  if (!desk) return given;
  const onDesk = i.dossierId === desk.dossierId || (!!desk.article && i.articleId === desk.article.shortId);
  if (!onDesk && (i.dossierId || i.articleId || /登録だけ|つな(?:が|げ)な|(?:企画|記事)に?[はも]?(?:入れ|いれ|足さ|加え|載せ|追加し)な/.test(ctx.said))) return given;
  if (desk.article && ctx.editing.includes(desk.article.shortId)) return { articleId: undefined, dossierId: undefined, saveFirst: true };
  return onDesk ? given : { articleId: undefined, dossierId: desk.dossierId };
}

function getSpot(ctx: OpContext, id: string): SeenSpot {
  const s = ctx.seen.spots.get(id);
  if (!s) throw new OpError("その場所は、この会話の地図の検索で見つけたものではありません。search_map で探してください");
  assertDecided(ctx, id, s);
  return s;
}

const sourceLine = (s: SeenSpot) => (s.query === null ? "渡された Google マップの URL" : `地図の検索（${s.query}）`);
const evidenceLines = (e: Evidence) => [
  ...e.assets.map((t) => `素材「${t}」`),
  ...e.articles.map((t) => `記事「${t}」`),
  ...e.pages.map((p) => `ネットのページ「${p.title}」（${new URL(p.url).host}）`),
];

function placeRows(name: string, spot: SeenSpot, i: Register): CardRow[] {
  return [
    { label: "名前", lines: [name], strong: true },
    { label: "住所", lines: [spot.address || "取れませんでした"] },
    { label: "分類", lines: [[i.kind ? PLACE_KIND_LABELS[i.kind] : "未設定", i.area ?? "エリア未設定"].join(" ・ ")] },
    { label: "場所の取り方", lines: [sourceLine(spot)] },
  ];
}

/** 素材・記事のうち、頼んだ人が指したか、中身にその場所の名前が出るもの。会話で見せただけのものは入らない */
async function verified(ctx: OpContext, names: readonly string[], assetIds: readonly string[], articleId?: string) {
  const open = assetIds.filter((id) => !pointsAsset(ctx.pointed, ctx.said, id, ctx.seen.assets.get(id)!.title));
  const toArticle = !articleId || (/記事/.test(ctx.said) && pointsTarget(ctx.pointed, ctx.said, "articles", articleId, ctx.seen.articles.get(articleId)!.title));
  const found = open.length || !toArticle
    ? await withSession(ctx.user, async (tx) => {
        const [assets, article] = await Promise.all([
          open.length
            ? tx.asset.findMany({ where: { id: { in: open } }, select: { id: true, title: true, description: true, texts: { select: { content: true } }, videoCaption: { select: { text: true } } } })
            : [],
          toArticle ? null : tx.article.findUnique({ where: { shortId: articleId }, select: { title: true, body: true } }),
        ]);
        return {
          assets: new Set(assets.filter((a) => [a.title, a.description, a.videoCaption?.text, ...a.texts.map((t) => t.content)].some((t) => !!t && mentions(t, names))).map((a) => a.id)),
          article: !!article && mentions(`${article.title}\n${article.body}`, names),
        };
      })
    : { assets: new Set<string>(), article: false };
  return { assetIds: assetIds.filter((id) => !open.includes(id) || found.assets.has(id)), article: toArticle || found.article };
}

export const registerPlaceOp = defineOp({
  name: "place.create",
  tool: "register_place",
  label: "聖地に登録する",
  risk: "undoable",
  about: "place",
  roles: WRITERS,
  intents: ["add", "create"],
  notWhileWriting: true,
  step: "聖地に登録しています",
  description:
    "search_map で見つけた場所を聖地マップに登録する。頼んだ人が「登録して」「聖地にして」と言ったときだけ使う。座標と住所は spotId から自動で入る。" +
    "assetIds・articleId・webIds には、その場所の話だと分かる素材・記事・ネットのページだけを入れる。前の話で見せただけのものは入れない。根拠が頼んだ人の言葉だけなら省く。素材と、まだ公開していない記事には、つなぐところまでする。" +
    `kind は分かるときだけ: ${KIND_NOTE}。description は、そこで何をしたかを素材か頼んだ人の言葉をもとに 1 文で。分からなければ省く。`,
  input: REGISTER,
  count: (i) => Math.max(1, i.assetIds?.length ?? 0),
  async resolve(ctx, i: Register) {
    const spot = getSpot(ctx, i.spotId);
    assertSeen(ctx, "assets", i.assetIds ?? []);
    assertSeen(ctx, "articles", i.articleId ? [i.articleId] : []);
    assertSeen(ctx, "dossiers", i.dossierId ? [i.dossierId] : []);
    const pages = (i.webIds ?? []).map((id) => {
      const p = ctx.seen.web.get(id);
      if (!p) throw new OpError(`この会話で見ていないページです: ${id}`);
      return { title: p.title, url: p.url };
    });
    if (!i.name && spot.name === "名前の無い地点") throw new OpError("その URL からは名前が分かりませんでした。何という名前で登録するか聞いてください");
    assertGivenName(ctx, i.name, spot);
    const names = placeNames(i.name ?? spot.name, spot.query).concat(placeNames(spot.name));
    const [area, , ok] = await Promise.all([areaFor(ctx, i.area, spot), assertNoCopy(ctx, "説明", i.description), verified(ctx, names, i.assetIds ?? [], i.articleId)]);
    const known = pages.filter((_, n) => {
      const p = ctx.seen.web.get(i.webIds![n])!;
      return mentions([p.title, ...p.quotes].join("\n"), names);
    });
    const articleId = ok.article ? i.articleId : undefined;
    const askedDossier = !i.dossierId || (/企画/.test(ctx.said) && pointsTarget(ctx.pointed, ctx.said, "dossiers", i.dossierId, ctx.seen.dossiers.get(i.dossierId)!.title));
    const dropped = [
      ...(i.assetIds ?? []).filter((id) => !ok.assetIds.includes(id)).map((id) => `素材「${ctx.seen.assets.get(id)!.title}」`),
      ...(i.articleId && !articleId ? [`記事「${ctx.seen.articles.get(i.articleId)!.title}」`] : []),
    ];
    const kept: Register = {
      ...i,
      assetIds: ok.assetIds.length ? ok.assetIds : undefined,
      articleId,
      dossierId: askedDossier || i.dossierId === ctx.desk?.dossierId ? i.dossierId : undefined,
      // 説明も、確かめられなかった素材から書いたものかもしれない
      description: dropped.length && !ok.assetIds.length && !articleId ? undefined : i.description,
    };
    return {
      ...kept,
      ...deskTarget(ctx, kept),
      dropped,
      area: area ?? undefined,
      spot,
      evidence: {
        assets: ok.assetIds.map((id) => ctx.seen.assets.get(id)!.title),
        articles: articleId ? [ctx.seen.articles.get(articleId)!.title] : [],
        pages: known,
      },
    };
  },
  async bulk(ctx, i: Register): Promise<CardDraft> {
    const name = i.name ?? i.spot!.name;
    const [assets, dossier] = await withSession(ctx.user, async (tx) => [
      i.assetIds?.length ? await visibleAssets(tx, i.assetIds) : [],
      i.dossierId ? await editableDossier(tx, ctx.user, i.dossierId) : null,
    ] as const);
    return {
      title: assets.length > 1 ? `聖地に登録して、素材 ${assets.length} 件につなぎますか？` : "聖地に登録しますか？",
      button: "登録する",
      rows: [
        ...placeRows(name, i.spot!, i),
        ...(assets.length ? [{ label: "素材", lines: titleLines(assets.map((a) => a.title || "(題名なし)")) }] : []),
        ...(dossier ? [{ label: "企画", lines: [dossier.title] }] : []),
        { label: "根拠", lines: titleLines(orAsked(evidenceLines(i.evidence!)), 5) },
      ],
      note: "登録しただけでは、サイトには出ません。押したあとも「元に戻す」で戻せます。",
      href: "/places",
      state: {},
    };
  },
  async run(ctx, i: Register) {
    const spot = i.spot!;
    const name = i.name ?? spot.name;
    assertRegistrable(ctx, (await loadRegistered(ctx.user)).match(spot, [name, spot.name]), i.spotId, spot);
    const done = await guardUnique(() =>
      withSession(ctx.user, async (tx) => {
        const existed = await tx.entity.findUnique({ where: { type_canonicalName: { type: "place", canonicalName: name } }, select: { id: true, description: true } });
        const place = await insertPlace(tx, {
          canonicalName: name, latitude: spot.lat, longitude: spot.lng, googleMapsUrl: spot.url, address: spot.address || undefined,
          kind: i.kind ?? null, area: i.area ?? null, description: i.description, classification: "internal",
        });
        // 公開中の記事が絡む分はつながず、link_place の確認カードに回す (登録だけでは、サイトに何も出ない)
        const targets: Targets = { assetIds: i.assetIds ?? [], articleId: i.articleId, dossierId: i.dossierId };
        const live = await liveTargets(tx, ctx.user, targets);
        const linkable: Targets = { assetIds: targets.assetIds, articleId: live.article.length ? undefined : i.articleId, dossierId: live.dossier.length ? undefined : i.dossierId };
        assertNotEditing(ctx, await articlesTouched(tx, linkable));
        const links = await link(tx, ctx, place, linkable);
        if (links.changed > ctx.limit) throw new NeedsConfirm();
        const saved = await tx.place.findUniqueOrThrow({ where: { id: place.id }, select: PLACE });
        const waiting = [...new Set([...live.article, ...live.dossier])];
        await ctx.record(tx, {
          summary: [
            `「${name}」を聖地に登録しました`,
            `住所: ${spot.address || "取れませんでした。聖地の画面で入れてください"}`,
            `分類: ${i.kind ? PLACE_KIND_LABELS[i.kind] : "未設定"} ・ エリア: ${i.area ?? "未設定"}`,
            `場所の取り方: ${sourceLine(spot)}`,
            ...evidenceSummary(titleLines(evidenceLines(i.evidence!), 5), links.lines),
            "まだサイトには出ません。公開中の記事につなぐと出ます",
          ].join("\n"),
          href: href(place.id),
          count: Math.max(1, links.changed),
          before: { entity: existed },
          after: { place: saved, links: links.saved },
        });
        await audit(tx, ctx, "place.create", "Place", place.id, { canonicalName: name, assetIds: targets.assetIds });
        note(ctx.seen, saved);
        return { place: saved, waiting };
      }),
    );
    settle(ctx, i.spotId, spot);
    const s = ctx.seen.spots.get(i.spotId);
    if (s) s.registered = done.place.id;
    backupLater(i.assetIds ?? []);
    return {
      ok: true, placeId: done.place.id, name, address: spot.address, area: i.area ?? null, onSite: false,
      ...(i.dropped?.length ? { notEvidence: i.dropped, evidenceNote: "この場所の話だと確かめられなかったので、つないでいない。根拠にしたと書かない" } : {}),
      ...(done.waiting.length ? { notLinked: done.waiting, note: "公開中の記事が絡むので、まだつないでいない。つなぐところまで頼まれていれば、続けて link_place を使うと確認カードが出る" } : {}),
      ...(i.saveFirst ? { note: "本文に保存していない変更があるので、記事と企画にはまだつないでいない。本文を保存してから [[choice:さっき登録した聖地を記事に追加して]] を押すよう伝える" } : {}),
    };
  },
  async undo(tx, _user, saved) {
    const { place, links } = saved.after as { place: PlaceRow; links: SavedLinks };
    const { entity } = saved.before as { entity: { id: string; description: string } | null };
    await lockPlace(tx, place.id);
    const now = await tx.place.findUnique({ where: { id: place.id }, select: PLACE });
    if (!now) throw new OpError("この聖地はもうありません");
    if (!samePlace(now, place)) throw new OpError("登録したあとで聖地が書き換えられているので戻せません。消すときは聖地の画面から消してください");
    if ((await publishedArticles(tx, now)).length) throw new OpError("登録したあとで公開中の記事に載ったので、ここからは戻せません。消すときは「この聖地を消して」と頼むと、確認カードが出ます");
    // 見えない機密の素材・ほかの人の企画につながっていないかも見る。どこにつながっているかは言わない
    if (await linkedElsewhere(place, links)) throw new OpError(`登録したあとでつながりが変わっているので、ここからは戻せません。${ON_SCREEN}`);
    await unlink(tx, place.id, links);
    if (entity) {
      // 前からあった名前だけの項目は残す
      await tx.place.delete({ where: { id: place.id } });
      await tx.entity.update({ where: { id: entity.id }, data: { description: entity.description } });
    } else {
      await removePlace(tx, place.id);
    }
    backupLater(links.assets.map((l) => l.assetId));
  },
});

const orAsked = (lines: string[]) => (lines.length ? lines : ["なし（頼んだ人の言葉だけで登録）"]);

/** 根拠と、つないだもの。同じなら 1 行にまとめる */
function evidenceSummary(evidence: string[], linked: string[]): string[] {
  if (linked.length && evidence.join() === linked.join()) return [`根拠（つなぎました）: ${linked.join("、")}`];
  return [`根拠: ${orAsked(evidence).join("、")}`, ...(linked.length ? [`つないだもの: ${linked.join("、")}`] : [])];
}

function assertRegistrable(ctx: OpContext, m: Match, id: string | undefined, spot: SeenSpot | undefined) {
  if (!m) return;
  if (m.kind === "hidden") throw new OpError(`この場所は、ここからは登録できません。${ON_SCREEN}`);
  const p = m.place;
  const it = `「${p.entity.canonicalName}」（${metaOf(p)}、placeId: ${p.id}）`;
  if (m.kind === "same") throw new OpError(`もう登録があります: ${it}。二重に登録せず、そう伝えてください。素材や記事につなぐ頼みなら link_place を使います`);
  if (m.kind === "samename") throw new OpError(`同じ名前の別の場所が登録されています: ${it}。支店名などを付けた名前で登録するか聞いてください`);
  // 似た名前がすぐ近くにあるだけなら、頼んだ人が候補を見て選んだときは別の場所として扱う
  if (ctx.confirmed || !spot || namedExactly(ctx, spot)) return;
  if (id) ctx.maps.open = [...new Set([...ctx.maps.open, id])];
  throw new OpError(`すぐ近くに、似た名前の聖地が登録されています: ${it}。同じ場所なら登録は要りません。[[place:${p.id}]] と [[spot:ID]] を見せて、別の場所として登録するか聞いてください`);
}

/** 同じ名前の登録が、ほぼ同時にあった */
async function guardUnique<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new OpError(`この名前では、ここからは登録・変更できません。${ON_SCREEN}`);
    throw e;
  }
}

export async function lockPlace(tx: TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "Place" WHERE id = ${id} FOR UPDATE`;
}

const fieldsOf = (p: PlaceRow) => ({
  canonicalName: p.entity.canonicalName, description: p.entity.description, latitude: p.latitude, longitude: p.longitude, googleMapsUrl: p.googleMapsUrl, address: p.address, kind: p.kind, area: p.area,
});
const samePlace = (a: PlaceRow, b: PlaceRow) => JSON.stringify([fieldsOf(a), a.classification, a.entity.aliases]) === JSON.stringify([fieldsOf(b), b.classification, b.entity.aliases]);

/** つながりの数。見えないものも数えるので、RLS をバイパスする接続を使う。数だけで、中身は返さない */
async function linkCounts(p: { id: string; entityId: string }) {
  const [assets, articles, candidates] = await Promise.all([
    prismaInternal.assetEntity.count({ where: { entityId: p.entityId } }),
    prismaInternal.articlePlace.count({ where: { placeId: p.id } }),
    prismaInternal.dossierPlaceCandidate.count({ where: { placeId: p.id } }),
  ]);
  return { assets, articles, candidates };
}

/** この登録でつないだもの以外に、つながりがあるか (見えないものも含む) */
async function linkedElsewhere(p: { id: string; entityId: string }, l: SavedLinks): Promise<boolean> {
  const [assets, articles, candidates] = await Promise.all([
    prismaInternal.assetEntity.count({ where: { entityId: p.entityId, id: { notIn: l.assets.map((a) => a.id) } } }),
    prismaInternal.articlePlace.count({ where: { placeId: p.id, articleId: { notIn: l.visits.map((v) => v.articleId) } } }),
    prismaInternal.dossierPlaceCandidate.count({ where: { placeId: p.id, id: { notIn: l.candidate ? [l.candidate.id] : [] } } }),
  ]);
  return assets + articles + candidates > 0;
}

// ------------------------------------------------------------
// 素材・記事・企画とつなぐ
// ------------------------------------------------------------

interface Targets {
  assetIds: string[];
  articleId?: string;
  dossierId?: string;
  likelyReason?: string;
}

interface SavedLinks {
  assets: { id: string; assetId: string }[];
  /** 記事との対。行の ID は、編集画面で保存すると変わるので使わない */
  visits: { articleId: string; certainty: PlaceCertainty; certaintyNote: string }[];
  candidate: { id: string; updatedAt: string } | null;
  /** つなぐ前の「送っていない変更」の印。ほかの変更が無ければ、戻すときにここまで戻す */
  articles: { id: string; dirty: boolean; editedAt: string | null; after: ArticleMark }[];
}

/** 記事の印。push は `updatedAt` を進めずに `dirty` だけを下ろすので、3 つとも比べる */
type ArticleMark = { updatedAt: string; dirty: boolean; editedAt: string | null };
const markOf = (a: { updatedAt: Date; dirty: boolean; editedAt: Date | null }): ArticleMark => ({ updatedAt: a.updatedAt.toISOString(), dirty: a.dirty, editedAt: a.editedAt?.toISOString() ?? null });
const MARK = { id: true, updatedAt: true, dirty: true, editedAt: true } as const;

const ARTICLE = { id: true, shortId: true, title: true, draft: true, dirty: true, editedAt: true, updatedAt: true } as const;

/** 公開中の記事が絡むか。企画につなぐと、その企画の記事にもつながる */
async function liveTargets(tx: TransactionClient, user: OpUser, t: Targets, placeId?: string) {
  if (t.dossierId) await editableDossier(tx, user, t.dossierId);
  const where = { draft: false, ...(placeId ? { places: { none: { placeId } } } : {}) };
  const [article, dossier] = await Promise.all([
    t.articleId ? tx.article.findMany({ where: { ...where, shortId: t.articleId }, orderBy: { shortId: "asc" }, select: { title: true } }) : [],
    t.dossierId ? tx.article.findMany({ where: { ...where, dossierId: t.dossierId }, orderBy: { shortId: "asc" }, select: { title: true } }) : [],
  ]);
  return { article: article.map((a) => a.title), dossier: dossier.map((a) => a.title) };
}

/** つなぐと変わる記事の shortId */
async function articlesTouched(tx: TransactionClient, t: Targets, placeId?: string): Promise<string[]> {
  const or = [...(t.articleId ? [{ shortId: t.articleId }] : []), ...(t.dossierId ? [{ dossierId: t.dossierId }] : [])];
  if (!or.length) return [];
  const rows = await tx.article.findMany({ where: { OR: or, ...(placeId ? { places: { none: { placeId } } } : {}) }, orderBy: { shortId: "asc" }, select: { shortId: true } });
  return rows.map((r) => r.shortId);
}

/** 開いている記事の画面は古い聖地の一覧を持ったままなので、あとの保存で消してしまう */
export function assertNotEditing(ctx: OpContext, shortIds: readonly string[]) {
  if (shortIds.some((id) => ctx.editing.includes(id))) {
    if (ctx.desk) throw new OpError("本文に保存していない変更があるので、まだつなげません。本文を保存してから、もう一度頼むよう伝え、同じ頼みを [[choice:〜して]] で付けてください");
    throw new OpError("その記事は、いま画面で直している途中です。本文を保存して編集画面を閉じてから頼み直すか、編集画面の「聖地」の欄で足すよう伝えてください");
  }
}

/** つなぐ。もうつながっているものは飛ばす */
async function link(tx: TransactionClient, ctx: WriteContext, place: { id: string; entityId: string }, t: Targets): Promise<{ saved: SavedLinks; lines: string[]; changed: number }> {
  const assets = t.assetIds.length ? await visibleAssets(tx, t.assetIds) : [];
  const dossier = t.dossierId ? await editableDossier(tx, ctx.user, t.dossierId) : null;
  if (dossier) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`dossier-place:${dossier.id}`}, 0))`;
  const shortIds = await articlesTouched(tx, t, place.id);
  const before = await tx.article.findMany({ where: { shortId: { in: shortIds } }, select: ARTICLE });
  if (t.articleId && !(await tx.article.count({ where: { shortId: t.articleId } }))) throw new OpError("その記事は見つかりません");

  const links = assets.length
    ? await tx.assetEntity.createManyAndReturn({ data: assets.map((a) => ({ assetId: a.id, entityId: place.entityId })), skipDuplicates: true, select: { id: true, assetId: true } })
    : [];
  const visit = { placeId: place.id, certainty: t.likelyReason ? PlaceCertainty.likely : PlaceCertainty.confirmed, certaintyNote: t.likelyReason ?? "" };
  if (t.articleId) await linkPlaceToArticles(tx, [t.articleId], visit);
  const isCandidate = dossier && (await tx.dossierPlaceCandidate.count({ where: { dossierId: dossier.id, placeId: place.id } })) > 0;
  const { placeId: _, ...certainty } = visit;
  // もう候補にあっても、企画の記事にまだつながっていなければつなぐ
  if (dossier && isCandidate) await linkPlaceToDossierArticles(tx, dossier.id, place.id);
  const added = dossier && !isCandidate ? (await insertPlaceCandidate(tx, dossier.id, { placeId: place.id, ...certainty })).candidate : null;

  const [articlePlaces, after] = await Promise.all([
    tx.articlePlace.findMany({ where: { placeId: place.id, article: { shortId: { in: shortIds } } }, select: { articleId: true, certainty: true, certaintyNote: true, article: { select: { title: true } } } }),
    tx.article.findMany({ where: { shortId: { in: shortIds } }, select: MARK }),
  ]);
  const touched = new Map(after.map((a) => [a.id, markOf(a)]));
  return {
    saved: {
      assets: links,
      visits: articlePlaces.map(({ articleId, certainty, certaintyNote }) => ({ articleId, certainty, certaintyNote })),
      candidate: added && { id: added.id, updatedAt: added.updatedAt.toISOString() },
      articles: before.map((a) => ({ id: a.id, dirty: a.dirty, editedAt: a.editedAt?.toISOString() ?? null, after: touched.get(a.id)! })),
    },
    lines: [
      ...(links.length === 1 ? [`素材「${assets.find((a) => a.id === links[0].assetId)!.title}」`] : links.length ? [`素材 ${links.length} 件`] : []),
      ...articlePlaces.map((a) => `記事「${a.article.title}」`),
      ...(added ? [`企画「${dossier!.title}」`] : []),
    ],
    changed: links.length + articlePlaces.length + (added ? 1 : 0),
  };
}

/** つないだ分だけを外す。人があとで書き換えていたら断る */
async function unlink(tx: TransactionClient, placeId: string, l: SavedLinks) {
  const [assets, visits, candidate, articles] = await Promise.all([
    tx.assetEntity.findMany({ where: { id: { in: l.assets.map((a) => a.id) } }, select: { id: true, roleLabel: true } }),
    tx.articlePlace.findMany({ where: { placeId, articleId: { in: l.visits.map((v) => v.articleId) } }, select: { id: true, articleId: true, certainty: true, certaintyNote: true } }),
    l.candidate ? tx.dossierPlaceCandidate.findUnique({ where: { id: l.candidate.id }, select: { id: true, updatedAt: true } }) : null,
    tx.article.findMany({ where: { id: { in: l.articles.map((a) => a.id) } }, select: MARK }),
  ]);
  const changed =
    assets.some((a) => a.roleLabel !== null) ||
    visits.some((v) => l.visits.every((x) => x.articleId !== v.articleId || x.certainty !== v.certainty || x.certaintyNote !== v.certaintyNote)) ||
    (candidate && candidate.updatedAt.toISOString() !== l.candidate!.updatedAt);
  if (changed) throw new OpError("つないだあとで、つながりの中身が書き換えられているので戻せません");
  await tx.assetEntity.deleteMany({ where: { id: { in: assets.map((a) => a.id) } } });
  await tx.articlePlace.deleteMany({ where: { id: { in: visits.map((v) => v.id) } } });
  if (candidate) await tx.dossierPlaceCandidate.delete({ where: { id: candidate.id } });
  // つないだあと push も編集もしていない記事だけ、前の印に戻す。push 済みなら、外したことをもう一度送る必要がある
  const linked = new Set(visits.map((v) => v.articleId));
  for (const a of articles.filter((x) => linked.has(x.id))) {
    const was = l.articles.find((x) => x.id === a.id)!;
    const now = markOf(a);
    const untouched = now.updatedAt === was.after.updatedAt && now.dirty === was.after.dirty && now.editedAt === was.after.editedAt;
    await tx.article.update({ where: { id: a.id }, data: untouched ? { dirty: was.dirty, editedAt: was.editedAt ? new Date(was.editedAt) : null } : { dirty: true, editedAt: new Date() } });
  }
}

const LINK = z
  .object({
    placeId: ID,
    assetIds: ASSET_IDS.optional(),
    articleId: ID.optional().describe("記事の shortId"),
    dossierId: ID.optional(),
    likelyReason: REASON.optional().describe("頼んだ人が「たぶん」「ほぼ確定」と言ったときだけ、そう考える理由。サイトに出る"),
  })
  .refine((i) => !!i.assetIds || !!i.articleId || !!i.dossierId, "つなぐ素材・記事・企画を入れてください");
const targetsOf = (i: z.output<typeof LINK>): Targets => ({ assetIds: i.assetIds ?? [], articleId: i.articleId, dossierId: i.dossierId, likelyReason: i.likelyReason });

export const linkPlaceOp = defineOp({
  name: "place.link",
  tool: "link_place",
  label: "聖地を素材・記事・企画につなぐ",
  risk: "undoable",
  about: "place",
  roles: WRITERS,
  intents: ["add", "tag"],
  notWhileWriting: true,
  step: "聖地をつないでいます",
  description:
    "登録済みの聖地を、素材・記事・企画につなぐ。頼んだ人が「つないで」「紐づけて」「入れて」と言ったときだけ使う。公開中の記事につなぐときは、確認カードが出る (サイトの地図に出るため)。",
  input: LINK,
  count: (i) => (i.assetIds?.length ?? 0) + (i.articleId ? 1 : 0) + (i.dossierId ? 1 : 0),
  async resolve(ctx, i) {
    assertSeen(ctx, "places", [i.placeId]);
    assertSeen(ctx, "assets", i.assetIds ?? []);
    assertSeen(ctx, "articles", i.articleId ? [i.articleId] : []);
    assertSeen(ctx, "dossiers", i.dossierId ? [i.dossierId] : []);
    await assertNoCopy(ctx, "理由", i.likelyReason);
    if (i.articleId && !pointsTarget(ctx.pointed, ctx.said, "articles", i.articleId, ctx.seen.articles.get(i.articleId)!.title)) throw new OpError("頼んだ人が言っていない記事です。記事の題名を書いて、どれか聞いてください");
    if (i.dossierId) assertDossierAsked(ctx, i.dossierId);
    if (!i.assetIds) return i;
    const p = await withSession(ctx.user, (tx) => findPlace(ctx, tx, i.placeId));
    const ok = await verified(ctx, [p.entity.canonicalName, cleanPlaceName(p.entity.canonicalName, p.address), ...aliasesOf(p)].flatMap((n) => placeNames(n)), i.assetIds);
    if (ok.assetIds.length) return { ...i, assetIds: ok.assetIds };
    if (!i.articleId && !i.dossierId) throw new OpError("頼んだ人が指した素材でも、この場所の名前が出てくる素材でもないので、つなげません。どの素材につなぐか聞いてください");
    return { ...i, assetIds: undefined };
  },
  async bulk(ctx, i): Promise<CardDraft> {
    return withSession(ctx.user, async (tx) => {
      const p = await findPlace(ctx, tx, i.placeId);
      const t = targetsOf(i);
      const live = await liveTargets(tx, ctx.user, t, p.id);
      const touched = await articlesTouched(tx, t, p.id);
      assertNotEditing(ctx, touched);
      const [assets, already, drafts, dossier, isCandidate] = await Promise.all([
        t.assetIds.length ? visibleAssets(tx, t.assetIds) : [],
        tx.assetEntity.findMany({ where: { entityId: p.entityId, assetId: { in: t.assetIds } }, select: { assetId: true } }),
        tx.article.findMany({ where: { shortId: { in: touched }, draft: true }, orderBy: { shortId: "asc" }, select: { title: true } }),
        t.dossierId ? editableDossier(tx, ctx.user, t.dossierId) : null,
        t.dossierId ? tx.dossierPlaceCandidate.count({ where: { dossierId: t.dossierId, placeId: p.id } }) : 0,
      ]);
      const has = new Set(already.map((a) => a.assetId));
      const fresh = assets.filter((a) => !has.has(a.id));
      const articles = [...new Set([...live.article, ...live.dossier])];
      if (!fresh.length && !touched.length && (!dossier || isCandidate)) throw new OpError("もう全部つながっています");
      const onSite = articles.length > 0 && isPublishablePlace(p);
      return {
        title: onSite ? "公開中の記事に聖地をつなぎますか？" : "聖地をまとめてつなぎますか？",
        button: "つなぐ",
        rows: [
          { label: "聖地", lines: [p.entity.canonicalName, metaOf(p)], strong: true },
          ...(articles.length ? [{ label: "公開中の記事", lines: articles }] : []),
          ...(drafts.length ? [{ label: "非公開の記事", lines: drafts.map((a) => a.title) }] : []),
          ...(dossier ? [{ label: "企画", lines: [dossier.title] }] : []),
          ...(fresh.length ? [{ label: "素材", lines: titleLines(fresh.map((a) => a.title || "(題名なし)")) }] : []),
          ...(t.likelyReason ? [{ label: "ほぼ確定の理由", lines: [t.likelyReason, "サイトにも出ます"] }] : []),
          ...(onSite ? [{ label: "一緒に起きること", lines: ["記事を次に push すると、サイトの聖地マップと記事にこの場所が出ます"] }] : []),
        ],
        note: "押しただけでは、サイトには出ません。押したあとも「元に戻す」で戻せます。",
        href: href(p.id),
        state: { touched: [...touched].sort(), assetIds: fresh.map((a) => a.id) },
        exposes: onSite,
      };
    });
  },
  async run(ctx, i) {
    const result = await withSession(ctx.user, async (tx) => {
      const p = await findPlace(ctx, tx, i.placeId);
      const t = targetsOf(i);
      const live = await liveTargets(tx, ctx.user, t, p.id);
      const published = live.article.length + live.dossier.length > 0;
      if (published && isPublishablePlace(p) && !ctx.confirmed) throw new NeedsConfirm();
      assertNotEditing(ctx, await articlesTouched(tx, t, p.id));
      const links = await link(tx, ctx, p, t);
      if (links.changed === 0) return { ok: true, linked: 0, note: "もう全部つながっています" };
      if (links.changed > ctx.limit) throw new NeedsConfirm();
      await ctx.record(tx, {
        summary: `「${p.entity.canonicalName}」を${links.lines.join("、")}につなぎました${published ? "\n記事を次に push すると、サイトに出ます" : ""}`,
        href: href(p.id),
        count: links.changed,
        after: { placeId: p.id, links: links.saved },
      });
      await audit(tx, ctx, "place.link", "Place", p.id, { assetIds: t.assetIds, articleId: t.articleId ?? null, dossierId: t.dossierId ?? null });
      return { ok: true, linked: links.lines };
    });
    backupLater(i.assetIds ?? []);
    // 限定の聖地が、座標の直書きで公開済みの記事に載っていることがある
    if (result.linked) await takeDownIfHidden(i.placeId, ctx.user.id);
    return result;
  },
  undoExposes: (user, saved) => placeOnSite(user, (saved.after as { placeId: string }).placeId),
  async undo(tx, user, saved) {
    const { placeId, links } = saved.after as { placeId: string; links: SavedLinks };
    await lockPlace(tx, placeId);
    if (links.candidate) {
      const c = await tx.dossierPlaceCandidate.findUnique({ where: { id: links.candidate.id }, select: { dossierId: true } });
      if (c) await assertStillEditable(tx, user, c.dossierId);
    }
    await unlink(tx, placeId, links);
    backupLater(links.assets.map((l) => l.assetId));
  },
});

// ------------------------------------------------------------
// 直す
// ------------------------------------------------------------

const EDIT = z
  .object({
    placeId: ID,
    name: NAME.optional(),
    spotId: ID.optional().describe("位置・住所を直すとき。search_map の結果"),
    kind: z.enum(KINDS).optional(),
    area: AREA.optional(),
    description: DESCRIPTION.optional(),
  })
  .refine((i) => Object.keys(i).some((k) => k !== "placeId"), "直す欄を 1 つ以上入れてください");
type Edit = z.output<typeof EDIT> & { spot?: SeenSpot };

function edited(p: PlaceRow, i: Edit) {
  const before = fieldsOf(p);
  const after = {
    ...before,
    ...(i.name !== undefined ? { canonicalName: i.name } : {}),
    ...(i.kind !== undefined ? { kind: i.kind } : {}),
    ...(i.area !== undefined ? { area: i.area } : {}),
    ...(i.description !== undefined ? { description: i.description } : {}),
    ...(i.spot ? { latitude: i.spot.lat, longitude: i.spot.lng, googleMapsUrl: i.spot.url, address: i.spot.address || null } : {}),
  };
  if (JSON.stringify(before) === JSON.stringify(after)) throw new OpError(`「${before.canonicalName}」は、もうその内容です`);
  return { before, after };
}

function changeRows({ before, after }: ReturnType<typeof edited>, spot?: SeenSpot): CardRow[] {
  const row = (label: string, a: string | null, b: string | null): CardRow[] => (a === b ? [] : [{ label, lines: [`${a || "（空）"} → ${b || "（空）"}`] }]);
  const label = (k: PlaceKind | null) => k && PLACE_KIND_LABELS[k];
  const moved = distanceKm(before.latitude, before.longitude, after.latitude, after.longitude);
  return [
    ...row("名前", before.canonicalName, after.canonicalName),
    ...row("住所", before.address, after.address),
    ...(spot ? [{ label: "位置", lines: [`${moved < 1 ? `${Math.round(moved * 1000)} m` : `${moved.toFixed(1)} km`} 動きます`, sourceLine(spot)] }] : []),
    ...row("分類", label(before.kind), label(after.kind)),
    ...row("エリア", before.area, after.area),
    ...(before.description === after.description ? [] : [{ label: "今の説明", lines: [before.description || "（空）"] }, { label: "直した説明", lines: [after.description || "（空）"] }]),
  ];
}

export const editPlaceOp = defineOp({
  name: "place.edit",
  tool: "edit_place",
  label: "聖地を直す",
  risk: "undoable",
  about: "place",
  roles: WRITERS,
  intents: ["edit"],
  notWhileWriting: true,
  step: "聖地を直しています",
  description:
    "登録済みの聖地の名前・位置と住所・分類・エリア・説明を直す。頼んだ人が「直して」「変えて」と言った欄だけ入れる。位置と住所は、search_map で見つけた場所の spotId でしか直せない。" +
    `公開中の記事に載っている聖地なら、確認カードが出る。kind: ${KIND_NOTE}`,
  input: EDIT,
  count: () => 1,
  async resolve(ctx, i: Edit) {
    assertSeen(ctx, "places", [i.placeId]);
    assertGivenName(ctx, i.name);
    const spot = i.spotId ? getSpot(ctx, i.spotId) : undefined;
    const [area] = await Promise.all([areaFor(ctx, i.area, null), assertNoCopy(ctx, "説明", i.description)]);
    return { ...i, area: area ?? undefined, spot };
  },
  async bulk(ctx, i: Edit): Promise<CardDraft> {
    return withSession(ctx.user, async (tx) => {
      const p = await findPlace(ctx, tx, i.placeId);
      const live = await publishedArticles(tx, p);
      return {
        title: live.length ? "サイトに出ている聖地を直しますか？" : "聖地を直しますか？",
        button: "直す",
        rows: [
          { label: "聖地", lines: [p.entity.canonicalName], strong: true },
          ...changeRows(edited(p, i), i.spot),
          ...(live.length ? [{ label: "載っている公開中の記事", lines: titleLines(live, 5) }] : []),
        ],
        note: live.length ? "サイトには、次にサイトが作り直されたときに出ます。押したあとも「元に戻す」で戻せます。" : "押したあとも「元に戻す」で戻せます。",
        href: href(p.id),
        state: { fields: fieldsOf(p), live },
        exposes: live.length > 0,
      };
    });
  },
  async run(ctx, i: Edit) {
    const registered = i.spot || i.name ? await loadRegistered(ctx.user) : null;
    return guardUnique(() =>
      withSession(ctx.user, async (tx) => {
        const p = await findPlace(ctx, tx, i.placeId);
        const live = await publishedArticles(tx, p);
        const change = edited(p, i);
        const to = change.after;
        if (registered) assertRegistrable(ctx, registered.match({ lat: to.latitude, lng: to.longitude, url: i.spot?.url ?? "" }, [to.canonicalName], p.id), i.spotId, i.spot);
        // 名前と、本文の地図のカード (名前・URL・位置) は記事にも書き出すので、直すと記事の保存とぶつかる
        if (i.name || i.spot) assertNotEditing(ctx, (await tx.article.findMany({ where: articlesOfPlace(p.id), select: { shortId: true } })).map((a) => a.shortId));
        if (live.length && !ctx.confirmed) throw new NeedsConfirm();
        await lockPlace(tx, p.id);
        await applyPlaceUpdate(tx, p.id, to);
        const after = await tx.place.findUniqueOrThrow({ where: { id: p.id }, select: PLACE });
        const rows = changeRows(change, i.spot);
        await ctx.record(tx, {
          summary: [`聖地「${to.canonicalName}」を直しました`, ...rows.map((r) => `${r.label}: ${r.lines.join(" ・ ")}`)].join("\n"),
          href: href(p.id),
          count: 1,
          before: { place: p },
          after: { place: after, onSite: live.length > 0 },
        });
        if (i.spot) settle(ctx, i.spotId!, i.spot);
        await audit(tx, ctx, "place.update", "Place", p.id, { before: change.before, after: to });
        note(ctx.seen, after);
        return { ok: true, id: p.id, changed: rows.map((r) => `${r.label}: ${r.lines.join(" ")}`), onSite: live.length > 0 };
      }),
    );
  },
  async undo(tx, _user, saved) {
    const { place: before } = saved.before as { place: PlaceRow };
    const { place: after, onSite } = saved.after as { place: PlaceRow; onSite: boolean };
    await lockPlace(tx, after.id);
    const now = await tx.place.findUnique({ where: { id: after.id }, select: PLACE });
    if (!now) throw new OpError("この聖地はもうありません");
    if (!samePlace(now, after)) throw new OpError("直したあとで、聖地がまた書き換えられているので戻せません");
    if (!onSite && (await publishedArticles(tx, now)).length) throw new OpError("直したあとで公開中の記事に載ったので、ここからは戻せません。もう一度直すよう頼むと、確認カードが出ます");
    await guardUnique(() => applyPlaceUpdate(tx, after.id, fieldsOf(before)));
  },
});

// ------------------------------------------------------------
// 消す
// ------------------------------------------------------------

export const deletePlaceOp = defineOp({
  name: "place.delete",
  tool: "prepare_place_delete",
  label: "聖地を消す",
  risk: "confirm",
  about: "place",
  roles: WRITERS,
  intents: ["remove"],
  notWhileWriting: true,
  step: "消す聖地を確かめています",
  description: "聖地マップから聖地を消す確認カードを出す。素材・記事・企画とのつながりも消え、元に戻せない。頼んだ人が「消して」「削除して」と言ったときだけ使う。",
  input: z.object({ placeId: ID }),
  async prepare(ctx, i): Promise<CardDraft> {
    const { p, live, assets, articles, candidates } = await withSession(ctx.user, async (tx) => {
      const p = await findPlace(ctx, tx, i.placeId);
      const [live, assets, articles, candidates] = await Promise.all([
        publishedArticles(tx, p),
        tx.assetEntity.count({ where: { entityId: p.entityId } }),
        tx.articlePlace.findMany({ where: { placeId: p.id }, orderBy: { article: { date: "desc" } }, select: { article: { select: { shortId: true, title: true } } } }),
        tx.dossierPlaceCandidate.count({ where: { placeId: p.id } }),
      ]);
      return { p, live, assets, articles: articles.map((a) => a.article), candidates };
    });
    assertNotEditing(ctx, articles.map((a) => a.shortId));
    const total = await linkCounts(p);
    if (total.assets > assets || total.candidates > candidates) throw new OpError(`この聖地は、ここからは消せません。${ON_SCREEN}`);
    const links = [...(assets ? [`素材 ${assets} 件`] : []), ...(candidates ? [`企画 ${candidates} 件`] : [])];
    return {
      title: "この聖地を消しますか？",
      button: "消す",
      rows: [
        { label: "聖地", lines: [p.entity.canonicalName, metaOf(p)], strong: true },
        ...(live.length ? [{ label: "公開中の記事", lines: titleLines(live, 5) }] : []),
        ...(articles.length > live.length ? [{ label: "ほかの記事", lines: [`${articles.length - live.length} 本`] }] : []),
        ...(links.length ? [{ label: "外れるつながり", lines: links }] : []),
        ...(live.length ? [{ label: "一緒に起きること", lines: ["サイトの聖地マップと、記事の地図のカードからもすぐ消えます"], warn: true }] : []),
      ],
      note: "消すと元に戻せません。",
      href: href(p.id),
      state: { fields: fieldsOf(p), total, articles: articles.map((a) => a.shortId) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const p = await withSession(ctx.user, async (tx) => {
      await lockPlace(tx, i.placeId);
      const now = await findPlace(ctx, tx, i.placeId);
      if (JSON.stringify(fieldsOf(now)) !== JSON.stringify((draft.state as { fields: object }).fields)) throw new CardStale();
      const removed = await removePlace(tx, i.placeId);
      await tx.auditLog.create({ data: { actorId: ctx.user.id, action: "place.delete", targetType: "Place", targetId: i.placeId, metadata: { via: "fitan", canonicalName: now.entity.canonicalName } } });
      return removed;
    });
    const takedown = await takeDownRemovedPlace(p, ctx.user.id);
    const failed = takedown.state === "failed" ? [{ label: "サイト", lines: [`まだ消せていません: ${takedown.message}`, "記事の push で消えます"], warn: true }] : [];
    return { title: "聖地を消しました", rows: [{ label: "聖地", lines: [p.entity.canonicalName], strong: true }, ...failed, ...draft.rows.filter((r) => r.label === "公開中の記事")], href: "/places" };
  },
});

/** 地図の候補のボタン。押すと、名前と住所で選んだことになる (サーバーは住所で 1 つに決める) */
export function spotAsk(s: SeenSpot, registering: boolean): { label: string; text: string } {
  const it = `「${s.name}」${s.address ? `（${s.address}）` : ""}`;
  return registering ? { label: "ここを登録する", text: `${it}を聖地に登録して` } : { label: "ここを選ぶ", text: `${it}にして` };
}
