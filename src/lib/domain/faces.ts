/**
 * 顔認識 (#384) の DB 操作。推論ワーカー (sekai-nina-omokage) が API 経由で叩く。
 * 判定の規則は `src/lib/faces/policy.ts`、設計は `docs/face-design.md`。
 *
 * FaceDetection / FaceScan は保護テーブル (親 Asset の classification で RLS) なので、
 * withClearance の中で触る。キーの持ち主のクリアランスより上の画像は見えない。
 * 例外は queue (listFaceQueue) と手本の一覧 (listFaceReferenceManifest) だけで、重いので RLS をバイパスして classification を明示で絞る。
 */
import { createHash } from "node:crypto";
import { Prisma, type ClearanceLevel } from "@prisma/client";
import { accessibleClassifications, classificationFilterSql } from "@/lib/classification";
import { prismaInternal, withClearance } from "@/lib/db";
import { downloadFromDrive, downloadRangeFromDrive } from "@/lib/drive";
import { decideFace, FACE_ROLE_LABEL, matchReviewedFaces, type FaceWriteInput, type ReviewedFace } from "@/lib/faces/policy";
import { NINA_ENTITY_ID } from "@/lib/nina";

export const QUEUE_DEFAULT_LIMIT = 50;
export const QUEUE_MAX_LIMIT = 200;
/** 1 件あたり base64 で約 2.9 KB。Vercel の応答上限 4.5 MB に収まるよう 1000 件で止める (上げるときは計算し直す) */
export const REFERENCES_MAX_LIMIT = 1000;
/** 手本の一覧 (id と版の印だけ) の 1 ページの上限。1 件 約 40 バイトなので、応答は 1 MB に収まる */
export const REFERENCE_MANIFEST_MAX_LIMIT = 20_000;
/** id を指定して取る手本の上限。URL の長さ (cuid 25 文字 × 200) で決めた */
export const REFERENCE_IDS_MAX = 200;

/**
 * Vercel の関数は応答が 4.5 MB までなので、それより大きい元画像は返さない。
 * ワーカーはサムネイルに落として処理する
 */
export const ORIGINAL_MAX_BYTES = 4_400_000;

/** 元画像を Drive から取る時間の上限。route の maxDuration (30 秒) に収める */
const DRIVE_DOWNLOAD_TIMEOUT_MS = 20_000;

/** トークの動画のタグ (#403)。番組・配信などの長い動画は対象にしない (#394) */
export const FACE_VIDEO_TAG = "トーク";
/** 対象にする動画の大きさの上限。2026-11 時点でトークの動画は最大 65 MB */
export const FACE_VIDEO_MAX_BYTES = 200_000_000;

/**
 * Instagram の動画のタイトルに入る文字列。insta-watch が「<アカウント> video 2026-07-22T11:18」と付ける
 * (出典もタグも付かないのでタイトルで見分ける。2026-11 時点で 126 本がちょうどこれに当たる)
 */
export const FACE_INSTA_VIDEO_TITLE = " video 20";

/**
 * 顔認識の対象: Drive に実体がある画像と、短い動画 (FACE_VIDEO_MAX_BYTES まで)。
 * 動画はトーク (#403)・TikTok (TiktokVideo に紐づく)・Instagram の動画 (タイトル) だけ。番組・配信などの長い動画は対象にしない (#394)。
 * 条件を変えたら pendingQueueIdsSql (生 SQL) も合わせる
 */
const targetWhere = {
  storageProvider: "gdrive",
  storageKey: { not: null },
  OR: [
    { kind: "image" },
    {
      kind: "video",
      fileSize: { lte: FACE_VIDEO_MAX_BYTES },
      OR: [
        { entities: { some: { entity: { type: "tag", canonicalName: FACE_VIDEO_TAG } } } },
        { tiktokVideo: { isNot: null } },
        { title: { contains: FACE_INSTA_VIDEO_TITLE } },
      ],
    },
  ],
} satisfies Prisma.AssetWhereInput;

type QueueItem = {
  id: string;
  kind: "image" | "video";
  mimeType: string | null;
  fileSize: number | null;
  thumbnailUrl: string | null;
  createdAt: Date;
  /**
   * 元ファイルの Google Drive のファイル ID (Asset.storageKey)。ワーカーは自分の drive.readonly の認証で直接取る。
   * Vercel (`/faces/assets/:id/original`) を中継すると Fast Origin Transfer で課金され、2026-11 に 257 GB かかった
   */
  driveFileId: string;
};

/**
 * 推論ワーカーの queue: まだこのモデルで処理していない対象 (targetWhere と同じ条件)。新しい順。
 * 残りの件数は画像全体 (約 7 万枚) を数えるので、`withCount` のときだけ数える (毎回のポーリングでは数えない)
 *
 * **RLS をバイパスして classification を明示で絞る** (CLAUDE.md の「重い集計は prismaInternal + classificationFilterSql」)。
 * RLS 越しの Prisma の問い合わせだと、トークのタグの付いた AssetEntity 約 8 万行すべてと、処理済みの FaceScan
 * 1 行ずつに親 Asset の classification の確認が走り、1 回 1.5〜12 秒かかっていた (#416)。
 * 返すのは見えてよい (classification がキーの持ち主のクリアランス以下の) 画像のメタデータだけ。
 * 条件を変えたら targetWhere も合わせる。
 *
 * **候補をまとめて引いて 5 分使い回す。** 未処理の集合を作るのに gdrive の画像・動画を一通り読む (pendingQueueIdsSql)。
 * DB の実行は速くても、ワーカーが 30 秒おきに叩く間に他の処理でページがメモリから追い出され、本番では毎回
 * 2.5〜5 秒かかっていた (すぐもう 1 回流すと 0.12 秒)。候補を QUEUE_CANDIDATES 件引いておき、呼ばれるたびに
 * 処理済みになったものだけを主キーで落として返す。重い問い合わせは候補を使い切ったときと 5 分ごとだけになる。
 * 候補はインスタンスのメモリに置く (インスタンスごとに 1 回引く)。5 分の間に消された・上のクリアランスに変えられた
 * 画像はワーカーの元画像の取得で 404 になり、ワーカーの読み飛ばしに入る。新しく入った画像は最長 5 分待つ。
 */
export async function listFaceQueue(clearance: string, modelVersion: string, limit: number, withCount = false, videoModelVersion = modelVersion) {
  // 知らないクリアランスは RLS と同じく 0 件にする (classificationFilterSql が `IN ()` の構文エラーになるため先に返す)
  if (accessibleClassifications(clearance as ClearanceLevel).length === 0) return { items: [], remaining: withCount ? 0 : null };
  const [items, remaining] = await Promise.all([
    queueItems(clearance, modelVersion, limit, videoModelVersion),
    withCount ? countFaceQueue(clearance, modelVersion, videoModelVersion) : Promise.resolve(null),
  ]);
  return { items, remaining };
}

/** 1 回に引いておく候補の数。ワーカーの limit (最大 QUEUE_MAX_LIMIT) より多くする */
const QUEUE_CANDIDATES = 500;
const QUEUE_CANDIDATES_TTL_MS = 5 * 60_000;
const queueCandidates = new Map<string, { at: number; items: QueueItem[]; full: boolean }>();

/** 部分索引 Asset_insta_video_idx の条件と同じ式。定数で埋め込む (パラメータだと汎用の実行計画で部分索引を使えない) */
if (!/^[ a-z0-9]+$/.test(FACE_INSTA_VIDEO_TITLE)) throw new Error("FACE_INSTA_VIDEO_TITLE は SQL に埋め込むので英数字と空白だけ");
const INSTA_VIDEO_TITLE_SQL = Prisma.raw(`strpos(x.title, '${FACE_INSTA_VIDEO_TITLE}') > 0`);

/**
 * まだこのモデルで処理していない対象 (targetWhere と同じ条件) を、画像と動画に分けて**対象側から**引く。
 * 返すのは `id` と `createdAt` だけの UNION ALL (2 つの枝は kind で分かれるので重ならない)。条件を変えたら targetWhere も合わせる。
 *
 * **Asset の本体を読まない** (20261219030000_face_queue_covering_idx)。本番の DB は小さく CPU も遅いので、
 * gdrive の画像 約 8 万行・動画 約 1.6 万行の本体 (72 MB) を読むと 1 回 12〜20 秒かかり、他のページを追い出していた。
 * - 画像: 覆い索引 Asset_face_image_idx (id 順、createdAt / classification 入り) と FaceScan の (modelVersion, assetId) を
 *   索引どうしで反結合する
 * - 動画: 覆い索引 Asset_face_video_idx (fileSize も入り) から未処理を先に絞り (`OFFSET 0` で先に作らせる)、
 *   残り (対象外の短い動画 約 6,600 本 + 新しい動画) だけに対象の条件を当てる。Instagram はタイトルの部分索引、
 *   TikTok・トークのタグは 1 本ずつ主キー・一意索引を引く (`OFFSET 0` でハッシュにさせない。トークのタグは
 *   画像にも付いていて約 8.6 万行あり、まとめて読むと 2 秒以上かかる)
 *
 * 以前は 1 本の WHERE に `ORDER BY "createdAt" DESC LIMIT` を付けていて、createdAt の索引を新しい順にたどり、
 * 未処理がほとんど無いと全 16.5 万行を読み切っていた (#416)。いまも並べ替えは未処理の集合を作ってから行う (selectFaceQueue)。
 */
function pendingQueueIdsSql(clearance: string, modelVersion: string, videoModelVersion: string) {
  const filter = classificationFilterSql(clearance);
  return Prisma.sql`
      SELECT a.id, a."createdAt" FROM "Asset" a
      WHERE a.kind = 'image' AND a."storageProvider" = 'gdrive' AND a."storageKey" IS NOT NULL AND ${filter}
        AND NOT EXISTS (SELECT 1 FROM "FaceScan" s WHERE s."assetId" = a.id AND s."modelVersion" = ${modelVersion})
      UNION ALL
      SELECT v.id, v."createdAt" FROM (
        SELECT a.id, a."createdAt" FROM "Asset" a
        WHERE a.kind = 'video' AND a."storageProvider" = 'gdrive' AND a."storageKey" IS NOT NULL AND ${filter}
          AND a."fileSize" <= ${FACE_VIDEO_MAX_BYTES}
          AND NOT EXISTS (SELECT 1 FROM "FaceScan" s WHERE s."assetId" = a.id AND s."modelVersion" = ${videoModelVersion})
        OFFSET 0
      ) v
      WHERE v.id IN (SELECT x.id FROM "Asset" x WHERE x.kind = 'video' AND ${INSTA_VIDEO_TITLE_SQL})
        OR EXISTS (SELECT 1 FROM "TiktokVideo" t WHERE t."assetId" = v.id OFFSET 0)
        OR EXISTS (
          SELECT 1 FROM "AssetEntity" ae
          WHERE ae."assetId" = v.id
            AND ae."entityId" = (SELECT e.id FROM "Entity" e WHERE e.type = 'tag' AND e."canonicalName" = ${FACE_VIDEO_TAG})
          OFFSET 0
        )`;
}

/**
 * 未処理の対象の件数 (`?count=1` のときだけ)。ORDER BY / LIMIT が無いのでプランナは最初から集合で数える
 * (createdAt の索引をたどる理由が無い)。CTE で作り置きしない
 */
export async function countFaceQueue(clearance: string, modelVersion: string, videoModelVersion = modelVersion) {
  const r = await prismaInternal.$queryRaw<{ n: number }[]>(
    Prisma.sql`SELECT count(*)::int AS n FROM (${pendingQueueIdsSql(clearance, modelVersion, videoModelVersion)}) pending`,
  );
  return r[0]?.n ?? 0;
}

/**
 * 未処理の対象を新しい順に `take` 件。MATERIALIZED の CTE で「並べ替える前に未処理の集合を作る」ことを強いる
 * (CTE にしないと、ORDER BY + LIMIT を見たプランナが createdAt の索引を逆にたどる計画に戻りうる)。
 * LIMIT 付きの並べ替えは上位 n 件だけを持つ (top-N heapsort) ので、集合が大きくてもメモリは食わない
 */
export async function selectFaceQueue(clearance: string, modelVersion: string, videoModelVersion: string, take: number) {
  // LIMIT は定数で埋め込む。パラメータだと汎用の実行計画が件数を読めず、最後の結合で Asset の主キーを
  // 全部たどる (= 本体を読む) 計画を選ぶことがある (ローカルの 16.5 万行で確かめた)
  if (!Number.isSafeInteger(take) || take < 1) throw new Error(`take は正の整数: ${take}`);
  return prismaInternal.$queryRaw<QueueItem[]>(Prisma.sql`
    WITH pending AS MATERIALIZED (${pendingQueueIdsSql(clearance, modelVersion, videoModelVersion)}),
    top AS (SELECT id FROM pending ORDER BY "createdAt" DESC LIMIT ${Prisma.raw(String(take))})
    SELECT a.id, a.kind::text AS kind, a."mimeType", a."fileSize", a."thumbnailUrl", a."createdAt", a."storageKey" AS "driveFileId"
    FROM top JOIN "Asset" a ON a.id = top.id
    ORDER BY a."createdAt" DESC`);
}

async function fetchQueueCandidates(clearance: string, modelVersion: string, videoModelVersion: string) {
  const items = await selectFaceQueue(clearance, modelVersion, videoModelVersion, QUEUE_CANDIDATES);
  return { at: Date.now(), items, full: items.length === QUEUE_CANDIDATES };
}

async function queueItems(clearance: string, modelVersion: string, limit: number, videoModelVersion: string): Promise<QueueItem[]> {
  const key = `${clearance}\t${modelVersion}\t${videoModelVersion}`;
  let entry = queueCandidates.get(key);
  let fresh = false;
  if (!entry || Date.now() - entry.at > QUEUE_CANDIDATES_TTL_MS) {
    entry = await fetchQueueCandidates(clearance, modelVersion, videoModelVersion);
    fresh = true;
  } else if (entry.items.length > 0) {
    // 前に引いた候補から、その後に処理済みになったものを落とす (主キーで引くだけなので軽い)
    const scanned = await prismaInternal.faceScan.findMany({
      where: { modelVersion: { in: [...new Set([modelVersion, videoModelVersion])] }, assetId: { in: entry.items.map((i) => i.id) } },
      select: { assetId: true, modelVersion: true },
    });
    const done = new Set(scanned.map((s) => `${s.assetId}\t${s.modelVersion}`));
    entry = { ...entry, items: entry.items.filter((i) => !done.has(`${i.id}\t${i.kind === "video" ? videoModelVersion : modelVersion}`)) };
  }
  // 使い切りそうなら引き直す (候補が上限まであった = まだ後ろに残っているかもしれないとき)
  if (!fresh && entry.full && entry.items.length < limit) entry = await fetchQueueCandidates(clearance, modelVersion, videoModelVersion);
  queueCandidates.set(key, entry);
  return entry.items.slice(0, limit);
}

export class FaceAssetNotFoundError extends Error {}
export class FaceOriginalTooLargeError extends Error {}
export class FaceInputError extends Error {}

export class FaceRangeError extends Error {}

/**
 * 元ファイルのバイナリ。見えない・対象外なら FaceAssetNotFoundError。
 * `range` を渡すとその範囲だけを Drive から取る (#403。Vercel の応答上限を超える動画を小分けに取るため)。
 * 範囲は ORIGINAL_MAX_BYTES まで。`total` はファイル全体の大きさ (分からなければ null)
 */
export async function fetchFaceOriginal(clearance: string, assetId: string, range?: { start: number; end: number | null }) {
  const asset = await withClearance(clearance, (tx) =>
    tx.asset.findFirst({ where: { id: assetId, ...targetWhere }, select: { storageKey: true, mimeType: true, fileSize: true } })
  );
  if (!asset?.storageKey) throw new FaceAssetNotFoundError();
  if (range) {
    const total = asset.fileSize ?? null;
    if (total != null && range.start >= total) throw new FaceRangeError();
    let end = range.end ?? range.start + ORIGINAL_MAX_BYTES - 1;
    if (end - range.start + 1 > ORIGINAL_MAX_BYTES) throw new FaceOriginalTooLargeError();
    if (total != null) end = Math.min(end, total - 1);
    const chunk = await downloadRangeFromDrive(asset.storageKey, range.start, end, { timeoutMs: DRIVE_DOWNLOAD_TIMEOUT_MS });
    if (!chunk) throw new Error("Drive の認証情報がありません");
    return { body: chunk.body, mimeType: asset.mimeType ?? "application/octet-stream", range: { start: range.start, end: range.start + chunk.body.length - 1, total: chunk.total ?? total } };
  }
  if (asset.fileSize != null && asset.fileSize > ORIGINAL_MAX_BYTES) throw new FaceOriginalTooLargeError();
  // fileSize が無い古いアセットは、落としてみないと大きさが分からない (落としてから 413 にする)
  const body = await downloadFromDrive(asset.storageKey, { timeoutMs: DRIVE_DOWNLOAD_TIMEOUT_MS });
  if (!body) throw new Error("Drive の認証情報がありません");
  if (body.length > ORIGINAL_MAX_BYTES) throw new FaceOriginalTooLargeError();
  return { body, mimeType: asset.mimeType ?? "application/octet-stream", range: null };
}

export type FaceWriteResult = {
  auto: number;
  pending: number;
  /** 人がもう見た顔と同じで、人の判断を引き継いだ顔の数 (#386) */
  inherited: number;
  /** 付けた face タグのメンバー */
  tagsAdded: string[];
  /** 外した face タグのメンバー */
  tagsRemoved: string[];
};

/**
 * 1 枚の画像の推論結果を書き込む。
 * - 人が見ていない行 (auto / pending) は置き換える。confirmed / rejected は残す
 * - 自動で付ける顔は AssetEntity (roleLabel = face) にする。既に同じメンバーのタグがあれば roleLabel は変えない
 * - 前回自動で付けたメンバーのうち、今回付かなくなったものの face タグを外す。
 *   roleLabel は手入力もできるので、「face」という文字だけで外さない (前回の auto 行にあったメンバーに限る)。
 *   人が確定した顔のメンバーのタグにも触らない
 * - FaceScan を記録して、次の queue に出さない。`error` 付きなら顔とタグには触らず、失敗として記録する
 *
 * モデルは 1 つずつ動かす前提 (docs/face-design.md)。新旧のワーカーが同時に書くと、後から書いた方の結果が残る
 */
export async function writeFaceResults(clearance: string, assetId: string, input: FaceWriteInput): Promise<FaceWriteResult> {
  return withClearance(clearance, async (tx) => {
    // 同じ画像への書き込みが重なっても、タグの付け外しが食い違わないよう Asset の行をロックする。
    // RLS 下なので見えない行は 0 件になる (FOR UPDATE は UPDATE のポリシーも見るが、条件は SELECT と同じクリアランス。
    // 見えない行は 404 にするのが正しいので、prismaInternal に替えない)。対象は queue と同じ (Drive に実体がある画像と短い動画。動画の条件はタグ・TikTok・タイトルを見るので下で確かめる)
    const locked = await tx.$queryRaw<{ id: string; ninaAbsent: boolean; kind: string }[]>`
      SELECT id, "ninaAbsent", kind::text FROM "Asset"
      WHERE id = ${assetId} AND kind IN ('image', 'video') AND "storageProvider" = 'gdrive' AND "storageKey" IS NOT NULL
      FOR UPDATE`;
    if (locked.length === 0) throw new FaceAssetNotFoundError();
    if ((await tx.asset.count({ where: { id: assetId, ...targetWhere } })) === 0) throw new FaceAssetNotFoundError();
    const { ninaAbsent, kind } = locked[0];

    const recordScan = (faceCount: number, error: string | null) =>
      tx.faceScan.upsert({
        where: { assetId_modelVersion: { assetId, modelVersion: input.modelVersion } },
        create: { assetId, modelVersion: input.modelVersion, faceCount, error },
        update: { faceCount, error, scannedAt: new Date() },
      });

    if (input.error) {
      await recordScan(0, input.error);
      return { auto: 0, pending: 0, inherited: 0, tagsAdded: [], tagsRemoved: [] };
    }

    const predictedIds = [...new Set(input.faces.map((f) => f.predictedEntityId).filter((id): id is string => !!id))];
    if (predictedIds.length > 0) {
      const persons = await tx.entity.findMany({ where: { id: { in: predictedIds }, type: "person" }, select: { id: true } });
      if (persons.length !== predictedIds.length) {
        const known = new Set(persons.map((p) => p.id));
        throw new FaceInputError(`person のエンティティではない: ${predictedIds.filter((id) => !known.has(id)).join(", ")}`);
      }
    }

    // この画像の既存の顔とタグを 1 回ずつで引く
    const [previous, tags] = await Promise.all([
      tx.faceDetection.findMany({
        where: { assetId },
        select: {
          id: true,
          status: true,
          predictedEntityId: true,
          confirmedEntityId: true,
          x1: true,
          y1: true,
          x2: true,
          y2: true,
          frameSec: true,
        },
      }),
      tx.assetEntity.findMany({ where: { assetId }, select: { entityId: true, roleLabel: true } }),
    ]);
    const rejectedEntityIds = new Set(
      previous.filter((r) => r.status === "rejected" && r.predictedEntityId).map((r) => r.predictedEntityId as string)
    );
    // 人が確定した顔のメンバーのタグは、推論し直しても外さない
    const keepEntityIds = new Set(
      previous.filter((r) => r.status === "confirmed" || r.status === "rejected").map((r) => r.confirmedEntityId).filter((id): id is string => !!id)
    );
    const previousAutoIds = new Set(
      previous.filter((r) => r.status === "auto" && r.predictedEntityId).map((r) => r.predictedEntityId as string)
    );

    await tx.faceDetection.deleteMany({ where: { assetId, status: { in: ["auto", "pending"] } } });

    // 人がもう見た顔と同じ顔は、確認待ちに出さずに人の判断を引き継ぐ (#386)。
    // 人が見た行の枠・特徴量を新しいモデルの値に差し替える (参照に返す特徴量も新しいモデルのものになる)
    const reviewed: ReviewedFace[] = previous.flatMap((r) =>
      r.status === "confirmed" || r.status === "rejected" ? [{ ...r, status: r.status }] : []
    );
    const inherited = matchReviewedFaces(
      input.faces.map((f) => ({
        x1: f.bbox[0],
        y1: f.bbox[1],
        x2: f.bbox[2],
        y2: f.bbox[3],
        frameSec: f.frameSec ?? null,
        predictedEntityId: f.predictedEntityId,
      })),
      reviewed
    );
    for (const [i, reviewedId] of inherited) {
      const f = input.faces[i];
      const r = reviewed.find((x) => x.id === reviewedId);
      const [x1, y1, x2, y2] = f.bbox;
      await tx.faceDetection.update({
        where: { id: reviewedId },
        data: {
          modelVersion: input.modelVersion,
          x1,
          y1,
          x2,
          y2,
          detScore: f.detScore,
          embedding: new Uint8Array(f.embedding),
          frameSec: f.frameSec ?? null,
          // 却下の行は「この推定は違う」という判断なので、推定を差し替えない (差し替えると別のメンバーを却下したことになる)
          ...(r?.status === "confirmed" ? { predictedEntityId: f.predictedEntityId, similarity: f.similarity } : {}),
        },
      });
    }

    const rows = input.faces.flatMap((f, i) => {
      if (inherited.has(i)) return [];
      const [x1, y1, x2, y2] = f.bbox;
      const status = decideFace(f, { ninaEntityId: NINA_ENTITY_ID, ninaAbsent, rejectedEntityIds, isVideo: kind === "video" });
      return {
        assetId,
        modelVersion: input.modelVersion,
        x1,
        y1,
        x2,
        y2,
        detScore: f.detScore,
        embedding: new Uint8Array(f.embedding),
        predictedEntityId: f.predictedEntityId,
        similarity: f.similarity,
        frameSec: f.frameSec ?? null,
        status,
      };
    });
    if (rows.length > 0) await tx.faceDetection.createMany({ data: rows });

    const autoIds = new Set(rows.filter((r) => r.status === "auto").map((r) => r.predictedEntityId as string));

    const faceTagged = new Set(tags.filter((t) => t.roleLabel === FACE_ROLE_LABEL).map((t) => t.entityId));
    const tagsRemoved = [...previousAutoIds].filter((id) => faceTagged.has(id) && !autoIds.has(id) && !keepEntityIds.has(id));
    if (tagsRemoved.length > 0) {
      await tx.assetEntity.deleteMany({ where: { assetId, roleLabel: FACE_ROLE_LABEL, entityId: { in: tagsRemoved } } });
    }

    const linked = new Set(tags.map((t) => t.entityId));
    const tagsAdded = [...autoIds].filter((id) => !linked.has(id));
    if (tagsAdded.length > 0) {
      // 画面のエンティティ追加など、行ロックを取らない経路と重なっても一意制約で落とさない
      await tx.assetEntity.createMany({
        data: tagsAdded.map((entityId) => ({ assetId, entityId, roleLabel: FACE_ROLE_LABEL })),
        skipDuplicates: true,
      });
    }

    await recordScan(input.faces.length, null);

    return {
      auto: rows.filter((r) => r.status === "auto").length,
      pending: rows.filter((r) => r.status === "pending").length,
      inherited: inherited.size,
      tagsAdded,
      tagsRemoved,
    };
  });
}

/**
 * 参照に返す行: 正解のメンバー (手本) か、人が「推定のメンバーではない」とした顔 (そのメンバーではない手本。#447)。
 * status の IN を OR の外に出す (OR の中に入れると status の索引を使わず、1 ページ 3.6 秒かかった。外に出すと 0.7 秒)
 */
const referenceWhere: Prisma.FaceDetectionWhereInput = {
  status: { in: ["confirmed", "rejected"] },
  OR: [{ confirmedEntityId: { not: null } }, { status: "rejected", predictedEntityId: { not: null } }],
};

const referenceSelect = {
  id: true,
  assetId: true,
  status: true,
  predictedEntityId: true,
  confirmedEntityId: true,
  embedding: true,
  modelVersion: true,
  reviewedAt: true,
  updatedAt: true,
} satisfies Prisma.FaceDetectionSelect;

type ReferenceVersionRow = {
  status: string;
  predictedEntityId: string | null;
  confirmedEntityId: string | null;
  modelVersion: string;
  updatedAt: Date;
};

/** 却下だけで正解の無い顔の、却下されたメンバー (#447) */
const negativeEntityIdOf = (r: Pick<ReferenceVersionRow, "status" | "predictedEntityId" | "confirmedEntityId">) =>
  r.status === "rejected" && !r.confirmedEntityId ? r.predictedEntityId : null;

/**
 * 手本 1 件の版の印。手本としての中身が変われば変わる。呼ぶ側は手元の印と一覧の印を比べ、違う顔だけ取り直す。
 * 特徴量は読まない (差し替えると updatedAt が進む)。メンバーは入れる (人物を消すと外部キーが null にし、updatedAt は進まない)
 */
export function referenceRev(r: ReferenceVersionRow): string {
  return createHash("sha256")
    .update(JSON.stringify([r.confirmedEntityId, negativeEntityIdOf(r), r.modelVersion, r.updatedAt.toISOString()]))
    .digest("base64url")
    .slice(0, 10);
}

/**
 * 1 行を参照の形にする。
 * - `entityId`: 正解のメンバー。その人の手本
 * - `negativeEntityId`: 却下だけで正解の無い顔の、却下されたメンバー。「そのメンバーではない」手本 (#447)
 * - どちらも無い (メンバー以外・確定で正解なし) なら特徴量を付けない。差分で受けた側は手本から外す
 */
function toReference(r: Prisma.FaceDetectionGetPayload<{ select: typeof referenceSelect }>) {
  const negativeEntityId = negativeEntityIdOf(r);
  return {
    id: r.id,
    assetId: r.assetId,
    entityId: r.confirmedEntityId,
    negativeEntityId,
    modelVersion: r.modelVersion,
    embedding: r.confirmedEntityId || negativeEntityId ? Buffer.from(r.embedding).toString("base64") : null,
    reviewedAt: r.reviewedAt,
    // 差分を取り始める時刻に使う (#420)
    updatedAt: r.updatedAt,
    // 一覧 (listFaceReferenceManifest) と突き合わせる版の印
    rev: referenceRev(r),
  };
}

/**
 * 参照に足す顔: 人が見た顔だけ。自動で付けた顔は返さない (間違いが参照に混ざって広がるのを防ぐ)。
 * 正解のメンバーの手本と、却下した顔の「そのメンバーではない」手本 (#447) を返す。id の昇順で `after` から続きを返す
 */
export async function listFaceReferences(clearance: string, after: string | undefined, limit: number) {
  const rows = await withClearance(clearance, (tx) =>
    tx.faceDetection.findMany({
      where: { ...referenceWhere, ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: "asc" },
      take: limit,
      select: referenceSelect,
    })
  );
  return rows.map(toReference);
}

/**
 * 手本の一覧: 全件の id と版の印だけ (特徴量は読まない・返さない)。id の昇順。
 * 差分 (listFaceReferenceChanges) には、消えた顔・アセットの機密が変わって見えなくなった (見えるようになった) 顔が出ない。
 * 呼ぶ側はこの一覧と手元を突き合わせ、一覧に無い顔を外し、印の違う顔だけを listFaceReferencesByIds で取る。
 * 全件 (約 46 MB) を毎日取り直さないため。
 * RLS 越しだと 1 件ごとに Asset を読みに行き、本番で 15 秒の上限を超えた。listFaceQueue と同じく RLS をバイパスして
 * classification を明示で絞り、見えるアセットを先に索引 (Asset_kind_search_cover_idx) だけで引く
 */
export async function listFaceReferenceManifest(clearance: string, after: string | undefined, limit: number) {
  // WHERE は referenceWhere と同じ条件
  const rows = await prismaInternal.$queryRaw<(ReferenceVersionRow & { id: string })[]>`
    WITH visible AS MATERIALIZED (
      SELECT a."id" FROM "Asset" a WHERE ${classificationFilterSql(clearance, "a")}
    )
    SELECT f."id", f."status"::text AS "status", f."predictedEntityId", f."confirmedEntityId", f."modelVersion", f."updatedAt"
    FROM "FaceDetection" f
    JOIN visible v ON v."id" = f."assetId"
    WHERE f."status" IN ('confirmed', 'rejected')
      AND (f."confirmedEntityId" IS NOT NULL OR (f."status" = 'rejected' AND f."predictedEntityId" IS NOT NULL))
      ${after ? Prisma.sql`AND f."id" > ${after}` : Prisma.empty}
    ORDER BY f."id"
    LIMIT ${limit}
  `;
  return rows.map((r): [id: string, rev: string] => [r.id, referenceRev(r)]);
}

/** id を指定して取る手本。手本でなくなった顔・見えない顔は返らない */
export async function listFaceReferencesByIds(clearance: string, ids: string[]) {
  const rows = await withClearance(clearance, (tx) =>
    tx.faceDetection.findMany({ where: { ...referenceWhere, id: { in: ids } }, orderBy: { id: "asc" }, select: referenceSelect })
  );
  return rows.map(toReference);
}

/**
 * 参照の差分 (#420): `updatedAfter` より後に変わった、人が見た顔。`(updatedAt, id)` の昇順。
 * ワーカーは初回だけ listFaceReferences で全部取り、以降はこれで差分だけを取って手本を差し替える。
 * 手本にならない行 (メンバー以外) も特徴量なしで返す。判断し直して手本から外れた顔を、呼ぶ側が消せるように。
 * 確定・却下の行は人が判断を変えたときと、推論し直しで判断を引き継いだとき (#386。枠・特徴量の差し替え) に updatedAt が進む
 */
export async function listFaceReferenceChanges(
  clearance: string,
  updatedAfter: Date,
  cursor: { updatedAt: Date; id: string } | null,
  limit: number
) {
  const rows = await withClearance(clearance, (tx) =>
    tx.faceDetection.findMany({
      where: {
        status: { in: ["confirmed", "rejected"] },
        updatedAt: { gt: updatedAfter },
        ...(cursor
          ? { OR: [{ updatedAt: { gt: cursor.updatedAt } }, { updatedAt: cursor.updatedAt, id: { gt: cursor.id } }] }
          : {}),
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: limit,
      select: referenceSelect,
    })
  );
  return rows.map(toReference);
}

/** アセット詳細で子アセットの顔をまとめるときの上限 (ブログ 1 記事の画像は多くて数十枚) */
const FACE_SUMMARY_MAX_CHILDREN = 200;

export type FaceAppearance = {
  entityId: string;
  name: string;
  /** 写っている顔の数 */
  faces: number;
  /** 人が確定した顔があるか (無ければすべて自動の推定) */
  confirmed: boolean;
};

/**
 * 1 枚のアセットに顔認識で写っている人物 (#396)。MCP の akashic_get_asset が返す。
 * - 自動 (auto) は推定のメンバー、人が見た顔 (confirmed / rejected) は人が付けた正解で数える。確認待ち (pending) は数だけ返す
 * - ブログ本文・トークなど子アセット (parent_child) を持つアセットは、子の画像に写っている人物もまとめる
 *   (人物ごとに、写っている子アセットの id を返す)
 */
export async function getFaceSummary(clearance: string, assetId: string) {
  return withClearance(clearance, async (tx) => {
    const children = await tx.assetRelation.findMany({
      where: { sourceId: assetId, relationType: "parent_child" },
      select: { targetId: true },
      orderBy: { sortOrder: "asc" },
      take: FACE_SUMMARY_MAX_CHILDREN,
    });
    const ids = [assetId, ...children.map((c) => c.targetId)];
    const rows = await tx.faceDetection.findMany({
      where: { assetId: { in: ids } },
      select: {
        assetId: true,
        status: true,
        predictedEntityId: true,
        confirmedEntityId: true,
        predictedEntity: { select: { canonicalName: true, type: true } },
        confirmedEntity: { select: { canonicalName: true, type: true } },
      },
    });

    const self = new Map<string, FaceAppearance>();
    const inChildren = new Map<string, FaceAppearance & { assetIds: string[] }>();
    let pendingFaces = 0;
    for (const r of rows) {
      if (r.status === "pending") {
        if (r.assetId === assetId) pendingFaces++;
        continue;
      }
      const human = r.status !== "auto";
      const entityId = human ? r.confirmedEntityId : r.predictedEntityId;
      const entity = human ? r.confirmedEntity : r.predictedEntity;
      // confirmed で正解が無い = メンバー以外の人
      if (!entityId || !entity || entity.type !== "person") continue;
      if (r.assetId === assetId) {
        const a = self.get(entityId) ?? { entityId, name: entity.canonicalName, faces: 0, confirmed: false };
        a.faces++;
        a.confirmed ||= human;
        self.set(entityId, a);
      } else {
        const a = inChildren.get(entityId) ?? { entityId, name: entity.canonicalName, faces: 0, confirmed: false, assetIds: [] };
        a.faces++;
        a.confirmed ||= human;
        if (!a.assetIds.includes(r.assetId)) a.assetIds.push(r.assetId);
        inChildren.set(entityId, a);
      }
    }
    const byFaces = <T extends FaceAppearance>(list: Iterable<T>) => [...list].sort((a, b) => b.faces - a.faces);
    return {
      appearing: byFaces(self.values()),
      pendingFaces,
      appearingInChildren: byFaces(inChildren.values()),
    };
  });
}

/**
 * 登録の古い順に返す一覧 (`/faces/appearances`・`/faces/review-feed`) の続きの位置。
 * 一括取り込みでは数百件が同じ登録時刻になるので、時刻だけでは続きを取れない (#446)。形は "<createdAt の ISO8601>|<id>"
 */
export type FeedCursor = { createdAt: Date; id: string };

/** `after` を読む。無ければ null、形が違えば "invalid" */
export function parseFeedCursor(after: string | null): FeedCursor | null | "invalid" {
  if (!after) return null;
  const [iso, id] = after.split("|");
  const at = new Date(iso);
  if (!id || Number.isNaN(at.getTime())) return "invalid";
  return { createdAt: at, id };
}

/** 満杯のページなら最後の要素から次の `after` を作る。満杯でなければ null (もう無い) */
export function nextFeedCursor(page: { createdAt: Date; id: string }[], limit: number): string | null {
  const last = page[page.length - 1];
  return page.length === limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null;
}

export const APPEARANCES_DEFAULT_LIMIT = 50;
export const APPEARANCES_MAX_LIMIT = 200;
/** 本文のプレビューの長さ (Discord に流すとき用) */
const APPEARANCE_TEXT_MAX = 500;
const TEXT_TYPES_FOR_PREVIEW = ["message_body", "body"] as const;

/** 顔認識で「この人物が写っている」とみなす顔 (auto の推定と、人が見た顔の正解。pending は入れない) */
function appearingFaceWhere(entityId: string) {
  return {
    OR: [
      { status: "auto" as const, predictedEntityId: entityId },
      { status: { in: ["confirmed" as const, "rejected" as const] }, confirmedEntityId: entityId },
    ],
  };
}

/**
 * 顔認識でこの人物が写っている画像のうち、`createdAfter` 以降に登録されたもの (#395)。登録の古い順。
 * discord bot が「他のメンバーのトーク・ブログに坂井新奈が写っていたら流す」ために数分おきに叩く。
 *
 * - その人物が書き手 (`author`) の画像は除く (本人のトーク・ブログ)。親 (ブログ本文など) の書き手も見る
 * - 顔認識は登録の数分後に付くので、bot は少し前からの範囲を毎回聞き直し、流したかどうかは自分で覚える
 * - 登録時刻で切るので、モデルの版を上げて全画像を処理し直しても古い画像は出てこない
 */
export async function listFaceAppearances(
  clearance: string,
  entityId: string,
  createdAfter: Date,
  cursor: FeedCursor | null,
  limit: number
) {
  return withClearance(clearance, async (tx) => {
    const notAuthor = { entities: { none: { entityId, roleLabel: "author" } } };
    const assets = await tx.asset.findMany({
      where: {
        ...targetWhere,
        createdAt: { gte: createdAfter },
        ...(cursor
          ? { OR: [{ createdAt: { gt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { gt: cursor.id } }] }
          : {}),
        faceDetections: { some: appearingFaceWhere(entityId) },
        ...notAuthor,
        relationsAsTarget: { none: { relationType: "parent_child", source: { entities: { some: { entityId, roleLabel: "author" } } } } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit,
      select: {
        id: true,
        title: true,
        createdAt: true,
        mimeType: true,
        fileSize: true,
        thumbnailUrl: true,
        canonicalDate: true,
        entities: {
          where: { entity: { type: { in: ["person", "tag"] } } },
          select: { roleLabel: true, entity: { select: { canonicalName: true, type: true } } },
        },
        sourceRecords: { select: { sourceKind: true, url: true, publishedAt: true, metadata: true } },
        texts: { where: { textType: { in: [...TEXT_TYPES_FOR_PREVIEW] } }, select: { textType: true, content: true } },
        faceDetections: { where: appearingFaceWhere(entityId), select: { similarity: true, status: true } },
        relationsAsTarget: {
          where: { relationType: "parent_child" },
          take: 1,
          select: {
            source: {
              select: {
                id: true,
                title: true,
                sourceRecords: { select: { url: true }, take: 1 },
                texts: { where: { textType: { in: [...TEXT_TYPES_FOR_PREVIEW] } }, select: { textType: true, content: true } },
              },
            },
          },
        },
      },
    });

    const preview = (texts: { textType: string; content: string }[]) => {
      const t = texts.find((x) => x.textType === "message_body") ?? texts.find((x) => x.textType === "body");
      if (!t) return null;
      const cleaned = t.content.replace(/\{\{IMG:[a-zA-Z0-9_-]+\}\}/g, "").trim();
      if (!cleaned) return null;
      return cleaned.length > APPEARANCE_TEXT_MAX ? `${cleaned.slice(0, APPEARANCE_TEXT_MAX)}…` : cleaned;
    };

    return assets.map((a) => {
      const parent = a.relationsAsTarget[0]?.source ?? null;
      return {
        id: a.id,
        title: a.title,
        createdAt: a.createdAt,
        canonicalDate: a.canonicalDate,
        mimeType: a.mimeType,
        fileSize: a.fileSize,
        thumbnailUrl: a.thumbnailUrl,
        authors: a.entities.filter((e) => e.roleLabel === "author" && e.entity.type === "person").map((e) => e.entity.canonicalName),
        tags: a.entities.filter((e) => e.entity.type === "tag").map((e) => e.entity.canonicalName),
        faces: a.faceDetections.length,
        confirmed: a.faceDetections.some((f) => f.status !== "auto"),
        maxSimilarity: Math.max(...a.faceDetections.map((f) => f.similarity ?? 0)),
        text: preview(a.texts),
        sources: a.sourceRecords.map((s) => ({ sourceKind: s.sourceKind, url: s.url, publishedAt: s.publishedAt, metadata: s.metadata })),
        parent: parent
          ? { id: parent.id, title: parent.title, url: parent.sourceRecords[0]?.url ?? null, text: preview(parent.texts) }
          : null,
      };
    });
  });
}
