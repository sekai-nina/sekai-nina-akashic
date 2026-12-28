/**
 * 公開中のスナップにひとことをまとめて書く (`pnpm cli:snap-hitokoto`) ときの、一覧の形と判定。DB に触らない純粋関数。
 *
 * 一覧はオーナーが目を通すためのもの。見たあとに入れるときは、一覧を作ったときと題・本文が同じ記事だけに入れる
 * (見たことが「確認済み」になるので、違う本文には付けない)。
 */
import { hasHitokotoField, HITOKOTO_NONE, hitokotoError, hitokotoFingerprint, type HitokotoArticle } from "./hitokoto";

export interface HitokotoBatchItem {
  shortId: string;
  title: string;
  /** 一覧を作ったときの題と本文の指紋 */
  bodyHash: string;
  /** "" = なし。null = 使えない答え (入れない) */
  hitokoto: string | null;
  /** 根拠にした本文の 1 文。トークの文と重なるなら空 */
  evidence: string;
  /** AI が挙げた注意。「なし」なら、その理由 */
  concern: string;
  /** 機械が付けた印の理由 */
  marks: string[];
  /** 人 (か、見直した Claude) が足した印の理由 */
  note?: string;
}

export interface BatchUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  requests: number;
}

export interface HitokotoBatch {
  model: string;
  createdAt: string;
  usage: BatchUsage;
  /** `/costs` に申告した分。まとめて書いた分は、一覧を入れるときに申告する */
  reported?: BatchUsage;
  items: HitokotoBatchItem[];
}

const flat = (s: string) => s.normalize("NFKC").replace(/\^\[[^\]]*\]|[\s*`「」『』、。,.]/gu, "");

/** もう一度流せば確かめられるので、続きから流したときに書き直す */
export const TALK_UNCHECKED = "トークの文と同じ所が無いかを確かめられなかった（入れない）";

/** 機械が付ける印。人が先に見る順番を決めるためのもので、無印でも一覧には載せる */
export function batchMarks(a: { body: string }, d: { hitokoto: string | null; raw: string; evidence: string; concern: string; copies: readonly unknown[] | null }): string[] {
  const marks: string[] = [];
  if (d.copies === null) marks.push(TALK_UNCHECKED);
  else if (d.copies.length) marks.push("トークの文と同じ所がある（入れない）");
  if (d.hitokoto === null) marks.push(`使えない答え（入れない）: ${hitokotoError(d.raw) ?? "空"}`);
  if (d.hitokoto && d.concern) marks.push(`AI の注意: ${d.concern}`);
  if (d.evidence && !flat(a.body).includes(flat(d.evidence))) marks.push("根拠の文が本文に見つからない");
  return marks;
}

export const isMarked = (i: HitokotoBatchItem) => i.marks.length > 0 || !!i.note;

const cell = (s: string) => s.replace(/\s+/gu, " ").replace(/\|/gu, "\\|").trim();
const shown = (v: string | null) => (v === null ? "（使えない答え）" : v === "" ? HITOKOTO_NONE : v);

/** オーナーが見る一覧 (Markdown)。印の付いたものを先に出す */
export function batchMarkdown(b: HitokotoBatch, costUsd: number | null): string {
  const marked = b.items.filter(isMarked);
  const rest = b.items.filter((i) => !isMarked(i));
  const row = (i: HitokotoBatchItem) => `| ${cell(i.title)} | ${cell(shown(i.hitokoto))} | ${cell(i.evidence) || "—"} |`;
  const none = b.items.filter((i) => i.hitokoto === "").length;
  return [
    "# スナップのひとこと",
    "",
    `${b.items.length} 本（ひとことあり ${b.items.filter((i) => i.hitokoto).length}・なし ${none}・印 ${marked.length}）。${b.model}、${b.usage.requests} 回、${costUsd === null ? "金額不明" : `$${costUsd.toFixed(3)}`}。一覧を作っただけでは、記事にもサイトにも入りません。`,
    "",
    `## 印の付いたもの（${marked.length}）`,
    "",
    "| 題 | ひとこと | 印の理由 | 本文の根拠 |",
    "|---|---|---|---|",
    ...marked.map((i) => `| ${cell(i.title)} | ${cell(shown(i.hitokoto))} | ${cell([i.note, ...i.marks].filter(Boolean).join(" / "))} | ${cell(i.evidence) || "—"} |`),
    "",
    `## ほか（${rest.length}）`,
    "",
    "| 題 | ひとこと | 本文の根拠 |",
    "|---|---|---|",
    ...rest.map(row),
    "",
  ].join("\n");
}

/** まだ申告していない分。無ければ null */
export function unreportedUsage(b: HitokotoBatch): BatchUsage | null {
  const r = b.reported ?? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, requests: 0 };
  if (b.usage.requests <= r.requests) return null;
  return {
    inputTokens: b.usage.inputTokens - r.inputTokens,
    cachedInputTokens: b.usage.cachedInputTokens - r.cachedInputTokens,
    outputTokens: b.usage.outputTokens - r.outputTokens,
    requests: b.usage.requests - r.requests,
  };
}

export type BatchSkip = "unusable" | "not_found" | "not_public" | "changed" | "written" | "needs_review";

export const BATCH_SKIP_LABELS: Record<BatchSkip, string> = {
  unusable: "使えない答え（長すぎる・トークの文と同じ所がある）",
  not_found: "記事が無いか、スナップではなくなった",
  not_public: "公開中ではない",
  changed: "一覧を作ったあとで、題か本文が変わった",
  written: "もうひとことが書いてある",
  needs_review: "AI 書きたて（未確認）の記事",
};

/** 一覧の 1 本を、いまの記事に入れてよいか。入れてよければ null */
export function batchSkip(i: HitokotoBatchItem, a: (HitokotoArticle & { draft: boolean; needsReview: boolean }) | null | undefined): BatchSkip | null {
  if (i.hitokoto === null || hitokotoError(i.hitokoto)) return "unusable";
  if (!a || !hasHitokotoField(a.type)) return "not_found";
  if (a.draft) return "not_public";
  if (a.needsReview) return "needs_review";
  if (a.hitokoto != null) return "written";
  return hitokotoFingerprint(a.title, a.body) === i.bodyHash ? null : "changed";
}

/** 送る前と後の Markdown の差が、`hitokoto` の 1 行を足すだけか */
export function onlyAddsHitokoto(before: string, after: string): boolean {
  const b = before.split("\n");
  const a = after.split("\n");
  const at = a.findIndex((l, n) => l !== b[n]);
  return a.length === b.length + 1 && at > 0 && a[at].startsWith("hitokoto: ") && [...a.slice(0, at), ...a.slice(at + 1)].join("\n") === before;
}
