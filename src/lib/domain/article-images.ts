/**
 * 記事の本文に入れる画像を、公開用の R2 の `articles/` の下に置く (`docs/article-studio-design.md` の「本文の画像」)。
 *
 * - 素材から: `articles/a/<アセットの ID>/<中身のハッシュ>.webp`。端末から: `articles/u/<乱数>.webp`
 * - **置いた時点で、URL を知っている人は誰でも見られる。** 入れてよい素材かは、ここ (置く前) と公開の直前
 *   (`article-image-stop.ts`) の両方で確かめる
 * - いつも作り直して置くので、写真の位置情報・撮影日時・機種は残らない。長い辺は 1600px まで
 */
import { createHash, randomBytes } from "node:crypto";
import type { ClearanceLevel, SourceKind } from "@prisma/client";
import sharp from "sharp";
import { withClearance, withSession } from "@/lib/db";
import { isTalk, type ArticleAssetInput } from "@/lib/article-workflow/render";
import { downloadFromDrive, isDriveEnabled } from "@/lib/drive";
import { MAX_INPUT_PIXELS } from "@/lib/meetgreet/sketch";
import { isR2Configured, uploadToR2 } from "@/lib/r2";
import { search } from "@/lib/search";
import { WorkflowInputError, type ActingUser } from "./article-workflow";

const LONG_SIDE = 1600;
/** エディタに出す小さい絵 */
const SMALL_SIDE = 640;
/** SVG は絵の中にプログラムやほかのサイトの画像を持てるので受けない */
const FORMATS = new Set(["jpeg", "png", "webp", "gif", "avif", "tiff", "heif"]);

/** 出典の種類は other だが、トークではないもの (ゲームのカード) */
const NOT_TALK_PUBLISHERS = new Set(["ひなこい", "UNI'S ON AIR"]);

export const CHECKED_ASSET_SELECT = {
  id: true,
  kind: true,
  title: true,
  classification: true,
  sourceRecords: { select: { sourceKind: true, title: true, url: true, publisher: true } },
  texts: { where: { textType: "message_body" }, select: { id: true }, take: 1 },
} as const;

interface CheckedAsset {
  kind: string;
  title: string;
  classification: ClearanceLevel;
  sourceRecords: { sourceKind: SourceKind; title: string; url: string | null; publisher: string | null }[];
  texts: { id: string }[];
}

/** 記事に入れられない素材なら、その理由。出典が 1 つでもトークなら断る。出典の種類が other のものは、ゲームのカードと分かるもの以外トークとして扱う */
export function imageRefusal(asset: CheckedAsset): string | null {
  if (asset.classification !== "public" && asset.classification !== "internal") return "限定・極秘の素材は入れられません";
  if (asset.kind !== "image") return "画像ではない素材は入れられません";
  const talk =
    asset.texts.length > 0 ||
    (asset.sourceRecords.length ? asset.sourceRecords : [null]).some((s) => {
      if (s?.sourceKind === "other" && NOT_TALK_PUBLISHERS.has(s.publisher ?? "") && !asset.title.includes("トーク")) return false;
      const source = s && { kind: s.sourceKind, title: s.title, url: s.url, publishedAt: null };
      return asset.title.includes("トーク") || (s && s.sourceKind !== "url" && s.title.includes("トーク")) || isTalk({ title: asset.title, source } as ArticleAssetInput);
    });
  return talk ? "トークの画像は入れられません" : null;
}

/** 説明の初めの文。公開のページから来た素材だけ、引用元のリンクを書く (Drive や Discord の場所は書かない) */
export function imageCredit(asset: Pick<CheckedAsset, "title" | "sourceRecords">): string {
  const s = asset.sourceRecords.find((r) => r.sourceKind === "url" && r.url && /^https?:\/\//.test(r.url) && !/^https?:\/\/(cdn|media)\.discordapp\./.test(r.url));
  if (!s) return "";
  const title = (s.title || asset.title).replace(/\s*\(\d+\/\d+\)\s*$/, "").replace(/[[\]*<>]/g, "").trim();
  const url = s.url!.replace(/[\s()<>*]/g, (c) => encodeURIComponent(c).replace(/[()*]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`));
  return `引用：[${title || "出典"}](${url})`;
}

/** 向きを直し、縮めて webp にする。元の色・位置情報などの付け足しは引き継がない */
export async function makeArticleImages(bytes: Buffer): Promise<{ full: Buffer; small: Buffer }> {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(bytes, { limitInputPixels: false }).metadata();
  } catch {
    throw new WorkflowInputError("画像として読めませんでした。JPEG か PNG で保存し直してから選んでください");
  }
  if (!FORMATS.has(meta.format ?? "")) throw new WorkflowInputError("この形式の画像は入れられません。JPEG か PNG で保存し直してから選んでください");
  if ((meta.width ?? 0) * (meta.height ?? 0) > MAX_INPUT_PIXELS) throw new WorkflowInputError("画像の縦横が大きすぎます。小さくしてから選んでください");
  const make = (side: number, quality: number) =>
    sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(side, side, { fit: "inside", withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
  try {
    const [full, small] = await Promise.all([make(LONG_SIDE, 82), make(SMALL_SIDE, 75)]);
    return { full, small };
  } catch {
    // 見出しは読めても中身を開けない形式 (iPhone の HEIC を PC の Chrome から送ったときなど)
    throw new WorkflowInputError("この写真の形式は、このブラウザーから入れられません。iPhone か Safari から入れるか、JPEG に直してから選んでください");
  }
}

async function put(path: string, { full, small }: { full: Buffer; small: Buffer }): Promise<string> {
  if (!isR2Configured()) throw new WorkflowInputError("画像の置き場が設定されていません");
  const [url] = await Promise.all([uploadToR2(`${path}.webp`, full, "image/webp"), uploadToR2(`${path}-s.webp`, small, "image/webp")]);
  return url;
}

/** 端末の写真を置く。素材には登録しない (その記事だけで使う) */
export async function placeDeviceImage(bytes: Buffer): Promise<string> {
  return put(`articles/u/${randomBytes(16).toString("hex")}`, await makeArticleImages(bytes));
}

/** 素材の画像の写しを置く。見えない・入れられない素材は断る */
export async function placeAssetImage(user: ActingUser, assetId: string): Promise<{ url: string; caption: string }> {
  const asset = await withClearance(user.clearance, (tx) =>
    tx.asset.findUnique({ where: { id: assetId }, select: { ...CHECKED_ASSET_SELECT, storageProvider: true, storageKey: true, thumbnailUrl: true } }),
  );
  if (!asset) throw new WorkflowInputError("素材が見つかりません");
  const refused = imageRefusal(asset);
  if (refused) throw new WorkflowInputError(refused);
  const bytes = await originalOf(asset);
  if (!bytes) throw new WorkflowInputError("元の画像を取れませんでした。少し待って、もう一度押してください");
  const images = await makeArticleImages(bytes);
  const hash = createHash("sha256").update(images.full).digest("hex").slice(0, 16);
  return { url: await put(`articles/a/${assetId}/${hash}`, images), caption: imageCredit(asset) };
}

async function originalOf(asset: { storageProvider: string; storageKey: string | null; thumbnailUrl: string | null }): Promise<Buffer | null> {
  if (asset.storageProvider === "gdrive" && asset.storageKey && isDriveEnabled()) return downloadFromDrive(asset.storageKey).catch(() => null);
  // Drive に元が無い素材は、R2 の画像 (640px) だけがある
  if (!asset.thumbnailUrl || !/^https?:\/\//.test(asset.thumbnailUrl)) return null;
  const res = await fetch(asset.thumbnailUrl).catch(() => null);
  return res?.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

export interface ImageChoice {
  assetId: string;
  title: string;
  date: string | null;
  thumbnailUrl: string | null;
  /** 入れられない理由。あれば選べない */
  refusal: string | null;
}

const PER_PAGE = 24;

/** 「素材から」に並べる画像。語が無ければ、その企画の素材 (企画の並び順) */
export async function listImageChoices(user: ActingUser, input: { dossierId?: string | null; q: string; page: number }): Promise<{ items: ImageChoice[]; hasMore: boolean }> {
  let ids: string[];
  let hasMore = false;
  if (input.q) {
    const found = await search({ q: input.q, kind: "image", page: input.page, perPage: PER_PAGE }, user.clearance);
    ids = found.items.map((i) => i.assetId);
    hasMore = input.page * PER_PAGE < found.total;
  } else if (input.dossierId) {
    const rows = await withSession(user, (tx) =>
      tx.dossierItem.findMany({ where: { dossierId: input.dossierId!, asset: { kind: "image" } }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { assetId: true } }),
    );
    ids = rows.flatMap((r) => r.assetId ?? []);
  } else return { items: [], hasMore: false };
  ids = [...new Set(ids)];
  if (!input.q) {
    hasMore = input.page * PER_PAGE < ids.length;
    ids = ids.slice((input.page - 1) * PER_PAGE, input.page * PER_PAGE);
  }
  if (!ids.length) return { items: [], hasMore };
  const assets = await withClearance(user.clearance, (tx) =>
    tx.asset.findMany({ where: { id: { in: ids } }, select: { ...CHECKED_ASSET_SELECT, thumbnailUrl: true, canonicalDate: true } }),
  );
  const byId = new Map(assets.map((a) => [a.id, a]));
  return {
    hasMore,
    items: ids.flatMap((id) => {
      const a = byId.get(id);
      return a ? [{ assetId: id, title: a.title, date: a.canonicalDate?.toISOString().slice(0, 10) ?? null, thumbnailUrl: a.thumbnailUrl, refusal: imageRefusal(a) }] : [];
    }),
  };
}
