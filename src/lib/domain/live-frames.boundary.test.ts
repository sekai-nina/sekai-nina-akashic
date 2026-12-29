/**
 * ライブ映像の衣装のコマが、画面とスケッチのほかへ出ないことを、読み書きする場所の一覧で固定する (docs/live-frames.md)。
 * 落ちたら、足した経路が公開 API・MCP・記事・ギャラリーに出ないかを確かめてから、ここに書き足す
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const SRC = join(__dirname, "../..");
const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name))
  .map((d) => join(d.parentPath, d.name));
const using = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(f, "utf8"))).map((f) => relative(SRC, f)).sort();

it("表を触るのは、専用のファイルと登録の CLI だけ", () => {
  // live-outfits.ts は、衣装を消す前にコマの数を数えるだけ
  expect(using(/\bliveFrame\b|"LiveFrame"|\bframes:\s*(true|\{\s*(select|where|include|orderBy))/)).toEqual(["cli/import-live-frames.ts", "lib/domain/live-frames.ts", "lib/domain/live-outfits.ts"]);
});

it("読む関数を使うのは、選ぶ画面・スケッチの欄・スケッチの生成だけ", () => {
  expect(using(/domain\/live-frames"|"\.\/live-frames"/)).toEqual([
    "app/(main)/lives/[id]/frames/actions.ts",
    "app/(main)/lives/[id]/frames/page.tsx",
    "components/live/live-sketch-section.tsx",
    "lib/domain/live-outfits.ts",
    "lib/domain/live-sketch.ts",
  ]);
});

it("コマの画像を Vercel で中継・変換しない (next/image も、画像を返す route も使わない)", () => {
  const pages = using(/domain\/live-frames"|live\/frames"/).filter((f) => /^(app|components)\//.test(f));
  expect(pages.length).toBeGreaterThan(0);
  for (const f of [...pages, "components/workflow/sketch-step.tsx", "components/live/outfits-panel.tsx"]) expect(readFileSync(join(SRC, f), "utf8")).not.toMatch(/next\/image|readPlaybackImage/);
  expect(using(/readPlaybackImage/)).toEqual(["lib/meetgreet/sketch.ts", "lib/r2/videos.ts"]);
});
