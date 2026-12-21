/**
 * 動画の時刻つきの字幕 (VideoCaption) の純粋な部品。
 * YouTube の字幕 (json3) を行 `{ s, e, t }` に直す・行を探す
 */

/** 字幕の 1 行。s / e は秒 (小数 2 桁まで)、t は文 */
export type CaptionSegment = { s: number; e: number; t: string };

type Json3Event = {
  tStartMs?: number;
  dDurationMs?: number;
  aAppend?: number;
  segs?: { utf8?: string }[];
};

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * YouTube の json3 字幕を行に直す。自動字幕の改行だけのイベント (aAppend) は捨て、
 * 次の行と重なる終わりは次の行の始まりで切る
 */
export function parseJson3(json: unknown): CaptionSegment[] {
  const events = (json as { events?: Json3Event[] } | null)?.events;
  if (!Array.isArray(events)) return [];
  const rows: CaptionSegment[] = [];
  for (const ev of events) {
    if (ev.aAppend || !Array.isArray(ev.segs) || typeof ev.tStartMs !== "number") continue;
    const t = ev.segs
      .map((s) => s.utf8 ?? "")
      .join("")
      .replace(/\s*\n\s*/g, " ")
      .trim();
    if (!t) continue;
    const s = ev.tStartMs / 1000;
    rows.push({ s: round(s), e: round(s + (ev.dDurationMs ?? 0) / 1000), t });
  }
  rows.sort((a, b) => a.s - b.s);
  for (let i = 0; i + 1 < rows.length; i++) {
    if (rows[i].e > rows[i + 1].s) rows[i].e = rows[i + 1].s;
  }
  return rows;
}

/** 行をつないだ本文 (検索用に VideoCaption.text へ入れる) */
export function captionText(rows: CaptionSegment[]): string {
  return rows.map((r) => r.t).join("\n");
}

/** DB の Json から行を読む。形が違う行は捨てる */
export function readSegments(json: unknown): CaptionSegment[] {
  if (!Array.isArray(json)) return [];
  return json.filter(
    (r): r is CaptionSegment =>
      !!r && typeof r === "object" && typeof r.s === "number" && typeof r.e === "number" && typeof r.t === "string"
  );
}

/** 空白と全角半角の違いを無視して比べるための形 */
function fold(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

/** 言葉を含む行の番号 (空なら全部) */
export function searchSegments(rows: CaptionSegment[], query: string): number[] {
  const q = fold(query);
  if (!q) return rows.map((_, i) => i);
  const hits: number[] = [];
  rows.forEach((r, i) => {
    if (fold(r.t).includes(q)) hits.push(i);
  });
  return hits;
}

/** その時刻に流れている行の番号 (無ければ直前の行。最初の行より前なら -1) */
export function segmentAt(rows: CaptionSegment[], sec: number): number {
  let lo = 0;
  let hi = rows.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].s <= sec) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * その時刻に言っていた行の文 (無ければ空)。時刻が最初の行より前なら最初の行。
 * メモの時刻は秒の切り捨てなので、その秒の中 (sec〜sec+1) で始まる行もその時刻の行とする
 */
export function captionLineAt(rows: CaptionSegment[], sec: number): string {
  if (!rows.length) return "";
  const i = segmentAt(rows, sec + 0.999);
  return rows[Math.max(0, i)]?.t ?? "";
}

/** その時刻の前後 (既定 ±15 秒) の行。AI に場面を渡すときの文脈 */
export function captionContext(rows: CaptionSegment[], sec: number, before = 15, after = 15): CaptionSegment[] {
  return rows.filter((r) => r.e >= sec - before && r.s <= sec + after);
}
