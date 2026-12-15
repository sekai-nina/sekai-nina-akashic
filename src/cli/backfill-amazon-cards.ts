/**
 * 既存の記事の Amazon のリンクカードに、商品画像 (`image:`) を後から足す。
 *
 * 物の記事の購入リンクのカードは、保存の直前に商品画像を足す (`addAmazonCardImages`)。
 * それより前に作った記事のカードには画像が無いので、本文に Amazon のカードがある記事を回って足す。
 *
 * - 画像 (`image:`) がもうあるカードは触らない (冪等。2 回目は全件スキップ)
 * - 画像が取れなかったカードはそのまま (Amazon が一時的にエラーを返すことがあるので、もう一度流せば埋まりうる)
 * - 書いた記事は `dirty` と `editedAt` を立てる (push の対象にし、取り込みの上書きから守る)。
 *   読んだあとに画面で保存された記事は `updatedAt` が変わるので書かない
 *
 * 書き込みは DIRECT_URL (RLS バイパス)。既定は dry-run、--apply で書く。--show で書き換えたカードも出す。
 *
 * Usage:
 *   pnpm cli:backfill-amazon-cards            # dry-run
 *   pnpm cli:backfill-amazon-cards --show     # dry-run + カード
 *   pnpm cli:backfill-amazon-cards --apply
 */

import "dotenv/config";
import { PrismaClient } from "@prisma/client";

import { addAmazonCardImages, isAmazonUrl } from "@/lib/pages/amazon-card";

if (!process.env.DIRECT_URL) {
  console.error("DIRECT_URL が未設定です (このスクリプトは RLS バイパス接続が必須)");
  process.exit(1);
}

const prisma = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const SHOW = args.includes("--show");

const CARD = /^```cardlink\n((?:(?!```)[^\n]*\n)*?)```$/gm;

async function main() {
  console.log(`Amazon のカードに商品画像を足す${APPLY ? "" : " (dry-run。書くには --apply)"}`);

  const articles = await prisma.article.findMany({
    where: { body: { contains: "```cardlink" } },
    orderBy: { path: "asc" },
    select: { id: true, path: true, body: true, updatedAt: true, editedAt: true },
  });

  let written = 0;
  let images = 0;
  const failed: string[] = [];
  for (const a of articles) {
    const r = await addAmazonCardImages(a.body);
    const missing = [...r.body.matchAll(CARD)]
      .map((m) => m[1])
      .filter((inner) => !/^image:/m.test(inner))
      .map((inner) => inner.match(/^url:\s*(\S+)/m)?.[1] ?? "")
      .filter(isAmazonUrl);
    for (const url of missing) failed.push(`${a.path}: ${url}`);
    if (r.added === 0) continue;

    written++;
    images += r.added;
    console.log(`\n  ${a.path}${a.editedAt ? " (未 push の編集あり)" : ""}: 画像を ${r.added} 枚足す`);
    if (SHOW) {
      for (const m of r.body.matchAll(CARD)) {
        if (/^image:\s*https:\/\/[^/]*amazon/m.test(m[1])) console.log(m[1].replace(/^/gm, "      | ").trimEnd());
      }
    }
    if (!APPLY) continue;

    const res = await prisma.article.updateMany({
      where: { id: a.id, updatedAt: a.updatedAt },
      data: { body: r.body, dirty: true, editedAt: new Date() },
    });
    if (res.count === 0) console.log("    ! 読んだあとに更新されたので書かなかった (もう一度流す)");
  }

  console.log(`\n${APPLY ? "書いた" : "書く"}記事: ${written} 件 (足す画像 ${images} 枚)`);
  if (failed.length) {
    console.log(`\n--- 画像が取れなかったカード (${failed.length} 枚。もう一度流すと取れることがある) ---`);
    for (const f of failed) console.log(`  ${f}`);
  }
  if (!APPLY) console.log("\ndry-run のため書き込みはしていません。--apply を付けると反映します");
}

main()
  .catch((e) => {
    console.error("ERR", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
