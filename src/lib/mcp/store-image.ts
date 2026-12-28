import { createHash } from "node:crypto";
import sharp from "sharp";
import { isAboveClearance } from "@/lib/classification";
import { intakeAsset, type AssetIntakeData } from "@/lib/domain/asset-intake";
import { trashDriveFile, uploadToDrive } from "@/lib/drive";
import { safeFetch, SafeFetchError } from "@/lib/net/safe-fetch";
import { attachR2Thumbnail, findDuplicateVisibleFirst } from "./asset-files";
import { filenameFromUrl, IMAGE_FORMATS_LABEL, imageTypeOf } from "./image-import";

/** 1 枚の上限 */
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
/** 1 枚の取得 (リダイレクト込み) の上限 */
const FETCH_TIMEOUT_MS = 30_000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export type StoredImage =
  | { status: "created"; id: string; title: string; sha256: string }
  | { status: "duplicate"; id: string; title: string; sha256: string }
  /** 同じ画像があるが、頼んだ人には見えない。ID は返さない */
  | { status: "duplicate_hidden" }
  | { status: "failed"; error: string; /** 同じ頼みの中の 2 枚目 */ same?: true };

/**
 * 画像 URL 1 枚を取得 → Drive → アセット登録 → サムネイル。同じ画像 (sha256) があれば作らずに既存を返す。
 * MCP の `akashic_import_images` と、Discord の写真 (fitan/relay-photos.ts) で使う。
 */
export async function storeImageFromUrl(
  user: { id: string; clearance: string },
  input: {
    url: string;
    title: string;
    data: Omit<AssetIntakeData, "kind">;
    referer?: string | null;
    /** 同じ頼みの中で、もう取った画像 (sha256 → 何枚目か)。並行に動くので、2 つ目を作らないために見る */
    seen: Map<string, number>;
    index: number;
    /** アセットができたときの記録。サムネイルより先に呼ぶ (そのあとで落ちても残る) */
    onCreated(id: string, sha256: string): Promise<void>;
  },
): Promise<StoredImage> {
  try {
    const fetched = await safeFetch(input.url, {
      maxBytes: MAX_IMAGE_BYTES,
      timeoutMs: FETCH_TIMEOUT_MS,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "image/avif,image/webp,image/*,*/*;q=0.8",
        ...(input.referer ? { Referer: input.referer } : {}),
      },
    });
    const meta = await sharp(fetched.body).metadata().catch(() => null);
    if (!meta) return { status: "failed", error: "画像として読めませんでした" };
    const type = imageTypeOf(meta);
    if (!type) return { status: "failed", error: `対応していない形式です (${IMAGE_FORMATS_LABEL})` };

    const sha256 = createHash("sha256").update(fetched.body).digest("hex");
    const earlier = input.seen.get(sha256);
    if (earlier !== undefined) return { status: "failed", error: `images[${earlier}] と同じ画像です (2 つ目は取り込みません)`, same: true };
    input.seen.set(sha256, input.index);

    const dup = await findDuplicateVisibleFirst(sha256, user.clearance);
    if (dup) {
      if (isAboveClearance(dup.classification, user.clearance)) return { status: "duplicate_hidden" };
      return { status: "duplicate", id: dup.id, title: dup.title, sha256 };
    }

    const filename = filenameFromUrl(fetched.finalUrl, type.ext, sha256);
    const uploaded = await uploadToDrive(fetched.body, filename, type.mimeType);
    if (!uploaded) return { status: "failed", error: "Drive に保存できませんでした" };
    const asset = await intakeAsset(
      {
        ...input.data,
        title: input.title,
        kind: "image",
        storageProvider: "gdrive",
        storageUrl: uploaded.webViewLink,
        storageKey: uploaded.fileId,
        sha256,
        originalFilename: filename,
        mimeType: type.mimeType,
        fileSize: fetched.body.length,
        thumbnailUrl: uploaded.webViewLink,
      },
      user.id,
      user.clearance,
    ).catch(async (err) => {
      // アセットにならなかった実体は Drive に残さない (ゴミ箱なので 30 日は戻せる)
      await trashDriveFile(uploaded.fileId).catch((e) => console.warn("[mcp] 孤児ファイルの片付けに失敗:", e));
      throw err;
    });
    await input.onCreated(asset.id, sha256);
    await attachR2Thumbnail(asset.id, fetched.body, user.clearance);
    return { status: "created", id: asset.id, title: input.title, sha256 };
  } catch (err) {
    if (err instanceof SafeFetchError) return { status: "failed", error: err.message };
    // 署名の付いた URL をログに残さない
    console.error("[mcp] 画像を取り込めませんでした:", err instanceof Error ? err.message : err);
    return { status: "failed", error: "取り込みに失敗しました" };
  }
}
