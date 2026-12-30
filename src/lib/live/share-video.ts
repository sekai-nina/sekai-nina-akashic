/**
 * iPhone の「写真」に、共有の画面 (「ビデオを保存」) から動画を入れる。使えないときは null を返し、呼ぶ側がダウンロードに回す。
 * 動画は R2 からブラウザが直接読む (Vercel は通らない)。R2 の CORS の設定が要る (docs/live-songs.md)
 */

/**
 * これより大きい動画は、ダウンロードにする。共有の画面を開く瞬間に、Safari が動画の 2〜3 倍のメモリを使い
 * (シミュレーターで 450 MB の動画に最大 1.4 GB)、iPhone ではページが落ちるおそれがある
 */
export const MAX_SHARE_BYTES = 300_000_000;

/** 読み込みか共有の途中でページが落ちたときの大きさ。この端末では、これ以上の動画を共有に回さない */
const CRASH_KEY = "live-save-crashed";
const BUSY_KEY = "live-save-busy";

const store = (kind: "localStorage" | "sessionStorage") => {
  try {
    return window[kind];
  } catch {
    return null; // Cookie を断っているブラウザ
  }
};

/** iPhone・iPad か。iPad の Safari は Mac と名乗るので、指で触れる画面かも見る */
export function isIos(nav: Pick<Navigator, "userAgent" | "maxTouchPoints">): boolean {
  return /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

/** 共有の画面で「写真」に入れられるか。PC と Android はダウンロードのまま */
export function canSaveToPhotos(bytes: number): boolean {
  if (!isIos(navigator) || typeof navigator.canShare !== "function") return false;
  noteCrash();
  if (bytes > MAX_SHARE_BYTES || bytes >= Number(store("localStorage")?.getItem(CRASH_KEY) ?? Infinity)) return false;
  return navigator.canShare({ files: [new File([], "a.mp4", { type: "video/mp4" })] });
}

/** 前の読み込みが終わりも中止もせずに消えていたら、ページが落ちたとみなして大きさを覚える */
function noteCrash() {
  const busy = store("sessionStorage")?.getItem(BUSY_KEY);
  if (!busy) return;
  store("sessionStorage")?.removeItem(BUSY_KEY);
  store("localStorage")?.setItem(CRASH_KEY, busy);
}

/** `work` の間にページが落ちたことが、次に開いたときに分かるようにする。自分で読み込み直した・閉じたのは数えない */
async function watched<T>(bytes: number, work: () => Promise<T>): Promise<T> {
  const clear = () => store("sessionStorage")?.removeItem(BUSY_KEY);
  store("sessionStorage")?.setItem(BUSY_KEY, String(bytes));
  window.addEventListener("pagehide", clear);
  try {
    return await work();
  } finally {
    clear();
    window.removeEventListener("pagehide", clear);
  }
}

/** 動画を読み込んで、共有に渡せる形にする。`onProgress` は 0〜100。中止は `signal` */
export async function readVideo(url: string, fileName: string, bytes: number, signal: AbortSignal, onProgress: (percent: number) => void): Promise<File> {
  return watched(bytes, async () => {
    const res = await fetch(url, { signal, credentials: "omit" });
    if (!res.ok || !res.body) throw new Error(`動画を読めない (${res.status})`);
    const total = Number(res.headers.get("content-length")) || bytes;
    const reader = res.body.getReader();
    // 少しずつ Blob に移して、ページのメモリに溜めない
    const parts: Blob[] = [];
    let chunk: BlobPart[] = [];
    let size = 0;
    let read = 0;
    let shown = -1;
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        chunk.push(value);
        size += value.length;
        read += value.length;
      }
      if (done || size >= 8_000_000) {
        parts.push(new Blob(chunk));
        chunk = [];
        size = 0;
      }
      const percent = Math.min(100, Math.floor((read / total) * 100));
      if (percent !== shown) onProgress((shown = percent));
      if (done) break;
    }
    if (read < total) throw new Error("動画が途中で切れた");
    return new File(parts, fileName, { type: "video/mp4" });
  });
}

/** 共有の画面を開く。Safari は押した直後にしか開かせないので、読み込みが終わったあと、もう 1 回押してもらって呼ぶ */
export async function shareVideo(file: File): Promise<"shared" | "cancelled" | "failed"> {
  try {
    await watched(file.size, () => navigator.share({ files: [file] }));
    return "shared";
  } catch (e) {
    return (e as Error).name === "AbortError" ? "cancelled" : "failed";
  }
}
