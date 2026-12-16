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
}

export function galleryWhere({ entityIds, kind, faceEntityId }: GalleryFilter): Prisma.AssetWhereInput {
  const and: Prisma.AssetWhereInput[] = entityIds.map((id) => ({
    entities: { some: { entityId: id } },
  }));
  if (faceEntityId) {
    and.push({
      faceDetections: {
        some: {
          OR: [
            { status: "auto", predictedEntityId: faceEntityId },
            { status: "confirmed", confirmedEntityId: faceEntityId },
          ],
        },
      },
    });
  }
  return {
    kind: kind ? kind : { in: ["image", "video"] },
    thumbnailUrl: { not: null },
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

/** /api/gallery のクエリ文字列を読む。知らない kind は無視する */
export function parseGalleryParams(params: URLSearchParams): GalleryFilter {
  const entityIdsParam = params.get("entityIds") ?? params.get("entityId");
  const kindParam = params.get("kind");
  return {
    entityIds: entityIdsParam ? entityIdsParam.split(",").filter(Boolean) : [],
    kind: kindParam === "image" || kindParam === "video" ? kindParam : null,
    faceEntityId: params.get("face") || null,
  };
}
