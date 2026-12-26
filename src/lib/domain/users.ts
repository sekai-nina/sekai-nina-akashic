import { prisma, type TransactionClient } from "@/lib/db";
import type { ClearanceLevel, Role } from "@prisma/client";
import { claimInvitation } from "@/lib/domain/invitations";
import { auditName, logPermissionChange, PERMISSION_TX, type Permissions } from "@/lib/domain/permission-audit";

/**
 * `User` の行を作る・変える・消すのはここだけ (Discord でのログイン時に discordId とアイコンを埋めるのを除く)。
 * 役割とクリアランスの変更を、同じトランザクションで AuditLog に残す。
 *
 * Supabase Auth 側の変更 (`updateLogin` / `deleteLogin`) はトランザクションの最後に呼ぶ。先に変えると、記録を
 * 書けなかったときにログインだけが変わる。失敗したら投げてもらい、行の変更と記録を取り消す。
 */

/** 変える前の値。同時に変えられても前後がずれないよう、行をロックして読む */
async function lockUser(tx: TransactionClient, id: string): Promise<Permissions & { name: string; email: string }> {
  const [user] = await tx.$queryRaw<(Permissions & { name: string; email: string })[]>`
    SELECT role::text AS role, clearance::text AS clearance, name, email FROM "User" WHERE id = ${id} FOR UPDATE`;
  if (!user) throw new Error("User not found");
  return user;
}

export async function createUserWithAudit(
  actorId: string,
  data: { email: string; name: string; role: Role; clearance: ClearanceLevel },
) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { ...data, passwordHash: "" } });
    await logPermissionChange(tx, { actorId, action: "user.create", targetId: user.id, targetName: auditName(user), after: user });
    return user;
  }, PERMISSION_TX);
}

export async function updateUserWithAudit(
  actorId: string,
  id: string,
  data: { email: string; name: string; role: Role; clearance?: ClearanceLevel; avatarUrl: string | null },
  updateLogin: () => Promise<void>,
) {
  return prisma.$transaction(async (tx) => {
    const before = await lockUser(tx, id);
    const user = await tx.user.update({ where: { id }, data });
    // 名前やアイコンだけの変更は、権限の記録に混ぜない
    if (before.role !== user.role || before.clearance !== user.clearance) {
      await logPermissionChange(tx, { actorId, action: "user.permissions.update", targetId: id, targetName: auditName(user, before.email), before, after: user });
    }
    await updateLogin();
    return user;
  }, PERMISSION_TX);
}

export async function deleteUserWithAudit(actorId: string, id: string, deleteLogin: () => Promise<void>) {
  await prisma.$transaction(async (tx) => {
    const before = await lockUser(tx, id);
    // 行を消す前に書く (自分を消すとき、消した後だと actorId の外部キーで落ちる)
    await logPermissionChange(tx, { actorId, action: "user.delete", targetId: id, targetName: auditName(before), before });
    await tx.user.delete({ where: { id } });
    await deleteLogin();
  }, PERMISSION_TX);
}

/** 招待を使って登録する。招待が使用済み・期限切れなら null。途中で失敗したら招待は使われていない状態に戻る */
export async function registerInvitedUser(
  token: string,
  data: { email: string; name: string; discordId?: string | null; avatarUrl?: string | null },
) {
  return prisma.$transaction(async (tx) => {
    const invitation = await claimInvitation(tx, token);
    if (!invitation) return null;
    const user = await tx.user.create({
      data: { ...data, passwordHash: "", role: invitation.role, clearance: invitation.clearance },
    });
    await tx.invitation.update({ where: { id: invitation.id }, data: { usedById: user.id } });
    await logPermissionChange(tx, {
      actorId: user.id,
      action: "user.register",
      targetId: user.id,
      targetName: auditName(user),
      after: user,
      invitationId: invitation.id,
      invitedBy: auditName(invitation.createdBy),
    });
    return user;
  }, PERMISSION_TX);
}
