import type { AssistAdapter } from "@/app/(main)/studio/[dossierId]/ai-assist";
import { applyArticleNumbers } from "@/lib/article-workflow/assist";
import { circled, isInsertable, placeAtCursor, placeProposal, type Proposal } from "@/lib/fitan/proposal";
import { youtubeId } from "@/lib/video/watch";

export type InsertResult = { ok: true; applied: string } | { ok: false; error: string };

/** 記事の出典は動画 1 本につき 1 つ。時刻は本文の脚注が持つので、URL からは外す */
function sourceUrl(url: string | null | undefined): string | undefined {
  const yt = youtubeId(url);
  return yt ? `https://www.youtube.com/watch?v=${yt}` : url || undefined;
}

/**
 * 案を 1 つ本文に入れる。出典を記事に足し、番号を直してから、頼んだときの行に入れる。
 * 行が変わっていたら入れない (`atCursor` なら、カーソルの行の後に入れる)
 */
export async function insertProposal(get: () => AssistAdapter, p: Proposal, all: readonly Proposal[], atCursor = false): Promise<InsertResult> {
  const fail = (error: string): InsertResult => ({ ok: false, error });
  if (!isInsertable(p)) return fail("トークの文と同じ所があるので入れられません");
  try {
    const find = (text: string) => (atCursor ? placeAtCursor(get().getBody(), get().getSelection().to, text) : placeProposal(get().getBody(), p, text, all));
    if (!find(p.text)) return fail("頼んだ後に、この行が変わりました。まだ入れていません");
    const map = p.sources.length ? await get().resolve(p.sources.map((s) => ({ no: s.no, assetId: s.assetId, label: s.label, at: s.at, url: s.at === undefined ? (s.url ?? undefined) : sourceUrl(s.url) }))) : new Map();
    if (p.sources.some((s) => !map.has(s.no))) return fail("出典を記事に足せませんでした。まだ入れていません。もう一度押してください");
    const text = applyArticleNumbers(p.text, map);
    // 出典を足している間に、本文が変わっているかもしれない
    const spot = find(text);
    if (!spot) return fail("この行が変わりました。まだ入れていません");
    if (!get().replace(spot.from, spot.to, spot.text, { quiet: true })) return fail("いまは本文に入れられません。保存が終わってから押してください");
    return { ok: true, applied: p.kind === "replace" && !atCursor ? spot.text : text };
  } catch {
    return fail("つながりませんでした。まだ入れていません。もう一度押してください");
  }
}

/**
 * 残りの案を番号の順に全部入れる。入れられないもの (トークの写し・行が変わった) は飛ばし、理由を返す。
 * 前に入れた案を見て次の場所を決めるので、1 つずつ順に入れる
 */
export async function insertAll(get: () => AssistAdapter, all: readonly Proposal[], targets: readonly number[], onInserted: (n: number, applied: string) => void): Promise<string[]> {
  let now = [...all];
  const errors: string[] = [];
  for (const n of [...targets].sort((a, b) => a - b)) {
    const p = now.find((x) => x.n === n);
    if (!p || p.state !== "open") continue;
    const r = await insertProposal(get, p, now);
    if (!r.ok) {
      errors.push(`${circled(n)} ${r.error}`);
      continue;
    }
    now = now.map((x) => (x.n === n ? { ...x, state: "inserted" as const, applied: r.applied } : x));
    onInserted(n, r.applied);
  }
  return errors;
}
