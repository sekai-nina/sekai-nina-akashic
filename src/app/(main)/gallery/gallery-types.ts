export interface GalleryItem {
  id: string;
  title: string;
  kind: string;
  thumbnailUrl: string | null;
  storageKey: string | null;
  storageProvider: string | null;
  /** 動画の再生用コピー (非公開 R2) の署名付き URL。無ければ Drive で再生する */
  playbackUrl: string | null;
  canonicalDate: string | null;
  createdAt: string;
}
