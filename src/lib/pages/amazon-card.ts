import { decodeEntities } from "@/lib/places/google-maps-preview";
import { fetchPageHtml } from "@/lib/pages/page-title";

/**
 * Amazon の商品リンクのカード (```cardlink) に、商品画像 (`image:`) を足す。
 *
 * Amazon の商品ページには `og:image` が無い。ボットの User-Agent で取った HTML のメイン画像
 * (`<img id="landingImage">` の `data-old-hires`、無ければ `data-a-dynamic-image` の先頭) を使う。
 *
 * 聖地の写真 (`addCardPreviews`) と同じく、取るたびに結果が変わりうるので記事生成の途中には混ぜず、
 * **DB に書く直前**にだけ足す。取れなければカードは画像なしのまま
 */

/** 商品リンクとして扱うホスト (短縮 URL を含む) */
const AMAZON_HOSTS = /^(?:www\.)?(?:amazon\.co\.jp|amazon\.com|amzn\.asia|amzn\.to|a\.co)$/;
/** 画像として使うホスト。これ以外の URL はカードに書かない */
const IMAGE_HOSTS = /^(?:m\.media-amazon\.com|images-(?:na|fe)\.ssl-images-amazon\.com)$/;
/** 画像の大きさ。カードの画像枠 (100×100) の 2 倍 (原寸の 1500px だと 1 枚 100KB を超える) */
const THUMB_SIZE = 200;
const TIMEOUT_MS = 5_000;

export function isAmazonUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (u.protocol === "https:" || u.protocol === "http:") && AMAZON_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

/** `…/images/I/61tnFUp9uLL._AC_SL1500_.jpg` → `…/images/I/61tnFUp9uLL._AC_SL200_.jpg` */
function thumbnailUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(decodeEntities(raw));
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !IMAGE_HOSTS.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/images\/I\/([\w%+-]+)(?:\.[^/]*)?\.(jpg|jpeg|png|webp)$/i);
  if (!m) return null;
  return `https://${u.hostname}/images/I/${m[1]}._AC_SL${THUMB_SIZE}_.${m[2].toLowerCase()}`;
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? (m[1] ?? m[2]) : null;
}

/** 商品ページの HTML からメイン画像 (縮めた URL) を抜く。無ければ null。純粋関数 */
export function extractAmazonImage(html: string): string | null {
  // 本は `imgBlkFront`、それ以外は `landingImage`
  for (const id of ["landingImage", "imgBlkFront"]) {
    const at = html.search(new RegExp(`<img\\s[^>]*id\\s*=\\s*["']${id}["']`, "i"));
    if (at < 0) continue;
    const end = html.indexOf(">", at);
    if (end < 0) continue;
    const tag = html.slice(at, end);
    const hires = attr(tag, "data-old-hires");
    const dynamic = attr(tag, "data-a-dynamic-image");
    const firstDynamic = dynamic ? decodeEntities(dynamic).match(/"(https:[^"]+)"/)?.[1] : null;
    for (const c of [hires, firstDynamic, attr(tag, "src")]) {
      const url = c ? thumbnailUrl(c) : null;
      if (url) return url;
    }
  }
  return null;
}

/** 商品画像を取る。読めることまで確かめる (壊れた画像のカードにしない)。取れなければ null */
export async function fetchAmazonImage(url: string): Promise<string | null> {
  if (!isAmazonUrl(url)) return null;
  const html = await fetchPageHtml(url);
  const image = html ? extractAmazonImage(html) : null;
  if (!image) return null;
  try {
    // リダイレクトは追わない (画像は直接 200 で返る。IMAGE_HOSTS 以外へ行かない)
    const res = await fetch(image, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel();
    return res.ok && (res.headers.get("content-type") ?? "").startsWith("image/") ? image : null;
  } catch {
    return null;
  }
}

const CARD = /^```cardlink\n((?:(?!```)[^\n]*\n)*?)```$/gm;

function cardUrl(inner: string): string | undefined {
  return inner.match(/^url:\s*(\S+)/m)?.[1];
}

/**
 * 本文の Amazon のカードのうち、画像 (`image:`) の無いものに商品画像を足す。
 * 取れたものだけ足し、ほかの行・カード以外の本文は触らない。
 *
 * `before` (書き換える前の本文) を渡すと、そこに既にあったカードは触らない (追記・AI の組み込みで、
 * 人が差分で見ていない古いカードを書き換えない。古いカードは `pnpm cli:backfill-amazon-cards` が埋める)。
 * `fetchImage` はテストで差し替える
 */
export async function addAmazonCardImages(
  body: string,
  options: { before?: string; fetchImage?: (url: string) => Promise<string | null> } = {},
): Promise<{ body: string; added: number }> {
  const fetchImage = options.fetchImage ?? fetchAmazonImage;
  const existing = new Set([...(options.before ?? "").matchAll(CARD)].map((m) => cardUrl(m[1])));
  const targets = new Set<string>();
  for (const m of body.matchAll(CARD)) {
    const url = cardUrl(m[1]);
    if (url && !existing.has(url) && !/^image:/m.test(m[1]) && isAmazonUrl(url)) targets.add(url);
  }
  if (targets.size === 0) return { body, added: 0 };

  const images = new Map<string, string | null>();
  await Promise.all([...targets].map(async (u) => images.set(u, await fetchImage(u))));

  let added = 0;
  const out = body.replace(CARD, (whole, inner: string) => {
    const url = cardUrl(inner);
    const image = url && targets.has(url) ? images.get(url) : null;
    if (!image || /^image:/m.test(inner)) return whole;
    added++;
    return `\`\`\`cardlink\n${inner}image: ${image}\n\`\`\``;
  });
  return { body: out, added };
}
