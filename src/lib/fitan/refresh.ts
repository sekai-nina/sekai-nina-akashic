import { revalidatePath } from "next/cache";
import { invalidateAssets, invalidateDossiers, invalidateEntities } from "@/lib/cache";

/** 変えたもののキャッシュを捨てる。ペーンからの変更 (頼み・元に戻す・確認カード) はすべてここを通す */
export function refreshAfter(ops: Iterable<string>): void {
  const kinds = new Set([...ops].map((o) => o.split(".")[0]));
  if (kinds.has("dossier") || kinds.has("clip")) invalidateDossiers();
  if (kinds.has("asset")) {
    invalidateAssets();
    invalidateEntities();
  }
  if (kinds.has("article")) {
    revalidatePath("/articles", "layout");
    revalidatePath("/studio", "layout");
  }
  if (kinds.has("dictionary")) revalidatePath("/dictionary", "layout");
}
