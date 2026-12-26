import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { withSession } from "@/lib/db";
import { OPS } from "@/lib/ops";
import { OpError, type OpUser, type Seen, type UndoableOp } from "@/lib/ops/define";
import { MAX_CHANGES_PER_RUN, MAX_TOOL_RESULT_CHARS } from "./config";
import type { Intent } from "./intents";
import { toOperationCard } from "./store";
import { PROPOSE_TOOL, runPropose, type StudioSession } from "./studio";
import type { OperationCard } from "./types";

/**
 * AI が選んだ道具を実際に動かす所。**AI の判断は信じず、ここで毎回確かめる。**
 *
 * - 一覧に無い操作・確認カードが要る操作は動かさない
 * - 変更は、頼みの文にその頼みがあるときだけ (intents)。素材の文に紛れた命令では動かない
 * - 変えてよい件数は、1 回の頼みの合計で 20 件まで
 * - 役割・企画の共有設定・機密の上限は、頼んだ人のもの (`OpUser` は上限を internal に下げてある)
 */
export interface ToolSession {
  user: OpUser;
  runId: string;
  seen: Seen;
  allowed: ReadonlySet<Intent>;
  /** ここまでに変えた件数 */
  changed: number;
  /** 作業台で本文を書く頼みのときだけ */
  studio: StudioSession | null;
  /** 残りが少ないので、もう新しく調べさせない */
  closed: boolean;
  onStep(label: string): void;
  onOperation(card: OperationCard): void;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
}

const fail = (message: string): ToolOutcome => ({ content: JSON.stringify({ error: message }), isError: true });

export function isWriteTool(tool: string): boolean {
  return OPS.find((o) => o.tool === tool)?.risk !== "read";
}

/** 書きはじめたときに出す文 (書き終わるまで道具は動かないので、先に出す) */
export const PROPOSE_STEP = "本文への提案を書いています";

export async function runTool(s: ToolSession, tool: string, rawInput: unknown): Promise<ToolOutcome> {
  if (tool === PROPOSE_TOOL && s.studio) {
    s.onStep("出典とトークの写しを確かめています");
    const r = await runPropose(s.user, s.seen, s.studio, rawInput).catch((e: unknown) => {
      console.error("[fitan] 提案を受け取れませんでした", e);
      return { content: { error: "うまくいきませんでした" }, isError: true };
    });
    return { content: JSON.stringify(r.content), isError: r.isError };
  }
  const op = OPS.find((o) => o.tool === tool);
  if (!op) return fail("その道具はありません");
  if (op.risk === "confirm") return fail("まだできません");
  if (s.closed && op.risk === "read") return fail("もう調べられません。今ある材料で書いてください");
  if (!op.roles.includes(s.user.role)) return fail("この操作をする権限がありません");
  const parsed = op.input.safeParse(rawInput);
  if (!parsed.success) return fail(`入力が正しくありません: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join(" / ")}`);

  if (op.risk === "undoable" && !op.intents.some((i) => s.allowed.has(i))) {
    return fail(`「${op.label}」は頼まれていません。頼んだ人の文に無い変更はできません。必要なら、返事で聞いてください`);
  }
  s.onStep(typeof op.step === "string" ? op.step : op.step(parsed.data));
  try {
    const result = op.risk === "read" ? await op.run({ user: s.user, seen: s.seen }, parsed.data) : await runWrite(s, op, parsed.data);
    return { content: JSON.stringify(result).slice(0, MAX_TOOL_RESULT_CHARS), isError: false };
  } catch (e) {
    if (e instanceof OpError) return fail(e.message);
    console.error(`[fitan] ${op.name} が失敗`, e instanceof Error ? e.message : e);
    return fail("うまくいきませんでした");
  }
}

async function runWrite(s: ToolSession, op: UndoableOp, input: unknown): Promise<unknown> {
  const count = op.count(input);
  if (s.changed + count > MAX_CHANGES_PER_RUN) {
    throw new OpError(`1 回の頼みで変えられるのは ${MAX_CHANGES_PER_RUN} 件までです (今回 ${s.changed + count} 件)。何も変えていません`);
  }
  const operationId = randomUUID();
  // 先に記録の行を作り、変更と同じトランザクションで「済み」にする。途中で落ちたら pending のまま残る
  await withSession(s.user, (tx) =>
    tx.fitanOperation.create({ data: { id: operationId, runId: s.runId, ownerId: s.user.id, classification: s.user.clearance, op: op.name } }),
  );
  let changedCount: number | null = null;
  try {
    const result = await op.run(
      {
        user: s.user,
        seen: s.seen,
        operationId,
        async record(tx, c) {
          await tx.fitanOperation.update({
            where: { id: operationId },
            data: {
              status: "done", summary: c.summary, href: c.href, count: c.count,
              before: (c.before ?? {}) as Prisma.InputJsonValue, after: c.after as Prisma.InputJsonValue,
            },
          });
          changedCount = c.count;
        },
      },
      input,
    );
    if (changedCount === null) {
      // 何も変わらなかった (全部すでに入っていた、など)
      await withSession(s.user, (tx) => tx.fitanOperation.deleteMany({ where: { id: operationId } }));
      return result;
    }
    s.changed += changedCount;
    const row = await withSession(s.user, (tx) => tx.fitanOperation.findUniqueOrThrow({ where: { id: operationId } }));
    s.onOperation(toOperationCard(row));
    return result;
  } catch (e) {
    // 変更のトランザクションごと巻き戻っている。クリップだけは記録が別なので、記録に失敗したら pending のまま残す
    if (e instanceof OpError) {
      await withSession(s.user, (tx) => tx.fitanOperation.deleteMany({ where: { id: operationId, status: "pending" } }));
    }
    throw e;
  }
}
