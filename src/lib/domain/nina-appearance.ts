/**
 * アセットに坂井新奈が出ているか (#261) の付け外し。3 状態の定義は src/lib/nina.ts。
 *
 * 「出ていない」を AssetEntity に混ぜないのは、エンティティ検索・MCP の「坂井新奈」絞り込みが
 * 「紐づいている = 関係がある」前提だから。両立させないよう、出演の切り替えはここを通し、
 * 坂井新奈を紐づける他の経路 (updateAsset / addEntityToAsset) は clearNinaAbsentIfLinking を呼ぶ。
 */
import type { TransactionClient } from "@/lib/db";
import { withClearance } from "@/lib/db";
import { backupAssetToDrive } from "@/lib/drive";
import { NINA_ENTITY_ID, ninaAppearanceOf, type NinaAppearance } from "@/lib/nina";
import { logAudit } from "./audit";

/** 本人が著者のアセット (ブログ・本人の投稿) は「未確認」にできない (著者の紐づきは外さない) */
export class NinaAuthorConflictError extends Error {
  constructor() {
    super("坂井新奈が著者 (author) のアセットは「未確認」にできません。写っていなければ「出ていない」にしてください");
  }
}

/** 「出ている」にしたときの紐づきの役割 */
export const APPEARS_ROLE_LABEL = "出演";

/** 坂井新奈を紐づけるなら「出ていない」を外す。紐づけと同じトランザクションで呼ぶ */
export async function clearNinaAbsentIfLinking(tx: TransactionClient, assetId: string, entityIds: string[]) {
  if (!entityIds.includes(NINA_ENTITY_ID)) return;
  await tx.asset.updateMany({ where: { id: assetId, ninaAbsent: true }, data: { ninaAbsent: false } });
}

/**
 * 「出ていない」を取り消すときに、押す前の状態へ戻すための控え (ギャラリーの「写っていない」の取り消し)。
 * 外した坂井新奈の紐づきの roleLabel と、自動 (auto) から確認待ち (pending) に戻した顔の id
 */
export interface NinaAbsentUndo {
  before: NinaAppearance;
  removedRoleLabel: string | null;
  pendedFaceIds: string[];
}

/**
 * 3 状態のどれかに置く。アセットが見えない (無い・クリアランス外) なら null。
 * 既に「出ている」ものを appears にしても roleLabel は変えない (「author」を「出演」で潰さない)
 */
export async function setNinaAppearance(
  assetId: string,
  status: NinaAppearance,
  userId: string | null,
  clearance: string
): Promise<NinaAppearance | null> {
  const r = await applyNinaAppearance(assetId, status, userId, clearance);
  return r ? status : null;
}

/** 「出ていない」にして、取り消し用の控えを返す。見えないアセットなら null */
export async function markNinaAbsent(
  assetId: string,
  userId: string | null,
  clearance: string
): Promise<NinaAbsentUndo | null> {
  return applyNinaAppearance(assetId, "absent", userId, clearance);
}

async function applyNinaAppearance(
  assetId: string,
  status: NinaAppearance,
  userId: string | null,
  clearance: string
): Promise<NinaAbsentUndo | null> {
  const result = await withClearance(clearance, (tx) => applyNinaAppearanceIn(tx, assetId, status, userId));
  if (!result) return null;
  if (result.before !== status) await afterAppearanceChanged(assetId, userId, result.before, status);
  return result;
}

/** 戻すのに要るもの。`linked` は、この操作で坂井新奈を紐づけたか */
export interface NinaAppearanceChange extends NinaAbsentUndo {
  linked: boolean;
}

/** 出演の印を付けるところだけ。呼び出し側のトランザクションで動く (監査ログと Drive の控えは呼び出し側で) */
export async function applyNinaAppearanceIn(
  tx: TransactionClient,
  assetId: string,
  status: NinaAppearance,
  userId: string | null
): Promise<NinaAppearanceChange | null> {
  // bot の ✅ / ❌ と画面の操作が同時に来ても両方立たないよう、Asset の行をロックしてから読む。
  // RLS 下なので見えない行は 0 件になる
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Asset" WHERE id = ${assetId} FOR UPDATE`;
  if (locked.length === 0) return null;
  const asset = await tx.asset.findUniqueOrThrow({
    where: { id: assetId },
    select: { ninaAbsent: true, entities: { where: { entityId: NINA_ENTITY_ID }, select: { entityId: true, roleLabel: true } } },
  });
  const before = ninaAppearanceOf(asset);
  const link = asset.entities[0];
  let removedRoleLabel: string | null = null;
  let pendedFaceIds: string[] = [];
  let linked = false;

  if (status === "appears") {
    if (!link) {
      // 画面のエンティティ追加など、行ロックを取らない経路と重なっても一意制約で落とさない
      const created = await tx.assetEntity.createMany({
        data: [{ assetId, entityId: NINA_ENTITY_ID, roleLabel: APPEARS_ROLE_LABEL }],
        skipDuplicates: true,
      });
      linked = created.count > 0;
    }
  } else if (link) {
    // 本人の投稿は著者の紐づきを残したまま「出ていない」にする (写っていない写真もある)
    if (link.roleLabel === "author") {
      if (status === "unchecked") throw new NinaAuthorConflictError();
    } else {
      await tx.assetEntity.deleteMany({ where: { assetId, entityId: NINA_ENTITY_ID } });
      removedRoleLabel = link.roleLabel ?? "";
    }
  }
  if (status !== "appears") {
    // 顔認識 (#384) が坂井新奈として自動で付けた顔は、人が「出ていない」「未確認」にしたら確認待ちに戻す
    // (タグは上で外れているのに auto のまま残ると、「自動で付けた = タグがある」が崩れる)
    const auto = await tx.faceDetection.findMany({
      where: { assetId, predictedEntityId: NINA_ENTITY_ID, status: "auto" },
      select: { id: true },
    });
    pendedFaceIds = auto.map((f) => f.id);
    if (pendedFaceIds.length > 0) {
      await tx.faceDetection.updateMany({ where: { id: { in: pendedFaceIds } }, data: { status: "pending" } });
    }
  }
  const ninaAbsent = status === "absent";
  if (asset.ninaAbsent !== ninaAbsent) {
    await tx.asset.update({ where: { id: assetId }, data: { ninaAbsent, updatedById: userId } });
  }
  return { before, removedRoleLabel, pendedFaceIds, linked };
}

/**
 * `markNinaAbsent` を取り消す。押す前の状態 (紐づきの roleLabel・自動の顔) に戻す。
 * 控えはクライアントから戻ってくるので信用しない: 顔はこのアセットの、坂井新奈と推定して今も確認待ちのものだけを自動に戻す。
 * その間に人が「出ていない」以外へ変えていたら何もしない。見えないアセットなら null
 */
export async function undoNinaAbsent(
  assetId: string,
  undo: NinaAbsentUndo,
  userId: string | null,
  clearance: string
): Promise<NinaAppearance | null> {
  const result = await withClearance(clearance, async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Asset" WHERE id = ${assetId} FOR UPDATE`;
    if (locked.length === 0) return null;
    const asset = await tx.asset.findUniqueOrThrow({
      where: { id: assetId },
      select: { ninaAbsent: true, entities: { where: { entityId: NINA_ENTITY_ID }, select: { entityId: true } } },
    });
    const now = ninaAppearanceOf(asset);
    if (now !== "absent" || undo.before === "absent") return { from: now, to: now };

    if (undo.removedRoleLabel !== null && asset.entities.length === 0) {
      await tx.assetEntity.createMany({
        data: [{ assetId, entityId: NINA_ENTITY_ID, roleLabel: undo.removedRoleLabel || null }],
        skipDuplicates: true,
      });
    }
    if (undo.pendedFaceIds.length > 0) {
      await tx.faceDetection.updateMany({
        where: { id: { in: undo.pendedFaceIds.slice(0, 500) }, assetId, predictedEntityId: NINA_ENTITY_ID, status: "pending" },
        data: { status: "auto" },
      });
    }
    await tx.asset.update({ where: { id: assetId }, data: { ninaAbsent: false, updatedById: userId } });
    const after = await tx.asset.findUniqueOrThrow({
      where: { id: assetId },
      select: { ninaAbsent: true, entities: { where: { entityId: NINA_ENTITY_ID }, select: { entityId: true } } },
    });
    return { from: now, to: ninaAppearanceOf(after) };
  });
  if (!result) return null;
  if (result.from !== result.to) await afterAppearanceChanged(assetId, userId, result.from, result.to);
  return result.to;
}

async function afterAppearanceChanged(assetId: string, userId: string | null, from: NinaAppearance, to: NinaAppearance) {
  await logAudit({
    actorId: userId,
    action: "asset.nina_appearance",
    targetType: "Asset",
    targetId: assetId,
    metadata: { from, to },
  });
  // Drive のバックアップに出演の状態も載っているので更新する (updateAsset と同じく非同期)
  backupAssetToDrive(assetId).catch((err) => console.error("Asset backup to Drive failed:", err));
}

export interface ClipMedia {
  thumbnailUrl: string | null;
  appearance: NinaAppearance;
  /** 坂井新奈が著者 (本人のブログ・トーク)。「出ている」から変えられない */
  author: boolean;
}

/**
 * 企画のクリップ (画像・動画) の見た目と出演の状態。記事の関連メディアを
 * 「坂井新奈が出ているもの / そのほか」に分ける印を、記事にする画面から付けるのに使う
 */
export async function getClipMedia(clearance: string, assetIds: string[]): Promise<Map<string, ClipMedia>> {
  if (assetIds.length === 0) return new Map();
  return withClearance(clearance, (tx) => findClipMedia(tx, assetIds));
}

/** getClipMedia の中身。ほかの読み取りと同じトランザクションで引くとき用 (企画の詳細ページ) */
export async function findClipMedia(tx: TransactionClient, assetIds: string[]): Promise<Map<string, ClipMedia>> {
  if (assetIds.length === 0) return new Map();
  const rows = await tx.asset.findMany({
    where: { id: { in: assetIds }, kind: { in: ["image", "video"] } },
    select: {
      id: true,
      thumbnailUrl: true,
      ninaAbsent: true,
      entities: { where: { entityId: NINA_ENTITY_ID }, select: { entityId: true, roleLabel: true } },
    },
  });
  return new Map(
    rows.map((a) => [
      a.id,
      {
        thumbnailUrl: a.thumbnailUrl,
        appearance: ninaAppearanceOf(a),
        author: a.entities.some((e) => e.roleLabel === "author"),
      },
    ])
  );
}
