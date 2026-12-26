import { prisma, type TransactionClient } from "@/lib/db";

/** `db` にトランザクションを渡すと、記録を書けなかったときに変更ごと取り消せる */
export async function logAudit(params: {
  actorId?: string | null;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
}, db: Pick<TransactionClient, "auditLog"> = prisma) {
  await db.auditLog.create({
    data: {
      actorId: params.actorId ?? null,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      metadata: (params.metadata ?? {}) as object,
    },
  });
}
