import { withSession } from "@/lib/db";
import { findOp } from "@/lib/ops";
import { OpError } from "@/lib/ops/define";
import { OP_SELECT, toOperationCard } from "./cards";
import type { FitanUser } from "./config";
import { cancelConfirm, pressConfirm, renewConfirm } from "./confirm";
import { isRelayThread, RELAY_OPS, type RelayAction } from "./relay-rules";
import { undoOperation } from "./store";

/**
 * Discord のカードのボタンを**人が押したとき**だけ動く所。`confirm.ts` を読み込んでよい 2 か所のうちの 1 つ。
 *
 * **ここから実行できるのは、すぐ戻せる操作 (`RELAY_OPS`) だけ。** 公開・push・削除などの確認カードは、
 * Discord の会話に行ができていても断る。1 枚のカードに、その回の操作が全部載っている
 */
export async function pressRelay(user: FitanUser, runId: string, action: Exclude<RelayAction, "detail">): Promise<{ changed: string[]; notice: string | null }> {
  const rows = await withSession(user, async (tx) => {
    const run = await tx.fitanRun.findFirst({ where: { id: runId, ownerId: user.id }, select: { threadId: true } });
    if (!run || !isRelayThread(run.threadId)) throw new OpError("その頼みは見つかりません");
    return tx.fitanOperation.findMany({ where: { runId, ownerId: user.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: OP_SELECT });
  });
  if (rows.some((r) => !RELAY_OPS.has(r.op) || findOp(r.op)?.risk !== "undoable")) throw new OpError("この操作は、Discord からはできません。Akashic の画面で押してください");

  const wanted = { run: ["confirm"], cancel: ["confirm"], renew: ["stale", "expired", "error"], undo: ["done"] }[action];
  const targets = rows.map(toOperationCard).filter((c) => wanted.includes(c.status) && (action !== "undo" || c.undoable));
  // 入れたものを先に抜かないと、作った企画を消せない
  if (action === "undo") targets.reverse();
  const changed = new Set<string>();
  const notices = new Set<string>();
  for (const c of targets) {
    try {
      const after = action === "undo" ? await undoOperation(user, c.id) : await { run: pressConfirm, cancel: cancelConfirm, renew: renewConfirm }[action](user, c.id);
      if (after.status === "done" || after.status === "undone") changed.add(after.op);
      if (after.message && action === "run") notices.add(after.message);
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
      notices.add(e.message);
    }
  }
  return { changed: [...changed], notice: targets.length ? [...notices].join("\n") || null : "もう押してあるか、使えなくなったボタンです" };
}
