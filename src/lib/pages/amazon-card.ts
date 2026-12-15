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
/** 1 回の取得 (ページと画像の確認を合わせて) の上限。保存の待ち時間をこれ以上延ばさない */
const TIMEOUT_MS = 5_000;
/** Amazon は続けて取ると 503 を返すことがあるので、取れなかったら 1 回だけ間を空けて取り直す */
const RETRY_DELAY_MS = 1_000;

export function isAmazonUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && AMAZON_HOSTS.test(u.hostname);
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

/** 商品画像を取る。読めることまで確かめる (壊れた画像のカードにしない)。取れなければ 1 回だけ取り直し、だめなら null */
export async function fetchAmazonImage(url: string): Promise<string | null> {
  if (!isAmazonUrl(url)) return null;
  const first = await fetchAmazonImageOnce(url);
  if (first) return first;
  await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
  return fetchAmazonImageOnce(url);
}

async function fetchAmazonImageOnce(url: string): Promise<string | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const html = await fetchPageHtml(url, signal);
  const image = html ? extractAmazonImage(html) : null;
  if (!image) return null;
  try {
    // リダイレクトは追わない (画像は直接 200 で返る。IMAGE_HOSTS 以外へ行かない)
    const res = await fetch(image, { redirect: "manual", signal });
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
  const images = await fetchAmazonCardImages(body, options);
  return applyAmazonCardImages(body, images);
}

/**
 * 本文の Amazon のカード (画像の無いもの・`before` に無いもの) の商品画像を取る。URL → 画像 (取れなければ null)。
 * **1 件ずつ取る** (同時に取ると Amazon が 503 を返して一部のカードが抜ける)
 */
export async function fetchAmazonCardImages(
  body: string,
  options: { before?: string; fetchImage?: (url: string) => Promise<string | null> } = {},
): Promise<Map<string, string | null>> {
  const fetchImage = options.fetchImage ?? fetchAmazonImage;
  const existing = new Set([...(options.before ?? "").matchAll(CARD)].map((m) => cardUrl(m[1])));
  const targets = new Set<string>();
  for (const m of body.matchAll(CARD)) {
    const url = cardUrl(m[1]);
    if (url && !existing.has(url) && !/^image:/m.test(m[1]) && isAmazonUrl(url)) targets.add(url);
  }
  const images = new Map<string, string | null>();
  for (const u of targets) images.set(u, await fetchImage(u));
  return images;
}

/** `fetchAmazonCardImages` で取った画像をカードに書く (純粋)。取れたものだけ、画像の無いカードにだけ足す */
export function applyAmazonCardImages(body: string, images: Map<string, string | null>): { body: string; added: number } {
  if (images.size === 0) return { body, added: 0 };
  let added = 0;
  const out = body.replace(CARD, (whole, inner: string) => {
    const url = cardUrl(inner);
    const image = url ? images.get(url) : null;
    if (!image || /^image:/m.test(inner)) return whole;
    added++;
    return `\`\`\`cardlink\n${inner}image: ${image}\n\`\`\``;
  });
  return { body: out, added };
}
