/**
 * 今日の発見の確認ページ (`/discoveries`, #432 PR2) の DB 側。
 *
 * - 確認待ち: 人が確かめていない発見 (`reviewedAt` が null) のあるブログを、通し番号の順に 1 本ずつ出す
 * - ブログ単位で保存: そのブログの発見を丸ごと置き換え、すべてに `reviewedAt` を立てる (cron はもう触らない)
 * - 材料と分類: 名前の一覧 (回数・分類)。分類の変更と、名前の変更 (全部の発見で書き換え・統合)
 * - cron があきらめたブログ (`DiscoveryDraftAttempt.attempts` が上限以上で行が無い) を出し、やり直させる
 * - 棄却: 載せる発見が無いブログの下書きに `rejectedAt` を立てて一覧から外す (行は残すので取り消せる)
 *
 * 保護テーブル (`Discovery` / `DiscoveryDraftAttempt` / `Asset`) は `withClearance` を通す。
 * `DiscoveryFood` は非保護だが、名前の変更は発見の書き換えと 1 トランザクションにしたいので同じ tx で触る
 * (app_runtime に素通しのポリシーがある)。
 */

import { z } from "zod";
import { Prisma } from "@prisma/client";
import { withClearance, prisma, prismaInternal } from "@/lib/db";
import { DISCOVERY_CONFIDENCES, FOOD_CATEGORIES, type FoodCategoryValue } from "@/lib/discoveries/core";
import { AUTO_DRAFT_MAX_ATTEMPTS, AUTO_DRAFT_WINDOW_DAYS, DISCOVERY_TAG_NAME, type DiscoveryView } from "./discoveries";
import { getR2PublicUrl } from "@/lib/r2";
import { loadSendableFoodNames } from "./discovery-icons";
import { toJstDateOnly } from "@/lib/utils";

/** 確認ページで直す発見 1 件 (ブログの中の順に並べる。position は保存時に振り直す) */
export const DiscoveryInputSchema = z.object({
  heading: z.string().trim().min(1, "見出しが空です").max(200),
  excerpt: z.string().trim().min(1, "本文の抜粋が空です").max(5000),
  isFood: z.boolean(),
  ingredients: z.array(z.string().trim().min(1).max(50).transform((s) => s.normalize("NFKC"))).max(20),
  result: z.string().trim().max(50).transform((s) => s.normalize("NFKC")).nullable(),
  confidence: z.enum(DISCOVERY_CONFIDENCES),
});
export type DiscoveryInput = z.infer<typeof DiscoveryInputSchema>;
export const SaveBlogSchema = z.array(DiscoveryInputSchema).min(1, "発見が 1 件もありません").max(10);

export const FoodNameSchema = z.string().trim().min(1, "名前が空です").max(50).transform((s) => s.normalize("NFKC"));
export const FoodCategorySchema = z.enum(FOOD_CATEGORIES);

export interface ReviewBlog {
  assetId: string;
  title: string;
  date: string;
  url: string | null;
  /** bot が抜き出した本文 (extracted)。無ければ空 */
  excerpt: string;
  discoveries: (DiscoveryInput & { no: number; reviewed: boolean })[];
}

/** 今日の発見のブログか (今日の発見タグ付きの text アセット)。下書きの対象 (`draftTargetWhere`) と同じ条件 */
export const discoveryBlogWhere = {
  kind: "text" as const,
  entities: { some: { entity: { type: "tag" as const, canonicalName: DISCOVERY_TAG_NAME } } },
};

/** 1 本のブログと、その発見 (ブログ内の順)。`all` は `listDiscoveries` の結果 (ページで読んだものを使い回す)。見えなければ null */
export async function getReviewBlog(clearance: string, assetId: string, all: DiscoveryView[]): Promise<ReviewBlog | null> {
  const asset = await withClearance(clearance, (tx) =>
      tx.asset.findFirst({
        where: { id: assetId, ...discoveryBlogWhere },
        select: {
          id: true,
          title: true,
          canonicalDate: true,
          createdAt: true,
          texts: { where: { textType: "extracted" }, select: { content: true }, take: 1 },
          sourceRecords: {
            where: { url: { contains: "detail/" } },
            select: { url: true },
            orderBy: { createdAt: "asc" },
            take: 1,
          },
        },
      }),
  );
  if (!asset) return null;
  const rows = all.filter((d) => d.assetId === assetId).sort((a, b) => a.position - b.position);
  return {
    assetId,
    title: asset.title,
    date: toJstDateOnly(asset.canonicalDate ?? asset.createdAt)!,
    url: asset.sourceRecords[0]?.url ?? null,
    excerpt: asset.texts[0]?.content ?? "",
    discoveries: rows.map(toInput),
  };
}

function toInput(d: DiscoveryView): DiscoveryInput & { no: number; reviewed: boolean } {
  return {
    no: d.no,
    reviewed: d.reviewed,
    heading: d.heading,
    excerpt: d.excerpt,
    isFood: d.isFood,
    ingredients: d.ingredients,
    result: d.result,
    confidence: d.confidence,
  };
}

/** 確認待ちのブログ (通し番号の順。重複なし) と、その数 */
export function reviewQueue(all: DiscoveryView[]): string[] {
  const ids: string[] = [];
  for (const d of all) if (!d.reviewed && !ids.includes(d.assetId)) ids.push(d.assetId);
  return ids;
}

/** ロックを取ったあと、書く前に呼ぶ。投げれば何も変えない (ふぃたんが、カードに出した中身のままかを見る) */
export type BeforeWrite = (tx: Prisma.TransactionClient) => Promise<void>;

/** 下書きの保存 (`saveDrafts`) と同じロック。保存・棄却・取り消し・cron・CLI が混ざらないようにする */
async function lockBlog(tx: Prisma.TransactionClient, assetId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`discovery:${assetId}`}))`;
}

/**
 * ブログの発見を丸ごと置き換えて確定する。並びは渡した順 (position を 0 から振り直す)。
 * 1 トランザクション。行は親アセットの RLS で守られる (見えないブログには書けない)
 */
export async function saveReviewedBlog(clearance: string, assetId: string, items: DiscoveryInput[], now = new Date(), before?: BeforeWrite) {
  await withClearance(clearance, async (tx) => {
    await lockBlog(tx, assetId);
    await before?.(tx);
    const asset = await tx.asset.findFirst({ where: { id: assetId, ...discoveryBlogWhere }, select: { id: true } });
    if (!asset) throw new Error("今日の発見のブログが見つかりません");
    // 棄却したブログを保存で上書きすると、棄却が黙って外れ元の下書きも消える。先に棄却を取り消してもらう
    const rejected = await tx.discovery.count({ where: { assetId, rejectedAt: { not: null } } });
    if (rejected > 0) throw new Error("棄却済みのブログです。「棄却済み」タブで取り消してから直してください");
    // ここでは棄却済みの行は無い (上で止める)。ブログの行を丸ごと消して作り直す
    // 下書きしたモデルは残す (人が確かめたかは reviewedAt で分かる)。id と createdAt は作り直しで変わる
    const old = await tx.discovery.findFirst({ where: { assetId }, select: { draftModel: true } });
    await tx.discovery.deleteMany({ where: { assetId } });
    await tx.discovery.createMany({
      data: items.map((d, position) => ({
        assetId,
        position,
        heading: d.heading,
        excerpt: d.excerpt,
        isFood: d.isFood,
        ingredients: d.isFood ? [...new Set(d.ingredients)] : [],
        result: d.isFood && d.result ? d.result : null,
        confidence: d.confidence,
        draftModel: old?.draftModel ?? null,
        reviewedAt: now,
      })),
    });
  });
}

export interface FoodRow {
  name: string;
  /** 材料として使われた回数 */
  asIngredient: number;
  /** できあがる味として使われた回数 */
  asResult: number;
  /** 分類。まだなら null */
  category: FoodCategoryValue | null;
  /** イラストのアイコンの URL (#436)。まだなら null */
  iconUrl: string | null;
  /** アイコンを作り直すときの人の指示 */
  iconNote: string;
  /** cron が作れなかった回数 (上限で cron があきらめる) */
  iconFailures: number;
  /** 機密のブログにしか出てこない名前なので、アイコンを作らない (外部 AI に送れない) */
  iconBlocked: boolean;
  /** 名前が登録された日 (`DiscoveryFood` の行ができた日。たいてい下書きの cron が分類した日。JST, YYYY-MM-DD)。分類がまだなら null */
  addedOn: string | null;
}

/**
 * 見える発見 (`all`) に出てくる名前の一覧。分類がまだのもの → 新しく加わった順 (`DiscoveryFood.createdAt`)。
 * 新しい名前のアイコンを確かめやすいように新しい順にする。名前を変えると行を作り直すので、変えた名前も上に来る
 */
export async function listFoods(all: DiscoveryView[]): Promise<FoodRow[]> {
  const [foods, sendable] = await Promise.all([
    prisma.discoveryFood.findMany({
      select: { name: true, category: true, iconKey: true, iconNote: true, iconFailures: true, createdAt: true },
    }),
    loadSendableFoodNames(),
  ]);
  const byName = new Map(foods.map((f) => [f.name, f]));
  const rows = new Map<string, FoodRow>();
  const row = (name: string) => {
    let r = rows.get(name);
    if (!r) {
      const f = byName.get(name);
      r = {
        name,
        asIngredient: 0,
        asResult: 0,
        category: (f?.category as FoodCategoryValue | undefined) ?? null,
        iconUrl: f?.iconKey ? getR2PublicUrl(f.iconKey) : null,
        iconNote: f?.iconNote ?? "",
        iconFailures: f?.iconFailures ?? 0,
        iconBlocked: !sendable.has(name),
        addedOn: f ? toJstDateOnly(f.createdAt) : null,
      };
      rows.set(name, r);
    }
    return r;
  };
  for (const d of all) {
    for (const i of d.ingredients) row(i).asIngredient++;
    if (d.result) row(d.result).asResult++;
  }
  const addedAt = (r: FoodRow) => byName.get(r.name)?.createdAt.getTime() ?? Infinity;
  return [...rows.values()].sort(
    (a, b) =>
      Number(a.category !== null) - Number(b.category !== null) ||
      addedAt(b) - addedAt(a) ||
      a.name.localeCompare(b.name, "ja"),
  );
}

/** 分類を置く (無ければ作る)。非保護テーブル */
export async function setFoodCategory(name: string, category: FoodCategoryValue) {
  await prisma.discoveryFood.upsert({ where: { name }, create: { name, category }, update: { category } });
}

/**
 * 名前を変える。その名前を使う発見 (見える範囲) の材料・できあがる味をすべて書き換える。
 * 変更先が既にある名前なら統合する (材料の重複は除き、並びは元のまま。分類は変更先のものを残す)。
 * 元の名前の分類は、**見えないブログも含めて**もう誰も使っていないときだけ消す
 * (機密の高いブログが同じ名前を使っていると、その分類が消えて二度と付かなくなるため)。戻り値は書き換えた発見の数
 */
export async function renameFood(clearance: string, from: string, to: string): Promise<number> {
  if (from === to) return 0;
  const changed = await withClearance(clearance, async (tx) => {
    // 1 文で書き換える。重複を除くときは最初に出た位置で並べ直す
    const n = await tx.$executeRaw(Prisma.sql`
      UPDATE "Discovery" SET
        ingredients = ARRAY(
          SELECT x FROM (
            SELECT x, MIN(o) AS o FROM unnest(array_replace(ingredients, ${from}, ${to})) WITH ORDINALITY u(x, o) GROUP BY x
          ) s ORDER BY o
        ),
        result = CASE WHEN result = ${from} THEN ${to} ELSE result END,
        "updatedAt" = now()
      WHERE ${from} = ANY(ingredients) OR result = ${from}`);
    const [src, dst] = await Promise.all([
      tx.discoveryFood.findUnique({ where: { name: from } }),
      tx.discoveryFood.findUnique({ where: { name: to } }),
    ]);
    // 名前の変更はたいてい表記ゆれの統一なので、アイコンと直す指示も引き継ぐ (R2 の画像は消さないので同じ key を共有してよい)
    if (src && !dst) {
      await tx.discoveryFood.create({
        data: {
          name: to,
          category: src.category,
          iconKey: src.iconKey,
          iconNote: src.iconNote,
          iconUpdatedAt: src.iconUpdatedAt,
        },
      });
    }
    return n;
  });
  // 見えないブログも含めて、まだ元の名前を使っているか (RLS をバイパスして数える。件数だけで中身は返さない)
  const stillUsed = await prismaInternal.discovery.count({
    where: { OR: [{ ingredients: { has: from } }, { result: from }] },
  });
  if (stillUsed === 0) await prisma.discoveryFood.deleteMany({ where: { name: from } });
  return changed;
}

export interface GivenUpBlog {
  assetId: string;
  title: string;
  attempts: number;
  lastError: string | null;
  /** 自動の下書きが拾う日数のうちか。過ぎていれば、試し直させても下書きされない */
  inWindow: boolean;
}

/** cron があきらめたブログ (試した回数が上限以上で、発見の行が無い) */
export async function listGivenUpBlogs(clearance: string): Promise<GivenUpBlog[]> {
  const rows = await withClearance(clearance, (tx) =>
    tx.discoveryDraftAttempt.findMany({
      where: {
        attempts: { gte: AUTO_DRAFT_MAX_ATTEMPTS },
        asset: {
          discoveries: { none: {} },
          entities: { some: { entity: { type: "tag", canonicalName: DISCOVERY_TAG_NAME } } },
        },
      },
      select: { assetId: true, attempts: true, lastError: true, asset: { select: { title: true, createdAt: true } } },
      orderBy: { lastTriedAt: "desc" },
      take: 50,
    }),
  );
  const from = Date.now() - AUTO_DRAFT_WINDOW_DAYS * 86_400_000;
  return rows.map((r) => ({ assetId: r.assetId, title: r.asset.title, attempts: r.attempts, lastError: r.lastError, inWindow: r.asset.createdAt.getTime() >= from }));
}

/** cron にもう一度試させる (試した記録を消す) */
export async function retryGivenUpBlog(clearance: string, assetId: string) {
  await withClearance(clearance, (tx) => tx.discoveryDraftAttempt.deleteMany({ where: { assetId } }));
}

/**
 * ブログの下書きを棄却する (bot の抜き出しミスなどで載せる発見が無いとき)。そのブログの行すべてに `rejectedAt` を立てる。
 * 行は消さないので `restoreRejectedBlog` で元に戻せる。行が残るので cron も下書きし直さない。棄却した行の数を返す
 */
export async function rejectBlog(clearance: string, assetId: string, now = new Date(), before?: BeforeWrite): Promise<number> {
  return withClearance(clearance, async (tx) => {
    await lockBlog(tx, assetId);
    await before?.(tx);
    const { count } = await tx.discovery.updateMany({ where: { assetId, rejectedAt: null }, data: { rejectedAt: now } });
    if (count === 0) throw new Error("棄却できる発見がありません");
    return count;
  });
}

/** 棄却を取り消す。行は棄却する前のまま (確かめる前の下書きなら確認待ちに戻る) */
export async function restoreRejectedBlog(clearance: string, assetId: string, before?: BeforeWrite): Promise<number> {
  return withClearance(clearance, async (tx) => {
    await lockBlog(tx, assetId);
    await before?.(tx);
    const { count } = await tx.discovery.updateMany({ where: { assetId, rejectedAt: { not: null } }, data: { rejectedAt: null } });
    if (count === 0) throw new Error("棄却した発見がありません");
    return count;
  });
}

export interface RejectedBlog {
  assetId: string;
  title: string;
  date: string;
  /** 棄却した日 (JST, YYYY-MM-DD) */
  rejectedAt: string;
  /** 棄却した下書きの見出し (ブログ内の順) */
  headings: string[];
}

/** 棄却したブログ (新しく棄却した順) */
export async function listRejectedBlogs(clearance: string): Promise<RejectedBlog[]> {
  const rows = await withClearance(clearance, (tx) =>
    tx.discovery.findMany({
      where: { rejectedAt: { not: null } },
      select: {
        assetId: true,
        heading: true,
        rejectedAt: true,
        asset: { select: { title: true, canonicalDate: true, createdAt: true } },
      },
      orderBy: [{ rejectedAt: "desc" }, { assetId: "asc" }, { position: "asc" }],
      // 行の上限 (ブログ 1 本に数行なので、新しく棄却したものから 50 本ほど)
      take: 200,
    }),
  );
  const blogs = new Map<string, RejectedBlog>();
  for (const r of rows) {
    let b = blogs.get(r.assetId);
    if (!b) {
      b = {
        assetId: r.assetId,
        title: r.asset.title,
        date: toJstDateOnly(r.asset.canonicalDate ?? r.asset.createdAt)!,
        rejectedAt: toJstDateOnly(r.rejectedAt!)!,
        headings: [],
      };
      blogs.set(r.assetId, b);
    }
    b.headings.push(r.heading);
  }
  return [...blogs.values()];
}

/** 「すべて」タブの並び (新しい順) */
export function newestFirst(all: DiscoveryView[]): DiscoveryView[] {
  return [...all].sort((a, b) => b.no - a.no);
}
