import { describe, expect, it } from "vitest";
import { decideAudioPlan, decidePlan, ffmpegArgs, ffmpegAudioArgs, parseProbe, type ProbeResult } from "./plan";

const base: ProbeResult = {
  videoCodec: "h264",
  videoProfile: "High",
  pixFmt: "yuv420p",
  width: 720,
  height: 1280,
  audioCodec: "aac",
  bitRate: 2_000_000,
};

describe("parseProbe", () => {
  it("映像と音声の流れを読み、カバー画像は映像として数えない", () => {
    const p = parseProbe({
      streams: [
        { codec_type: "video", codec_name: "mjpeg", width: 300, height: 300, disposition: { attached_pic: 1 } },
        { codec_type: "video", codec_name: "hevc", profile: "Main", pix_fmt: "yuv420p", width: 1920, height: 1080 },
        { codec_type: "audio", codec_name: "aac" },
      ],
      format: { bit_rate: "5000000" },
    });
    expect(p).toEqual({
      videoCodec: "hevc",
      videoProfile: "Main",
      pixFmt: "yuv420p",
      width: 1920,
      height: 1080,
      audioCodec: "aac",
      bitRate: 5_000_000,
    });
  });

  it("壊れた出力でも落ちない", () => {
    expect(parseProbe(null).videoCodec).toBeNull();
    expect(parseProbe({ streams: [{ codec_type: "audio", codec_name: "mp3" }] }).videoCodec).toBeNull();
  });
});

describe("decidePlan", () => {
  it("H.264 / AAC の 720p 以下はそのまま詰め直す", () => {
    expect(decidePlan(base).kind).toBe("copy");
    expect(decidePlan({ ...base, audioCodec: null }).kind).toBe("copy");
    expect(decidePlan({ ...base, bitRate: null }).kind).toBe("copy");
  });

  it("HEVC・1080p・高ビットレート・10bit・AAC 以外の音声は作り直す", () => {
    expect(decidePlan({ ...base, videoCodec: "hevc" }).kind).toBe("transcode");
    expect(decidePlan({ ...base, width: 1080, height: 1920 }).kind).toBe("transcode");
    expect(decidePlan({ ...base, bitRate: 8_000_000 }).kind).toBe("transcode");
    expect(decidePlan({ ...base, videoProfile: "High 10", pixFmt: "yuv420p10le" }).kind).toBe("transcode");
    expect(decidePlan({ ...base, audioCodec: "opus" }).kind).toBe("transcode");
    expect(decidePlan({ ...base, width: null, height: null }).kind).toBe("transcode");
  });

  it("映像が無ければ置かない", () => {
    expect(decidePlan({ ...base, videoCodec: null }).kind).toBe("skip");
  });
});

describe("ffmpegArgs", () => {
  it("どちらも faststart の mp4 にする", () => {
    for (const plan of [decidePlan(base), decidePlan({ ...base, videoCodec: "hevc" })]) {
      const args = ffmpegArgs(plan, "in.mov", "out.mp4");
      expect(args.slice(-5)).toEqual(["-movflags", "+faststart", "-f", "mp4", "out.mp4"]);
      expect(args).toContain("in.mov");
    }
  });

  it("詰め直しは再エンコードしない。作り直しは H.264 / AAC で長い辺を 1280 に収める", () => {
    expect(ffmpegArgs({ kind: "copy", reason: "" }, "i", "o")).toContain("copy");
    const t = ffmpegArgs({ kind: "transcode", reason: "" }, "i", "o");
    expect(t).toEqual(expect.arrayContaining(["libx264", "aac", "yuv420p"]));
    expect(t.join(" ")).toContain("min(1280,iw)");
  });
});

describe("decideAudioPlan / ffmpegAudioArgs", () => {
  const audioOnly: ProbeResult = { ...base, videoCodec: null, videoProfile: null, pixFmt: null, width: null, height: null };

  it("AAC は詰め直し、それ以外は作り直し、音声が無ければ置かない", () => {
    expect(decideAudioPlan(audioOnly).kind).toBe("copy");
    expect(decideAudioPlan({ ...audioOnly, audioCodec: "pcm_s16le" })).toEqual({ kind: "transcode", reason: "音声が pcm_s16le" });
    expect(decideAudioPlan({ ...audioOnly, audioCodec: null }).kind).toBe("skip");
  });

  it("音声 1 本だけを faststart の mp4 にする", () => {
    const copy = ffmpegAudioArgs({ kind: "copy", reason: "" }, "in", "out.m4a");
    expect(copy).toEqual(expect.arrayContaining(["-map", "0:a:0", "-vn", "-c:a", "copy", "+faststart"]));
    expect(copy).not.toContain("0:v:0");
    const enc = ffmpegAudioArgs({ kind: "transcode", reason: "" }, "in", "out.m4a");
    expect(enc).toEqual(expect.arrayContaining(["-c:a", "aac", "-b:a", "128k"]));
    expect(enc.at(-1)).toBe("out.m4a");
  });
});
