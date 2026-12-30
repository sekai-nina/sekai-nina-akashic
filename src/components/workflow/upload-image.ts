/**
 * スケッチの所から画像を送る (参考画像・手元の絵で共用。ブラウザー専用)。
 *
 * **Vercel の関数は本文 4.5MB までしか受け取らない。** スマホの写真は普通に超え、サーバーの
 * 処理に届く前に断られて理由が分からない。大きいものはここで縮めてから送る。
 */

/** これを超えたら縮める (上限 4.5MB に、フォームの包みのぶんの余裕を見る) */
const SEND_MAX_BYTES = 4 * 1024 * 1024;
/** 縮めるときの長辺。サーバーが置く大きさの上限と同じ */
const SHRINK_EDGE = 2048;
/** そのまま送ってよい形式。ほかは、このブラウザーで開ければ png / jpeg に直して送る */
const SENDABLE = ["image/png", "image/jpeg", "image/webp"];

const CANNOT_OPEN = "この画像を開けませんでした。PNG・JPEG・WebP で保存し直してから選んでください";

/** 送れる大きさと形式にする。できなければ、理由を書いた Error を投げる */
export async function toSendable(file: File): Promise<Blob> {
  if (file.type && !file.type.startsWith("image/")) {
    throw new Error("画像ではないファイルです。PNG・JPEG・WebP の画像を選んでください");
  }
  if (SENDABLE.includes(file.type) && file.size <= SEND_MAX_BYTES) return file;

  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) {
    // ブラウザーで開けなくてもサーバーなら読める形式 (TIFF など) がある。送れる大きさなら任せる
    if (file.size <= SEND_MAX_BYTES) return file;
    throw new Error(CANNOT_OPEN);
  }
  const scale = Math.min(1, SHRINK_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error(CANNOT_OPEN);
  // jpeg は透明を持てず黒くなるので、先に白を敷く
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const encode = (type: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // イラストの線がにじまない png を先に試し、写真のように大きくなるものだけ jpeg にする
  const png = await encode("image/png");
  if (png && png.size <= SEND_MAX_BYTES) return png;
  const jpeg = await encode("image/jpeg", 0.92);
  if (jpeg && jpeg.size <= SEND_MAX_BYTES) return jpeg;
  throw new Error("画像が大きすぎて送れませんでした。小さくしてから選んでください");
}

/** 画像を 1 枚送る。失敗は投げずに、画面にそのまま出せる日本語で返す */
export async function uploadImage<T extends object>(
  path: string,
  file: File
): Promise<({ ok: true } & T) | { ok: false; error: string }> {
  const body = new FormData();
  try {
    body.set("file", await toSendable(file), file.name);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : CANNOT_OPEN };
  }
  try {
    const res = await fetch(path, { method: "POST", body });
    const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (res.ok && json) return { ...json, ok: true };
    return {
      ok: false,
      error: json?.error ?? `サーバーで失敗しました (${res.status})。少し待ってからやり直してください`,
    };
  } catch {
    return { ok: false, error: "通信に失敗しました" };
  }
}
