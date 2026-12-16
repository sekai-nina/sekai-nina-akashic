import { google } from "googleapis";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { createWriteStream } from "fs";

interface DriveUploadResult {
  fileId: string;
  webViewLink: string;
  directUrl: string;
}

function getAuth() {
  // OAuth2 方式（個人ドライブ向け）
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;

  if (clientId && clientSecret && refreshToken) {
    const oauth2Client = new google.auth.OAuth2(clientId, clientSecret);
    oauth2Client.setCredentials({ refresh_token: refreshToken });
    return oauth2Client;
  }

  // サービスアカウント方式（共有ドライブ向け、フォールバック）
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (json) {
    try {
      const credentials = JSON.parse(json);
      return new google.auth.GoogleAuth({
        credentials,
        scopes: ["https://www.googleapis.com/auth/drive.file"],
      });
    } catch {
      console.error("Failed to parse GOOGLE_SERVICE_ACCOUNT_JSON");
    }
  }

  return null;
}

export function isDriveEnabled(): boolean {
  const hasOAuth = !!(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_REFRESH_TOKEN &&
    process.env.GOOGLE_DRIVE_FOLDER_ID
  );
  const hasServiceAccount = !!(
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON &&
    process.env.GOOGLE_DRIVE_FOLDER_ID
  );
  return hasOAuth || hasServiceAccount;
}

/** 場面素材は公開権限を付けない。公開フォルダからの権限継承も避ける。 */
export async function isPrivateSceneFolder(folderId: string): Promise<boolean> {
  const auth = getAuth();
  if (!auth) return false;
  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  const result = await drive.files.get({ fileId: folderId, fields: "mimeType,trashed,permissions(type)", supportsAllDrives: true });
  const permissions = result.data.permissions;
  return result.data.mimeType === "application/vnd.google-apps.folder" && result.data.trashed !== true &&
    Array.isArray(permissions) && permissions.length > 0 && permissions.every((p) => p.type === "user" || p.type === "group");
}

/**
 * テキストコンテンツを .txt ファイルとしてDriveにバックアップする。
 * レスポンスをブロックしないよう、呼び出し側で .catch() して使う想定。
 */
export async function backupTextToDrive(
  assetId: string,
  textType: string,
  content: string
): Promise<DriveUploadResult | null> {
  if (!isDriveEnabled()) return null;
  const filename = `${assetId}_${textType}_${Date.now()}.txt`;
  const buffer = Buffer.from(content, "utf-8");
  return uploadToDrive(buffer, filename, "text/plain");
}

/**
 * アセットのフルデータをJSONとしてDriveの akashic-backup/ にバックアップする。
 * 同名ファイルがあれば上書き（削除して再作成）。
 * 呼び出し側で .catch() して非同期で使う想定。
 */
export async function backupAssetToDrive(assetId: string): Promise<void> {
  if (!isDriveEnabled()) return;

  // 動的インポートでPrismaの循環依存を回避
  // バックアップは全行見える必要があるので prismaInternal (RLS バイパス) を使う。
  // 素の prisma だと app.clearance 未設定で Asset が無言で 0 行になり、
  // 例外にもならないまま「バックアップしたつもり」で終わる。
  const { prismaInternal } = await import("@/lib/db");

  const asset = await prismaInternal.asset.findUnique({
    where: { id: assetId },
    include: {
      texts: true,
      entities: { include: { entity: true } },
      sourceRecords: true,
      annotations: true,
      dossierItems: true,
    },
  });
  if (!asset) {
    console.error(`[drive] バックアップ対象のアセットが見つかりません: ${assetId}`);
    return;
  }

  const rootFolderId = process.env.GOOGLE_DRIVE_FOLDER_ID;
  if (!rootFolderId) {
    console.error("[drive] GOOGLE_DRIVE_FOLDER_ID が未設定です");
    return;
  }

  const backupFolderId = await getOrCreateDriveFolder(rootFolderId, "akashic-backup");
  if (!backupFolderId) {
    console.error("[drive] akashic-backup フォルダを作成/取得できません");
    return;
  }

  // 既存ファイルがあれば削除
  const auth = getAuth();
  if (!auth) {
    console.error("[drive] 認証情報を取得できません");
    return;
  }
  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  const filename = `${assetId}.json`;
  const existing = await drive.files.list({
    q: `name='${filename}' and '${backupFolderId}' in parents and trashed=false`,
    fields: "files(id)",
    supportsAllDrives: true,
  });
  for (const f of existing.data.files ?? []) {
    if (f.id) {
      await drive.files.delete({ fileId: f.id, supportsAllDrives: true }).catch(() => {});
    }
  }

  const json = JSON.stringify(asset, null, 2);
  await uploadToFolder(backupFolderId, Buffer.from(json, "utf-8"), filename, "application/json");
}

/**
 * 指定フォルダ内にサブフォルダを作成（または既存を返す）する。
 */
export async function getOrCreateDriveFolder(
  parentFolderId: string,
  folderName: string
): Promise<string | null> {
  const auth = getAuth();
  if (!auth) return null;

  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });

  // 既存フォルダを検索
  const query = `name='${folderName}' and '${parentFolderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const list = await drive.files.list({
    q: query,
    fields: "files(id)",
    supportsAllDrives: true,
  });

  if (list.data.files && list.data.files.length > 0) {
    return list.data.files[0].id!;
  }

  // 作成
  const res = await drive.files.create({
    requestBody: {
      name: folderName,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentFolderId],
    },
    fields: "id",
    supportsAllDrives: true,
  });

  return res.data.id ?? null;
}

/**
 * Driveからファイルのバイナリをダウンロードする。
 * `timeoutMs` を渡すとその時間で打ち切る (cron が maxDuration を超えないように)。
 */
export async function downloadFromDrive(fileId: string, opts: { timeoutMs?: number } = {}): Promise<Buffer | null> {
  const auth = getAuth();
  if (!auth) return null;

  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  const res = await drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    { responseType: "arraybuffer", ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}) }
  );
  return Buffer.from(res.data as ArrayBuffer);
}

/**
 * Drive のファイルを手元のファイルに書き出す (メモリに載せない)。手元で回す CLI 用で、Vercel では使わない
 * (関数が中継すると Fast Origin Transfer に課金される。docs/performance.md)
 */
export async function downloadDriveFileToPath(fileId: string, path: string): Promise<void> {
  const auth = getAuth();
  if (!auth) throw new Error("Drive の認証情報がありません");
  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  const res = await drive.files.get({ fileId, alt: "media", supportsAllDrives: true }, { responseType: "stream" });
  await pipeline(res.data as Readable, createWriteStream(path));
}

/**
 * Drive のファイルの一部 (start〜end バイト目、両端を含む) をダウンロードする (#403)。
 * Vercel の応答上限 (4.5 MB) を超える動画を、顔認識のワーカーが小分けに取るために使う。
 * `total` は Content-Range から読んだファイル全体の大きさ (読めなければ null)
 */
export async function downloadRangeFromDrive(
  fileId: string,
  start: number,
  end: number,
  opts: { timeoutMs?: number } = {}
): Promise<{ body: Buffer; total: number | null } | null> {
  const auth = getAuth();
  if (!auth) return null;

  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  const res = await drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    {
      responseType: "arraybuffer",
      headers: { Range: `bytes=${start}-${end}` },
      ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
    }
  );
  const contentRange = String((res.headers as Record<string, unknown>)?.["content-range"] ?? "");
  const total = /\/(\d+)$/.exec(contentRange)?.[1];
  return { body: Buffer.from(res.data as ArrayBuffer), total: total ? Number(total) : null };
}

/** R2 のギャラリーサムネイル幅 (src/lib/thumbnails の GALLERY_WIDTH) に合わせている */
const GALLERY_THUMBNAIL_WIDTH = 640;

/**
 * サムネイル取得はあくまで付加的な処理で、取れなければ後から CLI で埋められる。
 * アップロード応答をブロックし続けないよう短めで打ち切る。
 */
const DRIVE_THUMBNAIL_TIMEOUT_MS = 5_000;

/**
 * thumbnailLink の末尾のサイズ指定子を差し替える。
 * `=s220` のほか、クロップ付きの `=s220-c` 形式も返りうる（修飾子は保持する）。
 */
function resizeThumbnailLink(link: string, size: number): string {
  return link.replace(/=s\d+(-[a-z0-9-]*)?$/i, (_m, modifier: string | undefined) =>
    `=s${size}${modifier ?? ""}`
  );
}

/**
 * Drive が自動生成したサムネイル画像を取得する。
 *
 * 動画アセットの `storageKey` は mp4 本体の fileId なので、`downloadFromDrive` で
 * 取れるのは動画バイナリであって画像ではない。動画のサムネイルを得る唯一の安価な
 * 手段がこの `thumbnailLink`（動画本体をダウンロードせずに済む）。
 *
 * サイズ指定子を差し替えて要求できるが、元サムネの解像度が上限なので拡大はされない
 * （最大辺 640 に収まる。実測では 640x360 が最頻）。
 * Drive のサムネイル生成は非同期のため、アップロード直後は `hasThumbnail: false`
 * になりうる。取得できない場合・タイムアウトした場合は null を返すので、
 * 呼び出し側で握りつぶしてよい。
 */
export async function fetchDriveThumbnail(
  fileId: string,
  size = GALLERY_THUMBNAIL_WIDTH,
  timeoutMs = DRIVE_THUMBNAIL_TIMEOUT_MS
): Promise<Buffer | null> {
  const auth = getAuth();
  if (!auth) return null;

  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  const meta = await drive.files.get(
    { fileId, fields: "hasThumbnail,thumbnailLink", supportsAllDrives: true },
    { timeout: timeoutMs }
  );
  if (!meta.data.hasThumbnail || !meta.data.thumbnailLink) return null;

  const res = await fetch(resizeThumbnailLink(meta.data.thumbnailLink, size), {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

/**
 * 指定フォルダにファイルをアップロードする（フォルダID指定版）。
 */
export async function uploadToFolder(
  folderId: string,
  buffer: Buffer,
  filename: string,
  mimeType: string
): Promise<DriveUploadResult | null> {
  const auth = getAuth();
  if (!auth) return null;

  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });

  const stream = new Readable();
  stream.push(buffer);
  stream.push(null);

  const res = await drive.files.create({
    requestBody: {
      name: filename,
      parents: [folderId],
    },
    media: { mimeType, body: stream },
    fields: "id, webViewLink",
    supportsAllDrives: true,
  });

  if (!res.data.id) return null;

  return {
    fileId: res.data.id,
    webViewLink: res.data.webViewLink || `https://drive.google.com/file/d/${res.data.id}/view`,
    directUrl: `https://drive.google.com/uc?export=view&id=${res.data.id}`,
  };
}

/**
 * Google Drive の resumable upload セッションを開始し、アップロード URL を返す。
 * クライアントはこの URL に直接ファイルを PUT する（Vercel のボディサイズ制限を回避）。
 */
export async function createResumableUploadSession(
  filename: string,
  mimeType: string,
  folderIdOverride?: string,
  /**
   * ファイルに付ける appProperties (このアプリからしか見えないキー値)。
   * 完了時に「誰が何を上げると宣言したファイルか」を確かめるのに使う (MCP の upload ツール)
   */
  appProperties?: Record<string, string>
): Promise<string | null> {
  const auth = getAuth();
  // 番組ごとに保存先フォルダを分けたい場合は folderIdOverride を渡す（省略時は既定フォルダ）
  const folderId = folderIdOverride || process.env.GOOGLE_DRIVE_FOLDER_ID;
  if (!auth || !folderId) return null;

  // アクセストークンを取得
  let accessToken: string | null | undefined;
  if ("getAccessToken" in auth) {
    const result = await (
      auth as { getAccessToken: () => Promise<{ token?: string | null }> }
    ).getAccessToken();
    accessToken = result.token;
  } else {
    const client = await (
      auth as { getClient: () => Promise<{ getAccessToken: () => Promise<{ token?: string | null }> }> }
    ).getClient();
    const result = await client.getAccessToken();
    accessToken = result.token;
  }

  if (!accessToken) throw new Error("Failed to obtain access token");

  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: filename,
        parents: [folderId],
        // PUT 側が Content-Type を付け忘れても (Shortcuts は octet-stream で送ることがある)
        // Drive 上の MIME が正しくなるように、メタデータにも入れておく
        mimeType,
        ...(appProperties ? { appProperties } : {}),
      }),
    }
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `Failed to initiate resumable upload: ${res.status} ${text}`
    );
  }

  return res.headers.get("location");
}

/**
 * Drive のファイルをゴミ箱に入れる (30 日は戻せる。完全削除はしない)。
 *
 * iPad ワーカーが resumable 経路で上げた実体が既存と重複していたときに、フォルダに孤児を
 * 残さないための後始末。失敗しても呼び出し側は握りつぶしてよい。
 */
export async function trashDriveFile(fileId: string): Promise<void> {
  const auth = getAuth();
  if (!auth) return;
  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  await drive.files.update({ fileId, requestBody: { trashed: true }, supportsAllDrives: true });
}

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  /** Drive が計算した SHA256 (hex)。大きなファイルを落とさずに重複判定に使える */
  sha256: string | null;
  parents: string[];
  createdTime: Date | null;
  trashed: boolean;
  appProperties: Record<string, string>;
}

/**
 * ファイルのメタデータだけ読む (実体は落とさない)。無ければ null。
 * `sha256Checksum` は Drive 側で計算済みの値。resumable 経路の直後でも入っている。
 */
/**
 * 動画の長さ (秒) を Drive の videoMediaMetadata から読む。ダウンロードはしない。
 * - 数値: 長さ
 * - "missing": Drive が長さを持っていない (処理待ち・作れない形式) か、ファイルが無い (404)
 * 一時的な失敗 (5xx / 429 / 通信) は throw するので、呼び出し側は回数に数えない
 */
export async function getDriveVideoDuration(fileId: string): Promise<number | "missing"> {
  const auth = getAuth();
  if (!auth) throw new Error("Drive の認証情報がありません");
  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  try {
    const res = await drive.files.get({ fileId, fields: "videoMediaMetadata(durationMillis)", supportsAllDrives: true });
    const ms = Number(res.data.videoMediaMetadata?.durationMillis);
    return Number.isFinite(ms) && ms > 0 ? ms / 1000 : "missing";
  } catch (err) {
    const e = err as { status?: number; code?: number | string };
    if (e.status === 404 || e.code === 404 || e.code === "404") return "missing";
    throw err;
  }
}

export async function getDriveFileMeta(fileId: string): Promise<DriveFileMeta | null> {
  const auth = getAuth();
  if (!auth) return null;
  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });
  try {
    const res = await drive.files.get({
      fileId,
      fields: "id,name,mimeType,size,sha256Checksum,parents,createdTime,trashed,appProperties",
      supportsAllDrives: true,
    });
    const d = res.data;
    if (!d.id) return null;
    return {
      id: d.id,
      name: d.name ?? "",
      mimeType: d.mimeType ?? "",
      size: d.size != null ? Number(d.size) : null,
      sha256: d.sha256Checksum ?? null,
      parents: d.parents ?? [],
      createdTime: d.createdTime ? new Date(d.createdTime) : null,
      trashed: d.trashed === true,
      appProperties: (d.appProperties as Record<string, string> | null | undefined) ?? {},
    };
  } catch (err) {
    // gaxios は HTTP ステータスを status に、JSON 本文の error.code を code に入れる
    const e = err as { status?: number; code?: number | string };
    if (e.status === 404 || e.code === 404 || e.code === "404") return null;
    throw err;
  }
}

/**
 * Drive にアップロード済みのファイルに公開権限を付与し、メタデータを返す。
 */
export async function finalizeDriveUpload(
  fileId: string
): Promise<DriveUploadResult> {
  const auth = getAuth();
  if (!auth)
    throw new Error("Drive not configured");

  const drive = google.drive({
    version: "v3",
    auth: auth as Parameters<typeof google.drive>[0]["auth"],
  });

  const file = await drive.files.get({
    fileId,
    fields: "id, webViewLink",
    supportsAllDrives: true,
  });

  try {
    await drive.permissions.create({
      fileId,
      requestBody: { role: "reader", type: "anyone" },
      supportsAllDrives: true,
    });
  } catch (err) {
    console.warn("Could not set public permission:", err);
  }

  return {
    fileId,
    webViewLink:
      file.data.webViewLink ||
      `https://drive.google.com/file/d/${fileId}/view`,
    directUrl: `https://drive.google.com/uc?export=view&id=${fileId}`,
  };
}

export async function uploadToDrive(
  buffer: Buffer,
  filename: string,
  mimeType: string
): Promise<DriveUploadResult | null> {
  const auth = getAuth();
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID;
  if (!auth || !folderId) return null;

  const drive = google.drive({ version: "v3", auth: auth as Parameters<typeof google.drive>[0]["auth"] });

  const stream = new Readable();
  stream.push(buffer);
  stream.push(null);

  const res = await drive.files.create({
    requestBody: {
      name: filename,
      parents: [folderId],
    },
    media: {
      mimeType,
      body: stream,
    },
    fields: "id, webViewLink",
    supportsAllDrives: true,
  });

  if (!res.data.id) return null;

  // Make it accessible via link
  try {
    await drive.permissions.create({
      fileId: res.data.id,
      requestBody: {
        role: "reader",
        type: "anyone",
      },
      supportsAllDrives: true,
    });
  } catch (err) {
    console.warn("Could not set public permission:", err);
  }

  const fileId = res.data.id;
  return {
    fileId,
    webViewLink: res.data.webViewLink || `https://drive.google.com/file/d/${fileId}/view`,
    directUrl: `https://drive.google.com/uc?export=view&id=${fileId}`,
  };
}
