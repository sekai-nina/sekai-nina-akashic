/**
 * 今の頼みの相手か (純粋関数)。docs/fitan-pane-design.md の 14。
 *
 * AI は、前の話で見せたもの (`<shown_before>`) の ID も使える。それを、頼まれていないのに今の頼みに使うと、
 * 間違ったつながりがデータに残る。**頼んだ人が指したものか、中身で確かめられるものかを、サーバーで見る。**
 */
import { normalizeText } from "@/lib/utils";

/** この頼みの時点の、画面と前の返事 */
export interface Pointed {
  /** 今開いている・選んだ素材。企画の素材の一覧は、1 件ずつ指したことにはならないので `listed` に入れる */
  assets: ReadonlySet<string>;
  /** 画面に見えている素材 (企画の素材の一覧も含む) */
  listed: ReadonlySet<string>;
  dossiers: ReadonlySet<string>;
  articles: ReadonlySet<string>;
  /** 前の返事で見せたもの。頼みを受けた時点の値 (`Seen` の値) で持ち、この回で見直したら別の値になる */
  shown: ReadonlyMap<string, unknown>;
  /** この回で素材を探したか */
  searched: boolean;
}

export const nothingPointed = (): Pointed => ({ assets: new Set(), listed: new Set(), dossiers: new Set(), articles: new Set(), shown: new Map(), searched: false });

const flat = (s: string) => normalizeText(s.normalize("NFKC")).replace(/[\s・、,。.()（）「」『』\-‐－−ー]/g, "");

const ASSET = "(?:素材|ブログ|トーク|写真|画像|動画|投稿|アセット)";
const JOIN = "(?:つな[いげぐ]|紐|ひも|関連[付づ]け|リンク)";
/** 「この素材につないで」「これとつないで」「餃子のブログにも紐づけて」 */
const JOIN_ASSET = new RegExp(`${ASSET}(?:(?!企画|記事|聖地)[^。\\n]){0,12}${JOIN}|(?:これ|それ|さっきの)(?:ら)?[をにとへ]?も?${JOIN}`);
/** 「このブログの場所を登録して」「さっきの写真の店」 */
const THIS_ASSET = new RegExp(`(?:この|その|さっきの|先ほどの|今の|上の|前の|見つけた|見つかった)(?:(?!企画|記事)[^。、\\n]){0,10}?${ASSET}`);
/** 前に見せたものを指す言葉。「この企画」「この記事」は、入れる先のこと */
const POINTS = /[こそあ](?:れ|の(?!企画|記事|画面|本文|作業台))|さっき|先ほど|前の|上の|今の|見つけた|見つかった|全部|ぜんぶ|両方|(?:番|つ)目|\d\s*番/;
/** 画面のものとは別の企画・記事を指す言葉 */
const OTHER = /さっき|先ほど|前の|その(?:企画|記事)|別の|(?:ほか|他)の|新しい|新規/;
const COMMON = /坂井新奈|新奈|日向坂46|日向坂|ブログ|トーク|写真|画像|動画|素材|企画|記事|聖地|タグ|登録|追加/g;

/** 題名の言葉を頼みの文で言っているか (よくある言葉は数えない) */
export function namesTitle(said: string, title: string, min = 3): boolean {
  const words = (s: string) => flat(s.normalize("NFKC").replace(COMMON, " | "));
  const [t, own] = [words(said), words(title)];
  if (own.replaceAll("|", "").length < min) return own !== "" && t.includes(own.replaceAll("|", ""));
  for (let i = 0; i + min <= own.length; i++) {
    const part = own.slice(i, i + min);
    if (!part.includes("|") && t.includes(part)) return true;
  }
  return false;
}

/** 頼んだ人が、場所の根拠・つなぐ先として、この素材を指したか */
export function pointsAsset(p: Pointed, said: string, id: string, title: string): boolean {
  const t = said.normalize("NFKC");
  return p.assets.has(id) || JOIN_ASSET.test(t) || THIS_ASSET.test(t) || namesTitle(said, title, 4);
}

/** 前の返事で見せただけで、この回では見直していないもの */
export const isLeftover = (p: Pointed, id: string, now: unknown) => !p.listed.has(id) && p.shown.has(id) && p.shown.get(id) === now;

export const pointsBack = (said: string, title: string) => POINTS.test(said.normalize("NFKC")) || namesTitle(said, title);

/** つなぐ先・入れる先の企画・記事を、頼んだ人が言ったか。画面に開いているものがあれば、別のものは名指しされたときだけ */
export function pointsTarget(p: Pointed, said: string, kind: "dossiers" | "articles", id: string, title: string): boolean {
  if (p[kind].has(id) || p[kind].size === 0) return true;
  return OTHER.test(said.normalize("NFKC")) || namesTitle(said, title, 2);
}

const BRANCH = /[\s　]+\S*(?:店|支店|本店|本館|別館)$/;
const PUBLIC = /^[^\s立]{1,8}?[都道府県市区町村]立/;

/**
 * 素材の文に出ていれば、その場所の話だとみなせる呼び方。地図の名前のほか、支店名・「〇〇市立」を落としたものと、
 * 地図を探した言葉 (名前の半分以上を占めるときだけ。「水族館」のような一般の語で合わせない)
 */
export function placeNames(name: string, query: string | null = null): string[] {
  const full = flat(name);
  const shorter = [name.replace(BRANCH, ""), name.replace(PUBLIC, ""), name.replace(BRANCH, "").replace(PUBLIC, "")].map(flat).filter((n) => n.length >= 3);
  const asked = (query ?? "").split(/[\s　]+/).map(flat).filter((w) => w.length >= 4 && w.length * 2 >= full.length && full.includes(w));
  return [...new Set([full, ...shorter, ...asked])].filter((n) => n.length >= 2);
}

export const mentions = (text: string, names: readonly string[]): boolean => {
  const t = flat(text);
  return names.some((n) => t.includes(n));
};

/** 頼んだ人の文に、この URL がそのまま入っているか (「https://a.com/x」と言ったのに「https://a.com」は違う)。すぐ後ろに日本語が続いてもよい */
export function saidUrl(said: string, url: string): boolean {
  for (let at = said.indexOf(url); at >= 0; at = said.indexOf(url, at + 1)) {
    if (/^[).,!?;:'\]]*(?:$|[^\x21-\x7e])/.test(said.slice(at + url.length))) return true;
  }
  return false;
}
