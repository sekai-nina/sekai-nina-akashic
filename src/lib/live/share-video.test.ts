// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canSaveToPhotos, isIos, MAX_SHARE_BYTES, readVideo, shareVideo } from "./share-video";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/26.5 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15";
const nav = (over: object) => vi.stubGlobal("navigator", { userAgent: IPHONE, maxTouchPoints: 5, canShare: () => true, ...over });
const body = (...chunks: number[]) => new ReadableStream({ start(c) { chunks.forEach((n) => c.enqueue(new Uint8Array(n))); c.close(); } });
const reply = (stream: ReadableStream, length: number) => vi.stubGlobal("fetch", vi.fn(async () => new Response(stream, { headers: { "content-length": String(length) } })));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("iPhone の「写真」に入れる", () => {
  it("共有に回すのは iPhone・iPad だけ。PC・Android・共有の無い端末・大きすぎる動画はダウンロード", () => {
    expect([isIos({ userAgent: IPHONE, maxTouchPoints: 5 }), isIos({ userAgent: MAC, maxTouchPoints: 5 }), isIos({ userAgent: MAC, maxTouchPoints: 0 }), isIos({ userAgent: "Android", maxTouchPoints: 5 })]).toEqual([true, true, false, false]);
    nav({});
    expect([canSaveToPhotos(MAX_SHARE_BYTES), canSaveToPhotos(MAX_SHARE_BYTES + 1)]).toEqual([true, false]);
    nav({ canShare: () => false });
    expect(canSaveToPhotos(1000)).toBe(false);
    nav({ canShare: undefined });
    expect(canSaveToPhotos(1000)).toBe(false);
  });

  it("前に読み込みの途中でページが落ちていたら、その大きさからはダウンロードにする", () => {
    nav({});
    sessionStorage.setItem("live-save-busy", "300");
    expect([canSaveToPhotos(300), canSaveToPhotos(299)]).toEqual([false, true]);
    expect(sessionStorage.getItem("live-save-busy")).toBeNull();
  });

  it("進みを出しながら読み、名前と種類のついたファイルにする。終わったら印を消す", async () => {
    reply(body(60, 9_000_000, 40), 9_000_100);
    const seen: number[] = [];
    const file = await readVideo("https://r2/x", "曲.mp4", 9_000_100, new AbortController().signal, (p) => seen.push(p));
    expect([file.name, file.type, file.size, seen[0], seen.at(-1)]).toEqual(["曲.mp4", "video/mp4", 9_000_100, 0, 100]);
    expect(sessionStorage.getItem("live-save-busy")).toBeNull();
  });

  it("途中で切れた動画・R2 のエラーは、壊れたまま渡さない", async () => {
    reply(body(50), 100);
    await expect(readVideo("https://r2/x", "a.mp4", 100, new AbortController().signal, () => {})).rejects.toThrow("途中で切れた");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 403 })));
    await expect(readVideo("https://r2/x", "a.mp4", 100, new AbortController().signal, () => {})).rejects.toThrow("403");
  });

  it("共有の結果を分ける: 選んだ・閉じた・失敗", async () => {
    const file = new File([], "a.mp4");
    const by = (name?: string) => nav({ share: async () => { if (name) throw new DOMException("x", name); } });
    const out = [];
    for (const n of [undefined, "AbortError", "DataError"]) {
      by(n);
      out.push(await shareVideo(file));
    }
    expect(out).toEqual(["shared", "cancelled", "failed"]);
  });
});
