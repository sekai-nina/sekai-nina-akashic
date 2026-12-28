import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { prisma, withSession, type TransactionClient } from "@/lib/db";
import { OpError } from "@/lib/ops/define";
import { toJstDateOnly } from "@/lib/utils";
import type { FitanUser } from "./config";
import { NO_DECIDES, type DecideKind, type Decides } from "./relay-ops";
import { base32, checkCode, DAILY_LIMIT, FAILS_TO_LOCK, FAILS_TO_STOP, LOCK_MS, newSecret, otpUri, PENDING_TTL_MS, PUBLISH_PERMISSION } from "./remote-rules";

/**
 * Discord から公開・削除を押すための設定と記録 (`FitanRemote` / `FitanPress`)。
 *
 * - 6 桁の秘密は、サーバーの鍵で暗号化して持つ。秘密・番号は、ログにも監査ログにも書かない
 * - 登録と再開は、画面 (二段階認証でログインした人) からだけ呼ぶ (`/admin/discord`)。Discord からは止めることしかできない
 */

const IV = 12;
const TAG = 16;
/** Supabase の鍵から作る。鍵を替えたら読めなくなるので、登録し直す (それまで Discord からは消せない) */
function cipherKey(): Buffer {
  const base = process.env.SUPABASE_SECRET_KEY;
  if (!base) throw new OpError("サーバーの設定が足りないので、6 桁を使えません");
  return Buffer.from(hkdfSync("sha256", base, "akashic", "fitan-remote-otp", 32));
}

function seal(secret: Buffer, ownerId: string): string {
  const iv = randomBytes(IV);
  const c = createCipheriv("aes-256-gcm", cipherKey(), iv).setAAD(Buffer.from(ownerId));
  const body = Buffer.concat([c.update(secret), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

/** 読めなければ null (登録が無いのと同じに扱う) */
function unseal(sealed: string | null, ownerId: string): Buffer | null {
  if (!sealed) return null;
  try {
    const b = Buffer.from(sealed, "base64");
    const d = createDecipheriv("aes-256-gcm", cipherKey(), b.subarray(0, IV), { authTagLength: TAG }).setAAD(Buffer.from(ownerId)).setAuthTag(b.subarray(IV, IV + TAG));
    return Buffer.concat([d.update(b.subarray(IV + TAG)), d.final()]);
  } catch {
    return null;
  }
}

/** 行を握る。同時に押されても、ここから先は 1 つずつ進む */
export async function lockRemote(tx: TransactionClient, user: FitanUser) {
  await tx.$executeRaw`INSERT INTO "FitanRemote" ("ownerId", "updatedAt") VALUES (${user.id}, now()) ON CONFLICT ("ownerId") DO NOTHING`;
  await tx.$queryRaw`SELECT "ownerId" FROM "FitanRemote" WHERE "ownerId" = ${user.id} FOR UPDATE`;
  return tx.fitanRemote.findUniqueOrThrow({ where: { ownerId: user.id } });
}

const audit = (tx: TransactionClient, user: FitanUser, action: string, metadata: object = {}) =>
  tx.auditLog.create({ data: { actorId: user.id, action, targetType: "FitanRemote", targetId: user.id, metadata } });

export const today = (now = new Date()) => toJstDateOnly(now)!;

/** 今日、Discord から押した件数。**実行しなかったと分かっているもの (stale) だけを数えない** */
export const countToday = (tx: TransactionClient, user: FitanUser, kind: DecideKind) =>
  tx.fitanPress.count({ where: { ownerId: user.id, kind, day: today(), OR: [{ outcome: null }, { outcome: { not: "stale" } }] } });

/** 公開・削除用の鍵の持ち主か。鍵を消せば、だれも押せなくなる */
async function holdsPublishKey(user: FitanUser): Promise<boolean> {
  const keys = await prisma.apiKey.findMany({ where: { userId: user.id }, select: { permissions: true, expiresAt: true } });
  return keys.some((k) => (k.permissions as string[]).includes(PUBLISH_PERMISSION) && (!k.expiresAt || k.expiresAt > new Date()));
}

/** いま Discord で受けられるもの。受けられなければ、画面へ案内する */
export async function decidesFor(user: FitanUser): Promise<Decides> {
  return (await decideState(user)).can;
}

/** 受けられるもの・止めてあるか・今日の件数 */
export async function decideState(user: FitanUser): Promise<{ can: Decides; stopped: boolean; used: Record<DecideKind, number> }> {
  const [holder, { r, publish, del }] = await Promise.all([
    holdsPublishKey(user),
    withSession(user, async (tx) => {
      const [r, publish, del] = await Promise.all([tx.fitanRemote.findUnique({ where: { ownerId: user.id } }), countToday(tx, user, "publish"), countToday(tx, user, "delete")]);
      return { r, publish, del };
    }),
  ]);
  const stopped = !!r?.stoppedAt;
  return { can: holder && !stopped ? { publish: true, delete: !!unseal(r?.otpSecret ?? null, user.id) } : NO_DECIDES, stopped, used: { publish, delete: del } };
}

type OtpResult = { ok: true } | { ok: false; message: string; alarm?: string };

/**
 * 6 桁を確かめて、使った印を付ける。`lockRemote` で握った中で呼ぶ。
 * 間違いの数を残すので、断るときもトランザクションは取り消さない (投げずに返す)
 */
export async function spendCode(tx: TransactionClient, user: FitanUser, r: Awaited<ReturnType<typeof lockRemote>>, code: string): Promise<OtpResult> {
  const now = Date.now();
  const secret = unseal(r.otpSecret, user.id);
  if (!secret) return { ok: false, message: "6 桁の登録がまだです。Akashic の画面で登録してください" };
  if (r.otpLockedUntil && r.otpLockedUntil.getTime() > now) return { ok: false, message: "6 桁を続けて間違えたので、しばらく止めています。急ぐときは Akashic の画面で消してください" };
  const checked = checkCode(secret, code, r.otpLastStep, now);
  if (checked.ok) {
    await tx.fitanRemote.update({ where: { ownerId: user.id }, data: { otpLastStep: checked.step, otpFails: 0, otpLockedUntil: null } });
    return { ok: true };
  }
  if (checked.used) return { ok: false, message: "その番号はもう使いました。次の番号に変わるまで、30 秒ほど待ってください" };
  const fails = r.otpFails + 1;
  const stop = fails >= FAILS_TO_STOP;
  const lock = fails >= FAILS_TO_LOCK;
  await tx.fitanRemote.update({ where: { ownerId: user.id }, data: { otpFails: fails, ...(lock ? { otpLockedUntil: new Date(now + LOCK_MS) } : {}), ...(stop ? { stoppedAt: new Date(now) } : {}) } });
  if (stop) await audit(tx, user, "fitan.remote.stop", { via: "discord", reason: "code" });
  else if (lock) await audit(tx, user, "fitan.remote.lock", { via: "discord", fails });
  if (stop) return { ok: false, message: "番号が違います。何度も間違えたので、Discord からの公開と削除を全部止めました", alarm: `6 桁を続けて ${fails} 回間違えたので、Discord からの公開と削除を全部止めました` };
  if (lock) return { ok: false, message: "番号が違います。続けて間違えたので、15 分止めます", alarm: `6 桁を続けて ${fails} 回間違えたので、15 分止めました` };
  return { ok: false, message: `番号が違います。あと ${FAILS_TO_LOCK - fails} 回間違えると、しばらく止まります` };
}

/** Discord からの公開と削除を全部止める。もう止まっていれば何もしない */
export async function stopRemote(user: FitanUser, via: "discord" | "screen"): Promise<void> {
  await withSession(user, async (tx) => {
    if ((await lockRemote(tx, user)).stoppedAt) return;
    await tx.fitanRemote.update({ where: { ownerId: user.id }, data: { stoppedAt: new Date() } });
    await audit(tx, user, "fitan.remote.stop", { via });
  });
}

// ------------------------------------------------------------
// 画面 (/admin/discord) からだけ
// ------------------------------------------------------------

/** 再開する。間違いの数と、途中のボタンも消す */
export async function resumeRemote(user: FitanUser): Promise<void> {
  await withSession(user, async (tx) => {
    await lockRemote(tx, user);
    await tx.fitanRemote.update({ where: { ownerId: user.id }, data: { stoppedAt: null, otpFails: 0, otpLockedUntil: null } });
    await tx.fitanPress.updateMany({ where: { ownerId: user.id, tokenHash: { not: null } }, data: { tokenHash: null } });
    await audit(tx, user, "fitan.remote.resume");
  });
}

/** 6 桁の登録を始める。返す秘密は、この 1 回だけ画面に出す。確かめ終わるまで、前の登録のまま */
export async function startOtp(user: FitanUser): Promise<{ uri: string; secret: string }> {
  const secret = newSecret();
  const sealed = seal(secret, user.id);
  await withSession(user, async (tx) => {
    await lockRemote(tx, user);
    await tx.fitanRemote.update({ where: { ownerId: user.id }, data: { otpPending: sealed, otpPendingAt: new Date() } });
  });
  return { uri: otpUri(secret), secret: base32(secret) };
}

export async function finishOtp(user: FitanUser, code: string): Promise<void> {
  await withSession(user, async (tx) => {
    const r = await lockRemote(tx, user);
    const now = Date.now();
    const secret = r.otpPendingAt && r.otpPendingAt.getTime() > now - PENDING_TTL_MS ? unseal(r.otpPending, user.id) : null;
    if (!secret) throw new OpError("時間が切れました。もう一度「登録を始める」から押してください");
    const checked = checkCode(secret, code, 0, now);
    if (!checked.ok) throw new OpError("番号が違います。アプリに出ている今の番号を入れてください");
    // 登録で使った番号は、消すときには使えない
    await tx.fitanRemote.update({ where: { ownerId: user.id }, data: { otpSecret: r.otpPending, otpSetAt: new Date(now), otpPending: null, otpPendingAt: null, otpLastStep: checked.step, otpFails: 0, otpLockedUntil: null } });
    await audit(tx, user, "fitan.remote.otp", { again: !!r.otpSecret });
  });
}

export async function readRemote(user: FitanUser) {
  const [holder, rest] = await Promise.all([holdsPublishKey(user), withSession(user, async (tx) => {
    const [r, publish, del, presses] = await Promise.all([
      tx.fitanRemote.findUnique({ where: { ownerId: user.id } }),
      countToday(tx, user, "publish"),
      countToday(tx, user, "delete"),
      tx.fitanPress.findMany({ where: { ownerId: user.id, pressedAt: { not: null } }, orderBy: { pressedAt: "desc" }, take: 10, select: { id: true, op: true, pressedAt: true, outcome: true, operationId: true } }),
    ]);
    const ops = await tx.fitanOperation.findMany({ where: { id: { in: presses.map((p) => p.operationId) }, ownerId: user.id }, select: { id: true, summary: true } });
    const summary = new Map(ops.map((o) => [o.id, o.summary]));
    return {
      stoppedAt: r?.stoppedAt ?? null,
      otpSetAt: unseal(r?.otpSecret ?? null, user.id) ? r!.otpSetAt : null,
      used: { publish, delete: del },
      limit: DAILY_LIMIT,
      presses: presses.map((p) => ({ id: p.id, op: p.op, at: p.pressedAt!, outcome: p.outcome, summary: summary.get(p.operationId) ?? "" })),
    };
  })]);
  return { holder, ...rest };
}
