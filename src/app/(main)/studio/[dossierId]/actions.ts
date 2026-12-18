"use server";

import { requireRole } from "@/lib/auth/require-role";
import { search } from "@/lib/search";
import { listClips } from "@/lib/domain/clips";
import { groupClipRows } from "@/lib/clips/group";
import { getDossierArticleWorkflow } from "@/lib/domain/dossier-article-workflow";
import { getMeetGreet, listMaterialCandidates as listMeetGreetCandidates } from "@/lib/domain/meetgreets";
import { getLive, listMaterialCandidates as listLiveCandidates } from "@/lib/domain/lives";
import type { CandidateGroup } from "@/lib/meetgreet/candidates";

/**
 * 作業台の左の欄 (検索・クリップ・素材候補) が読むだけの Server Action。
 * タブを開いたときに引く (作業台の最初の描画を重くしない)。書き込みは既存の Action を使う
 * (企画に入れる `addAssetToDossierAction`・出典にする `addAssetToArticleAction`・クリップを移す `moveClipsAction`・
 * 候補を反映する ミーグリ / ライブの `applyMaterialsAction`)
 */

export interface StudioSearchItem {
  assetId: string;
  title: string;
  kind: string;
  date: string | null;
  thumbnailUrl: string | null;
  snippet: string | null;
}

const SEARCH_PER_PAGE = 20;
const IMG_TOKEN = /\{\{IMG:[a-zA-Z0-9_-]+\}\}/g;

/** 検索ページと同じ検索 (クリアランスで絞る)。空の問い合わせは引かない */
export async function studioSearchAction(
  q: string,
  page = 1
): Promise<{ items: StudioSearchItem[]; total: number; hasMore: boolean }> {
  const user = await requireRole(["admin", "member"]);
  const query = typeof q === "string" ? q.trim().slice(0, 200) : "";
  if (!query) return { items: [], total: 0, hasMore: false };
  const p = Number.isInteger(page) && page > 0 && page <= 50 ? page : 1;
  const result = await search({ q: query, page: p, perPage: SEARCH_PER_PAGE }, user.clearance);
  // 同じアセットが本文・題で別々に当たることがあるので 1 つにまとめる
  const seen = new Set<string>();
  const items: StudioSearchItem[] = [];
  for (const r of result.items) {
    if (seen.has(r.assetId)) continue;
    seen.add(r.assetId);
    const snippet = (r.snippets[0] ?? r.bodyPreview ?? "").replace(IMG_TOKEN, "").replace(/[ \t]{2,}/g, " ").trim();
    items.push({
      assetId: r.assetId,
      title: r.assetTitle,
      kind: r.assetKind,
      date: (r.canonicalDate ?? r.createdAt)?.toISOString() ?? null,
      thumbnailUrl: r.thumbnailUrl,
      snippet: snippet || null,
    });
  }
  return { items, total: result.total, hasMore: p * SEARCH_PER_PAGE < result.total };
}

export interface StudioClipCard {
  id: string;
  memberIds: string[];
  excerpt: string;
  note: string;
  mine: boolean;
  createdBy: string | null;
  asset: { id: string; title: string; kind: string; date: string | null; thumbnailUrl: string | null } | null;
}

/** クリップのプール (記事未定の抜粋)。`/clips` と同じ並び (新しい順) */
export async function studioClipsAction(): Promise<{ clips: StudioClipCard[]; hasMore: boolean }> {
  const user = await requireRole(["admin", "member"]);
  const { clips, hasMore } = await listClips(user);
  return {
    hasMore,
    clips: groupClipRows(clips).map(({ head: c, members }) => ({
      id: c.id,
      memberIds: members.map((m) => m.id),
      excerpt: members.map((m) => m.excerpt).filter(Boolean).join("\n\n"),
      note: c.note,
      mine: c.createdById === user.id,
      createdBy: c.createdBy?.name ?? null,
      asset: c.asset
        ? {
            id: c.asset.id,
            title: c.asset.title || c.caption || "(無題)",
            kind: c.asset.kind,
            date: c.asset.canonicalDate?.toISOString() ?? null,
            thumbnailUrl: c.asset.thumbnailUrl,
          }
        : null,
    })),
  };
}

export type StudioCandidates =
  | { kind: "meetgreet" | "live"; containerId: string; groups: CandidateGroup[] }
  | { kind: null };

/** ミーグリ・ライブの素材候補 (準備画面の「素材」と同じ)。器の無い企画は `kind: null` */
export async function studioCandidatesAction(dossierId: string): Promise<StudioCandidates> {
  const user = await requireRole(["admin", "member"]);
  const workflow = await getDossierArticleWorkflow(user, dossierId);
  const container = workflow?.dossier.container;
  if (!workflow || !container) return { kind: null };
  if (container.kind === "meetgreet") {
    const mg = await getMeetGreet(user, container.id);
    if (!mg) return { kind: null };
    return { kind: "meetgreet", containerId: mg.id, groups: await listMeetGreetCandidates(user, mg) };
  }
  const live = await getLive(user, container.id);
  if (!live) return { kind: null };
  return { kind: "live", containerId: live.id, groups: await listLiveCandidates(user, live) };
}
