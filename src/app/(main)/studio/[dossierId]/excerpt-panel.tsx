import type { ClearanceLevel } from "@prisma/client";
import { withClearance } from "@/lib/db";
import type { StudioMaterial } from "./materials-pane";
import { ExcerptTab, type ExcerptSource } from "./excerpt-tab";

/** 抜粋の元にする本文の種類 (題・メモ・注釈は引用にしない) */
const QUOTABLE_TYPES = ["body", "message_body", "description", "ocr", "transcript", "extracted"] as const;
/** 本文を読むアセットの上限 (言葉記事の企画はふつうブログ 1 本) */
const MAX_ASSETS = 10;

/**
 * 言葉記事の作業台の「抜粋」タブ (サーバー側)。企画に入っているアセットの本文を読み、範囲を選んで
 * 抜粋 (= 記事の引用) にするクライアント部品に渡す。`<Suspense>` の中で読む (作業台の最初の描画を待たせない)
 */
export async function StudioExcerptPanel({
  clearance,
  dossierId,
  items,
  article,
  editable,
}: {
  clearance: ClearanceLevel;
  dossierId: string;
  items: StudioMaterial[];
  article: { id: string; shortId: string } | null;
  editable: boolean;
}) {
  const assets = new Map<string, string>();
  for (const i of items) {
    if (i.kind === "asset_ref" && i.asset && !assets.has(i.asset.id)) assets.set(i.asset.id, i.asset.title || "(無題)");
  }
  const ids = [...assets.keys()].slice(0, MAX_ASSETS);
  const texts = ids.length
    ? await withClearance(clearance, (tx) =>
        tx.assetText.findMany({
          where: { assetId: { in: ids }, textType: { in: [...QUOTABLE_TYPES] }, content: { not: "" } },
          select: { id: true, assetId: true, textType: true, content: true },
          orderBy: { createdAt: "asc" },
        })
      )
    : [];
  const sources: ExcerptSource[] = ids.flatMap((id) => {
    const own = texts.filter((t) => t.assetId === id);
    return own.length ? [{ assetId: id, title: assets.get(id) ?? "", texts: own }] : [];
  });
  const excerpts = items
    .filter((i) => i.kind === "asset_ref" && i.asset && i.excerpt)
    .map((i) => ({
      itemId: i.id,
      assetId: i.asset!.id,
      excerpt: i.excerpt,
      textType: i.excerptType,
      start: i.excerptStart,
      end: i.excerptEnd,
    }));
  return (
    <ExcerptTab
      dossierId={dossierId}
      sources={sources}
      excerpts={excerpts}
      article={article}
      editable={editable}
    />
  );
}
