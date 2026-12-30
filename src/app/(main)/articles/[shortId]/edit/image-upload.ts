"use client";

import { toSendable } from "@/components/workflow/upload-image";
import type { ImageJob, ImageResult } from "./image-cards";

/** 貼り付け・ドラッグの中の画像 */
export function imageFilesOf(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
}

/** 端末の画像を縮めて送り、記事用の置き場に置く */
export function imageJobOf(file: File): ImageJob {
  const preview = URL.createObjectURL(file);
  return { name: file.name || "画像", preview, run: (onProgress) => send(file, onProgress), done: () => URL.revokeObjectURL(preview) };
}

async function send(file: File, onProgress: (rate: number) => void): Promise<ImageResult> {
  let blob: Blob;
  try {
    blob = await toSendable(file);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "開けませんでした" };
  }
  const body = new FormData();
  body.set("file", blob, "image");
  // 途中で切れただけなら、1 回だけ自分で送り直す (iPhone の Safari は、しばらく使わなかったあとの最初の通信が切れることがある)
  const first = await post(body, onProgress);
  if (first !== "lost") return first;
  await new Promise((r) => setTimeout(r, 1000));
  const again = await post(body, onProgress);
  return again === "lost" ? { ok: false, error: "通信に失敗しました" } : again;
}

function post(body: FormData, onProgress: (rate: number) => void): Promise<ImageResult | "lost"> {
  // fetch では送った量が分からないので、XMLHttpRequest を使う
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/articles/images");
    xhr.responseType = "json";
    xhr.timeout = 120_000;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const json = xhr.response as { url?: string; error?: string } | null;
      resolve(xhr.status === 200 && json?.url ? { ok: true, url: json.url } : { ok: false, error: json?.error ?? "置けませんでした。少し待って、もう一度押してください" });
    };
    xhr.onerror = () => resolve("lost");
    xhr.ontimeout = () => resolve({ ok: false, error: "時間がかかりすぎました。電波のよい所で、もう一度押してください" });
    xhr.send(body);
  });
}
