import {
  DossierKind,
  type ClearanceLevel,
  type DossierAccessMode,
  type DossierItemKind,
  type PlaceCertainty,
  type Prisma,
  type TextType,
} from "@prisma/client";
import { prisma, withSession, type TransactionClient } from "@/lib/db";
import { canEditDossier, canManageDossier } from "@/lib/auth/dossier-permissions";
import { assertClearance } from "@/lib/classification";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { logAudit } from "./audit";
import { entityClearanceWhere } from "./entities";
import { markArticlesForPlace } from "./places";
import { takeDownIfHidden } from "./place-takedown";
import { linkPlaceToDossierArticles } from "./article-places";
import { DOSSIER_BODY_TEXT_TYPES } from "./dossier-view";
import { findClipMedia, type ClipMedia } from "./nina-appearance";
import { replacedPhotos } from "./blog-versions";
import { loadPreviewTexts, loadTweetPreviews } from "./material-preview";
import { linkUrls, type PreviewText, type TweetPreview } from "@/lib/material/preview";

interface ActingUser {
  id: string;
  role: string;
  clearance: string;
}

/**
 * クリップのプール (`kind = clips`) は一覧・ピッカーに出さない。
 * プールは `/clips` が専用の画面で、通常のドシエとして触らせると
 * 「ドシエに追加」でプールに入れたり、プールを削除したりできてしまう (#41)。
 */
export const NOT_CLIP_POOL = { kind: { not: DossierKind.clips } } as const;

export interface CreateDossierInput {
  /** 決めた ID で作る (白紙から書く記事。同じ書きかけを 2 回保存しても、企画が 2 つできない) */
  id?: string;
  title: string;
  summary?: string;
  classification?: ClearanceLevel;
  viewMode?: DossierAccessMode;
  editMode?: DossierAccessMode;
}

export interface UpdateDossierInput {
  title?: string;
  summary?: string;
  classification?: ClearanceLevel;
  viewMode?: DossierAccessMode;
  editMode?: DossierAccessMode;
}

export async function listDossiers(user: ActingUser) {
  return withSession(user, (tx) =>
    tx.dossier.findMany({
      where: NOT_CLIP_POOL,
      // 作った新しい順。更新順はクリップの追加・記事の同期で動き、並びの理由が見えなかった
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        owner: { select: { id: true, name: true, avatarUrl: true } },
        _count: { select: { items: true, placeCandidates: true, articles: true } },
        // 記事の素材ドシエか (一覧で「記事」バッジと記事名検索に使う)。#41 のバックフィルで
        // 記事 1 本につき 1 ドシエ作るので、通常のドシエと見分けられるようにする。
        // 件数は _count で数える (take で切ると 4 本以上のとき数が合わない)
        articles: { select: { shortId: true, title: true }, take: 3 },
      },
    })
  );
}

/**
 * サイトに出ている記事 (公開リポジトリに載っていて下書きでない) を持つ企画の ID。
 * `githubSha` は取り込み・push が埋めるので、非 null ⇔ GitHub にファイルがある。
 * `Article` は保護テーブルではないので素の prisma で引く (企画の可視性は呼び出し側の一覧で絞られる)
 */
export async function listPublishedDossierIds(): Promise<Set<string>> {
  const rows = await prisma.article.findMany({
    where: { dossierId: { not: null }, githubSha: { not: null }, draft: false },
    select: { dossierId: true },
    distinct: ["dossierId"],
  });
  return new Set(rows.flatMap((r) => (r.dossierId ? [r.dossierId] : [])));
}

/**
 * List dossiers the user can EDIT (owner OR editMode='clearance' & clearance meets classification).
 * Used to populate the AddToDossier picker.
 *
 * `withArticles` を付けると素材ドシエの記事タイトルも返す (`/clips` の移動先ピッカーが
 * 記事名で探せるように)。/search 等の汎用ピッカーは使わないので既定では引かない。
 */
export async function listEditableDossiers(user: ActingUser, opts?: { withArticles?: boolean }) {
  const all = await withSession(user, (tx) =>
    tx.dossier.findMany({
      where: NOT_CLIP_POOL,
      // ピッカーで新しく作った企画ほど上に出す (更新順だと、触った古い企画が上がってきて探しにくい)
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        ownerId: true,
        classification: true,
        viewMode: true,
        editMode: true,
        ...(opts?.withArticles ? { articles: { select: { shortId: true, title: true }, take: 3 } } : {}),
      },
    })
  );
  return all.filter((d) => canEditDossier(user, d));
}

/**
 * このアセットを含むドシエ (アセット詳細の「含まれているドシエ」用)。
 * 見えるかどうかは Dossier / DossierItem の RLS に任せる。クリップのプールは /clips が
 * 別に出すので除く。同じアセットを抜粋ごとに複数回入れられるので、件数も返す
 */
export async function listDossiersContainingAsset(user: ActingUser, assetId: string) {
  const items = await withSession(user, (tx) =>
    tx.dossierItem.findMany({
      where: { assetId, dossier: NOT_CLIP_POOL },
      select: { dossier: { select: { id: true, title: true, updatedAt: true } } },
    })
  );
  const byId = new Map<string, { id: string; title: string; updatedAt: Date; itemCount: number }>();
  for (const { dossier } of items) {
    const row = byId.get(dossier.id);
    if (row) row.itemCount++;
    else byId.set(dossier.id, { ...dossier, itemCount: 1 });
  }
  return [...byId.values()].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

export interface AssetDossierMembership {
  /** 入っている企画 (クリップのプールは除く。同じ企画に抜粋ごとに複数回入っていても 1 つ) */
  dossiers: { id: string; title: string }[];
  /** クリップのプールに入っている件数 (抜粋ごとに 1 件) */
  clipCount: number;
}

/**
 * 検索結果の各アセットが企画・クリップにどれだけ入っているか (一覧のバッジ用)。
 * 見えるかどうかは Dossier / DossierItem の RLS に任せる。どこにも入っていないアセットはキーが無い
 */
export async function listDossierMembershipForAssets(
  user: ActingUser,
  assetIds: string[]
): Promise<Map<string, AssetDossierMembership>> {
  const result = new Map<string, AssetDossierMembership>();
  if (assetIds.length === 0) return result;
  const items = await withSession(user, (tx) =>
    tx.dossierItem.findMany({
      where: { assetId: { in: assetIds } },
      select: { assetId: true, dossier: { select: { id: true, title: true, kind: true } } },
    })
  );
  for (const { assetId, dossier } of items) {
    if (!assetId) continue;
    let row = result.get(assetId);
    if (!row) result.set(assetId, (row = { dossiers: [], clipCount: 0 }));
    if (dossier.kind === DossierKind.clips) row.clipCount++;
    else if (!row.dossiers.some((d) => d.id === dossier.id)) row.dossiers.push({ id: dossier.id, title: dossier.title });
  }
  return result;
}

/**
 * この聖地を場所候補に持つドシエ (聖地詳細の「紐付き企画」用)。
 * 見えるかどうかは Dossier / DossierPlaceCandidate の RLS に任せる
 */
export async function listDossiersForPlace(user: ActingUser, placeId: string) {
  const rows = await withSession(user, (tx) =>
    tx.dossierPlaceCandidate.findMany({
      where: { placeId, dossier: NOT_CLIP_POOL },
      select: { dossier: { select: { id: true, title: true, updatedAt: true } } },
    })
  );
  const byId = new Map(rows.map(({ dossier }) => [dossier.id, dossier]));
  return [...byId.values()].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

/** ドシエの種別だけ引く (詳細ページがプールを /clips へ逃がすとき、アイテム全件を読む前に見る) */
export async function getDossierKind(user: ActingUser, id: string): Promise<DossierKind | null> {
  const row = await withSession(user, (tx) => tx.dossier.findUnique({ where: { id }, select: { kind: true } }));
  return row?.kind ?? null;
}

/** 記事詳細の「素材ドシエ」表示用。private なドシエは所有者にしか見えない (= null) */
export async function getDossierSummary(user: ActingUser, id: string) {
  return withSession(user, (tx) =>
    tx.dossier.findUnique({
      where: { id },
      select: { id: true, title: true, _count: { select: { items: true } } },
    })
  );
}

/**
 * この企画を作業台で編集できるか (記事の編集画面を作業台へ転送してよいか)。見えない・クリップのプールなら false
 */
export async function canEditDossierInStudio(user: ActingUser, id: string): Promise<boolean> {
  const d = await withSession(user, (tx) =>
    tx.dossier.findUnique({
      where: { id },
      select: { kind: true, ownerId: true, classification: true, viewMode: true, editMode: true },
    })
  );
  return !!d && d.kind !== "clips" && canEditDossier(user, d);
}

/**
 * 企画の詳細ページの読み取りを 1 本のトランザクションにまとめる。
 * 種類の確認・本体・坂井新奈の出演の 3 本を順に張っていた頃は、DB が混んでいると
 * トランザクションごとに接続待ちが重なり、5 アイテムの企画で 30 秒かかった (本番の [slow-tx] 16.7 秒 + 13.1 秒)。
 * クリップのプール (`kind = clips`) は専用画面で扱うので、アイテムを読む前に種類だけ見て返す (#41)
 */
export async function getDossierPage(
  user: ActingUser,
  id: string,
  opts: {
    withNinaMedia: boolean;
    /** 作業台の素材の一覧。本文は全文でなく、カードに出す長さだけを引く (`previews` / `tweets`) */
    previews?: boolean;
  }
) {
  return withSession(
    user,
    async (tx) => {
      const head = await tx.dossier.findUnique({ where: { id }, select: { kind: true } });
      if (!head) return null;
      if (head.kind === "clips") return { kind: "clips" as const };
      const dossier = await findDossierDetail(tx, user, id, { withBodies: !opts.previews });
      if (!dossier) return null;
      const assetIds = [...new Set(dossier.items.flatMap((i) => (i.asset ? [i.asset.id] : [])))];
      const ninaMedia = opts.withNinaMedia ? await findClipMedia(tx, assetIds) : new Map<string, ClipMedia>();
      const previews = opts.previews ? await loadPreviewTexts(tx, assetIds) : new Map<string, PreviewText[]>();
      const tweets = opts.previews
        ? await loadTweetPreviews(tx, dossier.items.flatMap((i) => linkUrls(i.externalUrl)))
        : new Map<string, TweetPreview>();
      const replaced = await replacedPhotos(tx, dossier.items.flatMap((i) => (i.asset?.kind === "image" ? [i.asset.id] : [])));
      return { kind: "detail" as const, dossier, ninaMedia, previews, tweets, replaced };
    },
    // 3 本を 1 本にまとめたので、別々だった頃の上限 (15 秒ずつ) の合計に近い余裕を持たせる。
    // 混んでいるときに遅いだけで済んでいたページが P2028 で落ちないように
    { timeout: 30_000 }
  );
}

function findDossierDetail(tx: TransactionClient, user: ActingUser, id: string, opts: { withBodies: boolean }) {
  return tx.dossier.findUnique({
    where: { id },
    include: {
      owner: { select: { id: true, name: true, avatarUrl: true } },
      // このドシエを素材にした記事 (#41)。Article は非保護なので RLS で落ちない
      articles: { select: { shortId: true, title: true, path: true }, orderBy: { title: "asc" } },
      items: {
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        include: {
          asset: {
            select: {
              id: true,
              kind: true,
              title: true,
              canonicalDate: true,
              thumbnailUrl: true,
              storageProvider: true,
              storageUrl: true,
              storageKey: true,
              classification: true,
              // 本文 (トークは全文、ブログは窓の中で読む)。トークかどうかは先頭の出典で見る
              texts: {
                where: { textType: { in: [...DOSSIER_BODY_TEXT_TYPES] } },
                orderBy: { createdAt: "asc" },
                select: { textType: true, content: true },
                // 0 件なら Prisma は問い合わせを出さない
                ...(opts.withBodies ? {} : { take: 0 }),
              },
              sourceRecords: {
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                take: 1,
                select: { sourceKind: true, title: true, url: true },
              },
              // アセットに結びついた聖地 (場所候補に自動で出す)。上位機密の聖地は名前も出さない
              entities: {
                where: { entity: { AND: [{ type: "place" }, entityClearanceWhere(user.clearance)] } },
                orderBy: { createdAt: "asc" },
                select: {
                  entity: {
                    select: {
                      canonicalName: true,
                      place: {
                        select: { id: true, latitude: true, longitude: true, address: true, googleMapsUrl: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      placeCandidates: {
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        include: {
          place: { include: { entity: true } },
        },
      },
    },
  });
}

/**
 * Fetch a dossier with full content for API/AI consumption.
 * Includes asset texts and source records so the consumer can synthesize prose
 * without follow-up queries.
 */
export async function getDossierForApi(user: ActingUser, id: string) {
  return withSession(user, (tx) =>
    tx.dossier.findUnique({
      where: { id },
      include: {
        owner: { select: { id: true, name: true } },
        items: {
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          include: {
            asset: {
              select: {
                id: true,
                kind: true,
                title: true,
                description: true,
                canonicalDate: true,
                thumbnailUrl: true,
                storageProvider: true,
                storageUrl: true,
                storageKey: true,
                classification: true,
                texts: {
                  orderBy: { createdAt: "asc" },
                  select: { textType: true, content: true },
                },
                sourceRecords: {
                  orderBy: { createdAt: "asc" },
                  select: {
                    sourceKind: true,
                    title: true,
                    url: true,
                    publisher: true,
                    publishedAt: true,
                  },
                },
                entities: {
                  where: { entity: entityClearanceWhere(user.clearance) },
                  select: {
                    roleLabel: true,
                    entity: { select: { type: true, canonicalName: true } },
                  },
                },
              },
            },
          },
        },
        placeCandidates: {
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          include: {
            place: {
              include: { entity: { select: { canonicalName: true } } },
            },
          },
        },
      },
    })
  );
}

export async function createDossier(user: ActingUser, input: CreateDossierInput) {
  const dossier = await withSession(user, (tx) =>
    tx.dossier.create({
      data: {
        ...(input.id ? { id: input.id } : {}),
        ownerId: user.id,
        title: input.title,
        summary: input.summary ?? "",
        classification: input.classification ?? "internal",
        viewMode: input.viewMode ?? "private",
        editMode: input.editMode ?? "private",
      },
    })
  );
  await logAudit({
    actorId: user.id,
    action: "dossier.create",
    targetType: "Dossier",
    targetId: dossier.id,
    metadata: { title: dossier.title },
  });
  return dossier;
}

async function loadAccessFields(user: ActingUser, id: string) {
  return withSession(user, (tx) =>
    tx.dossier.findUnique({
      where: { id },
      select: { ownerId: true, classification: true, viewMode: true, editMode: true, kind: true },
    })
  );
}

/**
 * クリップのプールは書き換え・削除させない。
 * 共有設定を private にすると他の人のクリップが見えなくなり、削除すると
 * 全員のクリップが消える。所有者 (= 最初にクリップした人) にも許さない
 */
function assertNotClipPool(access: { kind: DossierKind }) {
  if (access.kind === DossierKind.clips) {
    throw new Error("クリップのプールは変更・削除できません");
  }
}

export async function updateDossier(user: ActingUser, id: string, input: UpdateDossierInput) {
  const access = await loadAccessFields(user, id);
  if (!access) throw new Error("Dossier not found");
  assertNotClipPool(access);
  const isOwner = canManageDossier(user, access);
  const aclChanging =
    input.classification !== undefined ||
    input.viewMode !== undefined ||
    input.editMode !== undefined;
  if (aclChanging && !isOwner) {
    throw new Error("Only the owner can change sharing settings");
  }
  if (!canEditDossier(user, access)) {
    throw new Error("Insufficient permission to edit this dossier");
  }

  const dossier = await withSession(user, (tx) =>
    tx.dossier.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.classification !== undefined ? { classification: input.classification } : {}),
        ...(input.viewMode !== undefined ? { viewMode: input.viewMode } : {}),
        ...(input.editMode !== undefined ? { editMode: input.editMode } : {}),
      },
    })
  );

  await logAudit({
    actorId: user.id,
    action: "dossier.update",
    targetType: "Dossier",
    targetId: id,
    metadata: input as unknown as Record<string, unknown>,
  });

  return dossier;
}

export async function deleteDossier(user: ActingUser, id: string) {
  const access = await loadAccessFields(user, id);
  if (!access) throw new Error("Dossier not found");
  assertNotClipPool(access);
  if (!canManageDossier(user, access)) {
    throw new Error("Only the owner can delete a dossier");
  }
  // **ミーグリ / ライブの素材置き場は先に器のほうを消してもらう (#112 / #149)。** 器はスケッチ・
  // 切り抜き枠・記事の紐づけ・除外リスト (ライブは公演・曲も) を持っていて、ここで巻き添えに
  // すると戻せない (DB 側も Restrict で止まるが、生の外部キー違反を画面に出さない)
  await withSession(user, async (tx) => {
    const [meetGreet, live] = await Promise.all([
      tx.meetGreet.findUnique({ where: { dossierId: id }, select: { date: true } }),
      tx.live.findUnique({ where: { dossierId: id }, select: { name: true } }),
    ]);
    if (meetGreet) {
      throw new Error(
        `${meetGreet.date} のミーグリで使われている企画です。先にミーグリのほうを削除してください`
      );
    }
    if (live) {
      throw new Error(`ライブ「${live.name}」で使われている企画です。先にライブのほうを削除してください`);
    }
    await tx.dossier.delete({ where: { id } });
  });
  await logAudit({
    actorId: user.id,
    action: "dossier.delete",
    targetType: "Dossier",
    targetId: id,
  });
}

// ============================================================
// Items
// ============================================================

/**
 * 編集権限の確認。
 *
 * **クリップのプールは既定で拒否する。** UI のピッカーはプールを隠しているが、Server Action の
 * `dossierId` はクライアント入力なので、ここで止めないと「ドシエに追加」でプールに任意の
 * アセットを入れられる (= `createClip` の classification 検査を素通りする)。プール内の
 * アイテム操作 (メモ編集・削除) だけ `allowClipPool` で通す
 */
export async function requireEditAccess(
  user: ActingUser,
  dossierId: string,
  opts?: { allowClipPool?: boolean }
) {
  const access = await loadAccessFields(user, dossierId);
  if (!access) throw new Error("Dossier not found");
  if (!opts?.allowClipPool && access.kind === DossierKind.clips) {
    throw new Error("クリップのプールには直接追加できません (アセット詳細の「クリップ」から)");
  }
  if (!canEditDossier(user, access)) {
    throw new Error("Insufficient permission to edit this dossier");
  }
  return access;
}

export async function nextSortOrder(
  tx: Prisma.TransactionClient,
  dossierId: string
): Promise<number> {
  const last = await tx.dossierItem.findFirst({
    where: { dossierId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? -1) + 1;
}

export interface AddAssetItemInput {
  assetId: string;
  caption?: string;
  note?: string;
  excerpt?: string;
  excerptType?: TextType;
  excerptStart?: number;
  excerptEnd?: number;
}

export async function addAssetItem(user: ActingUser, dossierId: string, input: AddAssetItemInput) {
  await requireEditAccess(user, dossierId);

  // An excerpt (range selection) always creates a NEW item so a single asset
  // can contribute multiple quotes to the same dossier. A plain asset reference
  // (no excerpt) stays idempotent: reuse the existing excerpt-less reference for
  // this asset if one is already present.
  const hasExcerpt = !!input.excerpt && input.excerpt.trim() !== "";

  const item = await withSession(user, async (tx) => {
    if (!hasExcerpt) {
      const existing = await tx.dossierItem.findFirst({
        where: { dossierId, assetId: input.assetId, excerpt: "" },
        orderBy: { createdAt: "asc" },
      });
      if (existing) {
        return tx.dossierItem.update({
          where: { id: existing.id },
          data: {
            ...(input.caption !== undefined ? { caption: input.caption } : {}),
            ...(input.note !== undefined ? { note: input.note } : {}),
          },
        });
      }
    }

    const sortOrder = await nextSortOrder(tx, dossierId);
    return tx.dossierItem.create({
      data: {
        dossierId,
        kind: "asset_ref",
        assetId: input.assetId,
        caption: input.caption ?? "",
        note: input.note ?? "",
        excerpt: input.excerpt ?? "",
        excerptType: input.excerptType ?? null,
        excerptStart: input.excerptStart ?? null,
        excerptEnd: input.excerptEnd ?? null,
        createdById: user.id,
        sortOrder,
      },
    });
  });

  await logAudit({
    actorId: user.id,
    action: "dossier.item.add",
    targetType: "DossierItem",
    targetId: item.id,
    metadata: { dossierId, assetId: input.assetId },
  });
  return item;
}

export interface AddExternalLinkInput {
  url: string;
  caption?: string;
  note?: string;
}

export async function addExternalLinkItem(
  user: ActingUser,
  dossierId: string,
  input: AddExternalLinkInput
) {
  await requireEditAccess(user, dossierId);

  const item = await withSession(user, async (tx) => {
    const sortOrder = await nextSortOrder(tx, dossierId);
    return tx.dossierItem.create({
      data: {
        dossierId,
        kind: "external_link",
        externalUrl: input.url,
        caption: input.caption ?? "",
        note: input.note ?? "",
        createdById: user.id,
        sortOrder,
      },
    });
  });
  await logAudit({
    actorId: user.id,
    action: "dossier.item.add",
    targetType: "DossierItem",
    targetId: item.id,
    metadata: { dossierId, kind: "external_link" },
  });
  return item;
}

export interface AddExternalImageInput {
  imageKey: string;
  thumbKey?: string | null;
  caption?: string;
  note?: string;
}

export async function addExternalImageItem(
  user: ActingUser,
  dossierId: string,
  input: AddExternalImageInput
) {
  await requireEditAccess(user, dossierId);

  const item = await withSession(user, async (tx) => {
    const sortOrder = await nextSortOrder(tx, dossierId);
    return tx.dossierItem.create({
      data: {
        dossierId,
        kind: "external_image",
        externalImageKey: input.imageKey,
        externalImageThumbKey: input.thumbKey ?? null,
        caption: input.caption ?? "",
        note: input.note ?? "",
        createdById: user.id,
        sortOrder,
      },
    });
  });
  await logAudit({
    actorId: user.id,
    action: "dossier.item.add",
    targetType: "DossierItem",
    targetId: item.id,
    metadata: { dossierId, kind: "external_image" },
  });
  return item;
}

export interface UpdateDossierItemInput {
  caption?: string;
  note?: string;
  excerpt?: string;
  excerptType?: TextType | null;
  excerptStart?: number | null;
  excerptEnd?: number | null;
}

export async function updateDossierItem(
  user: ActingUser,
  itemId: string,
  input: UpdateDossierItemInput
) {
  const item = await withSession(user, (tx) =>
    tx.dossierItem.findUnique({ where: { id: itemId }, select: { dossierId: true } })
  );
  if (!item) throw new Error("Dossier item not found");
  // クリップ (プールのアイテム) のメモ編集もここを通る
  await requireEditAccess(user, item.dossierId, { allowClipPool: true });

  const updated = await withSession(user, (tx) =>
    tx.dossierItem.update({
      where: { id: itemId },
      data: {
        ...(input.caption !== undefined ? { caption: input.caption } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.excerpt !== undefined ? { excerpt: input.excerpt } : {}),
        ...(input.excerptType !== undefined ? { excerptType: input.excerptType } : {}),
        ...(input.excerptStart !== undefined ? { excerptStart: input.excerptStart } : {}),
        ...(input.excerptEnd !== undefined ? { excerptEnd: input.excerptEnd } : {}),
      },
    })
  );
  await logAudit({
    actorId: user.id,
    action: "dossier.item.update",
    targetType: "DossierItem",
    targetId: itemId,
  });
  return updated;
}

export async function removeDossierItem(user: ActingUser, itemId: string) {
  const item = await withSession(user, (tx) =>
    tx.dossierItem.findUnique({ where: { id: itemId }, select: { dossierId: true } })
  );
  if (!item) throw new Error("Dossier item not found");
  await requireEditAccess(user, item.dossierId, { allowClipPool: true });

  await withSession(user, (tx) => tx.dossierItem.delete({ where: { id: itemId } }));
  await logAudit({
    actorId: user.id,
    action: "dossier.item.remove",
    targetType: "DossierItem",
    targetId: itemId,
  });
}

/**
 * ドシエからこのアセットを外す (アセット詳細の「ドシエに追加」の取り消し)。
 * 抜粋ごとに複数回入っていることがあるので、そのアセットのアイテムはまとめて消す。
 * クリップのプールは /clips で扱うので対象外 (requireEditAccess が弾く)
 */
export async function removeAssetFromDossier(user: ActingUser, dossierId: string, assetId: string) {
  await requireEditAccess(user, dossierId);
  const { count } = await withSession(user, (tx) =>
    tx.dossierItem.deleteMany({ where: { dossierId, assetId } })
  );
  if (count > 0) {
    await logAudit({
      actorId: user.id,
      action: "dossier.asset.remove",
      targetType: "Dossier",
      targetId: dossierId,
      metadata: { assetId, count },
    });
  }
  return count;
}

export async function reorderDossierItems(
  user: ActingUser,
  dossierId: string,
  orderedIds: string[]
) {
  await requireEditAccess(user, dossierId);

  await withSession(user, async (tx) => {
    for (let i = 0; i < orderedIds.length; i++) {
      await tx.dossierItem.update({
        where: { id: orderedIds[i] },
        data: { sortOrder: i },
      });
    }
  });
}

// ============================================================
// Place candidates
// ============================================================

export interface PlaceCandidateInput {
  placeId?: string | null;
  name?: string;
  latitude?: number | null;
  longitude?: number | null;
  address?: string | null;
  googleMapsUrl?: string | null;
  note?: string;
  confidence?: number;
  /** 確度 (#333)。記事を作る・企画の記事に聖地を足すと、その訪問に引き継ぐ */
  certainty?: PlaceCertainty;
  /** ほぼ確定の理由 (サイトに出る)。確定なら捨てる */
  certaintyNote?: string;
}

/** 確定なら理由は持たない。理由は 300 字まで */
function certaintyData(input: PlaceCandidateInput): { certainty?: PlaceCertainty; certaintyNote?: string } {
  if (input.certainty === undefined) return input.certaintyNote !== undefined ? { certaintyNote: input.certaintyNote.trim().slice(0, 300) } : {};
  const likely = input.certainty === "likely";
  return {
    certainty: likely ? "likely" : "confirmed",
    certaintyNote: likely ? (input.certaintyNote ?? "").trim().slice(0, 300) : "",
  };
}

export async function addPlaceCandidate(
  user: ActingUser,
  dossierId: string,
  input: PlaceCandidateInput
) {
  await requireEditAccess(user, dossierId);
  const { candidate, linked } = await withSession(user, (tx) => insertPlaceCandidate(tx, dossierId, input));
  await auditAddedCandidate(user, dossierId, candidate, linked);
  return candidate;
}

/** 場所候補を足し、企画の記事にもつなぐ。編集してよい企画かは呼び出し側が確かめる */
export async function insertPlaceCandidate(tx: Prisma.TransactionClient, dossierId: string, input: PlaceCandidateInput) {
  const last = await tx.dossierPlaceCandidate.findFirst({
    where: { dossierId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  const candidate = await tx.dossierPlaceCandidate.create({
    data: {
      dossierId,
      placeId: input.placeId ?? null,
      name: input.name ?? "",
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      address: input.address ?? null,
      googleMapsUrl: input.googleMapsUrl ?? null,
      note: input.note ?? "",
      confidence: input.confidence ?? 0,
      ...certaintyData(input),
      sortOrder: (last?.sortOrder ?? -1) + 1,
    },
  });
  const linked = candidate.placeId ? await linkPlaceToDossierArticles(tx, dossierId, candidate.placeId) : [];
  return { candidate, linked };
}

async function auditAddedCandidate(
  user: ActingUser,
  dossierId: string,
  candidate: { id: string; placeId: string | null },
  linked: string[]
) {
  await logAudit({
    actorId: user.id,
    action: "dossier.place.add",
    targetType: "DossierPlaceCandidate",
    targetId: candidate.id,
    metadata: { dossierId },
  });
  await auditLinkedArticles(user, dossierId, candidate.placeId, linked);
  if (candidate.placeId && linked.length) await takeDownIfHidden(candidate.placeId, user.id);
}

/**
 * 企画のアセットに結びついた聖地を場所候補に入れる (企画の画面の「候補に入れる」)。
 * 名前や座標は写さず聖地を指すだけにする。写すと、企画より上の機密の聖地の座標が
 * 候補の行から見えてしまう。すでに候補にあれば何もしない。
 *
 * 別タブから同時に押しても重複しないよう、確認と追加を 1 つのトランザクションにして企画ごとに
 * 直列にする。ユニーク制約にしないのは、手入力の候補を同じ聖地へ昇格したときに失敗させないため
 */
export async function adoptAssetPlace(user: ActingUser, dossierId: string, placeId: string) {
  await requireEditAccess(user, dossierId);
  const added = await withSession(user, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`dossier-place:${dossierId}`}, 0))`;
    const place = await tx.place.findUnique({ where: { id: placeId }, select: { entityId: true } });
    const linkedAssets =
      place &&
      (await tx.dossierItem.count({
        where: { dossierId, asset: { entities: { some: { entityId: place.entityId } } } },
      }));
    if (!linkedAssets) throw new Error("この企画のアセットに結びついた聖地ではありません");
    if ((await tx.dossierPlaceCandidate.count({ where: { dossierId, placeId } })) > 0) return null;
    return insertPlaceCandidate(tx, dossierId, { placeId });
  });
  if (added) await auditAddedCandidate(user, dossierId, added.candidate, added.linked);
}

export async function updatePlaceCandidate(
  user: ActingUser,
  candidateId: string,
  input: PlaceCandidateInput
) {
  const existing = await withSession(user, (tx) =>
    tx.dossierPlaceCandidate.findUnique({
      where: { id: candidateId },
      select: { dossierId: true },
    })
  );
  if (!existing) throw new Error("Place candidate not found");
  await requireEditAccess(user, existing.dossierId);

  let linked: string[] = [];
  const updated = await withSession(user, async (tx) => {
    const row = await tx.dossierPlaceCandidate.update({
      where: { id: candidateId },
      data: {
        ...(input.placeId !== undefined ? { placeId: input.placeId } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.latitude !== undefined ? { latitude: input.latitude } : {}),
        ...(input.longitude !== undefined ? { longitude: input.longitude } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.googleMapsUrl !== undefined ? { googleMapsUrl: input.googleMapsUrl } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
        ...certaintyData(input),
      },
    });
    if (input.placeId) linked = await linkPlaceToDossierArticles(tx, existing.dossierId, input.placeId);
    return row;
  });
  await auditLinkedArticles(user, existing.dossierId, input.placeId ?? null, linked);
  if (input.placeId && linked.length) await takeDownIfHidden(input.placeId, user.id);
  return updated;
}

export async function removePlaceCandidate(user: ActingUser, candidateId: string) {
  const existing = await withSession(user, (tx) =>
    tx.dossierPlaceCandidate.findUnique({
      where: { id: candidateId },
      select: { dossierId: true },
    })
  );
  if (!existing) throw new Error("Place candidate not found");
  await requireEditAccess(user, existing.dossierId);

  await withSession(user, (tx) =>
    tx.dossierPlaceCandidate.delete({ where: { id: candidateId } })
  );
}

/**
 * Promote a candidate to a confirmed Place entity.
 *
 *  - If `placeId` is set, the existing Place is bumped to status=confirmed
 *  - Otherwise, a new Entity(type=place) + Place is created from the
 *    candidate's inline fields. The new Place is linked back.
 *
 * `classification` を渡すと聖地の公開範囲もそれにする (公開サイトに出すかどうか)。
 * 省略時は既存の聖地はそのまま、新規は既定の internal。
 * 限定にしたときは、候補の座標のまま公開済みの記事に載っていることがあるので、公開リポジトリからも取り除く (`takedown`)。
 */
export async function promotePlaceCandidate(
  user: ActingUser,
  candidateId: string,
  classification?: ClearanceLevel
) {
  if (classification !== undefined) {
    // 公開範囲を変えるのは /places の編集と同じく admin / member だけ (viewer も自分の企画は編集できる)
    if (user.role !== "admin" && user.role !== "member") {
      throw new Error("聖地の公開範囲を変えられるのは admin / member だけです");
    }
    assertClearance(user.clearance, classification);
  }
  const candidate = await withSession(user, (tx) =>
    tx.dossierPlaceCandidate.findUnique({
      where: { id: candidateId },
      include: { place: { include: { entity: true } } },
    })
  );
  if (!candidate) throw new Error("Place candidate not found");
  await requireEditAccess(user, candidate.dossierId);

  // Path 1: existing Place — just confirm its status.
  if (candidate.placeId) {
    const linked = await withSession(user, async (tx) => {
      await markArticlesIfPublishabilityChanges(tx, candidate.place, classification);
      await tx.place.update({
        where: { id: candidate.placeId! },
        data: { status: "confirmed", ...(classification ? { classification } : {}) },
      });
      return linkPlaceToDossierArticles(tx, candidate.dossierId, candidate.placeId!);
    });
    await logAudit({
      actorId: user.id,
      action: "place.confirm",
      targetType: "Place",
      targetId: candidate.placeId,
      metadata: { fromCandidate: candidateId, classification },
    });
    await auditLinkedArticles(user, candidate.dossierId, candidate.placeId, linked);
    return { placeId: candidate.placeId, takedown: await takeDownIfHidden(candidate.placeId, user.id) };
  }

  // Path 2: inline candidate without a Place row. We need coordinates.
  if (candidate.latitude == null || candidate.longitude == null) {
    throw new Error("Confirming a candidate requires latitude/longitude");
  }
  const name = (candidate.name || "").trim() || `Unnamed (${candidate.dossierId.slice(0, 6)})`;

  let linked: string[] = [];
  const place = await withSession(user, async (tx) => {
    const entity = await tx.entity.upsert({
      where: { type_canonicalName: { type: "place", canonicalName: name } },
      update: {},
      create: {
        type: "place",
        canonicalName: name,
        normalizedName: name.toLowerCase(),
        aliases: JSON.stringify([]),
      },
    });
    // The entity may already have a Place attached (1:1 unique on entityId)
    const existing = await tx.place.findUnique({ where: { entityId: entity.id } });
    if (existing) {
      await markArticlesIfPublishabilityChanges(tx, existing, classification);
      const updated = await tx.place.update({
        where: { id: existing.id },
        data: { status: "confirmed", ...(classification ? { classification } : {}) },
      });
      await tx.dossierPlaceCandidate.update({
        where: { id: candidateId },
        data: { placeId: updated.id },
      });
      linked = await linkPlaceToDossierArticles(tx, candidate.dossierId, updated.id);
      return updated;
    }
    const created = await tx.place.create({
      data: {
        entityId: entity.id,
        latitude: candidate.latitude!,
        longitude: candidate.longitude!,
        address: candidate.address ?? null,
        googleMapsUrl: candidate.googleMapsUrl ?? null,
        status: "confirmed",
        ...(classification ? { classification } : {}),
      },
    });
    await tx.dossierPlaceCandidate.update({
      where: { id: candidateId },
      data: { placeId: created.id },
    });
    linked = await linkPlaceToDossierArticles(tx, candidate.dossierId, created.id);
    // この企画の記事のほかにも、同じ場所を候補のまま書いた記事があれば、次の push で出す
    if (isPublishablePlace(created)) await markArticlesForPlace(tx, created.id);
    return created;
  });

  await logAudit({
    actorId: user.id,
    action: "place.create",
    targetType: "Place",
    targetId: place.id,
    metadata: { fromCandidate: candidateId, name, classification },
  });
  await auditLinkedArticles(user, candidate.dossierId, place.id, linked);

  return { placeId: place.id, takedown: await takeDownIfHidden(place.id, user.id) };
}

/** 企画の聖地を既存の記事に足したことを残す (記事の編集画面での付け外しと同じく記事側の操作として) */
async function auditLinkedArticles(user: ActingUser, dossierId: string, placeId: string | null, shortIds: string[]) {
  if (!placeId || shortIds.length === 0) return;
  await logAudit({
    actorId: user.id,
    action: "article.places.link",
    targetType: "Place",
    targetId: placeId,
    metadata: { dossierId, articles: shortIds },
  });
}

// 記事の locations に載るかどうかが変わるなら、紐づく記事を push 対象にする (places.ts の updatePlace と同じ)
async function markArticlesIfPublishabilityChanges(
  tx: Prisma.TransactionClient,
  place: { id: string; classification: ClearanceLevel } | null,
  classification: ClearanceLevel | undefined
) {
  if (!place || classification === undefined) return;
  if (isPublishablePlace(place) === isPublishablePlace({ classification })) return;
  await markArticlesForPlace(tx, place.id);
}
