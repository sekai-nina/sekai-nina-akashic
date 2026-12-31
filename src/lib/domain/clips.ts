/**
 * クリップ (#41): 記事未定の抜粋を溜めるプール。
 *
 * 実体は **`kind = clips` の共有ドシエ 1 本** とその `DossierItem`。
 * 「これとこれで 1 記事」は、選んだクリップを新規 / 既存ドシエへ **移す** (`dossierId` の付け替え)
 * ことで表す。抜粋・メモ・ID がそのまま残るので、ドシエ → 記事の生成 (別 Issue) で出典に
 * 遡れる。
 *
 * 新テーブルにしなかったので RLS / GRANT / バックアップは Dossier 系のまま。DossierItem の
 * RLS は UPDATE の USING が移動元・WITH CHECK が移動先のドシエを見るので、移動もポリシー
 * 変更なしで通る。
 *
 * プールは view / edit とも `clearance` (internal) で、クリアランスが足りる全員に見える。
 * public クリアランスの人にはプール自体が RLS で見えない = `findClipPool` が null。
 */

import { randomUUID } from "node:crypto";
import { ClearanceLevel, DossierKind, Prisma, type TextType } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { isAboveClearance } from "@/lib/classification";
import { canEditDossier } from "@/lib/auth/dossier-permissions";
import { locateExcerpt } from "@/lib/meetgreet/excerpt";
import { stripImagePlaceholders } from "@/lib/utils";
import { logAudit } from "./audit";
import { entityClearanceWhere } from "./entities";
import { nextSortOrder, requireEditAccess, updateDossierItem } from "./dossiers";
import { ClipAssetNotFoundError, ClipForbiddenError, ClipInputError } from "@/lib/clips/errors";
import { byTime, rangeProblem, type MediaClipView, type MediaRange } from "@/lib/look-back/media-time";

interface ActingUser {
  id: string;
  role: string;
  clearance: string;
}

const CLIP_POOL_TITLE = "クリップ";
/** プールの機密レベル。これより上のアセットはクリップできない (`createClip`) */
const CLIP_POOL_CLASSIFICATION = ClearanceLevel.internal;
/** 一度に移動・削除できる上限 (画面の全選択がこれを超えることはまず無い) */
export const MAX_CLIPS_PER_BATCH = 200;
/** 一覧に載せる上限。プールはここまで溜まる前に振り分ける前提。超えたら `hasMore` で知らせる */
export const MAX_CLIPS_LISTED = 1000;

export { ClipInputError };

const POOL_SELECT = {
  id: true,
  ownerId: true,
  classification: true,
  viewMode: true,
  editMode: true,
  kind: true,
} as const;

/** プールのドシエ。無い (まだ誰もクリップしていない) か、この人には見えないとき null */
export async function findClipPool(user: ActingUser) {
  return withSession(user, (tx) =>
    tx.dossier.findFirst({ where: { kind: DossierKind.clips }, select: POOL_SELECT })
  );
}

/**
 * プールが無ければ作る。
 *
 * 全体で 1 本なのは部分ユニーク索引 `Dossier_clips_singleton` が担保する。同時に 2 人が
 * 初回クリップすると片方が P2002 になるので、そのときは引き直す。
 *
 * プールは internal なので、それより下 (public) のクリアランスでは見えないし作れない
 * (作ろうとすると RLS の WITH CHECK で素の例外になる)。先に弾いて文言で返す。
 */
async function ensureClipPool(user: ActingUser) {
  if (isAboveClearance(CLIP_POOL_CLASSIFICATION, user.clearance)) {
    throw new ClipForbiddenError("クリップのプールはあなたのクリアランスでは見えません");
  }
  const existing = await findClipPool(user);
  if (existing) return existing;
  try {
    return await withSession(user, (tx) =>
      tx.dossier.create({
        data: {
          ownerId: user.id,
          title: CLIP_POOL_TITLE,
          summary: "記事未定の抜粋を溜めておく場所。/clips から新規・既存の企画へ振り分ける",
          classification: CLIP_POOL_CLASSIFICATION,
          viewMode: "clearance",
          editMode: "clearance",
          kind: DossierKind.clips,
        },
        select: POOL_SELECT,
      })
    );
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await findClipPool(user);
      if (again) return again;
    }
    throw e;
  }
}

// ============================================================
// 作成
// ============================================================

export interface CreateClipInput {
  assetId: string;
  note?: string;
  /** 引用。フローターの範囲選択か、スマホでの貼り付け */
  excerpt?: string;
  /** 範囲選択由来のときだけ付く。貼り付けなら本文から探す */
  excerptType?: TextType;
  excerptStart?: number;
  excerptEnd?: number;
  /** 動画・音声の時刻 (元の動画の頭からの秒)。終わりは無くてもよい */
  startSec?: number | null;
  endSec?: number | null;
  /** 監査ログに足す情報 (API 経由で、返信した人の Discord 名など) */
  auditMetadata?: Record<string, string>;
}

/**
 * クリップを 1 件作る。メモ・引用・動画の時刻のどれかは必須 (「何をクリップしたか」が無いと意味がない)。
 *
 * 引用の位置は必ず本文と突き合わせる:
 * - 範囲選択由来 (type + start/end あり) でも、本文のその範囲が引用と一致するときだけ採用する
 *   (本文が後から編集されていると位置がズレるので、ズレた範囲を保存しない)
 * - 貼り付け (位置なし) は `locateExcerpt` で本文から探す (空白・改行の違いは吸収する)
 * - どちらでも見つからなければ文字列だけ保持する (位置なし = ハイライトは出ない)
 *
 * classification がプール (internal) より上のアセットは入れない。DossierItem の抜粋文は
 * ドシエの classification で見えるので、confidential の本文が internal の人に漏れる。
 */
export async function createClip(user: ActingUser, input: CreateClipInput) {
  const note = (input.note ?? "").trim();
  const quote = (input.excerpt ?? "").trim();
  const range = { start: input.startSec ?? null, end: input.endSec ?? null };
  const timed = range.start !== null || range.end !== null;
  if (!note && !quote && !timed) throw new ClipInputError("メモか引用のどちらかを入れてください");

  const pool = await ensureClipPool(user);
  if (!canEditDossier(user, pool)) throw new ClipForbiddenError("クリップを作る権限がありません");

  const item = await withSession(user, async (tx) => {
    // RLS 下で引くので、見えないアセットは null (= 存在確認を兼ねる)。
    // 本文は引用の位置を探すときだけ読む (メモだけのクリップで全文を引かない)
    const asset = await tx.asset.findUnique({
      where: { id: input.assetId },
      select: {
        title: true,
        classification: true,
        kind: true,
        durationSec: true,
        texts: quote
          ? { orderBy: { createdAt: "asc" }, select: { textType: true, content: true } }
          : false,
      },
    });
    if (!asset) throw new ClipAssetNotFoundError("アセットが見つかりません");
    if (isAboveClearance(asset.classification, pool.classification)) {
      throw new ClipInputError("このアセットの機密レベルはクリップのプールより上なので入れられません");
    }

    if (timed) checkRange(range, asset);

    const located = quote && asset.texts ? locateQuote(asset.texts, quote, input) : null;
    const sortOrder = await nextSortOrder(tx, pool.id);
    return tx.dossierItem.create({
      data: {
        dossierId: pool.id,
        kind: "asset_ref",
        assetId: input.assetId,
        caption: asset.title || "",
        note,
        excerpt: located?.excerpt ?? quote,
        excerptType: located?.excerptType ?? null,
        excerptStart: located?.start ?? null,
        excerptEnd: located?.end ?? null,
        mediaStartSec: range.start,
        mediaEndSec: range.end,
        createdById: user.id,
        sortOrder,
      },
      select: { id: true, excerptStart: true, excerptEnd: true },
    });
  });

  await logAudit({
    actorId: user.id,
    action: "clip.create",
    targetType: "DossierItem",
    targetId: item.id,
    metadata: { ...input.auditMetadata, assetId: input.assetId, located: item.excerptStart != null },
  });
  return item;
}

function checkRange(range: MediaRange, asset: { kind: string; durationSec: number | null }) {
  const problem = asset.kind === "video" || asset.kind === "audio" ? rangeProblem(range, asset.durationSec) : "時刻を付けられるのは動画と音声だけです";
  if (problem) throw new ClipInputError(problem);
}

/** まとめてクリップできるメッセージ数の上限 */
const MAX_MESSAGES_PER_CLIP = 50;

/**
 * メッセージ全体をクリップする (トーク画面)。メモも引用も要らない。
 *
 * 本文のあるメッセージは本文全体を抜粋にし、画像・動画・音声はアセットへの参照だけを持つ。
 * 2 件以上なら `clipGroupId` で束ねて 1 つのクリップにする。出典はメッセージごとに要るので
 * 行は分けたままにし、メモは先頭の行にだけ持たせる (全行に持たせると記事の素材で重複する)。
 *
 * 時刻は、動画か音声を 1 件だけ選んだときに付けられる。
 * 渡された順に並べる。プールより上の機密が 1 件でもあれば、全体を作らない。
 */
export async function createMessageClip(
  user: ActingUser,
  input: { assetIds: string[]; note?: string; startSec?: number | null; endSec?: number | null; auditMetadata?: Record<string, string> },
) {
  const assetIds = [...new Set(input.assetIds)];
  if (assetIds.length === 0) throw new ClipInputError("メッセージが選ばれていません");
  if (assetIds.length > MAX_MESSAGES_PER_CLIP) {
    throw new ClipInputError(`一度にまとめられるのは ${MAX_MESSAGES_PER_CLIP} 件までです`);
  }
  const note = (input.note ?? "").trim();
  const range = { start: input.startSec ?? null, end: input.endSec ?? null };
  const timed = range.start !== null || range.end !== null;
  if (timed && assetIds.length > 1) throw new ClipInputError("時刻を付けられるのは、1 件だけ選んだときです");

  const pool = await ensureClipPool(user);
  if (!canEditDossier(user, pool)) throw new ClipForbiddenError("クリップを作る権限がありません");

  const clipGroupId = assetIds.length > 1 ? randomUUID() : null;
  const items = await withSession(user, async (tx) => {
    const assets = await tx.asset.findMany({
      where: { id: { in: assetIds } },
      select: {
        id: true,
        title: true,
        classification: true,
        kind: true,
        durationSec: true,
        texts: { where: { textType: "message_body" }, orderBy: { createdAt: "asc" }, select: { textType: true, content: true } },
      },
    });
    const byId = new Map(assets.map((a) => [a.id, a]));
    const sortOrder = await nextSortOrder(tx, pool.id);
    const data = assetIds.map((assetId, i) => {
      const asset = byId.get(assetId);
      if (!asset) throw new ClipAssetNotFoundError("アセットが見つかりません");
      if (isAboveClearance(asset.classification, pool.classification)) {
        throw new ClipInputError("このアセットの機密レベルはクリップのプールより上なので入れられません");
      }
      if (timed) checkRange(range, asset);
      const body = asset.texts.find((t) => t.content.trim() !== "");
      const located = body ? locateQuote([body], body.content.trim(), {}) : null;
      return {
        dossierId: pool.id,
        kind: "asset_ref" as const,
        assetId,
        caption: asset.title || "",
        note: i === 0 ? note : "",
        excerpt: located?.excerpt ?? body?.content.trim() ?? "",
        excerptType: located?.excerptType ?? null,
        excerptStart: located?.start ?? null,
        excerptEnd: located?.end ?? null,
        mediaStartSec: range.start,
        mediaEndSec: range.end,
        clipGroupId,
        createdById: user.id,
        sortOrder: sortOrder + i,
      };
    });
    return tx.dossierItem.createManyAndReturn({ data, select: { id: true } });
  });

  await logAudit({
    actorId: user.id,
    action: "clip.create",
    targetType: "DossierItem",
    targetId: items[0].id,
    metadata: { ...input.auditMetadata, assetIds, itemIds: items.map((i) => i.id), clipGroupId },
  });
  return { ids: items.map((i) => i.id), clipGroupId };
}

interface LocatedQuote {
  excerpt: string;
  excerptType: TextType;
  start: number;
  end: number;
}

/**
 * 引用を本文のどこかに確定する。詳細は `createClip` の JSDoc。
 *
 * 保存する `excerpt` は本文の範囲から画像プレースホルダ (`{{IMG:…}}`) を除いたもの。
 * 画像をまたいで選択するとプレースホルダが範囲に入るが、表示に出す文字列ではない。
 * 範囲 (start / end) はプレースホルダ込みの本文の添字のまま持つ (ハイライトはこちらを使う)。
 * 照合はどちらも `excerptOf(content, start, end)` で揃える (アセット詳細のハイライトも同じ)。
 */
function locateQuote(
  texts: { textType: TextType; content: string }[],
  quote: string,
  hint: Pick<CreateClipInput, "excerptType" | "excerptStart" | "excerptEnd">
): LocatedQuote | null {
  // 範囲選択由来: 同じ textType の本文でその範囲が引用と一致するものを探す
  // (同じ textType のテキストが複数あり得るので type だけでは決まらない)。
  // 範囲はクライアント入力なので、本文の中に収まる整数のときだけ信用する
  // (負数は slice が末尾から数えて「一致」してしまい、本文全体がハイライトされる)
  const { excerptType, excerptStart: start, excerptEnd: end } = hint;
  if (excerptType && start != null && end != null && Number.isInteger(start) && Number.isInteger(end)) {
    for (const t of texts) {
      if (t.textType !== excerptType) continue;
      if (start < 0 || end <= start || end > t.content.length) continue;
      const slice = t.content.slice(start, end);
      if (stripImagePlaceholders(slice).trim() === quote) {
        // 前後の空白を落とした分だけ範囲も詰める (ハイライトが空白から始まらないように)
        const lead = slice.length - slice.trimStart().length;
        const trail = slice.length - slice.trimEnd().length;
        return {
          excerpt: excerptOf(t.content, start + lead, end - trail),
          excerptType: t.textType,
          start: start + lead,
          end: end - trail,
        };
      }
    }
  }
  for (const t of texts) {
    const pos = locateExcerpt(t.content, quote);
    if (pos) {
      return {
        excerpt: excerptOf(t.content, pos.start, pos.end),
        excerptType: t.textType,
        start: pos.start,
        end: pos.end,
      };
    }
  }
  return null;
}

/**
 * 本文の範囲 → 保存・表示する抜粋文字列。画像プレースホルダを除く。
 * クリップの位置が本文と今も一致するかの照合 (アセット詳細) もこれで行う
 */
export function excerptOf(content: string, start: number, end: number): string {
  return stripImagePlaceholders(content.slice(start, end));
}

// ============================================================
// 一覧
// ============================================================

const CLIP_SELECT = (clearance: string) =>
  ({
    id: true,
    note: true,
    excerpt: true,
    excerptType: true,
    excerptStart: true,
    excerptEnd: true,
    mediaStartSec: true,
    mediaEndSec: true,
    caption: true,
    clipGroupId: true,
    sortOrder: true,
    createdAt: true,
    createdById: true,
    createdBy: { select: { id: true, name: true } },
    asset: {
      select: {
        id: true,
        kind: true,
        title: true,
        canonicalDate: true,
        thumbnailUrl: true,
        entities: {
          // 上位機密の聖地の名前を漏らさない (entityClearanceWhere の JSDoc)
          where: { entity: entityClearanceWhere(clearance) },
          select: { entity: { select: { id: true, type: true, canonicalName: true } } },
          orderBy: { createdAt: "asc" },
        },
      },
    },
  }) satisfies Prisma.DossierItemSelect;

export type ClipListRow = Prisma.DossierItemGetPayload<{ select: ReturnType<typeof CLIP_SELECT> }>;

/** プールの item を指す where。プールが見えないクリアランスでは RLS で自然に 0 件になる */
const IN_CLIP_POOL = { dossier: { kind: DossierKind.clips } } as const;

/**
 * プールの中身を新しい順に返す。絞り込み・並び替えは画面側で行う
 * (件数が小さく、エンティティチップの集計も画面で済むため)。
 * `hasMore` は上限で切れたことを示す (画面で「古いものは表示していない」と出す)。
 * `ids` を渡すと、そのクリップと、同じまとまりの行だけを返す
 */
export async function listClips(user: ActingUser, ids?: readonly string[]): Promise<{ clips: ClipListRow[]; hasMore: boolean }> {
  const rows = await withSession(user, async (tx) => {
    const where: Prisma.DossierItemWhereInput = { ...IN_CLIP_POOL };
    if (ids) {
      const groups = await tx.dossierItem.findMany({ where: { ...IN_CLIP_POOL, id: { in: [...ids] }, clipGroupId: { not: null } }, select: { clipGroupId: true } });
      where.OR = [{ id: { in: [...ids] } }, { clipGroupId: { in: groups.map((g) => g.clipGroupId!) } }];
    }
    return tx.dossierItem.findMany({ where, orderBy: { createdAt: "desc" }, take: MAX_CLIPS_LISTED + 1, select: CLIP_SELECT(user.clearance) });
  });
  return { clips: rows.slice(0, MAX_CLIPS_LISTED), hasMore: rows.length > MAX_CLIPS_LISTED };
}

/**
 * あるアセットのクリップ (アセット詳細の「クリップ」セクションと本文のハイライト用)。
 * 配列を渡すと、それらのアセットのクリップをまとめて返す (親の画面に子アセットのクリップも出す。#405)
 */
export async function listClipsForAsset(user: ActingUser, assetIds: string | string[]) {
  const ids = typeof assetIds === "string" ? [assetIds] : assetIds;
  if (ids.length === 0) return [];
  return withSession(user, (tx) =>
    tx.dossierItem.findMany({
      where: { ...IN_CLIP_POOL, assetId: { in: ids } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        assetId: true,
        note: true,
        excerpt: true,
        excerptType: true,
        excerptStart: true,
        excerptEnd: true,
        mediaStartSec: true,
        mediaEndSec: true,
        createdAt: true,
        createdBy: { select: { id: true, name: true } },
      },
    })
  );
}

/** クリップとして数えるもの (言葉・メモ・時刻のどれかがある)。企画に移したものも数える */
export const IS_CLIP = { kind: "asset_ref", OR: [{ excerpt: { not: "" } }, { note: { not: "" } }, { mediaStartSec: { not: null } }] } satisfies Prisma.DossierItemWhereInput;

/** 動画・音声に付いたクリップ。企画に移したものも含む (人に見せていない企画の分は RLS で出ない)。時刻の順 */
export async function listMediaClips(user: Pick<ActingUser, "id" | "clearance">, assetIds: string[]): Promise<Map<string, MediaClipView[]>> {
  if (assetIds.length === 0) return new Map();
  const rows = await withSession(user, (tx) =>
    tx.dossierItem.findMany({
      where: { assetId: { in: assetIds }, ...IS_CLIP },
      select: { id: true, assetId: true, asset: { select: { id: true } }, note: true, excerpt: true, mediaStartSec: true, mediaEndSec: true, createdAt: true, dossier: { select: { kind: true } } },
    })
  );
  // DossierItem の RLS は企画しか見ないので、見えない素材の分をここで外す
  const views = rows.filter((r) => r.asset).map((r) => ({
    assetId: r.assetId!,
    view: { id: r.id, start: r.mediaStartSec, end: r.mediaEndSec, note: r.note.trim(), text: r.excerpt, at: r.createdAt.toISOString(), editable: r.dossier.kind === DossierKind.clips } satisfies MediaClipView,
  }));
  return new Map([...Map.groupBy(views, (v) => v.assetId)].map(([id, list]) => [id, list.map((v) => v.view).sort(byTime)]));
}

// ============================================================
// 振り分け・削除
// ============================================================

export type MoveClipsTarget =
  | { kind: "dossier"; dossierId: string }
  | { kind: "new"; title: string };

/** 移す前の行。同じ場所・同じ並びに戻すのに使う */
export interface MovedClip {
  id: string;
  dossierId: string;
  sortOrder: number;
}

interface MoveClipsResult {
  dossierId: string;
  moved: number;
}

/**
 * 選んだクリップを別のドシエへ移す。
 *
 * 移動先は既存のドシエ (編集権限が要る) か、新規ドシエ (タイトルだけ指定。共有設定は
 * `createDossier` の既定 = private、internal)。プール自身や別のプールへは移せない。
 *
 * 検証 → (新規なら) ドシエ作成 → 移動 を 1 トランザクションで行う。検証で失敗したのに
 * 空のドシエだけ残る、を避けるため。
 * - プールに無い id は黙って無視せず、件数の不一致として弾く (画面が古いときに
 *   「移したつもり」にならないように)
 * - 移動先の classification がアセットより下なら弾く (RLS の WITH CHECK はドシエしか見ない
 *   ので、internal の抜粋が public のドシエに移って下位に見える)。見えないアセットの
 *   クリップも弾く (機密が後から上がったもの)
 * - 移動は `updateMany` 1 文。sortOrder は移動先の末尾に揃え、同順位は createdAt で並ぶ
 *   (`getDossier` の orderBy)
 */
export async function moveClips(
  user: ActingUser,
  itemIds: string[],
  target: MoveClipsTarget,
  opts: {
    /** 移したのと同じトランザクションで、移す前の行を受け取る (ふぃたんの「元に戻す」の記録) */
    onMoved?(tx: TransactionClient, moved: { dossierId: string; title: string; before: MovedClip[] }): Promise<void>;
    auditMetadata?: object;
  } = {}
): Promise<MoveClipsResult> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) throw new ClipInputError("クリップが選ばれていません");
  if (ids.length > MAX_CLIPS_PER_BATCH) {
    throw new ClipInputError(`一度に移せるのは ${MAX_CLIPS_PER_BATCH} 件までです`);
  }
  const pool = await findClipPool(user);
  if (!pool) throw new ClipInputError("クリップのプールが見つかりません");

  let targetClassification: ClearanceLevel = ClearanceLevel.internal;
  let newTitle: string | null = null;
  if (target.kind === "new") {
    newTitle = target.title.trim();
    if (!newTitle) throw new ClipInputError("企画のタイトルを入れてください");
  } else {
    if (target.dossierId === pool.id) throw new ClipInputError("移動先がプール自身です");
    const access = await requireEditAccess(user, target.dossierId);
    if (access.kind === DossierKind.clips) throw new ClipInputError("プールへは移せません");
    targetClassification = access.classification;
  }

  const result = await withSession(user, async (tx) => {
    const found = await tx.dossierItem.findMany({
      where: { id: { in: ids }, dossierId: pool.id },
      select: { id: true, clipGroupId: true, sortOrder: true, asset: { select: { classification: true } } },
    });
    if (found.length !== ids.length) {
      throw new ClipInputError("選んだクリップの一部が既に無くなっています。再読み込みしてください");
    }
    const tooHigh = found.filter(
      (f) => !f.asset || isAboveClearance(f.asset.classification, targetClassification)
    ).length;
    if (tooHigh > 0) {
      throw new ClipInputError(
        `${tooHigh} 件のアセットの機密レベルが移動先の企画より上なので移せません`
      );
    }

    const dossierId =
      newTitle !== null
        ? (
            await tx.dossier.create({
              data: { ownerId: user.id, title: newTitle, classification: targetClassification },
              select: { id: true },
            })
          ).id
        : target.kind === "dossier"
          ? target.dossierId
          : "";

    const sortOrder = await nextSortOrder(tx, dossierId);
    const { count } = await tx.dossierItem.updateMany({
      where: { id: { in: ids }, dossierId: pool.id },
      data: { dossierId, sortOrder },
    });
    // RLS の USING / WITH CHECK で落ちた行があれば件数が減る。黙って一部だけ移さない
    if (count !== ids.length) {
      throw new ClipInputError("一部のクリップを移せませんでした (権限が変わった可能性があります)");
    }
    // まとめたクリップは同じ時刻に作るので、createdAt では並びが決まらない
    const grouped = found.filter((f) => f.clipGroupId).sort((a, b) => a.sortOrder - b.sortOrder);
    for (const [i, row] of grouped.entries()) {
      await tx.dossierItem.update({ where: { id: row.id }, data: { sortOrder: sortOrder + i } });
    }
    if (opts.onMoved) {
      const { title } = await tx.dossier.findUniqueOrThrow({ where: { id: dossierId }, select: { title: true } });
      await opts.onMoved(tx, { dossierId, title, before: found.map((f) => ({ id: f.id, dossierId: pool.id, sortOrder: f.sortOrder })) });
    }
    return { dossierId, moved: count };
  });

  if (newTitle !== null) {
    await logAudit({
      actorId: user.id,
      action: "dossier.create",
      targetType: "Dossier",
      targetId: result.dossierId,
      metadata: { title: newTitle, fromClips: true, ...opts.auditMetadata },
    });
  }
  await logAudit({
    actorId: user.id,
    action: "clip.move",
    targetType: "Dossier",
    targetId: result.dossierId,
    metadata: { itemIds: ids, created: newTitle !== null, ...opts.auditMetadata },
  });
  return result;
}

/** 選んだクリップを消す。プールに無い id は数に入らない (= 消えていた分は無視) */
export async function deleteClips(user: ActingUser, itemIds: string[]): Promise<number> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return 0;
  if (ids.length > MAX_CLIPS_PER_BATCH) {
    throw new ClipInputError(`一度に消せるのは ${MAX_CLIPS_PER_BATCH} 件までです`);
  }
  const pool = await findClipPool(user);
  if (!pool) return 0;
  if (!canEditDossier(user, pool)) throw new ClipInputError("クリップを消す権限がありません");

  const count = await withSession(user, async (tx) => {
    // まとめたクリップのメモは 1 行にしか無いので、一部だけ消すときは残る行へ移す
    const notes = await tx.dossierItem.findMany({
      where: { id: { in: ids }, dossierId: pool.id, clipGroupId: { not: null }, note: { not: "" } },
      select: { note: true, clipGroupId: true },
    });
    for (const { note, clipGroupId } of notes) {
      const heir = await tx.dossierItem.findFirst({
        where: { clipGroupId, dossierId: pool.id, id: { notIn: ids } },
        orderBy: { sortOrder: "asc" },
        select: { id: true },
      });
      if (heir) await tx.dossierItem.update({ where: { id: heir.id }, data: { note } });
    }
    const deleted = await tx.dossierItem.deleteMany({ where: { id: { in: ids }, dossierId: pool.id } });
    return deleted.count;
  });
  if (count > 0) {
    await logAudit({
      actorId: user.id,
      action: "clip.delete",
      targetType: "Dossier",
      targetId: pool.id,
      metadata: { itemIds: ids, count },
    });
  }
  return count;
}

/** クリップのメモを書き換える。プールの外のアイテムは対象にしない (汎用の編集はドシエ側の action) */
export async function updateClipNote(user: ActingUser, itemId: string, note: string) {
  const item = await withSession(user, (tx) =>
    tx.dossierItem.findFirst({ where: { id: itemId, ...IN_CLIP_POOL }, select: { id: true } })
  );
  if (!item) throw new ClipInputError("クリップが見つかりません (消されたか、移動済みです)");
  await updateDossierItem(user, itemId, { note: note.trim() });
}

/** 動画・音声のクリップの時刻とメモを直す。対象は `updateClipNote` と同じで、まだプールにあるものだけ */
export async function updateMediaClip(user: ActingUser, itemId: string, input: { note: string; startSec: number | null; endSec: number | null }) {
  const note = input.note.trim();
  const pool = await findClipPool(user);
  if (!pool || !canEditDossier(user, pool)) throw new ClipForbiddenError("クリップを直す権限がありません");
  await withSession(user, async (tx) => {
    const item = await tx.dossierItem.findFirst({ where: { id: itemId, dossierId: pool.id }, select: { excerpt: true, asset: { select: { kind: true, durationSec: true } } } });
    if (!item?.asset) throw new ClipInputError("クリップが見つかりません (消されたか、移動済みです)");
    if (!note && !item.excerpt && input.startSec === null) throw new ClipInputError("時刻かメモのどちらかを入れてください");
    checkRange({ start: input.startSec, end: input.endSec }, item.asset);
    await tx.dossierItem.update({ where: { id: itemId }, data: { note, mediaStartSec: input.startSec, mediaEndSec: input.endSec } });
  });
  await logAudit({ actorId: user.id, action: "clip.update", targetType: "DossierItem", targetId: itemId });
}
