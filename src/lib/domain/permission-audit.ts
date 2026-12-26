import type { ClearanceLevel, Role } from "@prisma/client";
import { prisma, type TransactionClient } from "@/lib/db";
import { logAudit } from "@/lib/domain/audit";

/**
 * だれが何を見られるかを変えた操作の記録 (ユーザー・招待・API キー)。
 *
 * - **変更と同じトランザクションで書く。** 記録を書けなければ変更も取り消される。だから `tx` は必須
 * - メールアドレス・招待のトークン・パスワード・API キーの値は渡さない。`metadata` は下の型の項目だけ
 * - 名前も残すのは、ユーザーを消すと `actorId` が空になり、だれの記録か分からなくなるため
 */
export const PERMISSION_TARGET_TYPES = ["User", "Invitation", "ApiKey"];

/** 権限を変えるトランザクションの待ち時間。Prisma の既定 (接続待ち 2 秒) では、混んだときに P2028 で落ちる */
export const PERMISSION_TX = { timeout: 15_000, maxWait: 10_000 };

export type PermissionAction =
  | "user.create"
  | "user.register"
  | "user.permissions.update"
  | "user.delete"
  | "invitation.create"
  | "invitation.delete"
  | "api_key.create";

export interface Permissions {
  role: Role;
  clearance: ClearanceLevel;
}

export interface PermissionMetadata {
  actorName?: string;
  /** 変えられた人 (API キーは持ち主) の表示名 */
  targetName?: string;
  before?: Permissions;
  after?: Permissions;
  /** 使った招待の id (トークンではない) */
  invitationId?: string;
  /** 招待を作った人の表示名 */
  invitedBy?: string;
  /** API キーでできること */
  keyPermissions?: string[];
}

/** 表示名。メールアドレスが名前になっているときは残さない (Discord に名前が無いと `@` の前が名前になる) */
export function auditName(user: { name: string; email: string }, previousEmail?: string): string | undefined {
  const name = user.name.trim();
  const locals = [user.email, previousEmail].map((e) => e?.split("@")[0].toLowerCase());
  return !name || name.includes("@") || locals.includes(name.toLowerCase()) ? undefined : name;
}

export async function logPermissionChange(
  tx: TransactionClient,
  entry: { actorId: string | null; action: PermissionAction; targetId: string } & PermissionMetadata,
): Promise<void> {
  const { actorId, action, targetId, actorName, targetName, before, after, invitationId, invitedBy, keyPermissions } = entry;
  const actor = actorId && !actorName ? await tx.user.findUnique({ where: { id: actorId }, select: { name: true, email: true } }) : null;
  const pick = (p?: Permissions) => p && { role: p.role, clearance: p.clearance };
  await logAudit(
    {
      actorId,
      action,
      targetType: action.startsWith("user.") ? "User" : action.startsWith("invitation.") ? "Invitation" : "ApiKey",
      targetId,
      // undefined の項目は JSON に入らない
      metadata: JSON.parse(
        JSON.stringify({
          actorName: actorName ?? (actor ? auditName(actor) : undefined),
          targetName,
          before: pick(before),
          after: pick(after),
          invitationId,
          invitedBy,
          keyPermissions,
        }),
      ),
    },
    tx,
  );
}

export interface PermissionLogRow {
  id: string;
  createdAt: Date;
  action: string;
  /** 残っていれば今の名前、消えていれば記録したときの名前 */
  actorName: string | null;
  targetName: string | null;
  metadata: PermissionMetadata;
}

/** 新しい順の記録。**管理者の画面からだけ呼ぶ** (AuditLog の RLS は役割を見ない) */
export async function listPermissionChanges(limit: number): Promise<PermissionLogRow[]> {
  const rows = await prisma.auditLog.findMany({
    where: { targetType: { in: PERMISSION_TARGET_TYPES } },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, createdAt: true, action: true, targetType: true, targetId: true, metadata: true, actor: { select: { name: true } } },
  });
  const userIds = rows.filter((r) => r.targetType === "User").map((r) => r.targetId);
  const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => {
    const metadata = (r.metadata ?? {}) as PermissionMetadata;
    return {
      id: r.id,
      createdAt: r.createdAt,
      action: r.action,
      actorName: r.actor?.name ?? metadata.actorName ?? null,
      targetName: names.get(r.targetId) ?? metadata.targetName ?? null,
      metadata,
    };
  });
}
