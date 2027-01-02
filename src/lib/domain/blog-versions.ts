/**
 * 公開後に変わった公式ブログの版を残す (docs/look-back-design.md の「公開後に変わったブログ」)。
 *
 * 写真が差し替わったら、新しい写真は別のアセットとして登録してもらい、本文の `{{IMG:id}}` を替えた新しい版を積む。
 * 前の写真と本文のアセットは消さず、番号も変えない (クリップ・記事・顔の確認はそのまま)。
 * 印は親子の `AssetRelation.metadata` に付ける。同じ写真が別のブログにもあるので、写真ではなく組に付ける
 */
import { Prisma } from "@prisma/client";
import { withClearance, type TransactionClient } from "@/lib/db";
import { diffImages, imageIdsOf } from "@/lib/look-back/blog-versions";
import { relocateExcerpts, writeTextRevision } from "./text-revisions";

/** 親子の関係の metadata に書く印 */
export interface BlogImageMark {
  /** 公式の写真 */
  official?: { url: string; etag?: string; updatedAt?: string };
  /** 公式のブログから外れた。`replacedBy` は今その場所にある写真 (消えただけなら空) */
  removed?: { at: string; replacedBy: string[] };
}

/** 呼び出し側の間違い (400 で返す) */
export class BlogVersionInputError extends Error {}

export interface BlogVersionInput {
  assetId: string;
  content: string;
  fetchedAt: Date;
  /** 今の写真の全部。本文の `{{IMG:id}}` と過不足なく */
  images: { assetId: string; url: string; etag?: string; updatedAt?: string }[];
}

export interface BlogVersionResult {
  status: "created" | "unchanged" | "revised";
  version: number | null;
  /** 新しく足した・書き換えた親子の関係の数 */
  relations: { created: number; updated: number };
  excerpts: { relocated: number; unlocated: number };
}

const isBlog = (tx: TransactionClient, id: string) =>
  tx.asset.findFirst({ where: { id, kind: "text", sourceRecords: { some: { url: { contains: "/diary/detail/" } } } }, select: { id: true } });

/**
 * ブログの新しい版を積む。見えない・ブログでなければ null。本文が同じなら版は積まない。
 * 途中で落ちても、同じものを送り直せば足りない分 (写真の印・クリップの範囲) だけ書く
 */
export async function addBlogVersion(input: BlogVersionInput, clearance: string): Promise<BlogVersionResult | null> {
  const now = input.images.map((i) => i.assetId);
  const inText = imageIdsOf(input.content);
  if (new Set(now).size !== now.length || now.length !== inText.length || inText.some((id) => !now.includes(id))) throw new BlogVersionInputError("images は本文の {{IMG:id}} と過不足なく渡してください");
  const none = { relations: { created: 0, updated: 0 }, excerpts: { relocated: 0, unlocated: 0 } };

  const result = await withClearance(clearance, async (tx) => {
    if (!(await isBlog(tx, input.assetId))) return null;
    const known = await tx.asset.count({ where: { id: { in: now }, kind: "image" } });
    if (known !== now.length) throw new BlogVersionInputError("images に、登録されていない写真があります");
    const text = await writeTextRevision(tx, { assetId: input.assetId, textType: "body", content: input.content, fetchedAt: input.fetchedAt });
    if (!text) return null;
    const history = await tx.assetTextRevision.findMany({ where: { assetTextId: text.assetTextId }, orderBy: { version: "asc" }, select: { content: true, fetchedAt: true } });
    const [before, last] = history.slice(-2);
    if (text.status === "revised" && last && before.fetchedAt > last.fetchedAt) throw new BlogVersionInputError("もっと新しい版がもうあります");
    const relations = await markImages(tx, input, history);
    return { ...none, status: text.status, version: text.status === "created" ? null : text.version, relations };
  });
  if (!result || result.status === "created") return result;
  return { ...result, excerpts: await relocateExcerpts(input.assetId, "body", input.content) };
}

/** 版の並びから、外れた写真 → いつ外れて、今は何に替わっているか。間の写真が消えて戻っても、今の写真までたどる */
function removedPhotos(history: { content: string; fetchedAt: Date }[]): Map<string, NonNullable<BlogImageMark["removed"]>> {
  const gone = new Map<string, { at: string; next: string[] }>();
  history.slice(1).forEach(({ content, fetchedAt }, i) => {
    const change = diffImages(history[i].content, content);
    const at = fetchedAt.toISOString();
    for (const id of change.removed) gone.set(id, { at, next: [] });
    for (const { before, after } of change.swapped) before.forEach((id, k) => gone.set(id, { at, next: before.length === after.length ? [after[k]] : after }));
    for (const id of imageIdsOf(content)) gone.delete(id);
  });
  const now = (id: string, seen: string[] = []): string[] => (gone.has(id) ? (seen.includes(id) ? [] : gone.get(id)!.next.flatMap((n) => now(n, [...seen, id]))) : [id]);
  return new Map([...gone].map(([id, { at }]) => [id, { at, replacedBy: [...new Set(now(id))] }]));
}

/** 今の写真を先に、外れた写真を後ろに並べ、外れた写真に「何に替わったか」を付ける。値の変わる行だけ書く */
async function markImages(tx: TransactionClient, input: BlogVersionInput, history: { content: string; fetchedAt: Date }[]) {
  const order = imageIdsOf(input.content);
  const official = new Map(input.images.map(({ assetId, ...o }) => [assetId, o]));
  const rows = await tx.assetRelation.findMany({
    where: { sourceId: input.assetId, relationType: "parent_child" },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, targetId: true, metadata: true, sortOrder: true },
  });
  const gone = removedPhotos(history);
  let after = order.length;
  const changed = rows.flatMap((r) => {
    const { removed, ...rest } = markOf(r.metadata);
    const index = order.indexOf(r.targetId);
    const left = gone.get(r.targetId) ?? removed;
    const mark: BlogImageMark = index >= 0 ? { ...rest, official: official.get(r.targetId)! } : { ...rest, ...(left ? { removed: left } : {}) };
    const sortOrder = index >= 0 ? index : after++;
    return sortOrder === r.sortOrder && same(mark, markOf(r.metadata)) ? [] : [Prisma.sql`(${r.id}, ${sortOrder}::int, ${JSON.stringify(mark)}::jsonb)`];
  });
  if (changed.length) await tx.$executeRaw`UPDATE "AssetRelation" r SET "sortOrder" = v.sort, metadata = v.mark FROM (VALUES ${Prisma.join(changed)}) AS v(id, sort, mark) WHERE r.id = v.id`;
  const linked = new Set(rows.map((r) => r.targetId));
  const fresh = order.flatMap((id, sortOrder) => (linked.has(id) ? [] : [{ sourceId: input.assetId, targetId: id, relationType: "parent_child" as const, sortOrder, metadata: { official: official.get(id)! } as Prisma.InputJsonObject }]));
  if (fresh.length) await tx.assetRelation.createMany({ data: fresh });
  return { created: fresh.length, updated: changed.length };
}

export const markOf = (metadata: Prisma.JsonValue): BlogImageMark => (metadata && typeof metadata === "object" && !Array.isArray(metadata) ? (metadata as BlogImageMark) : {});

/** jsonb は鍵の順を保たないので、そろえて比べる */
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
const canonical = (v: unknown): string =>
  v && typeof v === "object" ? (Array.isArray(v) ? `[${v.map(canonical)}]` : `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => `${k}:${canonical(x)}`)}}`) : JSON.stringify(v);

/** ブログごと公式から消えた (`goneAt`)・また出た (null)。見えない・ブログでなければ null */
export async function setBlogGone(assetId: string, goneAt: Date | null, clearance: string): Promise<{ updated: number } | null> {
  return withClearance(clearance, async (tx) => {
    if (!(await isBlog(tx, assetId))) return null;
    const rows = await tx.sourceRecord.findMany({ where: { assetId, url: { contains: "/diary/detail/" } }, select: { id: true, metadata: true } });
    let updated = 0;
    for (const r of rows) {
      const { officialGoneAt, ...rest } = (r.metadata ?? {}) as Prisma.JsonObject;
      if (!!officialGoneAt === !!goneAt) continue;
      await tx.sourceRecord.update({ where: { id: r.id }, data: { metadata: goneAt ? { ...rest, officialGoneAt: goneAt.toISOString() } : rest }, select: { id: true } });
      updated++;
    }
    return { updated };
  });
}

/**
 * 公式で別の写真に差し替わった写真 → 今の写真。消えただけの写真と、別のブログでは今も出ている写真は入らない。
 * 写真の一覧から 1 ページに 1 回だけ、`targetId` の索引で引く
 */
export async function replacedPhotos(tx: TransactionClient, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.$queryRaw<{ id: string; now: string }[]>`
    SELECT r."targetId" AS id, r.metadata #>> '{removed,replacedBy,0}' AS now
    FROM "AssetRelation" r
    WHERE r."targetId" IN (${Prisma.join([...new Set(ids)])}) AND r."relationType" = 'parent_child'
      AND r.metadata #>> '{removed,replacedBy,0}' IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM "AssetRelation" o
        WHERE o."targetId" = r."targetId" AND o."relationType" = 'parent_child' AND o.metadata -> 'removed' IS NULL)`;
  return new Map(rows.map((r) => [r.id, r.now]));
}

/** `replacedPhotos` と同じ決まりを、引いてある親の関係で見る (素材の画面) */
export function currentPhotoOf(parents: { relationType: string; metadata: Prisma.JsonValue }[]): string | null {
  const marks = parents.filter((r) => r.relationType === "parent_child").map((r) => markOf(r.metadata).removed);
  return marks.every(Boolean) ? (marks.find((m) => m?.replacedBy[0])?.replacedBy[0] ?? null) : null;
}

/** 画面の一覧に足す印。引けなくても一覧は出す */
export async function findReplacedPhotos(ids: string[], clearance: string): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  return withClearance(clearance, (tx) => replacedPhotos(tx, ids)).catch((e: unknown) => {
    console.error("差し替わった写真の印の取得に失敗:", e);
    return new Map<string, string>();
  });
}
