import { describe, expect, it } from "vitest";
import { matchesAny, NO_VIDEO_MARK, resumeAt, videoQuery, videoSequence, viewingOrder } from "./marks";
import type { WatchVideo } from "./video";

const videos = ["a", "b", "c"].map((id) => ({ id }) as WatchVideo);
const seen = (iso: string) => ({ ...NO_VIDEO_MARK, readAt: iso });

describe("動画の印と並び", () => {
  it("並びを決めた後に見た動画は、並びから消えない", () => {
    const at = Date.parse("2026-11-10T00:00:00Z");
    const marks = { a: seen("2026-11-01T00:00:00Z"), b: seen("2026-11-11T00:00:00Z") };
    const f = { state: "unread" as const, viewpoint: "", at };
    expect(videoSequence(videos, marks, f, "b").map((v) => v.id)).toEqual(["b", "c"]);
    // 当てはまらない 1 本を開いたら、全部の並び
    expect(videoSequence(videos, marks, f, "a")).toBe(videos);
    expect(videoQuery(f)).toBe(`state=unread&at=${at}`);
    expect(videoQuery({ ...f, state: "all" })).toBe("");
  });

  it("続きは、この端末とサーバーの新しい方", () => {
    const mark = { position: 100, seenAt: "2026-11-10T00:00:00Z" };
    const t = Date.parse(mark.seenAt);
    expect(resumeAt(mark, { at: 50, t: t + 1 })).toBe(50);
    expect(resumeAt(mark, { at: 50, t: t - 1 })).toBe(100);
    expect(resumeAt(mark, { at: 50, t: 0 })).toBe(100); // 前の形の控え
    expect(resumeAt(undefined, { at: 50, t: 0 })).toBe(50);
    expect(resumeAt(mark, undefined)).toBe(100);
    expect(resumeAt(undefined, undefined)).toBe(0);
  });

  it("ライブは、まだの公演が 1 つでもあれば「まだ」、全部済んだら「済み」", () => {
    const done = { ...NO_VIDEO_MARK, done: { m: "2026-11-01T00:00:00Z" } };
    const f = (state: "all" | "undone" | "done") => ({ state, viewpoint: "m", at: 0 });
    expect(matchesAny([done, NO_VIDEO_MARK], f("undone"))).toBe(true);
    expect(matchesAny([done, NO_VIDEO_MARK], f("done"))).toBe(false);
    expect(matchesAny([done, done], f("done"))).toBe(true);
    expect(matchesAny([], f("all"))).toBe(true);
    expect(matchesAny([], f("undone"))).toBe(false);
  });

  it("見る順は古い方から。短い動画と再生できないものは後ろ、上から見るものはそのまま", () => {
    const v = (id: string, over: object = {}) => ({ id, group: "hinaai", clip: false, by: "drive", ...over }) as unknown as WatchVideo;
    const ids = (list: WatchVideo[]) => viewingOrder(list).map((x) => x.id);
    expect(ids([v("new"), v("short", { clip: true }), v("lost", { by: null }), v("old")])).toEqual(["old", "new", "short", "lost"]);
    expect(ids([v("disc1", { group: "bluray" }), v("disc2", { group: "bluray" })])).toEqual(["disc1", "disc2"]);
    expect(ids([])).toEqual([]);
  });
});
