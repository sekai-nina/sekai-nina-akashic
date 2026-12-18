import type { Prisma } from "@prisma/client";

/**
 * ギャラリーの一覧の条件 (ページと /api/gallery で同じもの)。
 *
 * faceEntityId を渡すと「顔認識でその人と判定した顔があるもの」だけに絞る。
 * 自動で付けた顔 (`auto`) と人が確定した顔 (`confirmed`) を数え、確認待ち (`pending`)・却下 (`rejected`) は数えない。
 * 人物タグは手入力・ブログの書き手 (`author`) でも付くので、タグだけだと写っていない動画も出る (docs/face-design.md)。
 *
 * withClearance の中で使う (FaceDetection は親 Asset の classification で RLS が効く)。
 */
export interface GalleryFilter {
  /** すべてを満たすエンティティ (坂井新奈・ブログ・トークなど) */
  entityIds: string[];
  kind?: "image" | "video" | null;
  faceEntityId?: string | null;
  /**
   * 顔認識の絞り込みで、FaceDetection が無くても通す動画 (場面の切り抜きを写したもの。`getSceneClipAssetIds`)。
   * 長い動画は顔認識ワーカーの対象外なので、これが無いと切り抜きがほぼ出ない
   */
  sceneClipAssetIds?: string[];
  /**
   * 音声も加える (スライドショーの「音声も流す」)。音声は顔もサムネイルも無いので、顔認識・種類の絞り込みは掛けず、
   * エンティティの条件だけで絞る。再生用コピー (非公開 R2) のあるものだけ (Drive の中継は Vercel の転送量になる)
   */
  includeAudio?: boolean;
}

export function galleryWhere({
  entityIds,
  kind,
  faceEntityId,
  sceneClipAssetIds = [],
  includeAudio = false,
}: GalleryFilter): Prisma.AssetWhereInput {
  const byEntities: Prisma.AssetWhereInput[] = entityIds.map((id) => ({
    entities: { some: { entityId: id } },
  }));
  const and = [...byEntities];
  if (faceEntityId) {
    const byFace: Prisma.AssetWhereInput = {
      faceDetections: {
        some: {
          OR: [
            { status: "auto", predictedEntityId: faceEntityId },
            { status: "confirmed", confirmedEntityId: faceEntityId },
          ],
        },
      },
    };
    and.push(sceneClipAssetIds.length > 0 ? { OR: [byFace, { id: { in: sceneClipAssetIds } }] } : byFace);
  }
  const visual: Prisma.AssetWhereInput = {
    kind: kind ? kind : { in: ["image", "video"] },
    thumbnailUrl: { not: null },
    ...(and.length > 0 ? { AND: and } : {}),
  };
  if (!includeAudio) return visual;
  const audio: Prisma.AssetWhereInput = {
    kind: "audio",
    playbackKey: { not: null },
    ...(byEntities.length > 0 ? { AND: byEntities } : {}),
  };
  return { OR: [visual, audio] };
}

/** /api/gallery のクエリ文字列を読む。知らない kind は無視する */
export function parseGalleryParams(params: URLSearchParams): GalleryFilter {
  const entityIdsParam = params.get("entityIds") ?? params.get("entityId");
  const kindParam = params.get("kind");
  return {
    entityIds: entityIdsParam ? entityIdsParam.split(",").filter(Boolean) : [],
    kind: kindParam === "image" || kindParam === "video" ? kindParam : null,
    faceEntityId: params.get("face") || null,
    includeAudio: params.get("audio") === "1",
  };
}
