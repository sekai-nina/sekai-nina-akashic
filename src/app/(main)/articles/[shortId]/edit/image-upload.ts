"use client";

import { toSendable } from "@/components/workflow/upload-image";
import type { ImageJob, ImageResult } from "./image-cards";

/** 貼り付け・ドラッグの中の画像 */
export function imageFilesOf(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
}

/** 端末の画像を縮めて送り、記事用の置き場に置く */
export function imageJobOf(file: File): ImageJob {
  return { name: file.name || "画像", preview: URL.createObjectURL(file), run: (onProgress) => send(file, onProgress) };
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
    xhr.onerror = xhr.ontimeout = () => resolve({ ok: false, error: "通信に失敗しました" });
    xhr.send(body);
  });
}
