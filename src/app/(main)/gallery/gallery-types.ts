export interface GalleryItem {
  /** 一覧の中で一意な id。アセットはその id、切り抜きは `clip:<VideoSceneFile の id>` */
  id: string;
  /** 詳細・企画への追加に使うアセット。切り抜きなら元動画 */
  assetId: string;
  title: string;
  kind: string;
  thumbnailUrl: string | null;
  storageKey: string | null;
  storageProvider: string | null;
  /** 動画の再生用コピー (非公開 R2) の署名付き URL。無ければ Drive で再生する */
  playbackUrl: string | null;
  /** 長い動画の場面の切り抜きなら、元動画の中での位置 (秒) */
  clip: { startSec: number; endSec: number } | null;
  canonicalDate: string | null;
  createdAt: string;
}
