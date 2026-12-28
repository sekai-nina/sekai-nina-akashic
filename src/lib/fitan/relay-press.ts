import { withSession } from "@/lib/db";
import { findOp } from "@/lib/ops";
import { OpError } from "@/lib/ops/define";
import { OP_SELECT, savedCard, toOperationCard } from "./cards";
import type { FitanUser } from "./config";
import { cancelConfirm, pressConfirm, renewConfirm } from "./confirm";
import { DECIDES, isRelayOp } from "./relay-ops";
import { isRelayRun } from "./relay-rules";
import { undoOperation } from "./store";

/** この入口で受けるボタン */
export type PressAction = "run" | "cancel" | "renew" | "undo";

/**
 * Discord のカードのボタンを**人が押したとき**だけ動く所。`confirm.ts` を読み込んでよい 3 か所のうちの 1 つ。
 *
 * **ここから実行できるのは、すぐ戻せる操作 (`isRelayOp`) だけ。** 公開・push・削除などの確認カードと、
 * 公開サイトに出ているものを変えるカード (`exposes`) は、Discord の会話に行ができていても断る。公開・削除のカード (`DECIDES`) は、
 * ここでは「やめる」と「出し直す」だけで、実行は remote.ts。1 枚のカードに、その回の操作が全部載っている
 */
export async function pressRelay(user: FitanUser, runId: string, action: PressAction): Promise<{ changed: string[]; notice: string | null }> {
  const rows = await withSession(user, async (tx) => {
    const run = isRelayRun(runId) ? await tx.fitanRun.findFirst({ where: { id: runId, ownerId: user.id }, select: { id: true } }) : null;
    if (!run) throw new OpError("その頼みは見つかりません");
    return tx.fitanOperation.findMany({ where: { runId, ownerId: user.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: OP_SELECT });
  });
  const allowed = (r: (typeof rows)[number]) => {
    const op = findOp(r.op);
    if (r.op in DECIDES) return action !== "run" || r.status !== "confirm";
    // カードを出し直したときに、サイトに出ているものを変えるカードに変わっていることがある
    return op?.risk === "undoable" && isRelayOp(op) && !(action === "run" && r.status === "confirm" && savedCard(r.before)?.draft.exposes);
  };
  if (!rows.every(allowed)) throw new OpError("この操作は、Discord からはできません。Akashic の画面で押してください");

  const wanted = { run: ["confirm"], cancel: ["confirm"], renew: ["stale", "expired", "error"], undo: ["done"] }[action];
  const targets = rows.map(toOperationCard).filter((c) => wanted.includes(c.status) && (action !== "undo" || c.undoable));
  // 入れたものを先に抜かないと、作った企画を消せない
  if (action === "undo") targets.reverse();
  const changed = new Set<string>();
  const notices = new Set<string>();
  const saved = new Map(rows.map((r) => [r.id, { op: findOp(r.op), before: r.before, after: r.after }]));
  for (const c of targets) {
    try {
      const { op, ...was } = saved.get(c.id)!;
      if (action === "undo" && op?.risk === "undoable" && (await op.undoExposes?.({ ...user, clearance: user.clearance as never }, was))) {
        throw new OpError("戻すと、公開サイトに出ているものか、見られる人が変わります。Discord からは戻せません。Akashic の画面で、ふぃたんのペーンの「記録」から戻してください");
      }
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
