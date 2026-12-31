/**
 * 読んだ記録 (ReadingMark・docs/look-back-design.md)。1 人・1 素材に 1 行で、本人にだけ見える (RLS は app.user_id)。
 * 1 本読むごとに多くて 1〜2 回しか書かない (終わりまで読んだとき・途中で離れたとき)。
 */
import { withSession, type TransactionClient } from "@/lib/db";

interface Actor { id: string; clearance: string }
export type Shelf = "blog";

export interface ReadingInput {
  shelf: Shelf;
  itemKey: string;
  /** 終わりまで読んだ */
  read: boolean;
  /** 途中で離れた所 (本文の文字の位置) */
  position: number;
  via: string;
}

/** 見えない・無い・ブログでない素材には書かない (false)。`read` のときだけ「最後に読んだ」が進む */
export async function saveReadingMark(user: Actor, m: ReadingInput): Promise<boolean> {
  return withSession(user, async (tx) => {
    const asset = await tx.asset.findFirst({ where: { id: m.itemKey, kind: "text", sourceRecords: { some: { url: { contains: "/diary/detail/" } } } }, select: { id: true } });
    if (!asset) return false;
    const key = { userId: user.id, shelf: m.shelf, itemKey: m.itemKey };
    const data = { position: m.read ? 0 : m.position, via: m.via, ...(m.read ? { lastReadAt: new Date() } : {}) };
    await tx.readingMark.upsert({ where: { userId_shelf_itemKey: key }, create: { ...key, ...data }, update: data, select: { id: true } });
    return true;
  });
}

export interface ReadMark { itemKey: string; readAt: string | null; position: number }

export async function readMarks(tx: TransactionClient, userId: string, shelf: Shelf, itemKeys: string[]): Promise<Map<string, ReadMark>> {
  if (itemKeys.length === 0) return new Map();
  const rows = await tx.readingMark.findMany({
    where: { userId, shelf, itemKey: { in: itemKeys } },
    select: { itemKey: true, lastReadAt: true, position: true },
  });
  return new Map(rows.map((r) => [r.itemKey, { itemKey: r.itemKey, readAt: r.lastReadAt?.toISOString() ?? null, position: r.position }]));
}

/** いちばん最後に開いたもの (続きから) */
export async function lastMark(user: Actor, shelf: Shelf): Promise<{ itemKey: string; position: number; via: string; at: string } | null> {
  const row = await withSession(user, (tx) =>
    tx.readingMark.findFirst({ where: { userId: user.id, shelf }, orderBy: { updatedAt: "desc" }, select: { itemKey: true, position: true, via: true, updatedAt: true } })
  );
  return row && { itemKey: row.itemKey, position: row.position, via: row.via, at: row.updatedAt.toISOString() };
}
