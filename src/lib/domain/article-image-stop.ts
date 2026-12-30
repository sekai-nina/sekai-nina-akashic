import { prismaInternal } from "@/lib/db";
import type { RenderedArticle } from "@/lib/articles/push";
import { findFigures, placedImageOf, withCaption } from "@/lib/articles/body-images";
import { parseArticle, toArticleColumns } from "@/lib/articles/frontmatter";
import { mapWithConcurrency } from "@/lib/async";
import { getBlobText } from "@/lib/github/client";
import { getR2PublicUrl } from "@/lib/r2";
import { CHECKED_ASSET_SELECT, imageCredit, imageRefusal } from "./article-images";

/**
 * 本文の画像を、サイトに出す直前に見直す。止める所は、どの入口からも必ず通る `pushDirtyArticles` の 1 か所。
 *
 * - **素材の画像**: 今の公開範囲で見直す。入れたあとに限定・極秘にした素材や、消した素材、トークの画像が残っていれば
 *   送らない (「それでも出す」は無い)。サムネイルの URL を本文に貼ったものも同じ
 * - **端末の写真**: 「自分で撮った・作った」か「引用」(引用元を説明に書く) を選ぶまで送らない。もうサイトに出ている
 *   画像は聞き直さない
 *
 * 見るのは、公開用の R2 の `articles/` と `thumbnails/` の URL だけ。前からの記事の画像 (S3・ミーグリの絵など) は
 * 見ないので、公開中の記事の更新は止まらない
 */
export type ImageAnswer = { kind: "own" } | { kind: "quote"; source: string };
/** 画像の URL → 選んだもの */
export type ImageAnswers = Readonly<Record<string, ImageAnswer>>;

export interface CheckedImage {
  url: string;
  /** refused: 送れない / ask: 選んでもらう / ok: そのまま送れる */
  state: "refused" | "ask" | "ok";
  /** 送れない理由・素材の題・今の説明 */
  note: string;
  /** 画像だけの行に無い (表・引用の中など)。引用元を書き足す説明の欄が無いので、「引用」は選べない */
  inline?: true;
}

export interface ImageStop {
  shortId: string;
  title: string;
  /** 送れない画像と、まだ選んでいない画像 */
  images: CheckedImage[];
}

/** 1 本も送っていない */
export class ImageStopError extends Error {
  constructor(readonly imageStops: ImageStop[]) {
    super(`本文の画像を確かめていないので、送っていません（記事の「公開する」か push の画面で選べます）: ${imageStops.map((s) => `「${s.title}」`).join("、")}`);
  }
}

const MAX_SOURCE = 300;

/** 画面から来た答え。形だけ整える */
export function parseImageAnswers(v: unknown): ImageAnswers {
  if (!v || typeof v !== "object") return {};
  return Object.fromEntries(
    Object.entries(v).flatMap(([url, a]: [string, unknown]): [string, ImageAnswer][] => {
      if (placedImageOf(url)?.kind !== "device" || !a || typeof a !== "object") return [];
      const { kind, source } = a as { kind?: unknown; source?: unknown };
      if (kind === "own") return [[url, { kind }]];
      return kind === "quote" && typeof source === "string" && source.trim() ? [[url, { kind, source: source.replace(/[\s\\]+/g, " ").trim().slice(0, MAX_SOURCE) }]] : [];
    }),
  );
}

/** 公開用の R2 の画像の URL を、書き方の違いをならして読む。ほかの置き場なら null */
function r2ImageOf(raw: string): { url: string; assetId: string | null } | "unreadable" | null {
  const base = getR2PublicUrl("");
  if (base === "/") return null;
  const home = new URL(base);
  let path: string;
  try {
    const u = new URL(raw, home);
    if (u.hostname.replace(/\.$/, "") !== home.hostname) return null;
    path = u.pathname;
  } catch {
    return null;
  }
  try {
    path = new URL(decodeURIComponent(path).replace(/\/{2,}/g, "/"), home).pathname;
  } catch {
    return "unreadable";
  }
  if (!path.startsWith(home.pathname)) return null;
  const m = /^(?:(articles)\/(?:a\/([^/]+)|u)\/([^/]+?)|thumbnails\/([^/]+)\/([^/]+?))(?:-s)?\.webp$/.exec(path.slice(home.pathname.length));
  if (!m) return null;
  const key = m[1] ? (m[2] ? `articles/a/${m[2]}/${m[3]}.webp` : `articles/u/${m[3]}.webp`) : `thumbnails/${m[4]}/${m[5]}.webp`;
  return { url: getR2PublicUrl(key), assetId: m[2] ?? m[4] ?? null };
}

/** 本文が指している、公開用の R2 の画像。書き方 (Markdown・HTML・リンク・文字の置き換え) によらず URL で拾う */
function imageUrlsOf(body: string): { url: string; assetId: string | null; unreadable?: boolean }[] {
  const plain = body
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));?/gi, (all, hex, dec) => {
      const n = hex ? parseInt(hex, 16) : Number(dec);
      return n <= 0x10ffff ? String.fromCodePoint(n) : all;
    })
    .replace(/&(colon|sol|period|percnt|hyphen|amp);/gi, (_, name: string) => ({ colon: ":", sol: "/", period: ".", percnt: "%", hyphen: "-", amp: "&" })[name.toLowerCase()]!);
  const found = new Map<string, { url: string; assetId: string | null; unreadable?: boolean }>();
  // HTML の中の \ はそのまま、Markdown の中の \ は記号のエスケープ。両方の読み方で探す
  for (const [raw] of `${plain}\n${plain.replace(/\\([!-/:-@[-`{-~])/g, "$1")}`.matchAll(/(?:https?:[\\/]*|[\\/]{2,})[^\s"'<>()[\]]+/gi)) {
    const image = r2ImageOf(raw);
    if (image === "unreadable") found.set(raw, { url: raw, assetId: null, unreadable: true });
    else if (image) found.set(image.url, image);
  }
  return [...found.values()];
}

/** 本文の図のうち、この画像のもの (小さい絵の URL で貼ったものも) */
const figuresFor = (body: string, url: string) =>
  findFigures(body).filter((f) => {
    const image = r2ImageOf(f.url);
    return image !== null && image !== "unreadable" && image.url === url;
  });

/** 引用元が、もう説明に書いてあるか */
const quoted = (body: string, url: string, source: string) => {
  const figures = figuresFor(body, url);
  return figures.length > 0 && figures.every((f) => f.caption.includes(source));
};

interface Body {
  shortId: string;
  title: string;
  body: string;
  /** もうサイトに出ている本文。無ければ null */
  onSite: () => Promise<string | null>;
}

/** 記事ごとに、本文の画像を 1 枚ずつ見る。見る画像の無い記事は返さない */
async function check(articles: readonly Body[], answers: ImageAnswers): Promise<ImageStop[]> {
  const targets = articles.map((a) => ({ a, urls: imageUrlsOf(a.body) })).filter((t) => t.urls.length);
  if (!targets.length) return [];
  const ids = [...new Set(targets.flatMap((t) => t.urls.flatMap((u) => u.assetId ?? [])))];
  // 送る人の権限で結果が変わらないように、全部の素材から引く。返すのは、理由と公開できる素材の題だけ
  const assets = new Map((ids.length ? await prismaInternal.asset.findMany({ where: { id: { in: ids } }, select: CHECKED_ASSET_SELECT }) : []).map((x) => [x.id, x]));
  return mapWithConcurrency(targets, 8, async ({ a, urls }) => {
    const site = urls.some((u) => !u.assetId) ? await a.onSite() : null;
    const shown = new Set(site ? imageUrlsOf(site).map((u) => u.url) : []);
    const images = urls.map(({ url, assetId, unreadable }): CheckedImage => {
      if (unreadable) return { url, state: "refused", note: "画像の URL を読めません" };
      if (assetId) {
        const asset = assets.get(assetId);
        const refused = asset ? imageRefusal(asset) : "素材が消えています";
        return refused ? { url, state: "refused", note: refused } : { url, state: "ok", note: imageCredit(asset!) ? asset!.title : "素材の画像" };
      }
      const figure = figuresFor(a.body, url)[0];
      const answer = answers[url];
      const ok = shown.has(url) || answer?.kind === "own" || (answer?.kind === "quote" && quoted(a.body, url, answer.source));
      return { url, state: ok ? "ok" : "ask", note: figure?.caption ?? "", ...(figure ? {} : { inline: true as const }) };
    });
    return { shortId: a.shortId, title: a.title, images };
  });
}

/** 公開リポジトリのファイル。サイトに出ていなければ null */
async function siteBody(githubSha: string | null, path: string): Promise<string | null> {
  if (!githubSha) return null;
  const article = parseArticle(await getBlobText(githubSha));
  return toArticleColumns(article, path).draft ? null : article.body;
}

/** 1 つでも送れない・選んでいない画像があれば、全部を送らずに止める */
export async function assertImagesReady(items: readonly { article: Extract<RenderedArticle, { ok: true }> }[], answers: ImageAnswers = {}): Promise<void> {
  const checked = await check(
    items.map(({ article: a }) => ({ shortId: a.shortId, title: a.title || a.path, body: a.body, onSite: () => siteBody(a.githubSha, a.path) })),
    answers,
  );
  const stops = checked.map((s) => ({ ...s, images: s.images.filter((i) => i.state !== "ok") })).filter((s) => s.images.length);
  if (stops.length) throw new ImageStopError(stops);
}

/** 「公開する」を押したときに、先に見せる画像の一覧 (送る直前にもう一度確かめる) */
export async function reviewImages(article: { shortId: string; title: string; body: string; githubSha: string | null; path: string }): Promise<CheckedImage[]> {
  const [found] = await check([{ ...article, onSite: () => siteBody(article.githubSha, article.path) }], {});
  return found?.images ?? [];
}

/** 「引用」を選んだ画像の説明に、引用元を書き足す。変わらなければ同じ本文 */
export function writeSources(body: string, answers: ImageAnswers): string {
  let out = body;
  for (const f of findFigures(body).reverse()) {
    const image = r2ImageOf(f.url);
    const a = image && image !== "unreadable" ? answers[image.url] : undefined;
    if (a?.kind !== "quote" || f.caption.includes(a.source)) continue;
    const credit = /^(引用|出典|©)/.test(a.source) ? a.source : `引用：${a.source}`;
    out = out.slice(0, f.from) + withCaption(f, f.caption ? `${f.caption}（${credit}）` : credit) + out.slice(f.to);
  }
  return out;
}
