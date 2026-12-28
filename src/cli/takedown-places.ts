/**
 * サイトに出さない場所 (公開範囲が限定以上の聖地・聖地に登録していない場所) が、公開リポジトリの今あるファイルに
 * 残っていないかを調べ、残っていれば取り除く。
 *
 * ふだんは聖地を限定にして保存したときに自動で取り除く (`src/lib/domain/place-takedown.ts`)。これは全件の点検と、
 * 画面を使えないときのため。既定は下見で、何も書かない。`--apply` で公開リポジトリに 1 聖地 1 コミットで送る
 * (サイトのビルドが始まる。告知ツイートも更新マークも出ない)。
 *
 * 読み取りにも `ARTICLES_GITHUB_TOKEN` が要る (`ARTICLES_GITHUB_TOKEN=$(gh auth token)` でよい)。
 *
 * Usage:
 *   pnpm cli:takedown-places                       # 限定の聖地と、公開リポジトリの記事をすべて調べる
 *   pnpm cli:takedown-places --place <id>          # 1 つだけ
 *   pnpm cli:takedown-places --place <id> --apply
 *   pnpm cli:takedown-places --article <shortId>   # 記事 1 本から、登録していない場所・限定の聖地を除く
 *   pnpm cli:takedown-places --article <shortId> --apply
 */
import "dotenv/config";
import { ClearanceLevel } from "@prisma/client";
import { prisma, prismaInternal } from "@/lib/db";
import { PLACE_IDENTITY_SELECT, toPlaceIdentity } from "@/lib/domain/articles";
import { findCarryingArticleIds, planTakedown, takeDownPlace, takeDownUnregistered } from "@/lib/domain/place-takedown";
import { isGithubConfigured } from "@/lib/github/client";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const at = args.indexOf("--place");
const ONLY = at >= 0 ? args[at + 1] : undefined;
const articleAt = args.indexOf("--article");
const ARTICLE = articleAt >= 0 ? args[articleAt + 1] : undefined;

/** 公開リポジトリのファイルに、登録済みで公開の聖地と合わない場所が残っていないか */
async function checkArticles() {
  const articles = await prisma.article.findMany({ where: { githubSha: { not: null }, ...(ARTICLE ? { shortId: ARTICLE } : {}) }, select: { id: true, shortId: true } });
  if (ARTICLE && articles.length === 0) throw new Error("その番号の、公開リポジトリに送った記事はありません");
  if (APPLY) return console.log(JSON.stringify(await takeDownUnregistered(articles[0].id), null, 2));
  const { files } = await planTakedown(null, articles.map((a) => a.id));
  const left = files.filter((f) => f.changed);
  for (const f of left) console.log(`✗ サイトに出さない場所が残っている  ${f.path} (${f.shortId})`);
  console.log(`公開リポジトリの記事 ${files.length} 本のうち、サイトに出さない場所が残っているもの ${left.length} 本 (下見。何も書いていません)`);
}

async function main() {
  if (!process.env.DIRECT_URL) throw new Error("DIRECT_URL が未設定です");
  if (!isGithubConfigured()) throw new Error("ARTICLES_GITHUB_TOKEN が未設定です");
  if (at >= 0 && !ONLY) throw new Error("--place には聖地の ID を渡してください");
  // 全部をいちどに消すと取り違えに気づけないので、書くのは 1 つずつ
  if (APPLY && !ONLY === !ARTICLE) throw new Error("--apply は --place <id> か --article <shortId> のどちらか 1 つと一緒に使ってください");
  if (articleAt >= 0 && !ARTICLE) throw new Error("--article には記事の番号を渡してください");
  if (ARTICLE) return checkArticles();

  const places = await prismaInternal.place.findMany({
    where: { classification: { in: [ClearanceLevel.confidential, ClearanceLevel.restricted] }, ...(ONLY ? { id: ONLY } : {}) },
    orderBy: { createdAt: "asc" },
    select: PLACE_IDENTITY_SELECT,
  });
  if (ONLY && places.length === 0) throw new Error("その ID の限定の聖地はありません");

  let left = 0;
  for (const p of places.map(toPlaceIdentity)) {
    if (APPLY) {
      console.log(p.name, JSON.stringify(await takeDownPlace(p), null, 2));
      continue;
    }
    const ids = await findCarryingArticleIds(prismaInternal, p);
    const files = ids.length ? (await planTakedown(p, ids)).files : [];
    const changed = files.filter((f) => f.changed);
    if (changed.length) left++;
    console.log(`${changed.length ? "✗ 残っている" : "○ 無い"}  ${p.name} (${p.id})`);
    for (const f of changed) console.log(`    取り除く: ${f.path}`);
    for (const f of files) if (f.traces) console.log(`    文章に${f.traces === "where" ? "地図の URL・住所・座標のどれか" : "名前だけ"}がある (触らない): ${f.path}`);
  }
  if (APPLY) return;
  console.log(`\n限定の聖地 ${places.length} 件のうち、公開リポジトリに残っているもの ${left} 件 (下見。何も書いていません)`);
  if (!ONLY) await checkArticles();
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => Promise.all([prisma.$disconnect(), prismaInternal.$disconnect()]));
