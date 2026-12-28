import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { Prisma } from "@prisma/client";
import { prismaInternal, withSession, type TransactionClient } from "@/lib/db";
import { emptySeen, OpError, TITLED_KINDS, type TitledKind, type Seen, type SeenPage, type SeenSpot } from "@/lib/ops/define";
import { findOp } from "@/lib/ops";
import { describeForAi, isUndoExpired, OP_SELECT, toOperationCard } from "./cards";
import { TIERS, RUN_LEASE_MS, THREAD_KEEP_DAYS, UNDO_DAYS, toAiUser, type FitanUser, type Tier } from "./config";
import { readBudget, reserveRun } from "./ledger";
import type { ProposalSet, ProposalState } from "./proposal";
import type { Guide } from "./relay-ops";
import { NOT_RELAY_THREAD } from "./relay-rules";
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
  proposals?: ProposalSet;
  resumable?: boolean;
  /** Discord からの頼みで、カードに出すこと */
  relay?: RelayNotes;
}

/** 画面への案内と、登録した写真の数 (relay.ts) */
export interface RelayNotes {
  guides: Guide[];
  photos: { saved: number; failed: number } | null;
}

/** 時間切れで止まった頼みの続き。使ったら消す */
export interface Resume {
  tier: Tier;
  /** AI とのやり取りをそのまま持つ (考えた分の印は、書き換えると使えなくなる) */
  messages: Anthropic.MessageParam[];
  /** 次に送る文のトークン数の上限 */
  bound: number;
  /** AI が見ている本文 */
  body: string;
}

export type SeenJson = Partial<Record<TitledKind, [string, string][]>> & {
  assets?: [string, string, string][];
  places?: [string, string, string][];
  spots?: [string, SeenSpot][];
  moments?: [string, [number, string][]][];
  opened?: string[];
  web?: [string, SeenPage][];
  resume?: Resume;
};

const SEEN_KEEP = 200;
const WEB_KEEP = 40;
const SPOT_KEEP = 40;

export function seenToJson(seen: Seen): SeenJson {
  return {
    assets: [...seen.assets].slice(-SEEN_KEEP).map(([id, a]) => [id, a.title, a.meta]),
    ...Object.fromEntries(TITLED_KINDS.map((k) => [k, [...seen[k]].slice(-SEEN_KEEP).map(([id, x]) => [id, x.title])])),
    places: [...seen.places].slice(-SEEN_KEEP).map(([id, p]) => [id, p.title, p.meta]),
    spots: [...seen.spots].slice(-SPOT_KEEP),
    moments: [...seen.moments].slice(-SEEN_KEEP).map(([id, m]) => [id, [...m]]),
    opened: [...seen.opened].slice(-SEEN_KEEP),
    web: [...seen.web].slice(-WEB_KEEP),
  };
}

function mergeSeen(rows: SeenJson[]): Seen {
  const seen = emptySeen();
  for (const j of rows) {
    for (const [id, title, meta] of j.assets ?? []) seen.assets.set(id, { title, meta });
    for (const k of TITLED_KINDS) for (const [id, title] of j[k] ?? []) seen[k].set(id, { title });
    for (const [id, title, meta] of j.places ?? []) seen.places.set(id, { title, meta });
    for (const [id, spot] of j.spots ?? []) seen.spots.set(id, spot);
    for (const [id, m] of j.moments ?? []) seen.moments.set(id, new Map(m));
    for (const id of j.opened ?? []) seen.opened.add(id);
    for (const [id, page] of j.web ?? []) seen.web.set(id, page);
  }
  return seen;
}

export interface StartedRun {
  threadId: string;
  runId: string;
  tier: Tier;
  seen: Seen;
  history: { role: "user" | "assistant"; text: string; found: FoundCard[]; choices: string[] }[];
  /** この会話で出した案 (古い順) */
  proposals: ProposalSet[];
  resume: Resume | null;
  /** この会話で出した確認カードの今の状態 (新しい順) */
  cards: { card: string; state: string }[];
}

export interface StartInput {
  threadId: string | null;
  text: string;
  viewing: string;
  screen: string;
  /** この頼みに使うモデルと上限。前のやり取りを見て決める */
  tier(history: StartedRun["history"], resume: Resume | null): Tier;
  /** 続きから頼む回 */
  resumeRunId?: string | null;
  /** Discord から: 発言の番号から決まる頼みの番号。同じ番号の 2 回目は、一意制約で始まらない */
  runId?: string;
  /** Discord から: `threadId` の会話がまだ無ければ、その番号で作る */
  createThread?: boolean;
}

/** 上限を確かめて 1 回分を押さえ、会話と頼みを記録する。始められなければ FitanBusyError */
export async function startRun(user: FitanUser, input: StartInput): Promise<StartedRun> {
  const runId = input.runId ?? randomUUID();
  const classification = toAiUser(user).clearance;
  return withSession(user, async (tx) => {
    await closeCrashedRuns(tx, user.id);
    const existing = input.threadId ? await tx.fitanThread.findFirst({ where: { id: input.threadId, ownerId: user.id }, select: { id: true } }) : null;
    const threadId = existing
      ? (await tx.fitanThread.update({ where: { id: existing.id }, data: { updatedAt: new Date() }, select: { id: true } })).id
      : (await tx.fitanThread.create({ data: { ...(input.createThread && input.threadId ? { id: input.threadId } : {}), ownerId: user.id, classification }, select: { id: true } })).id;
    const [messages, runs, replies, operations] = existing
      ? await Promise.all([
          tx.fitanMessage.findMany({ where: { threadId }, orderBy: { createdAt: "desc" }, take: MESSAGES_FOR_AI, select: { role: true, text: true, data: true } }),
          tx.fitanRun.findMany({ where: { threadId }, orderBy: { createdAt: "desc" }, take: 8, select: { id: true, seen: true } }),
          tx.fitanMessage.findMany({ where: { threadId, role: "assistant" }, orderBy: { createdAt: "desc" }, take: MESSAGES_SHOWN, select: { data: true } }),
          tx.fitanOperation.findMany({ where: { run: { threadId } }, orderBy: { createdAt: "desc" }, take: 5, select: OP_SELECT }),
        ])
      : [[], [], [], []];
    const history = messages.reverse().map((m) => {
      const data = m.data as MessageData;
      return { role: m.role === "assistant" ? ("assistant" as const) : ("user" as const), text: m.text, found: data.found ?? [], choices: data.choices ?? [] };
    });
    const resume = (input.resumeRunId && (runs.find((r) => r.id === input.resumeRunId)?.seen as SeenJson | undefined)?.resume) || null;
    // 続きは 1 回だけ使える。別の頼みをしたら要らなくなる
    for (const r of runs) {
      const { resume: old, ...rest } = r.seen as SeenJson;
      if (old) await tx.fitanRun.update({ where: { id: r.id }, data: { seen: rest as Prisma.InputJsonValue } });
    }
    const tier = input.tier(history, resume);
    // 断られたら、このトランザクションごと無かったことになる
    await reserveRun(tx, { runId, userId: user.id, tier });
    await tx.fitanRun.create({ data: { id: runId, threadId, ownerId: user.id, classification, model: TIERS[tier].model } });
    await tx.fitanMessage.create({
      data: { threadId, ownerId: user.id, classification, runId, role: "user", text: input.text, data: { viewing: input.viewing, screen: input.screen } },
    });
    return {
      threadId,
      runId,
      seen: mergeSeen(runs.reverse().map((r) => r.seen as SeenJson)),
      tier,
      history,
      proposals: replies.reverse().flatMap((m) => (m.data as MessageData).proposals ?? []),
      resume,
      cards: operations.flatMap((o) => describeForAi(o) ?? []),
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
  proposals: ProposalSet | null;
  resume: Resume | null;
  relay?: RelayNotes | null;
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
      status: r.status, error: r.error, steps: r.steps, seen: { ...seenToJson(r.seen), ...(r.resume ? { resume: r.resume } : {}) } as unknown as Prisma.InputJsonValue, finishedAt: new Date(),
      firstTextMs: r.firstTextMs, modelCalls: r.modelCalls, inputTokens: r.inputTokens, cachedTokens: r.cachedTokens, outputTokens: r.outputTokens,
    },
  });
  await tx.fitanMessage.create({
    data: {
      threadId: r.threadId, ownerId: user.id, classification: toAiUser(user).clearance, runId: r.runId, role: "assistant", text: r.text,
      data: { found: r.found, choices: r.choices, ...(r.proposals ? { proposals: r.proposals } : {}), ...(r.resume ? { resumable: true } : {}), ...(r.relay ? { relay: r.relay } : {}) } as unknown as Prisma.InputJsonValue,
    },
  });
}

/** 案を入れた・入れない・戻した、を覚える。直せるのは本人の会話だけ。本文には触らない */
export async function saveProposalState(user: FitanUser, input: { runId: string; n: number; state: ProposalState; applied: string | null }): Promise<boolean> {
  return withSession(user, async (tx) => {
    const m = await tx.fitanMessage.findFirst({ where: { runId: input.runId, ownerId: user.id, role: "assistant" }, select: { id: true } });
    if (!m) return false;
    // 続けて押したときに、前の印を消さないよう行を握ってから読む
    await tx.$queryRaw`SELECT id FROM "FitanMessage" WHERE id = ${m.id} FOR UPDATE`;
    const data = (await tx.fitanMessage.findUniqueOrThrow({ where: { id: m.id }, select: { data: true } })).data as MessageData;
    const p = data.proposals?.items.find((x) => x.n === input.n);
    if (!p) return false;
    p.state = input.state;
    if (input.state === "inserted" && input.applied) p.applied = input.applied;
    else delete p.applied;
    await tx.fitanMessage.update({ where: { id: m.id }, data: { data: data as unknown as Prisma.InputJsonValue } });
    return true;
  });
}

// ------------------------------------------------------------
// 表示
// ------------------------------------------------------------

/** 直近の会話 (`threadId` を渡せばその会話)。`fresh` なら空から始める */
export async function getThreadView(user: FitanUser, threadId: string | null): Promise<ThreadView> {
  return withSession(user, async (tx) => {
    const thread = await tx.fitanThread.findFirst({
      // Discord の会話は、ペーンを開いたときの続きにしない
      where: { ownerId: user.id, ...(threadId ? { id: threadId } : NOT_RELAY_THREAD) },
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

/** 「記録」。会話をまたいだ、自分の変更の新しい順。押していない・やめた確認カードは、何も変えていないので出さない */
export async function listOperations(user: FitanUser): Promise<OperationCard[]> {
  const rows = await withSession(user, (tx) =>
    tx.fitanOperation.findMany({ where: { ownerId: user.id, status: { in: ["done", "undone", "pending", "running", "error"] } }, orderBy: { createdAt: "desc" }, take: OPERATIONS_SHOWN, select: OP_SELECT }),
  );
  return rows.map(toOperationCard);
}

// ------------------------------------------------------------
// 元に戻す
// ------------------------------------------------------------

/** 人が「元に戻す」を押したとき。戻すのは本人だけで、権限は今のものを見る */
export async function undoOperation(user: FitanUser, operationId: string): Promise<OperationCard> {
  let cleanUp: (() => Promise<void>) | undefined;
  const card = await withSession(user, async (tx) => {
    // 二度押しで 2 回戻さないよう、行を握ってから状態を見る
    await tx.$queryRaw`SELECT id FROM "FitanOperation" WHERE id = ${operationId} FOR UPDATE`;
    const row = await tx.fitanOperation.findFirst({ where: { id: operationId, ownerId: user.id } });
    if (!row) throw new OpError("その記録は見つかりません");
    if (row.status === "undone") throw new OpError("もう元に戻してあります");
    if (row.status !== "done") throw new OpError("途中で止まった変更なので、ここからは戻せません");
    if (isUndoExpired(row.createdAt)) throw new OpError(`${UNDO_DAYS} 日を過ぎたので戻せません`);
    const op = findOp(row.op);
    if (!op || op.risk !== "undoable") throw new OpError("この変更は戻せません");
    if (!op.roles.includes(user.role)) throw new OpError("この変更を戻す権限がありません");
    await op.undo(tx, { ...user, clearance: user.clearance as never }, { before: row.before, after: row.after });
    cleanUp = async () => op.afterUndo?.({ before: row.before, after: row.after });
    const done = await tx.fitanOperation.update({ where: { id: row.id }, data: { status: "undone", undoneAt: new Date() }, select: OP_SELECT });
    await tx.auditLog.create({
      data: { actorId: user.id, action: `${row.op}.undo`, targetType: "FitanOperation", targetId: row.id, metadata: { via: "fitan", operationId: row.id } },
    });
    return toOperationCard(done);
  });
  await cleanUp?.().catch((e: unknown) => console.error("[fitan] 戻したあとの片付けに失敗", e));
  return card;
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
    // 実行しなかった確認カードは変更の記録ではない。頼みの文も入っているので消す
    prismaInternal.fitanOperation.deleteMany({ where: { createdAt: { lt: before }, status: { in: ["confirm", "canceled", "stale", "error"] } } }),
  ]);
  return { threads: count };
}
