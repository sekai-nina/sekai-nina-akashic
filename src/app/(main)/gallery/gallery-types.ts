export interface GalleryItem {
  id: string;
  title: string;
  kind: string;
  thumbnailUrl: string | null;
  storageKey: string | null;
  storageProvider: string | null;
  canonicalDate: string | null;
  createdAt: string;
}
