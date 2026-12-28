import { randomUUID } from "node:crypto";
import { withSession, type TransactionClient } from "@/lib/db";
import { findOp } from "@/lib/ops";
import { CardStale, OpError, type CardDraft, type CardResult } from "@/lib/ops/define";
import {
  assertRole, cardExpiry, confirmedContext, CONTENT_CHANGED, draftOf, insertCard, json, OP_SELECT, recorder, savedCard, toOperationCard, whatChanged,
  type CardOp, type OpRow, type SavedCard,
} from "./cards";
import { toAiUser, type FitanUser } from "./config";
import type { OperationCard } from "./types";

/**
 * 確認カードのボタンを**人が押したとき**だけ動く所。
 *
 * **このファイルを読み込んでよいのは `/api/fitan/confirm` と、Discord のボタンの relay-press.ts・remote.ts だけ**
 * (src/lib/ops/coverage.test.ts が見張る)。
 * AI の道具・返事・「はい」という文からここへ来る道は無い。
 *
 * 1. 行を握って「実行中」にする。二度押し・2 つの画面からの同時押しは、あとの方が何もしない
 * 2. 今の中身でカードを作り直し、人が見たものと違えば実行せずに知らせる
 * 3. 実行の中でも、行を握る・blob SHA を比べるなどで、もう一度確かめる
 */
type CardView = OperationCard & { runId: string };

/** Discord から公開・削除を押すときの確かめ (remote.ts)。カードを「実行中」にするのと同じトランザクションで動く */
export interface PressGate {
  /** 押してよければ true。false なら何も実行しない (間違いの数などは残る) */
  open(tx: TransactionClient, card: SavedCard, row: OpRow): Promise<boolean>;
  /** 実行の記録に残す、押した所 */
  via: "discord";
}

/** `allowed` は、トークと同じ文があっても「それでも出す」を選んだ記事。選んでいない記事は外して送る */
export async function pressConfirm(user: FitanUser, operationId: string, allowed: readonly string[] = [], gate?: PressGate): Promise<CardView> {
  const claim = await withSession(user, async (tx) => {
    const { row, op, card } = await lockCard(tx, user, operationId);
    // もう押してある・使えなくなったカードは、今の状態を返すだけ
    if (!card || toOperationCard(row).status !== "confirm") return { row };
    assertChosen(card.draft, allowed);
    if (gate && !(await gate.open(tx, card, row))) return { row };
    const claimed = await tx.fitanOperation.update({ where: { id: row.id }, data: { status: "running", after: { pressedAt: new Date().toISOString(), allowed: [...allowed] } }, select: OP_SELECT });
    return { row: claimed, op, card };
  });
  if (!claim.card) return toOperationCard(claim.row);
  const { op, card } = claim;
  const settle = (status: "stale" | "error", message: string) => update(user, operationId, { status, after: { message } });

  const ctx = confirmedContext(user, card.request);
  let now;
  try {
    now = await draftOf(op, ctx, card.input);
  } catch (e) {
    if (e instanceof OpError) return settle("stale", `${e.message}。実行していません。`);
    console.error(`[fitan] ${op.name} の確認を作り直せませんでした`, e instanceof Error ? e.message : e);
    return settle("stale", "今の中身を確かめられませんでした。実行していません。");
  }
  const changed = whatChanged(card.draft, now);
  if (changed) return settle("stale", changed);

  try {
    if (op.risk === "undoable") {
      let recorded = false;
      await op.run({ ...ctx, operationId, limit: Infinity, record: recorder(operationId, () => (recorded = true)) }, card.input);
      if (!recorded) return await settle("stale", "変えるものがありませんでした。");
      return await read(user, operationId);
    }
    const result = await op.execute(ctx, card.input, now, allowed);
    return await finish(user, op, operationId, result, gate?.via ?? "fitan");
  } catch (e) {
    if (e instanceof CardStale) return settle("stale", CONTENT_CHANGED);
    if (e instanceof OpError) return settle("error", e.message);
    console.error(`[fitan] ${op.name} の実行に失敗`, e instanceof Error ? e.message : e);
    return settle("error", "途中でうまくいかなくなりました。もう一度押す前に、画面で今の状態を確かめてください");
  }
}

/** 選べるのは、カードで見せた記事だけ。全部「直す」なら送るものが無いので、押す前のままにする */
function assertChosen({ stops = [], articles = [] }: CardDraft, allowed: readonly string[]) {
  if (allowed.some((id) => !stops.some((s) => s.shortId === id))) throw new OpError("このカードに無い記事が選ばれています。実行していません");
  if (stops.length && articles.length - stops.length + new Set(allowed).size === 0) throw new OpError("「直す」が選ばれているので、送っていません");
}

/** 「やめる」。何も変えない */
export async function cancelConfirm(user: FitanUser, operationId: string): Promise<CardView> {
  return withSession(user, async (tx) => {
    const { row } = await lockCard(tx, user, operationId);
    if (row.status !== "confirm") return toOperationCard(row);
    return toOperationCard(await tx.fitanOperation.update({ where: { id: row.id }, data: { status: "canceled" }, select: OP_SELECT }));
  });
}

/** 「今の内容で確認を出し直す」。AI は使わず、同じ頼みのカードを今の中身で作り直す。実行はしない */
export async function renewConfirm(user: FitanUser, operationId: string): Promise<CardView> {
  const { op, card, row } = await withSession(user, (tx) => lockCard(tx, user, operationId));
  if (!card || !["stale", "expired", "error"].includes(toOperationCard(row).status)) return toOperationCard(row);
  const draft = await draftOf(op, confirmedContext(user, card.request), card.input);
  const next: SavedCard = { ...card, draft, expiresAt: cardExpiry() };
  return withSession(user, async (tx) => {
    // 作り直している間に、もう 1 つの画面で出し直して押しているかもしれない
    const again = await lockCard(tx, user, operationId);
    if (again.row.status !== row.status) return toOperationCard(again.row);
    return toOperationCard(
      await tx.fitanOperation.update({ where: { id: row.id }, data: { status: "confirm", summary: draft.title, href: draft.href, before: json({ card: next }), after: {} }, select: OP_SELECT }),
    );
  });
}

/** 済んだカードから続けて出す確認 (「サイトから隠す」)。出すのは新しい確認カードで、実行はしない */
export async function followConfirm(user: FitanUser, operationId: string): Promise<CardView> {
  const row = await withSession(user, (tx) => tx.fitanOperation.findFirst({ where: { id: operationId, ownerId: user.id }, select: OP_SELECT }));
  const follow = (row?.after as { result?: CardResult } | null)?.result?.follow;
  if (!row || row.status !== "done" || !follow) throw new OpError("ここから続けられる操作はありません");
  const op = findOp(follow.op);
  if (!op || op.risk !== "confirm") throw new OpError("その操作はありません");
  assertRole(op, user);
  const input = op.input.parse(follow.input);
  const draft = await draftOf(op, confirmedContext(user, ""), input);
  const card: SavedCard = { input, request: "", draft, expiresAt: cardExpiry() };
  return withSession(user, async (tx) => toOperationCard(await insertCard(tx, user, { id: randomUUID(), runId: row.runId, op, card })));
}

/** 行を握って、本人のカードか・今の役割で押してよいかを確かめる */
async function lockCard(tx: TransactionClient, user: FitanUser, id: string): Promise<{ row: OpRow; op: CardOp; card: SavedCard | null }> {
  await tx.$queryRaw`SELECT id FROM "FitanOperation" WHERE id = ${id} FOR UPDATE`;
  const row = await tx.fitanOperation.findFirst({ where: { id, ownerId: user.id }, select: OP_SELECT });
  if (!row) throw new OpError("その確認は見つかりません");
  const op = findOp(row.op);
  if (!op || op.risk === "read") throw new OpError("この確認は使えません");
  assertRole(op, user);
  // すぐ実行した変更にはカードが無い (null)。押し終わった件数の多い変更も、カードは変更の記録に置き換わっている
  return { row, op, card: savedCard(row.before) };
}

async function update(user: FitanUser, id: string, data: { status: string; after: object }): Promise<CardView> {
  return withSession(user, async (tx) => {
    // 実行の記録が済んだあとの失敗で、「済み」を消さない
    await tx.fitanOperation.updateMany({ where: { id, status: "running" }, data: { status: data.status, after: json(data.after) } });
    return toOperationCard(await tx.fitanOperation.findUniqueOrThrow({ where: { id }, select: OP_SELECT }));
  });
}

const read = (user: FitanUser, id: string) => withSession(user, async (tx) => toOperationCard(await tx.fitanOperation.findUniqueOrThrow({ where: { id }, select: OP_SELECT })));

async function finish(user: FitanUser, op: CardOp, id: string, result: CardResult, via: string): Promise<CardView> {
  return withSession(user, async (tx) => {
    const row = await tx.fitanOperation.update({ where: { id }, data: { status: "done", summary: result.title, href: result.href, count: 1, after: json({ result }) }, select: OP_SELECT });
    // 操作そのものの記録は画面と同じ所で残る。ここでは、確認カードから人が押したことを残す
    await tx.auditLog.create({
      data: { actorId: toAiUser(user).id, action: "fitan.confirm", targetType: "FitanOperation", targetId: id, metadata: { via, op: op.name, operationId: id } },
    });
    return toOperationCard(row);
  });
}
