import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prismaInternal, withSession, type TransactionClient } from "@/lib/db";
import { emptySeen, OpError, type Seen } from "@/lib/ops/define";
import { findOp } from "@/lib/ops";
import { FITAN_MODEL, RUN_LEASE_MS, THREAD_KEEP_DAYS, UNDO_DAYS, toAiUser, type FitanUser } from "./config";
import { readBudget, reserveRun } from "./ledger";
import type { FoundCard, MessageView, OperationCard, RunStatus, RunView, ThreadView } from "./types";

/**
 * ペーンの会話・頼み・変更の記録 (保護テーブル。RLS で本人の行だけ)。
 * どれも短いトランザクション 1 本で済ませ、AI の返事を待つ間は DB の接続を持たない。
 */

export const CRASHED = "途中で止まりました。済んだ変更は下に残っています。もう一度頼んでください";
/** 会話を開いたときに出す数 */
const MESSAGES_SHOWN = 40;
/** AI に渡す前のやり取り */
const MESSAGES_FOR_AI = 6;
const OPERATIONS_SHOWN = 30;

interface MessageData {
  viewing?: string;
  screen?: string;
  found?: FoundCard[];
  choices?: string[];
}

export type SeenJson = {
  assets?: [string, string, string][];
  dossiers?: [string, string][];
  articles?: [string, string][];
  moments?: [string, [number, string][]][];
};

const SEEN_KEEP = 200;

export function seenToJson(seen: Seen): SeenJson {
  return {
    assets: [...seen.assets].slice(-SEEN_KEEP).map(([id, a]) => [id, a.title, a.meta]),
    dossiers: [...seen.dossiers].slice(-SEEN_KEEP).map(([id, d]) => [id, d.title]),
    articles: [...seen.articles].slice(-SEEN_KEEP).map(([id, a]) => [id, a.title]),
    moments: [...seen.moments].slice(-SEEN_KEEP).map(([id, m]) => [id, [...m]]),
  };
}

function mergeSeen(rows: SeenJson[]): Seen {
  const seen = emptySeen();
  for (const j of rows) {
    for (const [id, title, meta] of j.assets ?? []) seen.assets.set(id, { title, meta });
    for (const [id, title] of j.dossiers ?? []) seen.dossiers.set(id, { title });
    for (const [id, title] of j.articles ?? []) seen.articles.set(id, { title });
    for (const [id, m] of j.moments ?? []) seen.moments.set(id, new Map(m));
  }
  return seen;
}

export interface StartedRun {
  threadId: string;
  runId: string;
  seen: Seen;
  history: { role: "user" | "assistant"; text: string; found: FoundCard[]; choices: string[] }[];
}

/** 上限を確かめて 1 回分を押さえ、会話と頼みを記録する。始められなければ FitanBusyError */
export async function startRun(user: FitanUser, input: { threadId: string | null; text: string; viewing: string; screen: string }): Promise<StartedRun> {
  const runId = randomUUID();
  const classification = toAiUser(user).clearance;
  return withSession(user, async (tx) => {
    await reserveRun(tx, { runId, userId: user.id });
    await closeCrashedRuns(tx, user.id);
    const existing = input.threadId ? await tx.fitanThread.findFirst({ where: { id: input.threadId, ownerId: user.id }, select: { id: true } }) : null;
    const threadId = existing
      ? (await tx.fitanThread.update({ where: { id: existing.id }, data: { updatedAt: new Date() }, select: { id: true } })).id
      : (await tx.fitanThread.create({ data: { ownerId: user.id, classification }, select: { id: true } })).id;
    const [messages, runs] = existing
      ? await Promise.all([
          tx.fitanMessage.findMany({ where: { threadId }, orderBy: { createdAt: "desc" }, take: MESSAGES_FOR_AI, select: { role: true, text: true, data: true } }),
          tx.fitanRun.findMany({ where: { threadId }, orderBy: { createdAt: "desc" }, take: 5, select: { seen: true } }),
        ])
      : [[], []];
    await tx.fitanRun.create({ data: { id: runId, threadId, ownerId: user.id, classification, model: FITAN_MODEL } });
    await tx.fitanMessage.create({
      data: { threadId, ownerId: user.id, classification, runId, role: "user", text: input.text, data: { viewing: input.viewing, screen: input.screen } },
    });
    return {
      threadId,
      runId,
      seen: mergeSeen(runs.reverse().map((r) => r.seen as SeenJson)),
      history: messages.reverse().map((m) => {
        const data = m.data as MessageData;
        return { role: m.role === "assistant" ? ("assistant" as const) : ("user" as const), text: m.text, found: data.found ?? [], choices: data.choices ?? [] };
      }),
    };
  });
}

/** 時間を過ぎても終わっていない回を「途中で止まった」にする。やり直しはしない (二重に実行しないため) */
async function closeCrashedRuns(tx: TransactionClient, userId: string) {
  await tx.fitanRun.updateMany({
    where: { ownerId: userId, status: "running", createdAt: { lt: new Date(Date.now() - RUN_LEASE_MS) } },
    data: { status: "failed", error: CRASHED, finishedAt: new Date() },
  });
}

export async function saveSteps(user: FitanUser, runId: string, steps: string[]): Promise<void> {
  await withSession(user, (tx) => tx.fitanRun.updateMany({ where: { id: runId }, data: { steps } }));
}

export async function isStopRequested(user: FitanUser, runId: string): Promise<boolean> {
  const r = await withSession(user, (tx) => tx.fitanRun.findUnique({ where: { id: runId }, select: { stopRequested: true } }));
  return r?.stopRequested ?? true;
}

export async function requestStop(user: FitanUser, runId: string): Promise<boolean> {
  const { count } = await withSession(user, (tx) => tx.fitanRun.updateMany({ where: { id: runId, ownerId: user.id, status: "running" }, data: { stopRequested: true } }));
  return count > 0;
}

export interface FinishInput {
  runId: string;
  threadId: string;
  status: Exclude<RunStatus, "running">;
  text: string;
  found: FoundCard[];
  choices: string[];
  error: string | null;
  steps: string[];
  seen: Seen;
  firstTextMs: number | null;
  modelCalls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

/** 返事を残して頼みを閉じる */
export async function finishRun(tx: TransactionClient, user: FitanUser, r: FinishInput): Promise<void> {
  await tx.fitanRun.update({
    where: { id: r.runId },
    data: {
      status: r.status, error: r.error, steps: r.steps, seen: seenToJson(r.seen) as Prisma.InputJsonValue, finishedAt: new Date(),
      firstTextMs: r.firstTextMs, modelCalls: r.modelCalls, inputTokens: r.inputTokens, cachedTokens: r.cachedTokens, outputTokens: r.outputTokens,
    },
  });
  await tx.fitanMessage.create({
    data: {
      threadId: r.threadId, ownerId: user.id, classification: toAiUser(user).clearance, runId: r.runId, role: "assistant", text: r.text,
      data: { found: r.found, choices: r.choices } as unknown as Prisma.InputJsonValue,
    },
  });
}

// ------------------------------------------------------------
// 表示
// ------------------------------------------------------------

const OP_SELECT = { id: true, runId: true, summary: true, href: true, status: true, createdAt: true } as const;
type OpRow = Prisma.FitanOperationGetPayload<{ select: typeof OP_SELECT }>;

const undoLimit = () => new Date(Date.now() - UNDO_DAYS * 86_400_000);

export function toOperationCard(o: OpRow): OperationCard & { runId: string } {
  return {
    id: o.id,
    runId: o.runId,
    summary: o.summary || "変更の途中で止まりました。画面で確かめてください",
    href: o.href,
    status: o.status as OperationCard["status"],
    undoable: o.status === "done" && o.createdAt > undoLimit(),
    createdAt: o.createdAt.toISOString(),
  };
}

/** 直近の会話 (`threadId` を渡せばその会話)。`fresh` なら空から始める */
export async function getThreadView(user: FitanUser, threadId: string | null): Promise<ThreadView> {
  return withSession(user, async (tx) => {
    const thread = await tx.fitanThread.findFirst({
      where: { ownerId: user.id, ...(threadId ? { id: threadId } : {}) },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    const budget = await readBudget(tx);
    if (!thread) return { threadId: null, messages: [], run: null, operations: [], budget };
    const [messages, run, operations] = await Promise.all([
      tx.fitanMessage.findMany({ where: { threadId: thread.id }, orderBy: { createdAt: "desc" }, take: MESSAGES_SHOWN }),
      tx.fitanRun.findFirst({ where: { threadId: thread.id }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, steps: true, createdAt: true, error: true } }),
      tx.fitanOperation.findMany({ where: { run: { threadId: thread.id }, status: { not: "failed" } }, orderBy: { createdAt: "asc" }, select: OP_SELECT }),
    ]);
    return {
      threadId: thread.id,
      messages: messages.reverse().map(toMessageView),
      run: run ? toRunView(run) : null,
      operations: operations.map(toOperationCard),
      budget,
    };
  });
}

function toMessageView(m: { id: string; role: string; text: string; createdAt: Date; runId: string | null; data: Prisma.JsonValue }): MessageView {
  return { id: m.id, role: m.role === "assistant" ? "assistant" : "user", text: m.text, createdAt: m.createdAt.toISOString(), runId: m.runId, ...(m.data as MessageData) };
}

function toRunView(r: { id: string; status: string; steps: Prisma.JsonValue; createdAt: Date; error: string | null }): RunView {
  const crashed = r.status === "running" && r.createdAt.getTime() < Date.now() - RUN_LEASE_MS;
  return {
    id: r.id,
    status: crashed ? "failed" : (r.status as RunStatus),
    steps: Array.isArray(r.steps) ? (r.steps as string[]) : [],
    createdAt: r.createdAt.toISOString(),
    error: crashed ? CRASHED : r.error,
  };
}

/** 「記録」。会話をまたいだ、自分の変更の新しい順 */
export async function listOperations(user: FitanUser): Promise<OperationCard[]> {
  const rows = await withSession(user, (tx) =>
    tx.fitanOperation.findMany({ where: { ownerId: user.id, status: { not: "failed" } }, orderBy: { createdAt: "desc" }, take: OPERATIONS_SHOWN, select: OP_SELECT }),
  );
  return rows.map(toOperationCard);
}

// ------------------------------------------------------------
// 元に戻す
// ------------------------------------------------------------

/** 人が「元に戻す」を押したとき。戻すのは本人だけで、権限は今のものを見る */
export async function undoOperation(user: FitanUser, operationId: string): Promise<OperationCard> {
  return withSession(user, async (tx) => {
    // 二度押しで 2 回戻さないよう、行を握ってから状態を見る
    await tx.$queryRaw`SELECT id FROM "FitanOperation" WHERE id = ${operationId} FOR UPDATE`;
    const row = await tx.fitanOperation.findFirst({ where: { id: operationId, ownerId: user.id } });
    if (!row) throw new OpError("その記録は見つかりません");
    if (row.status === "undone") throw new OpError("もう元に戻してあります");
    if (row.status !== "done") throw new OpError("途中で止まった変更なので、ここからは戻せません");
    if (row.createdAt <= undoLimit()) throw new OpError(`${UNDO_DAYS} 日を過ぎたので戻せません`);
    const op = findOp(row.op);
    if (!op || op.risk !== "undoable") throw new OpError("この変更は戻せません");
    if (!op.roles.includes(user.role)) throw new OpError("この変更を戻す権限がありません");
    await op.undo(tx, { ...user, clearance: user.clearance as never }, { before: row.before, after: row.after });
    const done = await tx.fitanOperation.update({ where: { id: row.id }, data: { status: "undone", undoneAt: new Date() }, select: OP_SELECT });
    await tx.auditLog.create({
      data: { actorId: user.id, action: `${row.op}.undo`, targetType: "FitanOperation", targetId: row.id, metadata: { via: "fitan", operationId: row.id } },
    });
    return toOperationCard(done);
  });
}

// ------------------------------------------------------------
// 片付け
// ------------------------------------------------------------

/**
 * 90 日たった会話の文を消す (日次の cron)。頼み・変更・費用の記録は残すが、素材の題名が入る欄は空にする。
 * 全員の分を消すので RLS をバイパスする接続を使う
 */
export async function purgeOldThreads(now: Date = new Date()): Promise<{ threads: number }> {
  const before = new Date(now.getTime() - THREAD_KEEP_DAYS * 86_400_000);
  const [, { count }] = await prismaInternal.$transaction([
    prismaInternal.fitanRun.updateMany({ where: { thread: { updatedAt: { lt: before } } }, data: { seen: {}, steps: [] } }),
    prismaInternal.fitanThread.deleteMany({ where: { updatedAt: { lt: before } } }),
  ]);
  return { threads: count };
}
