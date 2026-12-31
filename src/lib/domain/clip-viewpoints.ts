/**
 * クリップの観点 (docs/look-back-design.md)。「この観点ではクリップし切った」の、観点の側。
 * 印の付け外しは `setMaterialClipProgress` (material-clip-progress.ts) が、素材のキーと機密を決め直してから行う。
 */
import { cookies } from "next/headers";
import { Prisma } from "@prisma/client";
import { withClearance, type TransactionClient } from "@/lib/db";
import { MATERIAL_VIEWPOINT, type Viewpoint } from "@/lib/look-back/blogs";
import { logAudit } from "./audit";

interface Actor { id: string; clearance: string }
export class ViewpointInputError extends Error {}

export const MAX_VIEWPOINT_NAME = 20;
/** 観点の数の上限。細かく分けすぎると印を付けきれない */
const MAX_VIEWPOINTS = 12;

export async function readViewpoints(tx: TransactionClient): Promise<Viewpoint[]> {
  const rows = await tx.clipViewpoint.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, name: true, archivedAt: true },
  });
  return rows.map((v) => ({ id: v.id, name: v.name, archived: !!v.archivedAt }));
}

export const listViewpoints = (clearance: string): Promise<Viewpoint[]> => withClearance(clearance, readViewpoints);

function cleanName(name: string): string {
  const s = name.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!s) throw new ViewpointInputError("観点の名前を入れてください");
  if ([...s].length > MAX_VIEWPOINT_NAME) throw new ViewpointInputError(`観点の名前は ${MAX_VIEWPOINT_NAME} 字までです`);
  return s;
}

function nameTaken(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ViewpointInputError("同じ名前の観点がもうあります（使わなくした観点も含みます）");
  throw e;
}

async function requireRoom(tx: TransactionClient) {
  if ((await tx.clipViewpoint.count({ where: { archivedAt: null } })) >= MAX_VIEWPOINTS) throw new ViewpointInputError(`観点は ${MAX_VIEWPOINTS} 個までです。使わないものを外してください`);
}

export async function createViewpoint(user: Actor, name: string): Promise<Viewpoint> {
  const clean = cleanName(name);
  const row = await withClearance(user.clearance, async (tx) => {
    await requireRoom(tx);
    const last = await tx.clipViewpoint.aggregate({ _max: { sortOrder: true } });
    return tx.clipViewpoint.create({
      data: { name: clean, sortOrder: (last._max.sortOrder ?? 0) + 1, createdById: user.id },
      select: { id: true, name: true },
    });
  }).catch(nameTaken);
  await logAudit({ actorId: user.id, action: "clip-viewpoint.create", targetType: "ClipViewpoint", targetId: row.id, metadata: { name: row.name } });
  return { ...row, archived: false };
}

/** 名前を直す・使わなくする・また使う。印は消さない */
export async function updateViewpoint(user: Actor, id: string, change: { name: string } | { archived: boolean }): Promise<void> {
  const data = "name" in change ? { name: cleanName(change.name) } : { archivedAt: change.archived ? new Date() : null };
  const { count } = await withClearance(user.clearance, async (tx) => {
    if ("archived" in change && !change.archived) await requireRoom(tx);
    return tx.clipViewpoint.updateMany({ where: { id }, data });
  }).catch(nameTaken);
  if (count === 0) throw new ViewpointInputError("観点が見つかりません。画面を読み込み直してください");
  await logAudit({ actorId: user.id, action: "clip-viewpoint.update", targetType: "ClipViewpoint", targetId: id, metadata: change });
}

// ---------- 今の観点 ----------

/** 端末ごとに覚える。サーバーが置く Cookie なので、Safari でも 7 日で消えない */
export const VIEWPOINT_COOKIE = "akashic-viewpoint";

/** 今の観点の id。選んでいない・使わなくしたものなら null */
export async function currentViewpoint(viewpoints: readonly Viewpoint[]): Promise<string | null> {
  const id = (await cookies()).get(VIEWPOINT_COOKIE)?.value;
  return viewpoints.some((v) => v.id === id && !v.archived) ? id! : null;
}

// ---------- 素材ごとの印 ----------

/** 素材 → 済みの観点と、付けた日時。「記事の素材」は今までの MaterialClipStatus をそのまま読む */
export async function readDoneViewpoints(tx: TransactionClient, sourceKey: string, itemKeys: string[]): Promise<Map<string, Record<string, string>>> {
  const done = await readDoneOf(tx, itemKeys.map((itemKey) => ({ sourceKey, itemKey })));
  return new Map(itemKeys.flatMap((k) => { const d = done.get(doneKey(sourceKey, k)); return d ? [[k, d] as const] : []; }));
}

export const doneKey = (sourceKey: string, itemKey: string) => `${sourceKey} ${itemKey}`;

/** 収集元をまたいで 1 回で引く。キーは `doneKey` */
export async function readDoneOf(tx: TransactionClient, items: { sourceKey: string; itemKey: string }[]): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  if (items.length === 0) return out;
  const where = { OR: [...Map.groupBy(items, (i) => i.sourceKey)].map(([dataSourceKey, of]) => ({ dataSourceKey, itemKey: { in: of.map((i) => i.itemKey) } })) };
  const material = await tx.materialClipStatus.findMany({ where: { ...where, done: true }, select: { dataSourceKey: true, itemKey: true, updatedAt: true } });
  const marks = await tx.clipViewpointMark.findMany({ where, select: { dataSourceKey: true, itemKey: true, viewpointId: true, createdAt: true } });
  const put = (key: string, viewpoint: string, at: Date) => out.set(key, { ...out.get(key), [viewpoint]: at.toISOString() });
  for (const m of material) put(doneKey(m.dataSourceKey, m.itemKey), MATERIAL_VIEWPOINT, m.updatedAt);
  for (const m of marks) put(doneKey(m.dataSourceKey, m.itemKey), m.viewpointId, m.createdAt);
  return out;
}
