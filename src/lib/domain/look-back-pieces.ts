/** 読む画面の 1 つ (トークの 1 件・誌面の 1 ページ・放送の声) の、再生の元と付いているクリップ (docs/look-back-design.md) */
import type { Asset, AssetText, DossierItem, Prisma } from "@prisma/client";
import { groupClipRows } from "@/lib/clips/group";
import type { TransactionClient } from "@/lib/db";
import type { Piece, TalkClipView } from "@/lib/look-back/talks";
import { signPlaybackUrl } from "@/lib/r2/videos";
import type { TextRange } from "@/lib/text-ranges";
import { drivePreviewHref } from "@/lib/watch/video";
import { excerptOf } from "./clips";

export const PIECE_MEDIA_SELECT = { kind: true, thumbnailUrl: true, playbackKey: true, durationSec: true, storageProvider: true, storageKey: true } satisfies Prisma.AssetSelect;

/** 動画と声は R2 の期限つき URL か Drive の再生画面を渡すだけで、Vercel では中継しない */
export async function pieceMedia(a: Pick<Asset, keyof typeof PIECE_MEDIA_SELECT>): Promise<Pick<Piece, "thumb" | "src" | "drive" | "sec">> {
  const media = a.kind === "video" || a.kind === "audio";
  const src = media ? await signPlaybackUrl(a.playbackKey) : null;
  return {
    thumb: a.kind === "image" || a.kind === "video" ? a.thumbnailUrl : null,
    src,
    drive: media && !src && a.storageProvider === "gdrive" && a.storageKey ? drivePreviewHref(a.storageKey) : null,
    sec: a.durationSec,
  };
}

/** 素材 → 付いているクリップ。`ids` は、見えることを確かめたもの (DossierItem の RLS は素材を見ない) */
export async function readPieceClips(tx: TransactionClient, ids: string[]): Promise<Map<string, TalkClipView[]>> {
  const select = { id: true, assetId: true, note: true, clipGroupId: true, sortOrder: true, mediaStartSec: true, mediaEndSec: true } as const;
  const items = await tx.dossierItem.findMany({ where: { assetId: { in: ids }, kind: "asset_ref" }, orderBy: { createdAt: "asc" }, select });
  const groups = [...new Set(items.flatMap((i) => (i.clipGroupId ? [i.clipGroupId] : [])))];
  // まとめたクリップの残りが別の月・別の人のトークにあっても、メモと件数は全部の行で決める
  const siblings = groups.length ? await tx.dossierItem.findMany({ where: { clipGroupId: { in: groups } }, select }) : [];
  const groupOf = new Map(groupClipRows([...siblings, ...items.filter((i) => !i.clipGroupId)]).flatMap((g) => g.members.map((x) => [x.id, g] as const)));
  return new Map(
    [...Map.groupBy(items, (i) => i.assetId!)].map(([assetId, own]) => {
      const views = own.map((i): TalkClipView => {
        const g = groupOf.get(i.id);
        return { id: i.clipGroupId ?? i.id, size: g?.members.length ?? 1, note: (g?.head.note ?? i.note).trim(), start: i.mediaStartSec, end: i.mediaEndSec };
      });
      return [assetId, [...new Map(views.map((v) => [v.id, v])).values()]];
    })
  );
}

export const TEXT_CLIP_SELECT = { id: true, note: true, excerpt: true, excerptType: true, excerptStart: true, excerptEnd: true } satisfies Prisma.DossierItemSelect;

/** 本文の中のクリップの場所。本文が直されて言葉が合わなくなったものは、色を付けずに言葉とメモだけ出す (start = -1) */
export function textClip(c: Pick<DossierItem, keyof typeof TEXT_CLIP_SELECT>, text: Pick<AssetText, "textType" | "content">): TextRange & { text: string } {
  const { excerptStart: start, excerptEnd: end } = c;
  const here = start != null && end != null && c.excerptType === text.textType && excerptOf(text.content, start, end) === c.excerpt;
  return { id: c.id, start: here ? start : -1, end: here ? end : -1, note: c.note.trim(), text: c.excerpt };
}
