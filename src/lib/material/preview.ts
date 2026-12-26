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

/** 文の中の抜粋の位置 (空白と改行の違いは無視)。見つからなければ null */
export function findExcerpt(text: string, excerpt: string): { from: number; to: number } | null {
  const want = excerpt.replace(/\s+/g, "");
  if (!want) return null;
  const at: number[] = [];
  let flat = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    flat += text[i];
    at.push(i);
  }
  const start = flat.indexOf(want);
  return start < 0 ? null : { from: at[start], to: at[start + want.length - 1] + 1 };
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
