import { signPlaybackUrl } from "@/lib/r2/videos";
import type { GalleryItem } from "@/app/(main)/gallery/gallery-types";

/** ギャラリーの一覧で読む列 (ページと /api/gallery で同じもの) */
export const GALLERY_SELECT = {
  id: true,
  title: true,
  kind: true,
  thumbnailUrl: true,
  storageKey: true,
  storageProvider: true,
  playbackKey: true,
  canonicalDate: true,
  createdAt: true,
} as const;

interface GalleryRow {
  id: string;
  title: string;
  kind: string;
  thumbnailUrl: string | null;
  storageKey: string | null;
  storageProvider: string | null;
  playbackKey: string | null;
  canonicalDate: Date | null;
  createdAt: Date;
}

/**
 * 画面に渡す形にする。動画の再生用コピーは署名付き URL にして渡し、key そのものは渡さない。
 * rows は閲覧者のクリアランス (`withClearance`) で読んだものだけを渡すこと
 */
export async function toGalleryItems(rows: GalleryRow[]): Promise<GalleryItem[]> {
  return Promise.all(
    rows.map(async ({ playbackKey, canonicalDate, createdAt, ...rest }) => ({
      ...rest,
      playbackUrl: rest.kind === "video" ? await signPlaybackUrl(playbackKey) : null,
      canonicalDate: canonicalDate?.toISOString() ?? null,
      createdAt: createdAt.toISOString(),
    }))
  );
}
