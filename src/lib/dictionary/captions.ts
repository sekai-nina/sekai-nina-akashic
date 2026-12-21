/**
 * 辞典の動画の使用例 (純粋関数)。YouTube の字幕 (VideoCaption) から語を含む行を探し、前後の行と並べる。
 * 字幕は誰の発言か分からないので回数には入れない。人が ▶ で確かめて「使用例に足す」と、その動画と秒が使用例になる
 */
import { searchSegments, type CaptionSegment } from "@/lib/video/captions";

export interface CaptionHit {
  /** 行の始まり (秒・切り捨て) */
  sec: number;
  line: string;
  before: string;
  after: string;
}

/** 語を含む行と前後 1 行。同じ秒に重なる行はまとめない (字幕の行ごと) */
export function captionHits(segments: CaptionSegment[], query: string, max = 20): CaptionHit[] {
  if (!query.trim()) return [];
  return searchSegments(segments, query)
    .slice(0, max)
    .map((i) => ({
      sec: Math.floor(segments[i].s),
      line: segments[i].t,
      before: segments[i - 1]?.t ?? "",
      after: segments[i + 1]?.t ?? "",
    }));
}

/** 使用例に保存する文 (前後の字幕を少し付ける)。サイトにはこの文がそのまま出る */
export function captionExampleText(hit: Pick<CaptionHit, "line" | "before" | "after">, around = 20): string {
  const tail = (s: string) => (s.length > around ? `…${s.slice(-around)}` : s);
  const head = (s: string) => (s.length > around ? `${s.slice(0, around)}…` : s);
  return [tail(hit.before), hit.line, head(hit.after)].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}
