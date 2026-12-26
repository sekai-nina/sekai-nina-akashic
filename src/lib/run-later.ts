import { after } from "next/server";

/**
 * 応答を返したあとに回す仕事。`after` はリクエストの中でしか使えないので、外 (CLI・テスト) ではその場で始める。
 * 失敗は呼び出し側の仕事の中で処理しておく (ここまで来た失敗はログに残すだけ)
 */
export function runLater(work: () => Promise<void>): void {
  const safe = () => work().catch((e: unknown) => console.error("[run-later]", e instanceof Error ? e.message : e));
  try {
    after(safe);
  } catch {
    void safe();
  }
}
