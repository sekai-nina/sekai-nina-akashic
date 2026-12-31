/**
 * 見返す画面のトークの日・月と絞り込み (docs/look-back-design.md)。DB を触らない。
 * 1 日が、読んだ記録と「クリップし切った」の単位。月は 1 本の流れで読む単位
 */
import { isTalkDayKey } from "@/lib/clip-progress/talk-day";

/** 坂井新奈のトーク / 新奈の話が出るほかのメンバーのトーク。それ以外はメンバーの entityId */
export const NINA_TALKS = "nina";
export const MENTION_TALKS = "mention";

/** 「クリップし切った」は 1 日に 1 つで、坂井新奈と、新奈の話が出るトークのもの。ほかのメンバーの 1 日には付けない */
export const hasDayMarks = (who: string) => who === NINA_TALKS || who === MENTION_TALKS;

export interface TalkDayRow {
  /** JST の "YYYY-MM-DD" */
  day: string;
  text: number;
  image: number;
  video: number;
  audio: number;
  /** その日のトークのクリップの数と、最初に付けた日時 */
  clips: number;
  clippedAt: string | null;
  /** 読み終えた最後の日時 (自分だけ) */
  readAt: string | null;
  /** 途中で離れた所 (その日の秒 + 1)。0 は無し */
  position: number;
  /** 読んだ・離れたのどちらかを最後に記録した日時 */
  seenAt: string | null;
  /** クリップし切った観点 → 付けた日時 */
  done: Record<string, string>;
}

export const TALK_STATES = ["all", "unread", "noclip", "voice", "undone", "done"] as const;
export type TalkState = (typeof TALK_STATES)[number];
export const TALK_STATE_LABELS: Record<TalkState, string> = {
  all: "全部",
  unread: "まだ読んでいない日",
  noclip: "クリップがまだ無い日",
  voice: "声がある日",
  undone: "まだ",
  done: "済み",
};

export interface TalkFilter {
  who: string;
  state: TalkState;
  /** undone / done で見る観点 */
  viewpoint: string;
  /** 日の並びを決めた時刻 (ミリ秒)。これより後に付いた印では、並びから消さない */
  at: number;
}
export const DEFAULT_TALK_FILTER: TalkFilter = { who: NINA_TALKS, state: "all", viewpoint: "", at: 0 };

const ID = /^[a-zA-Z0-9_-]{1,40}$/;

export function parseTalkFilter(q: Record<string, string | string[] | undefined>): TalkFilter {
  const text = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : "");
  const who = ID.test(text("who")) ? text("who") : NINA_TALKS;
  const viewpoint = ID.test(text("vp")) ? text("vp") : "";
  const state = TALK_STATES.find((s) => s === q.state) ?? "all";
  const at = Number(text("at"));
  return {
    who,
    state: (state === "undone" || state === "done") && (!viewpoint || !hasDayMarks(who)) ? "all" : state,
    viewpoint,
    at: Number.isSafeInteger(at) && at > 0 ? at : 0,
  };
}

/** 既定と同じものは書かない。`via` にも残すので短く */
export function talkQuery(f: TalkFilter): string {
  const p = new URLSearchParams();
  if (f.who !== NINA_TALKS) p.set("who", f.who);
  if (f.state !== "all") p.set("state", f.state);
  if (f.viewpoint && (f.state === "undone" || f.state === "done")) p.set("vp", f.viewpoint);
  if (f.at) p.set("at", String(f.at));
  return p.toString();
}

/** 一覧の観点は「今の観点」(Cookie) で決まるので、URL には書かない */
export function talkListHref(f: TalkFilter): string {
  const q = talkQuery({ ...f, viewpoint: "", at: 0 });
  return q ? `/look-back/talk?${q}` : "/look-back/talk";
}

/** `day` を渡すと、その日から開く */
export const talkReadHref = (ym: string, via: string, day?: string) => `/look-back/talk/read?ym=${ym}${day ? `&day=${day}` : ""}${via ? `&${via}` : ""}`;

export const isYm = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** 読んだ記録のキー。同じ日でも、人ごとに別 */
export const talkMarkKey = (who: string, day: string) => `${who}:${day}`;
export function parseTalkMarkKey(key: string): { who: string; day: string } | null {
  const i = key.lastIndexOf(":");
  const [who, day] = [key.slice(0, i), key.slice(i + 1)];
  return i > 0 && ID.test(who) && isTalkDayKey(day) ? { who, day } : null;
}

const before = (iso: string | null | undefined, at: number) => !!iso && (!at || Date.parse(iso) <= at);

export function matchesTalkDay(r: TalkDayRow, f: TalkFilter): boolean {
  if (f.state === "unread") return !before(r.readAt, f.at);
  if (f.state === "noclip") return r.clips === 0 || !before(r.clippedAt, f.at);
  if (f.state === "voice") return r.audio > 0;
  if (f.state === "undone") return !before(r.done[f.viewpoint], f.at);
  if (f.state === "done") return !!r.done[f.viewpoint];
  return true;
}

export const talkCount = (r: TalkDayRow) => r.text + r.image + r.video + r.audio;

export interface TalkMonth { ym: string; text: number; image: number; video: number; audio: number; days: number; read: number }

/** 月ごとの数。古い順 (`rows` も古い順) */
export function talkMonths(rows: readonly TalkDayRow[]): TalkMonth[] {
  const out = new Map<string, TalkMonth>();
  for (const r of rows) {
    const ym = r.day.slice(0, 7);
    const m = out.get(ym) ?? { ym, text: 0, image: 0, video: 0, audio: 0, days: 0, read: 0 };
    out.set(ym, { ym, text: m.text + r.text, image: m.image + r.image, video: m.video + r.video, audio: m.audio + r.audio, days: m.days + 1, read: m.read + (r.readAt ? 1 : 0) });
  }
  return [...out.values()];
}

/** 月の終わりでは、出ている日をまとめて読んだことにする。その記録は同時に届いて前後するので、この間なら後の日を続きとみなす */
const TOGETHER_MS = 3000;

/**
 * 続きの日。最後に触れた日の途中ならその日、読み終えていれば次の日。まだ何も読んでいない・最後まで読んだなら null
 */
export function resumeTalkDay(rows: readonly TalkDayRow[]): TalkDayRow | null {
  const newest = Math.max(...rows.map((r) => (r.seenAt ? Date.parse(r.seenAt) : 0)));
  const last = rows.findLastIndex((r) => !!r.seenAt && Date.parse(r.seenAt) >= newest - TOGETHER_MS);
  if (last < 0) return null;
  return rows[last].position > 0 ? rows[last] : (rows[last + 1] ?? null);
}

/** その月を開いたときに出す日。続きがこの月にあればそこ、無ければまだ読んでいない最初の日 */
export function openingDay(days: readonly TalkDayRow[], all: readonly TalkDayRow[], wanted: string): string | null {
  if (days.some((d) => d.day === wanted)) return wanted;
  const resume = resumeTalkDay(all)?.day;
  if (resume && days.some((d) => d.day === resume)) return resume;
  return (days.find((d) => !d.readAt) ?? days[0])?.day ?? null;
}

/** カレンダーのマス。日曜始まりで、頭の空きは null */
export function calendarCells(ym: string): (string | null)[] {
  const [y, m] = ym.split("-").map(Number);
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [...Array<null>(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`)];
}

export const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
/** 「2026-08-12」→「8月12日」 */
export const mdLabel = (day: string) => `${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`;
/** 「2026-08-12」→「8月12日（水）」 */
export const mdwLabel = (day: string) => `${mdLabel(day)}（${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]}）`;

export interface TalkClipView {
  /** まとめたクリップの id か、1 件のクリップの行の id */
  id: string;
  /** まとめた件数 */
  size: number;
  note: string;
}

export interface TalkMessageView {
  id: string;
  kind: "text" | "image" | "video" | "audio";
  /** 書いた人。読んでいる本人なら空 */
  by: string;
  /** 新奈の話が出る、ほかのメンバーのトーク (読んでいる人の流れに挟んだもの) */
  mention: boolean;
  day: string;
  /** その日の秒 + 1。読んだ所の位置 */
  at: number;
  /** "8:12" */
  time: string;
  body: string;
  transcript: string;
  /** 写真・動画の表紙 */
  thumb: string | null;
  /** 期限つきの URL (R2)。無ければ Drive の再生画面 */
  src: string | null;
  drive: string | null;
  sec: number | null;
  clips: TalkClipView[];
}
