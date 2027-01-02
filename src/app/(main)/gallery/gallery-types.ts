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
  /**
   * スライドショーを PC で流すときの大きい画像 (長い辺 1920px、非公開 R2 の署名付き URL)。スライドショーの API だけが付ける。
   * まだ作っていない画像では 404 になるので、読めなければ thumbnailUrl に戻す
   */
  largeUrl?: string | null;
  /** 長い動画の場面の切り抜きなら、元動画の中での位置 (秒) */
  clip: { startSec: number; endSec: number } | null;
  /** 公式のブログで別の写真に差し替わった、前の写真 */
  replaced?: boolean;
  canonicalDate: string | null;
  createdAt: string;
}

/** 「坂井新奈は写っていない」の範囲。asset はアセット (動画なら元動画ごと)、clip は切り抜き 1 本だけ */
export type NotNinaScope = "asset" | "clip";
