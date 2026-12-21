/**
 * 作業台の「見返す」(動画を作業台の中で再生し、時刻に印を付けて出典にする) の純粋な部品。
 * 再生の出どころ (YouTube / 再生用コピー / Drive) の判定と、時刻の書式・時刻付きの URL
 */

const YT_ID = /^[A-Za-z0-9_-]{11}$/;

/** YouTube の URL から動画 ID を取る (watch?v= / youtu.be / shorts / embed / live)。違えば null */
export function youtubeId(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.split("/")[1] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else {
      const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
      id = m?.[1] ?? null;
    }
  }
  return id && YT_ID.test(id) ? id : null;
}

/** その時刻から始まる YouTube の URL (出典に載せる) */
export function youtubeTimeUrl(id: string, sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return s > 0 ? `https://www.youtube.com/watch?v=${id}&t=${s}s` : `https://www.youtube.com/watch?v=${id}`;
}

/** 12:34 / 1:02:03 */
export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** 「12:34」「1:02:03」「754」を秒に。読めなければ null */
export function parseTime(text: string): number | null {
  const t = text.trim().replace(/：/g, ":");
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  const parts = t.split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const nums = parts.map(Number);
  if (nums.slice(1).some((n) => n >= 60)) return null;
  return nums.reduce((acc, n) => acc * 60 + n, 0);
}

/** 作業台で見返せるか。YouTube の URL がある・動画か音声のアセット */
export type WatchKind = "youtube" | "file";

export function watchKindOf(asset: { kind: string; url?: string | null }): WatchKind | null {
  if (youtubeId(asset.url)) return "youtube";
  if (asset.kind === "video" || asset.kind === "audio") return "file";
  return null;
}

/** 時刻の印の出典の抜粋 (同じ時刻の印は同じ出典を指す) */
export function markExcerpt(sec: number, text: string): string {
  const body = text.trim();
  return body ? `[${formatTime(sec)}] ${body}` : `[${formatTime(sec)}]`;
}
