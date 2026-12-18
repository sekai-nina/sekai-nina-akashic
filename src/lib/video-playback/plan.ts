/**
 * 動画の再生用コピー (docs/video-playback-design.md) の作り方を決める純粋関数。
 * ffprobe の結果から「そのまま詰め直す (copy)」か「720p に作り直す (transcode)」かを決め、ffmpeg の引数を組む。
 */

/** これより大きい元動画は置かない (番組・ライブなどの長尺。Drive で再生する) */
export const PLAYBACK_MAX_SOURCE_BYTES = 100 * 1024 * 1024;
/** 長い辺の上限。横長なら 1280x720、縦長なら 720x1280 */
export const PLAYBACK_MAX_LONG_SIDE = 1280;
/** 作り直さずに使う元動画のビットレートの上限 (映像 + 音声) */
export const PLAYBACK_COPY_MAX_BITRATE = 4_000_000;

export interface ProbeResult {
  videoCodec: string | null;
  /** H.264 の profile (Baseline / Main / High …)。iOS Safari は High 10 や 4:2:2 を再生できない */
  videoProfile: string | null;
  pixFmt: string | null;
  width: number | null;
  height: number | null;
  /** 音声が無い動画は null */
  audioCodec: string | null;
  /** 全体のビットレート (bps)。分からなければ null */
  bitRate: number | null;
}

/** ffprobe -print_format json -show_streams -show_format の出力を読む */
export function parseProbe(json: unknown): ProbeResult {
  const j = (json ?? {}) as {
    streams?: Array<Record<string, unknown>>;
    format?: Record<string, unknown>;
  };
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !(s.disposition as { attached_pic?: number } | undefined)?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const num = (x: unknown) => {
    const n = Number(x);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  return {
    videoCodec: (v?.codec_name as string | undefined) ?? null,
    videoProfile: (v?.profile as string | undefined) ?? null,
    pixFmt: (v?.pix_fmt as string | undefined) ?? null,
    width: num(v?.width),
    height: num(v?.height),
    audioCodec: (a?.codec_name as string | undefined) ?? null,
    bitRate: num(j.format?.bit_rate),
  };
}

export type PlaybackPlan =
  | { kind: "copy"; reason: string }
  | { kind: "transcode"; reason: string }
  | { kind: "skip"; reason: string };

/**
 * H.264 (8bit 4:2:0、High まで)・AAC か無音・長い辺 1280 以下・4 Mbps 以下なら詰め直すだけ (画質が落ちず速い)。
 * それ以外は 720p の H.264 / AAC に作り直す。映像が無いものは置かない
 */
export function decidePlan(p: ProbeResult): PlaybackPlan {
  if (!p.videoCodec) return { kind: "skip", reason: "映像がない" };
  const reasons: string[] = [];
  if (p.videoCodec !== "h264") reasons.push(`映像が ${p.videoCodec}`);
  if (p.videoProfile && !/^(constrained baseline|baseline|main|high)$/i.test(p.videoProfile)) {
    reasons.push(`H.264 の ${p.videoProfile}`);
  }
  if (p.pixFmt && p.pixFmt !== "yuv420p" && p.pixFmt !== "yuvj420p") reasons.push(`画素形式が ${p.pixFmt}`);
  if (p.audioCodec && p.audioCodec !== "aac") reasons.push(`音声が ${p.audioCodec}`);
  const longSide = Math.max(p.width ?? 0, p.height ?? 0);
  if (longSide > PLAYBACK_MAX_LONG_SIDE) reasons.push(`${p.width}x${p.height}`);
  if (!longSide) reasons.push("大きさが読めない");
  if (p.bitRate && p.bitRate > PLAYBACK_COPY_MAX_BITRATE) reasons.push(`${Math.round(p.bitRate / 1000)} kbps`);
  return reasons.length === 0
    ? { kind: "copy", reason: "そのまま使える" }
    : { kind: "transcode", reason: reasons.join("・") };
}

/** ffmpeg の引数 (入力 → 出力)。どちらも moov を先頭に置く (faststart: 頭だけ読めば再生を始められる) */
export function ffmpegArgs(plan: PlaybackPlan, input: string, output: string): string[] {
  const head = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", input];
  // 映像 1 本と音声 1 本 (無ければ無し) だけ。字幕・データの流れ・カバー画像は捨てる
  const maps = ["-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-sn", "-dn"];
  const tail = ["-movflags", "+faststart", "-f", "mp4", output];
  if (plan.kind === "copy") {
    return [...head, ...maps, "-c", "copy", ...tail];
  }
  return [
    ...head,
    ...maps,
    "-vf",
    `scale=w='min(${PLAYBACK_MAX_LONG_SIDE},iw)':h='min(${PLAYBACK_MAX_LONG_SIDE},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "23",
    "-maxrate", "3M",
    "-bufsize", "6M",
    "-profile:v", "high",
    "-level:v", "4.0",
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", "128k",
    "-ac", "2",
    ...tail,
  ];
}

/**
 * 音声の再生用コピー (スライドショーの「音声も流す」)。AAC ならそのまま m4a に詰め直し、それ以外 (wav など) は
 * AAC 128 kbps に作り直す。音声の流れが無いものは置かない
 */
export function decideAudioPlan(p: ProbeResult): PlaybackPlan {
  if (!p.audioCodec) return { kind: "skip", reason: "音声がない" };
  return p.audioCodec === "aac"
    ? { kind: "copy", reason: "そのまま使える" }
    : { kind: "transcode", reason: `音声が ${p.audioCodec}` };
}

/** 音声 1 本だけを faststart の m4a (MP4 コンテナ) にする。カバー画像・映像・メタデータは捨てる */
export function ffmpegAudioArgs(plan: PlaybackPlan, input: string, output: string): string[] {
  const head = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", input];
  const maps = ["-map", "0:a:0", "-vn", "-map_metadata", "-1", "-sn", "-dn"];
  const tail = ["-movflags", "+faststart", "-f", "mp4", output];
  if (plan.kind === "copy") return [...head, ...maps, "-c:a", "copy", ...tail];
  return [...head, ...maps, "-c:a", "aac", "-b:a", "128k", ...tail];
}
