/**
 * 素材の一覧で、中身をその場で読むための形 (`docs/article-studio-design.md` の「素材の中身を一覧で読む」)。
 * 純粋な部品だけ (DB は `src/lib/domain/material-preview.ts`)。画面からも読む
 */
import { talkSpeaker } from "@/lib/clip-progress/talk-day";
import { TEXT_TYPE_LABELS, toJstDateOnly } from "@/lib/utils";

/** 一覧に出す文の種類。`asset_description` は Asset.description、`caption` は動画の字幕 */
export const PREVIEW_TEXT_TYPES = ["message_body", "body", "description", "asset_description", "ocr", "extracted", "transcript", "caption"] as const;
export type PreviewTextType = (typeof PREVIEW_TEXT_TYPES)[number];

export const previewTextLabel = (type: PreviewTextType): string =>
  type === "asset_description" ? TEXT_TYPE_LABELS.description : type === "caption" ? "字幕" : (TEXT_TYPE_LABELS[type] ?? type);

export interface PreviewText {
  type: PreviewTextType;
  text: string;
  /** この先に続きがある (全文は開いたときに読む) */
  more: boolean;
}

export interface MaterialPreview {
  /** トークのアセットか */
  talk: boolean;
  /** 表示の順 (PREVIEW_TEXT_TYPES) */
  texts: PreviewText[];
}

/** 企画に貼った X のポスト (レポとして集めてあるものだけ) */
export interface TweetPreview {
  url: string;
  author: string;
  text: string;
  tweetedAt: string | null;
  images: string[];
}

/** X のポストの URL からポストの ID */
export function tweetIdOf(url: string): string | null {
  return /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:i\/web|[^/]+)\/status(?:es)?\/(\d+)/.exec(url.trim())?.[1] ?? null;
}

/** 外部リンクのアイテムの URL (改行で複数入ることがある) */
export function linkUrls(value: string | null): string[] {
  return (value ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/** 種類の順に並べ、同じ文は 1 つにする (説明と本文が同じ素材がある) */
export function orderTexts(texts: PreviewText[]): PreviewText[] {
  const seen = new Set<string>();
  return PREVIEW_TEXT_TYPES.flatMap((type) => texts.filter((t) => t.type === type)).filter((t) => {
    const key = t.text.trim();
    // 書き出しが画像ばかりで文が残らなくても、続きがあれば開けるように残す
    if (!key) return t.more;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * カードに送る中身。抜粋のある素材 (トーク以外) は抜粋が主なので、本文の書き出しは送らず
 * 「本文を読む」で開けることだけ残す (`text` が空で `more`)
 */
export function previewFor(talk: boolean, texts: PreviewText[], excerpt: string): MaterialPreview {
  const trimmed = !talk && excerpt.trim() !== "";
  return { talk, texts: trimmed ? texts.map((t) => ({ ...t, text: "", more: true })) : texts };
}

/** 一覧のカード 1 枚に要るもの (検索・クリップ・候補・ふぃたんの一覧)。企画の素材は `StudioMaterial` が持つ */
export interface MaterialCard {
  preview: MaterialPreview;
  thumbnailUrl: string | null;
  /** 拡大で開く元の画像 (画像のときだけ) */
  fullImageUrl: string | null;
  /** 時刻を指した動画の、その時刻の字幕 */
  line?: string;
}

/** 1 回に引けるカードの数 (画面はこの数ずつ頼み、サーバーはこれより多くは返さない) */
export const CARDS_PER_REQUEST = 60;

/** カードを頼む形: アセットの ID か、動画の時刻つき (`id@754`) */
export const materialRef = (assetId: string, sec?: number | null): string => (sec == null ? assetId : `${assetId}@${sec}`);

export function parseMaterialRef(ref: unknown): { id: string; sec: number | null } | null {
  const m = typeof ref === "string" ? /^([a-z0-9]{10,40})(?:@(\d{1,6}))?$/.exec(ref) : null;
  return m && { id: m[1], sec: m[2] === undefined ? null : Number(m[2]) };
}

/** 元の画像の URL (サムネイルは幅 640px)。画像のときだけ */
export function originalImageUrl(a: { kind: string; storageProvider: string; storageKey: string | null; storageUrl: string | null }): string | null {
  if (a.kind !== "image") return null;
  return a.storageProvider === "gdrive" && a.storageKey ? `/api/drive-image/${a.storageKey}` : a.storageUrl;
}

/** 切った抜粋でも当たった言葉が見えるように、最初の言葉の少し手前から始める */
const HIT_LEAD = 16;
export function startNearHit(snippet: string, query: string): string {
  // 検索は全角・半角をそろえて当てる。文字数が変わる文では位置がずれるので、そろえずに探す
  const fold = (t: string) => t.normalize("NFKC").toLowerCase();
  const text = fold(snippet).length === snippet.length ? fold(snippet) : snippet.toLowerCase();
  const at = fold(query).split(/\s+/).filter(Boolean).map((w) => text.indexOf(w)).filter((i) => i >= 0);
  const from = at.length ? Math.min(...at) - HIT_LEAD : 0;
  // 絵文字の途中で切らない
  return from > 1 ? `…${snippet.slice(from).replace(/^[\uDC00-\uDFFF]/, "").trimStart()}` : snippet;
}

/** 畳んだカードに出す文の数 */
export const CLOSED_TEXTS = 2;

/**
 * 検索の当たった所 (`startNearHit` を通したもの) を、カードの抜粋にする。
 * 書き出しの頭で当たっていて、畳んだカードでも見えるなら、同じ文を 2 回出さない (抜粋は空)
 */
export function searchPreview(preview: MaterialPreview, snippet: string): { preview: MaterialPreview; excerpt: string } {
  const seen = preview.texts.slice(0, CLOSED_TEXTS).some((t) => (findExcerpt(t.text, snippet)?.from ?? Infinity) <= HIT_LEAD);
  const excerpt = seen ? "" : snippet.trim();
  return { preview: previewFor(preview.talk, preview.texts, excerpt), excerpt };
}

/** 文の中の抜粋の位置 (空白と改行の違いは無視)。見つからなければ null */
export function findExcerpt(text: string, excerpt: string): { from: number; to: number } | null {
  const bare = excerpt.replace(/\s+/g, "");
  if (!bare) return null;
  const at: number[] = [];
  let flat = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    flat += text[i];
    at.push(i);
  }
  // 検索の抜粋は、切った所に … が付いている
  for (const want of [bare, bare.replace(/^…|…$/g, "")]) {
    const start = want ? flat.indexOf(want) : -1;
    if (start >= 0) return { from: at[start], to: at[start + want.length - 1] + 1 };
  }
  return null;
}

const jstTime = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" });

/** 素材の日付 (JST)。トークなど時刻に意味があるものは時刻も */
export function materialDate(iso: string | null): { day: string; time: string } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return { day: toJstDateOnly(d)!, time: jstTime.format(d) };
}

interface FlowItem {
  asset: { title: string; date: string | null } | null;
  preview: MaterialPreview | null;
}

/** 続けて読むかたまり。`head` があるのは、同じ人・同じ日のトークが 2 つ以上続くとき */
export interface Flow<T> {
  head: { speaker: string; day: string } | null;
  items: T[];
}

/**
 * 並び順は変えずに、同じ人の同じ日のトークが続く所だけをまとめる。
 * まとめた中では人と日付を繰り返さず、時刻だけを出す
 */
export function talkFlows<T extends FlowItem>(items: T[]): Flow<T>[] {
  const flows: (Flow<T> & { key: string | null })[] = [];
  for (const item of items) {
    const speaker = item.preview?.talk && item.asset ? talkSpeaker(item.asset.title) : null;
    const day = speaker ? materialDate(item.asset!.date)?.day : null;
    const key = speaker && day ? `${speaker}\n${day}` : null;
    const last = flows.at(-1);
    if (key && last?.key === key) last.items.push(item);
    else flows.push({ key, head: key ? { speaker: speaker!, day: day! } : null, items: [item] });
  }
  return flows.map(({ head, items: list }) => ({ head: list.length > 1 ? head : null, items: list }));
}
