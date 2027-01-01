/**
 * ライブの曲ごとの動画が、ログインして見る画面のほかへ出ないことを、読み書きする場所の一覧で固定する (docs/live-songs.md)。
 * 落ちたら、足した経路が公開 API・MCP・記事の出力・公開サイト・ギャラリーに出ないかを確かめてから、ここに書き足す
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const SRC = join(__dirname, "../..");
const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name))
  .map((d) => join(d.parentPath, d.name));
const using = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(f, "utf8"))).map((f) => relative(SRC, f)).sort();

it("表と置き場所を触るのは、専用のファイルと登録の CLI だけ", () => {
  // songs.ts は、曲を統合したときに songId を付け替えるだけ。import-live-thumbs.ts は、絵を結ぶ曲の行を探すだけ
  expect(using(/\bliveSongClip\b|"LiveSongClip"|\bsongClips\b/)).toEqual(["cli/import-live-songs.ts", "cli/import-live-thumbs.ts", "lib/domain/live-song-clips.ts", "lib/domain/songs.ts"]);
  expect(using(/live-songs\/\$\{/)).toEqual(["lib/live/song-clips.ts"]);
});

it("読む関数を使うのは、ライブを見る画面だけ", () => {
  const readers = using(/domain\/live-song-clips"|"\.\/live-song-clips"/);
  // 残りは、全編の動画の番号から「どのライブか」を引くだけ (クリップの時刻から開く・続きから・済んだ公演を数える)。曲の動画の URL は受け取らない
  const others = readers.filter((f) => !/^app\/\(main\)\/lives\//.test(f));
  expect(others).toEqual(["app/api/look-back/video/route.ts", "lib/domain/look-back-progress.ts", "lib/domain/watch-videos.ts"]);
  for (const f of others) expect(readFileSync(join(SRC, f), "utf8")).toMatch(/import \{ (liveOfRecording|listRecordings) \} from "(@\/lib\/domain|\.)\/live-song-clips"/);
});
