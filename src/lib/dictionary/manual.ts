/**
 * 手で足した使用例 (Akashic の文に無いもの) の純粋な部品。回数には入れない
 */
import { youtubeId } from "@/lib/video/watch";

/**
 * はじめて使った日 (自動)。数えた最初 (ブログ・トーク) より前の日付の、手で足した使用例があればそちらにする。
 * 日付を手で打つ欄は作らない (直したいときは使用例を外し、日付を変えて足し直す。オーナー 2026-12-23 のモックで決めた)
 */
export function earliestManual<T extends { manual: boolean; at: Date | null }>(countedFirstAt: Date | null, examples: T[]): T | null {
  let best: T | null = null;
  for (const x of examples) {
    if (!x.manual || !x.at) continue;
    if (countedFirstAt && x.at.getTime() >= countedFirstAt.getTime()) continue;
    if (!best || x.at.getTime() < best.at!.getTime()) best = x;
  }
  return best;
}

/** 手で足す使用例の URL を確かめる。動画は時刻を外して持つ (時刻は sec) */
export function normalizeManualUrl(raw: string | null, type: "video" | "other"): string | null {
  const s = raw?.trim();
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error("URL が読めません");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("URL は http か https のものにしてください");
  if (type === "video") {
    const yt = youtubeId(s);
    if (yt) return `https://www.youtube.com/watch?v=${yt}`;
    u.searchParams.delete("t");
    u.hash = "";
  }
  return u.toString();
}

