/**
 * ギャラリーの一覧・スライドショーの絞り込み (ページ・/api/gallery・/api/gallery/slideshow で同じもの)。
 * 条件の SQL は `readGalleryIds` (src/lib/gallery/items.ts)。
 *
 * faceEntityId を渡すと「顔認識でその人と判定した顔があるもの」だけに絞る。
 * 自動で付けた顔 (`auto`) と人が確定した顔 (`confirmed`) を数え、確認待ち (`pending`)・却下 (`rejected`) は数えない。
 * 人物タグは手入力・ブログの書き手 (`author`) でも付くので、タグだけだと写っていない動画も出る (docs/face-design.md)。
 */
export interface GalleryFilter {
  /** すべてを満たすエンティティ (坂井新奈・ブログ・トークなど) */
  entityIds: string[];
  kind?: "image" | "video" | null;
  faceEntityId?: string | null;
  /**
   * 顔認識の絞り込みで、FaceDetection が無くても通す動画 (場面の切り抜きを写したもの。`getSceneClipAssetIds`)。
   * 長い動画は顔認識ワーカーの対象外なので、これが無いと切り抜きがほぼ出ない。クエリ文字列には載らず、サーバーで足す
   */
  sceneClipAssetIds?: string[];
  /**
   * 音声も加える (スライドショーの「音声も流す」)。音声は顔もサムネイルも無いので、顔認識・種類の絞り込みは掛けず、
   * エンティティの条件だけで絞る。再生用コピー (非公開 R2) のあるものだけ (Drive の中継は Vercel の転送量になる)
   */
  includeAudio?: boolean;
  /** 動画の自動の切り抜きだけ (「切り抜きだけ」のチップ)。顔認識の絞り込みの代わりになる */
  clipsOnly?: boolean;
  /**
   * 顔認識の絞り込みを「顔が大きく写っているもの」に狭める (スライドショーの既定)。faceEntityId と一緒に使う。
   * 切り抜きには顔の枠が無いので、切り抜きはそのまま通る
   */
  largeFace?: boolean;
}

/** クエリ文字列を読む。知らない kind は無視する */
export function parseGalleryParams(params: URLSearchParams): GalleryFilter {
  const entityIdsParam = params.get("entityIds") ?? params.get("entityId");
  const kindParam = params.get("kind");
  return {
    entityIds: entityIdsParam ? entityIdsParam.split(",").filter(Boolean) : [],
    kind: kindParam === "image" || kindParam === "video" ? kindParam : null,
    faceEntityId: params.get("face") || null,
    includeAudio: params.get("audio") === "1",
    clipsOnly: params.get("clips") === "1",
    largeFace: params.get("large") === "1",
  };
}

/**
 * 絞り込みを決まった形の文字列にする (id の一覧のキャッシュのキー)。`parseGalleryParams` で読み戻せる。
 * 効かない組み合わせ (切り抜きだけのときの顔・大きさ、顔なしの大きさ) は落として、同じ結果のキーを揃える
 */
export function galleryFilterKey(filter: GalleryFilter): string {
  const key = new URLSearchParams();
  if (filter.entityIds.length > 0) key.set("entityIds", [...new Set(filter.entityIds)].sort().join(","));
  if (filter.kind) key.set("kind", filter.kind);
  if (filter.clipsOnly) {
    key.set("clips", "1");
  } else if (filter.faceEntityId) {
    key.set("face", filter.faceEntityId);
    if (filter.largeFace) key.set("large", "1");
  }
  if (filter.includeAudio) key.set("audio", "1");
  return key.toString();
}

/**
 * id の一覧から cursor の次の size 件を切り出す。純粋関数。
 * cursor が一覧に無い (キャッシュが作り直されてそのアセットが外れた) ときは続きを出さない (頭からの重複を避ける)
 */
export function galleryPageSlice(
  ids: string[],
  cursor: string | null,
  size: number
): { pageIds: string[]; nextCursor: string | null } {
  let start = 0;
  if (cursor) {
    const at = ids.indexOf(cursor);
    if (at < 0) return { pageIds: [], nextCursor: null };
    start = at + 1;
  }
  const pageIds = ids.slice(start, start + size);
  const nextCursor = start + size < ids.length && pageIds.length > 0 ? pageIds[pageIds.length - 1] : null;
  return { pageIds, nextCursor };
}
