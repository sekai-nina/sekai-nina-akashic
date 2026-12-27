import { revalidatePath } from "next/cache";
import { invalidateAssets, invalidateDossiers, invalidateEntities, invalidatePlaces } from "@/lib/cache";

/** 変えたもののキャッシュを捨てる。ペーンからの変更 (頼み・元に戻す・確認カード) はすべてここを通す */
export function refreshAfter(ops: Iterable<string>): void {
  const kinds = new Set([...ops].map((o) => o.split(".")[0]));
  if (kinds.has("dossier") || kinds.has("clip")) invalidateDossiers();
  if (kinds.has("place")) {
    // 素材・企画・記事につないだ分も変わる
    invalidatePlaces();
    invalidateDossiers();
    revalidatePath("/places", "layout");
  }
  if (kinds.has("asset") || kinds.has("place")) {
    invalidateAssets();
    invalidateEntities();
  }
  // 出典の足し引きは企画にも写る
  if (kinds.has("article")) invalidateDossiers();
  if (kinds.has("article") || kinds.has("place") || kinds.has("tweet")) {
    revalidatePath("/articles", "layout");
    revalidatePath("/studio", "layout");
  }
  if (kinds.has("scene")) revalidatePath("/video-scenes", "layout");
  if (kinds.has("discovery")) revalidatePath("/discoveries");
  if (kinds.has("announcement")) revalidatePath("/announcements", "layout");
  if (kinds.has("anniversary")) revalidatePath("/anniversaries", "layout");
  if (kinds.has("dictionary")) revalidatePath("/dictionary", "layout");
}
