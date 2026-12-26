import type { Prisma } from "@prisma/client";
import type { TransactionClient } from "@/lib/db";
import { nothingPointed } from "@/lib/ops/picked";
import { emptySeen, OpError, type CardDraft, type CardResult, type Change, type ConfirmOp, type OpContext, type UndoableOp, type WriteContext } from "@/lib/ops/define";
import { CARD_TTL_MS, UNDO_DAYS, type FitanUser, toAiUser } from "./config";
import type { OperationCard, OperationStatus } from "./types";

/**
 * 確認カードの中身と、その状態 (`FitanOperation` の行)。**ここには実行する道が無い。**
 * 実行するのは、人がボタンを押したときの confirm.ts だけ。
 */
export interface SavedCard {
  input: unknown;
  /** 頼んだ人の文 (トークの写しの検査の基準) */
  request: string;
  draft: CardDraft;
  caution?: string;
  expiresAt: string;
}

/** 確認カードにできる操作 */
export type CardOp = ConfirmOp | UndoableOp;

/** 実行中のままこれだけたったら、途中で落ちたとみなす (confirm の `maxDuration` より長く) */
const RUNNING_STALE_MS = 330_000;
const HALTED = "途中で止まったかもしれません。同じことをもう一度頼む前に、画面で確かめてください";

export const cardExpiry = () => new Date(Date.now() + CARD_TTL_MS).toISOString();

/** カードを作り直す・実行するときの文脈。見せた ID かどうかは、AI がカードを作ったときに確かめてある */
export function confirmedContext(user: FitanUser, request: string): OpContext {
  return { user: toAiUser(user), seen: emptySeen(), request, said: request, confirmed: true, maps: { left: 0, used: 0, open: [] }, editing: [], desk: null, onScreen: [], pointed: nothingPointed() };
}

/** 今の中身からカードを作る。何も変えない */
export function draftOf(op: CardOp, ctx: OpContext, input: unknown): Promise<CardDraft> {
  return op.risk === "confirm" ? op.prepare(ctx, input) : op.bulk(ctx, input);
}

export const OP_SELECT = { id: true, runId: true, op: true, summary: true, href: true, status: true, before: true, after: true, createdAt: true } as const;
export type OpRow = Prisma.FitanOperationGetPayload<{ select: typeof OP_SELECT }>;

/** 新しいカードを置く。同じ会話の同じ頼みの古いカードは使えなくする (2 枚とも押せるようにしない) */
export async function insertCard(
  tx: TransactionClient,
  user: FitanUser,
  o: { id: string; runId: string; op: CardOp; card: SavedCard },
): Promise<OpRow> {
  const { threadId } = await tx.fitanRun.findUniqueOrThrow({ where: { id: o.runId }, select: { threadId: true } });
  const waiting = await tx.fitanOperation.findMany({ where: { op: o.op.name, status: "confirm", ownerId: user.id, run: { threadId } }, select: { id: true, before: true } });
  const same = waiting.filter((w) => canonical(savedCard(w.before)?.input) === canonical(o.card.input)).map((w) => w.id);
  if (same.length) await tx.fitanOperation.updateMany({ where: { id: { in: same }, status: "confirm" }, data: { status: "canceled", after: { message: "同じ確認を、下に出し直しました" } } });
  return tx.fitanOperation.create({
    data: {
      id: o.id, runId: o.runId, ownerId: user.id, classification: toAiUser(user).clearance, op: o.op.name, status: "confirm",
      summary: o.card.draft.title, href: o.card.draft.href, before: json({ card: o.card }),
    },
    select: OP_SELECT,
  });
}

/** 変更の前後の値を、変更と同じトランザクションで残す (すぐ実行したときも、カードを押したときも同じ) */
export function recorder(operationId: string, onRecord: (c: Change) => void): WriteContext["record"] {
  return async (tx, c) => {
    await tx.fitanOperation.update({
      where: { id: operationId },
      data: { status: "done", summary: c.summary, href: c.href, count: c.count, before: json(c.before ?? {}), after: json(c.after) },
    });
    onRecord(c);
  };
}

export const json = (v: object) => v as Prisma.InputJsonValue;

export function savedCard(before: Prisma.JsonValue): SavedCard | null {
  return (before as { card?: SavedCard } | null)?.card ?? null;
}

/** 鍵の順番によらない比べ方 (jsonb は鍵の順番を覚えない) */
export function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x,
  ) ?? "";
}

/** 人が見たカードと、今の中身で作り直したカードの違い。同じなら null */
export function whatChanged(seen: CardDraft, now: CardDraft): string | null {
  const labels = [...new Set([...seen.rows, ...now.rows].map((r) => r.label).filter(Boolean))].filter((l) => {
    const pick = (d: CardDraft) => canonical(d.rows.filter((r) => r.label === l));
    return pick(seen) !== pick(now);
  });
  if (labels.length) return `確認を出したあとに、「${labels.join("」「")}」が変わりました。実行していません。`;
  const same = seen.title === now.title && canonical(seen.state) === canonical(now.state);
  return same ? null : CONTENT_CHANGED;
}
export const CONTENT_CHANGED = "確認を出したあとに、中身が変わりました。実行していません。";

const undoLimit = () => new Date(Date.now() - UNDO_DAYS * 86_400_000);
export const isUndoExpired = (createdAt: Date) => createdAt <= undoLimit();

/** 画面に出す形。比べる用の値 (`state`) と入力は出さない */
export function toOperationCard(o: OpRow): OperationCard & { runId: string } {
  const after = (o.after ?? {}) as { result?: CardResult; message?: string; pressedAt?: string };
  const card = savedCard(o.before);
  let status = o.status as OperationStatus;
  if (status === "confirm" && card && Date.parse(card.expiresAt) <= Date.now()) status = "expired";
  let message = after.message;
  if (status === "running" && Date.now() - Date.parse(after.pressedAt ?? "") > RUNNING_STALE_MS) {
    status = "error";
    message = HALTED;
  }
  const { result } = after;
  return {
    id: o.id,
    runId: o.runId,
    op: o.op,
    summary: o.summary || "変更の途中で止まりました。画面で確かめてください",
    href: o.href,
    status,
    undoable: status === "done" && !result && !isUndoExpired(o.createdAt),
    createdAt: o.createdAt.toISOString(),
    ...(card && status !== "done"
      ? { confirm: { title: card.draft.title, button: card.draft.button, rows: card.draft.rows, note: card.draft.note, expiresAt: card.expiresAt, ...(card.caution ? { caution: card.caution } : {}), ...(card.draft.stops?.length ? { stops: card.draft.stops, sending: card.draft.articles?.length ?? card.draft.stops.length } : {}) } }
      : {}),
    ...(result ? { result: { title: result.title, rows: result.rows, note: result.note, links: result.links, follow: result.follow?.label } } : {}),
    ...(message ? { message } : {}),
  };
}

/** AI に渡す、この会話のカードの今の状態。押したかどうかを、AI に推測させない */
export function describeForAi(o: OpRow): { card: string; state: string } | null {
  const c = toOperationCard(o);
  const state = {
    confirm: "人がボタンを押すのを待っている。まだ実行していない",
    running: "実行中",
    done: c.result ? "人が押して、実行した" : null,
    canceled: "人がやめた。実行していない",
    stale: "中身が変わったので実行していない",
    expired: "時間切れ。実行していない",
    error: "実行できなかったか、途中で止まった",
    pending: null,
    undone: "人が「元に戻す」を押した。今は無かったことになっている",
    failed: null,
  }[c.status];
  return state ? { card: c.summary.split("\n")[0], state } : null;
}

export function assertRole(op: CardOp, user: { role: string }) {
  if (!op.roles.includes(user.role)) throw new OpError("この操作をする権限がありません");
}
