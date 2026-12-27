import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { portArticleCss } from "@/cli/port-article-css";

import { renderArticleBody } from "./render";

/**
 * 記事のプレビューが公開サイト (sekai-nina-site) と同じ結果になることを確かめる。
 *
 * 1. 見本: サイトの `src/utils/markdown.test.ts` の「関連メディアの種類の印」と**同じ入力と期待値**。
 *    サイト側の見本を直したら、ここも同じ形に直す
 * 2. `SITE_DIR` にサイトの checkout を渡すと、写した変換・CSS・色がサイトの今のものと同じかを見る。
 *    サイトは非公開のリポジトリなので CI では skip される。サイトの変換を直したときに手元で流す
 *
 *   SITE_DIR=<sekai-nina-site のパス> pnpm test site-parity
 */

/** 印を [画像]、脚注のリンクを ^[1] に直し、行の見える文字だけにする (サイトは ^[1] を閲覧時に変える) */
function visible(html: string): string {
  return html
    .replace(/<span class="media-badge media-badge--\w+"><svg .*?<\/svg>(.*?) <\/span>/g, "[$1]")
    .replace(/<a class="footnote-link"[^>]* title="([\d:]+)"[^>]*>\[(\d+)\]<\/a>/g, "^[$2@$1]")
    .replace(/<a class="footnote-link"[^>]*>\[(\d+)\]<\/a>/g, "^[$1]")
    .replace(/<[^>]+>/g, "")
    .trim();
}

describe("関連メディアの種類の印 (公開サイトと同じ見本)", () => {
  it.each([
    ["【トーク・画像】坂井新奈トーク 2026.12.15 9:16^[1]", "[画像]坂井新奈トーク 2026.12.15 9:16^[1]"],
    ["【トーク・動画】大田美月トーク 2026.12.16 16:47^[2]", "[動画]大田美月トーク 2026.12.16 16:47^[2]"],
    ["【トーク・音声】坂井新奈トーク 2026.8.29 22:59^[1]", "[音声]坂井新奈トーク 2026.8.29 22:59^[1]"],
    ["【トーク・テキスト】山口陽世トーク 2026.3.4 20:51^[4]", "[テキスト]山口陽世トーク 2026.3.4 20:51^[4]"],
    ["【ブログ・画像】坂井新奈ブログ「すぐそばに」 (1/9)^[3@27:39]", "[画像]坂井新奈ブログ「すぐそばに」 (1/9)^[3@27:39]"],
    ["【動画】日向坂ちゃんねる「リレー生配信」^[3]", "[動画]日向坂ちゃんねる「リレー生配信」^[3]"],
  ])("%s は印になり、題名と重なる出どころは消える", async (md, expected) => {
    expect(visible(await renderArticleBody(`- ${md}`))).toBe(expected);
  });

  it.each([
    ["【ひなたぼっこ日記・画像】花火でも見に行く？🎆 (1/4)^[2]", "[画像]【ひなたぼっこ日記】花火でも見に行く？🎆 (1/4)^[2]"],
    ["【ブログ・画像】2026年1月グリーティング動画^[5]", "[画像]【ブログ】2026年1月グリーティング動画^[5]"],
    ["【ブログ・画像】グリーティング「ブログの話」^[5]", "[画像]【ブログ】グリーティング「ブログの話」^[5]"],
  ])("%s は題名から出どころが分からないので残す", async (md, expected) => {
    expect(visible(await renderArticleBody(`- ${md}`))).toBe(expected);
  });

  it.each([
    "- 【ブログ】山口陽世ブログ「コラボ！」^[6]",
    "- 【SHOWROOM】坂井新奈 2026年 誕生日SHOWROOM^[7]",
    "- 【トーク・謎】坂井新奈トーク",
    "- 前置き【トーク・画像】坂井新奈トーク",
    "1. 【トーク・画像】坂井新奈トーク",
    "【トーク・画像】坂井新奈トーク",
  ])("%s は今の文字のまま", async (md) => {
    const html = await renderArticleBody(md);
    expect(html).not.toContain("media-");
    expect(visible(html)).toBe(md.replace(/^(-|1\.) /, ""));
  });

  it("アイコンは読み上げず、文字で種類を伝える。題名のリンクと入れ子のリストは残る", async () => {
    const html = await renderArticleBody("- 【動画】[配信](https://example.com/)\n  - 【トーク・画像】坂井新奈トーク\n  - 補足");
    expect(html).toContain('<li class="media-item media-item--video"><span class="media-badge media-badge--video"><svg viewBox="0 0 24 24" aria-hidden="true"');
    expect(html).toContain('</svg>動画 </span><a href="https://example.com/">配信</a>');
    expect(html).toContain('<li class="media-item media-item--image">');
    expect(html).toContain("<li>補足</li>");
  });
});

describe("関連メディアの種類の印 (akashic の側)", () => {
  it("4 種類のアイコンの形が、サニタイズを通っても欠けない", async () => {
    const html = await renderArticleBody(["画像", "動画", "音声", "テキスト"].map((k) => `- 【${k}】見本`).join("\n"));
    const rect = '<rect x="3" y="4" width="18" height="16" rx="2"></rect>';
    expect([...html.matchAll(/<svg [^>]*>(.*?)<\/svg>/g)].map((m) => m[1])).toEqual([
      `${rect}<circle cx="9" cy="10" r="1.6"></circle><path d="M4 18l5-5 3 3 4-4 5 5"></path>`,
      `${rect}<path d="M10 9l5 3-5 3z" fill="currentColor"></path>`,
      '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4"></path>',
      '<path d="M4 6h16M4 12h16M4 18h10"></path>',
    ]);
  });

  it("記事に書かれた生の SVG から、動くもの・外を読むものは通さない", async () => {
    const html = await renderArticleBody(
      '<svg onload="alert(1)" style="position:fixed"><a href="javascript:alert(1)"><path d="M0 0" onclick="alert(1)" fill="url(https://ex/a)"/></a><script>alert(1)</script><use href="https://ex/a.svg#x"/><image href="https://ex/a.png"/><foreignObject><iframe src="https://ex"></iframe></foreignObject></svg>',
    );
    expect(html).not.toMatch(/onload|onclick|style=|javascript|script|<use|<image|<img|foreignObject|iframe|url\(/i);
  });

  it("お知らせ用に切ると、文字のまま出す (公開サイトの /news には印の CSS が無い)", async () => {
    const html = await renderArticleBody("- 【動画】見本", { mediaBadges: false });
    expect(html).not.toMatch(/media-|<svg/);
    expect(visible(html)).toBe("【動画】見本");
  });
});

const SITE_DIR = process.env.SITE_DIR;

/**
 * サイトと違うと分かっているもの (2026-12-27)。そろえたら、ここから消す。
 * ここに無い変換がサイトに増えた・変わったら、下のテストが落ちる
 */
const KNOWN_GAPS: Record<string, string> = {
  "obsidian-callouts": "見出しを省いたコールアウトで、次の行の本文を見出しに取る",
  "table-trailing-note": "表の直後の行を注記にする変換が無い",
  "update-diff": "更新箇所の印 (git の履歴から作るので、プレビューでは出せない)",
};

describe.skipIf(!SITE_DIR)("公開サイトの今のコードと同じか (SITE_DIR)", () => {
  const site = (path: string) => readFileSync(join(SITE_DIR ?? "", path), "utf8");
  const css = (path: string) => readFileSync(join("src/app/(main)/articles", path), "utf8");

  it("remark の変換が同じ", () => {
    const names = readdirSync(join(SITE_DIR ?? "", "src/utils")).flatMap((f) => f.match(/^remark-(.+?)(?<!\.test)\.ts$/)?.[1] ?? []);
    expect(names).toContain("media-badge");
    const differs = names.filter((n) => {
      const own = `src/lib/articles/remark/${n}.ts`;
      // 写したファイルは、頭に由来のコメントが付いている
      return !existsSync(own) || readFileSync(own, "utf8").replace(/^(\/\/.*\n)+\n/, "") !== site(`src/utils/remark-${n}.ts`);
    });
    expect(differs.sort()).toEqual(Object.keys(KNOWN_GAPS).sort());
  });

  it("本文の CSS が、サイトから作り直したものと同じ (違えば pnpm cli:port-article-css)", () => {
    expect(css("article-content.site.css")).toBe(portArticleCss(site("src/pages/articles/[...slug].astro")));
  });

  it("本文の CSS が使う色・大きさの変数が、サイトと同じ値", () => {
    const vars = (s: string) => new Map([...s.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1], m[2]]));
    const own = vars(css("article-content.css"));
    const theirs = vars(site("src/layouts/BaseLayout.astro"));
    const used = new Set([...css("article-content.site.css").matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
    for (const name of used) {
      if (theirs.has(name)) expect(`${name}: ${own.get(name)}`).toBe(`${name}: ${theirs.get(name)}`);
    }
  });
});
