/**
 * 動画の再生用コピーを置く、非公開の R2 バケット (docs/video-playback-design.md)。
 *
 * サムネイルのバケット (R2_BUCKET_NAME) は独自ドメインで誰にでも公開されている。動画はログインした人の
 * クリアランスで絞りたいので、公開ドメインを付けない別のバケットに置き、配るときは RLS を通して読んだ
 * アセットにだけ署名付き URL を付ける。ブラウザはその URL から R2 に直接 Range 要求するので、
 * Vercel の関数は 1 バイトも中継しない (Fast Origin Transfer に課金されない)。
 */
import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID ?? "";
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID ?? "";
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY ?? "";
const R2_VIDEO_BUCKET_NAME = process.env.R2_VIDEO_BUCKET_NAME ?? "";

/** 署名した URL が使える長さ。ビューアを開いたまま置いておいても切れにくいように長めにとる */
const SIGNED_URL_TTL_SEC = 6 * 60 * 60;
/**
 * 署名の時刻をこの幅で切り捨てる。同じ時間帯に開き直しても URL が変わらないので、
 * ブラウザのキャッシュに残った分をもう一度取らずに済む。URL は少なくとも TTL − 幅 (5 時間) は使える
 */
const SIGNING_WINDOW_SEC = 60 * 60;

let client: S3Client | null = null;

function getClient(): S3Client {
  if (!client) {
    client = new S3Client({
      region: "auto",
      endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    });
  }
  return client;
}

/** 再生用バケットが使えるか。バケット名を決めていなければ、どの動画も Drive で再生する */
export function isVideoPlaybackConfigured(): boolean {
  return !!(R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_VIDEO_BUCKET_NAME);
}

export function videoPlaybackBucket(): string {
  return R2_VIDEO_BUCKET_NAME;
}

/**
 * 再生用コピーの key。中身 (元ファイルの SHA-256) で決めるので、同じ動画が複数のアセットにあっても 1 つで済み、
 * 作り直しても同じ場所に上書きされる。SHA-256 が無い古いアセットはアセットの id を使う。
 * 音声 (スライドショーの「音声も流す」) は `audio/` の下に m4a で置く
 */
export function playbackKeyFor(asset: { id: string; sha256: string | null }, kind: "video" | "audio" = "video"): string {
  const sha = asset.sha256?.trim().toLowerCase();
  const [dir, ext] = kind === "audio" ? ["audio", "m4a"] : ["videos", "mp4"];
  return sha && /^[0-9a-f]{64}$/.test(sha) ? `${dir}/sha256/${sha}.${ext}` : `${dir}/asset/${asset.id}.${ext}`;
}

/**
 * スライドショーを PC で流すときの大きい画像 (長い辺 1920px の webp)。公開バケットのサムネイル (640px) とは別に、
 * 非公開の再生用バケットに置き、閲覧者のクリアランスで読めたアセットにだけ署名付き URL を付ける。
 * 置いたかどうかは DB に持たない (`pnpm cli:large-images` が R2 を見て足りない分だけ作る)。無ければ画面がサムネイルに戻る
 */
export function largeImageKey(assetId: string): string {
  return `images/large/${assetId}.webp`;
}

/**
 * 再生用コピーの署名付き URL。呼ぶ側は**閲覧者のクリアランスで読めたアセットにだけ**付けること
 * (`withClearance` の中で読んだ行の playbackKey を渡す)。署名は手元の計算だけで、R2 には問い合わせない
 */
export async function signPlaybackUrl(key: string | null | undefined): Promise<string | null> {
  if (!key || !isVideoPlaybackConfigured()) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const signingDate = new Date((nowSec - (nowSec % SIGNING_WINDOW_SEC)) * 1000);
  return getSignedUrl(
    getClient(),
    new GetObjectCommand({ Bucket: R2_VIDEO_BUCKET_NAME, Key: key }),
    { expiresIn: SIGNED_URL_TTL_SEC, signingDate }
  );
}

/**
 * 端末に保存するための署名付き URL。開くと再生ではなくダウンロードになる (R2 が付ける `Content-Disposition`。CORS の設定は要らない)。
 * 押したときに作り、すぐ使うものなので短くする。始まったダウンロードは、期限が過ぎても続く
 */
export async function signDownloadUrl(key: string, fileName: string): Promise<string | null> {
  if (!isVideoPlaybackConfigured()) return null;
  // filename は古いブラウザ向け。`encodeURIComponent` が残す ' ( ) * は RFC 5987 では使えない
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`);
  return getSignedUrl(
    getClient(),
    new GetObjectCommand({ Bucket: R2_VIDEO_BUCKET_NAME, Key: key, ResponseContentDisposition: `attachment; filename="live.mp4"; filename*=UTF-8''${encoded}` }),
    { expiresIn: 60 * 60 }
  );
}

/** 置いてある画像を読む (スケッチの参照にするライブ映像のコマ。1 枚 100 KB ほど)。無ければ null */
export async function readPlaybackImage(key: string): Promise<Buffer | null> {
  try {
    const res = await getClient().send(new GetObjectCommand({ Bucket: R2_VIDEO_BUCKET_NAME, Key: key }), {
      // 止まった R2 で呼び出し側の maxDuration を食い潰さない
      abortSignal: AbortSignal.timeout(30_000),
    });
    return res.Body ? Buffer.from(await res.Body.transformToByteArray()) : null;
  } catch {
    return null;
  }
}

/** 置いてある大きさ (バイト)。無ければ null */
export async function headPlaybackObject(key: string): Promise<number | null> {
  try {
    const res = await getClient().send(new HeadObjectCommand({ Bucket: R2_VIDEO_BUCKET_NAME, Key: key }));
    return res.ContentLength ?? 0;
  } catch (err) {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e.name === "NotFound" || e.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

/** 手元で作ったバイト列を再生用バケットに置く (CLI から。Vercel では使わない) */
export async function uploadPlaybackBuffer(key: string, body: Buffer, contentType: string): Promise<number> {
  await getClient().send(
    new PutObjectCommand({
      Bucket: R2_VIDEO_BUCKET_NAME,
      Key: key,
      Body: body,
      ContentLength: body.length,
      ContentType: contentType,
      CacheControl: "private, max-age=86400",
    })
  );
  return body.length;
}

/** 手元のファイルを再生用バケットに置く (CLI から。Vercel では使わない)。場面の切り抜きの表紙 (jpeg) も置く */
export async function uploadPlaybackFile(key: string, path: string, contentType = "video/mp4"): Promise<number> {
  const { size } = await stat(path);
  await getClient().send(
    new PutObjectCommand({
      Bucket: R2_VIDEO_BUCKET_NAME,
      Key: key,
      Body: createReadStream(path),
      ContentLength: size,
      ContentType: contentType,
      // 署名付き URL ごとにキャッシュされる。共有キャッシュには載せない
      CacheControl: "private, max-age=86400",
    })
  );
  return size;
}
