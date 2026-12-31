/**
 * ライブの絵 (映像から切り出したものを含む) が、`/lives` の画面のほかへ出ないことを、読み書きする場所の一覧で固定する (docs/live-thumbs.md)。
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
  expect(using(/\bliveThumb\b|"LiveThumb"|\bliveThumbs\b|\bthumbs:\s*(true|\{\s*(select|where|include|orderBy))/)).toEqual(["cli/import-live-thumbs.ts", "lib/domain/live-thumbs.ts"]);
  expect(using(/live-thumbs\/\$\{/)).toEqual(["lib/live/thumbs-import.ts"]);
});

it("読む関数を使うのは、ライブを見る画面だけ", () => {
  expect(using(/domain\/live-thumbs"|"\.\/live-thumbs"/)).toEqual(["app/(main)/lives/[id]/watch/actions.ts", "app/(main)/lives/[id]/watch/page.tsx", "app/(main)/lives/page.tsx"]);
});

it("絵を Vercel で中継・変換しない (next/image も、画像を返す route も使わない)", () => {
  const pages = using(/live\/thumbs"|live-thumb-image"/).filter((f) => /^(app|components)\//.test(f));
  expect(pages.length).toBeGreaterThan(0);
  for (const f of pages) expect(readFileSync(join(SRC, f), "utf8")).not.toMatch(/from "next\/image"|readPlaybackImage/);
});
