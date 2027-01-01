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
  // どれも企画・レポの収集・曲・記事に写る
  if (kinds.has("meetgreet") || kinds.has("live") || kinds.has("event") || kinds.has("progress")) {
    invalidateDossiers();
    for (const p of ["/meetgreets", "/lives", "/progress", "/look-back", "/songs", "/repo", "/studio", "/articles"]) revalidatePath(p, "layout");
  }
  // ライブを登録すると、イベントの項目もできる
  if (kinds.has("live")) invalidateEntities();
  if (kinds.has("repo")) for (const p of ["/repo", "/meetgreets", "/lives", "/studio"]) revalidatePath(p, "layout");
  if (kinds.has("song")) for (const p of ["/songs", "/lives"]) revalidatePath(p, "layout");
  if (kinds.has("mention")) revalidatePath("/mentions");
  if (kinds.has("testimonial")) revalidatePath("/testimonials");
  if (kinds.has("collected")) revalidatePath("/coverage");
  if (kinds.has("discovery")) revalidatePath("/discoveries");
  if (kinds.has("announcement")) revalidatePath("/announcements", "layout");
  if (kinds.has("anniversary")) revalidatePath("/anniversaries", "layout");
  if (kinds.has("dictionary")) revalidatePath("/dictionary", "layout");
}
