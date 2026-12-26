import { randomBytes } from "crypto";
import { prisma, type TransactionClient } from "@/lib/db";
import { auditName, logPermissionChange, PERMISSION_TX } from "@/lib/domain/permission-audit";
import type { ClearanceLevel, Role } from "@prisma/client";

const invitationSelect = {
  id: true,
  token: true,
  email: true,
  role: true,
  clearance: true,
  expiresAt: true,
  usedAt: true,
  usedById: true,
  usedBy: { select: { id: true, name: true, email: true } },
  createdById: true,
  createdBy: { select: { id: true, name: true } },
  createdAt: true,
} as const;

export async function createInvitation(
  createdById: string,
  opts: {
    email?: string;
    role?: Role;
    clearance?: ClearanceLevel;
    expiresInDays?: number;
  } = {}
) {
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + (opts.expiresInDays ?? 7));

  const token = randomBytes(32).toString("hex");

  return prisma.$transaction(async (tx) => {
    const invitation = await tx.invitation.create({
      data: {
        token,
        email: opts.email || null,
        role: opts.role ?? "member",
        clearance: opts.clearance ?? "internal",
        expiresAt,
        createdById,
      },
      select: invitationSelect,
    });
    await logPermissionChange(tx, { actorId: createdById, action: "invitation.create", targetId: invitation.id, after: invitation });
    return invitation;
  }, PERMISSION_TX);
}

export async function getInvitationByToken(token: string) {
  const invitation = await prisma.invitation.findUnique({
    where: { token },
    select: invitationSelect,
  });

  if (!invitation) return null;
  if (invitation.usedAt) return null;
  if (invitation.expiresAt < new Date()) return null;

  return invitation;
}

/**
 * 招待を使用済みにする。使用済み・期限切れなら null (同時に使われても 1 人だけが通る)。
 * ユーザーの作成と同じトランザクションで呼ぶ (`registerInvitedUser`)。
 */
export async function claimInvitation(tx: TransactionClient, token: string) {
  const result = await tx.invitation.updateMany({
    where: { token, usedAt: null, expiresAt: { gte: new Date() } },
    data: { usedAt: new Date() },
  });
  if (result.count === 0) return null;
  return tx.invitation.findUniqueOrThrow({
    where: { token },
    select: { id: true, role: true, clearance: true, createdBy: { select: { name: true, email: true } } },
  });
}

export async function listInvitations() {
  return prisma.invitation.findMany({
    select: invitationSelect,
    orderBy: { createdAt: "desc" },
  });
}

export async function deleteInvitation(actorId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    const invitation = await tx.invitation.delete({
      where: { id },
      select: { role: true, clearance: true, usedBy: { select: { name: true, email: true } } },
    });
    await logPermissionChange(tx, {
      actorId,
      action: "invitation.delete",
      targetId: id,
      targetName: invitation.usedBy ? auditName(invitation.usedBy) : undefined,
      before: invitation,
    });
  }, PERMISSION_TX);
}
