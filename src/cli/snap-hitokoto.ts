/**
 * 公開中のスナップ (type: attribute) に「ひとこと」をまとめて書く。書いた一覧をオーナーが見てから、記事に入れる。
 *
 * 1. 一覧を作る (Claude を呼ぶ。DB には書かない)。結果は `<out>.json` と `<out>.md`。
 *    見込みが上限を超えるなら呼ばずに止まり、途中で超えそうになっても止まる。続きから流すと、済んだ分は呼び直さない
 * 2. 下見 (`--from`)。入れたら何が変わるか、更新マーク・告知ツイートが出ないかを確かめる。何も書かない
 * 3. 入れる (`--from … --apply`)。**確認済み**として入れるので、オーナーが一覧を見たあとだけ流す。
 *    サイトに出るのは、そのあと `/articles/push` で送ったとき
 *
 * 一覧に書くのは公開中の記事の題・本文の 1 文だけで、トークの文と重なる根拠は書かない。
 *
 * Usage:
 *   pnpm cli:snap-hitokoto --estimate                      # 見込みだけ (Claude を呼ばない)
 *   pnpm cli:snap-hitokoto --out <一覧> [--max-usd 1]      # 一覧を作る
 *   pnpm cli:snap-hitokoto --render <一覧>.json            # JSON を直したあと、.md を作り直す
 *   pnpm cli:snap-hitokoto --from <一覧>.json [--except <shortId,…>]           # 下見
 *   pnpm cli:snap-hitokoto --from <一覧>.json [--except <shortId,…>] --apply   # 入れる
 *
 * 鍵は ANTHROPIC_API_KEY か、`ANTHROPIC_AUTH_TOKEN=$(ant auth print-credentials --access-token)`。
 */
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cleanHitokoto, hitokotoFingerprint } from "@/lib/articles/hitokoto";
import { batchMarkdown, batchMarks, batchSkip, BATCH_SKIP_LABELS, isMarked, onlyAddsHitokoto, TALK_UNCHECKED, unreportedUsage, type HitokotoBatch } from "@/lib/articles/hitokoto-batch";
import { ARTICLE_AI_FEATURE, ARTICLE_MERGE_AI_MODEL, isArticleAiConfigured } from "@/lib/article-workflow/llm";
import { mapWithConcurrency } from "@/lib/async";
import { computeCostUsd } from "@/lib/costs/pricing";
import { recordUsage } from "@/lib/costs/usage";
import { prisma, prismaInternal } from "@/lib/db";
import { saveHitokoto } from "@/lib/domain/article-hitokoto";
import { draftHitokoto, hitokotoPrompt } from "@/lib/domain/article-hitokoto-ai";
import { findTalkStops } from "@/lib/domain/article-talk-stop";
import { willTweet } from "@/lib/domain/article-tweets";
import { renderArticlesForPush } from "@/lib/domain/articles";
import { findTalkCopies } from "@/lib/domain/talk-copy";
import { gitBlobSha } from "@/lib/github/blob";
import { toJstDateOnly } from "@/lib/utils";

const args = process.argv.slice(2);
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
if (!process.env.DIRECT_URL) fail("DIRECT_URL が未設定です (トークの文の検査と素材の突き合わせに RLS バイパス接続が要る)");

const MAX_USD = Number(value("--max-usd") ?? 1);
if (!(MAX_USD > 0)) fail("--max-usd には正の数を渡してください");
/** 1 回の返事の見込み (考える分も入れて、多めに見る) */
const OUTPUT_TOKENS = 600;
const USER = { clearance: "restricted" };
/** 公開中のスナップ */
const TARGET = { type: "attribute", draft: false, unlisted: false } as const;

const cost = (u: { inputTokens: number; cachedInputTokens?: number; outputTokens: number }) => computeCostUsd("anthropic", ARTICLE_MERGE_AI_MODEL, u) ?? fail(`${ARTICLE_MERGE_AI_MODEL} の単価が分かりません`);
const usd = (n: number) => `$${n.toFixed(3)}`;
const mdPath = (json: string) => json.replace(/\.json$/, "") + ".md";
const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as HitokotoBatch;
function save(json: string, b: HitokotoBatch) {
  writeFileSync(json, `${JSON.stringify(b, null, 1)}\n`);
  writeFileSync(mdPath(json), batchMarkdown(b, computeCostUsd("anthropic", b.model, b.usage)));
}

/** 公開中のスナップと、トークの文を突き合わせる素材。まだ列の無い DB でも動くように、使う列だけ引く */
const loadTargets = () =>
  prismaInternal.article.findMany({
    where: TARGET,
    orderBy: { path: "asc" },
    select: {
      shortId: true, title: true, body: true,
      sources: { where: { assetId: { not: null } }, select: { assetId: true } },
      dossier: { select: { items: { where: { assetId: { not: null } }, select: { assetId: true } } } },
    },
  });

async function generate(out: string | null) {
  const targets = (await loadTargets()).filter((a) => a.body.trim());
  // 日本語は 1 字が 1 トークンを少し超えることがあるので、字数の 1.3 倍で見る
  const estimate = (a: { title: string; body: string }) => {
    const p = hitokotoPrompt(a.title, a.body);
    return cost({ inputTokens: Math.ceil((p.system.join("").length + p.user.length) * 1.3) + 300, outputTokens: OUTPUT_TOKENS });
  };
  const json = out && `${out.replace(/\.(json|md)$/, "")}.json`;
  const batch: HitokotoBatch = json && existsSync(json) ? read(json) : { model: ARTICLE_MERGE_AI_MODEL, createdAt: new Date().toISOString(), usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, requests: 0 }, items: [] };
  const done = new Map(batch.items.filter((i) => !i.marks.includes(TALK_UNCHECKED)).map((i) => [i.shortId, i.bodyHash]));
  const todo = targets.filter((a) => done.get(a.shortId) !== hitokotoFingerprint(a.title, a.body));
  const expected = todo.reduce((sum, a) => sum + estimate(a), 0);
  let spent = cost(batch.usage);
  console.log(`公開中のスナップ ${targets.length} 本。これから書く ${todo.length} 本、見込み ${usd(expected)}（使った分 ${usd(spent)}、上限 ${usd(MAX_USD)}）`);
  if (spent + expected > MAX_USD) fail("見込みが上限を超えるので、呼ばずに止めました");
  if (!json) return;
  if (!isArticleAiConfigured()) fail("ANTHROPIC_API_KEY も ANTHROPIC_AUTH_TOKEN もありません");

  let held = 0;
  let stopped = false;
  const failed: string[] = [];
  await mapWithConcurrency(todo, 5, async (a) => {
    // 言い直しの 1 回も見込んで、先に取り置く
    const hold = estimate(a) * 2;
    if (stopped || spent + held + hold > MAX_USD) {
      stopped = true;
      return;
    }
    held += hold;
    try {
      const assetIds = [...a.sources, ...(a.dossier?.items ?? [])].flatMap((x) => x.assetId ?? []);
      const d = await draftHitokoto(USER, { title: a.title, body: a.body, assetIds });
      for (const k of ["inputTokens", "cachedInputTokens", "outputTokens"] as const) batch.usage[k] += d.usage[k];
      batch.usage.requests += d.requests;
      spent = cost(batch.usage);
      // 根拠の文がトークと重なるなら、一覧に書かない (確かめられなかったときも)
      const talk = d.evidence ? await findTalkCopies(USER, d.evidence, { assetIds }).then((c) => c.length > 0, () => true) : false;
      batch.items = batch.items.filter((i) => i.shortId !== a.shortId);
      batch.items.push({
        shortId: a.shortId, title: a.title, bodyHash: hitokotoFingerprint(a.title, a.body),
        hitokoto: d.copies?.length === 0 ? d.hitokoto : null,
        evidence: talk ? "" : [...d.evidence.replace(/^[-*]\s+/u, "")].slice(0, 160).join(""),
        concern: d.concern, marks: batchMarks(a, d),
      });
      save(json, batch);
    } catch (e) {
      failed.push(`${a.title}: ${e instanceof Error ? e.message : String(e)}`);
      // 鍵が違う・混んでいるなど、同じ失敗を 109 回くり返さない
      if (failed.length >= 5) stopped = true;
    } finally {
      held -= hold;
    }
  });
  const order = new Map(targets.map((a, n) => [a.shortId, n]));
  batch.items.sort((x, y) => (order.get(x.shortId) ?? 0) - (order.get(y.shortId) ?? 0));
  save(json, batch);
  console.log(`一覧 ${batch.items.length} 本（印 ${batch.items.filter(isMarked).length}）、実際の費用 ${usd(cost(batch.usage))}（${batch.usage.requests} 回）\n${json}\n${mdPath(json)}`);
  for (const f of failed) console.error(`失敗: ${f}`);
  if (stopped) console.error("途中で止めました。同じコマンドで続きから流せます");
  if (stopped || failed.length) process.exitCode = 1;
}

async function reflect(json: string, apply: boolean) {
  const batch = read(json);
  const except = new Set((value("--except") ?? "").split(",").filter(Boolean));
  const unknown = [...except].filter((id) => !batch.items.some((i) => i.shortId === id));
  if (unknown.length) fail(`--except の記事が一覧にありません: ${unknown.join(", ")}`);
  const items = batch.items.filter((i) => !except.has(i.shortId)).map((i) => ({ ...i, hitokoto: i.hitokoto === null ? null : cleanHitokoto(i.hitokoto) }));
  const rows = await prisma.article.findMany({
    where: { shortId: { in: items.map((i) => i.shortId) } },
    select: { shortId: true, title: true, type: true, body: true, draft: true, unlisted: true, needsReview: true, dirty: true, githubSha: true, updatedAt: true, hitokoto: true, hitokotoBodyHash: true, tweet: { select: { status: true, lastError: true } } },
  });
  const byId = new Map(rows.map((r) => [r.shortId, r]));
  const checked = items.map((i) => ({ i, a: byId.get(i.shortId), skip: batchSkip(i, byId.get(i.shortId)) }));
  const ready = checked.flatMap(({ i, a, skip }) => (skip || !a ? [] : [{ i, a }]));
  console.log(`一覧 ${batch.items.length} 本 → 入れる ${ready.length} 本（うち「なし」${ready.filter((r) => r.i.hitokoto === "").length}）、除いた ${except.size} 本`);
  for (const { i, skip } of checked) if (skip) console.log(`  入れない: ${i.title} — ${BATCH_SKIP_LABELS[skip]}`);

  // 送ったら何が変わるか。入れる前と後を、push と同じ組み立てで比べる
  const ids = { shortId: { in: ready.map((r) => r.i.shortId) } };
  const after = new Map(ready.map(({ i }) => [i.shortId, { hitokoto: i.hitokoto, hitokotoBodyHash: i.bodyHash }]));
  const [now, next] = await Promise.all([renderArticlesForPush(ids), renderArticlesForPush(ids, undefined, after)]);
  const nowById = new Map(now.map((r) => [r.shortId, r]));
  const problems: string[] = [];
  let changes = 0;
  for (const n of next) {
    const b = nowById.get(n.shortId);
    const a = byId.get(n.shortId)!;
    if (!n.ok || !b?.ok) {
      problems.push(`${n.title}: 公開以外の出典があり、送れない`);
      continue;
    }
    if (n.markdown !== b.markdown) {
      changes++;
      if (!onlyAddsHitokoto(b.markdown, n.markdown)) problems.push(`${n.title}: ひとことの行のほかにも変わる`);
      // 送っていない変更が前からあると、ひとことと一緒に出る
      if (a.dirty || gitBlobSha(b.markdown) !== a.githubSha) problems.push(`${n.title}: 前から送っていない変更があり、一緒にサイトに出る`);
      if (willTweet(a)) problems.push(`${n.title}: 送ると告知ツイートの順番待ちに入る`);
    }
  }
  const stops = await findTalkStops(next.flatMap((r) => (r.ok ? [r] : [])));
  for (const s of stops) problems.push(`${s.title}: トークと同じ文があり、送るときに一度止まる`);
  console.log(`サイトに送る中身が変わる ${changes} 本`);
  console.log(
    problems.length
      ? `先に見るもの ${problems.length} 件:\n${problems.map((p) => `  ${p}`).join("\n")}`
      : "先に見るもの: なし（どれも足すのは hitokoto の 1 行だけで、更新日は変わらない → 更新マークは出ない。告知ツイートも出ない）",
  );
  if (!apply) return console.log("\n下見です。何も書いていません。入れるときは --apply を付けます");

  let written = 0;
  for (const { i, a } of ready) {
    const r = await saveHitokoto(i.shortId, a.updatedAt, { value: i.hitokoto, confirmed: true }, { id: null });
    if (r.ok) written += Number(r.changed);
    else console.error(`入れられませんでした: ${i.title}（${r.reason}）`);
  }
  console.log(`\n${written} 本に入れました。サイトに出すには /articles/push で送ります`);
  // まとめて書いた分の費用は、一覧を作った日の分として申告する (申告した分は二度と入れない)
  const usage = unreportedUsage(batch);
  if (usage) {
    await recordUsage({ provider: "anthropic", model: batch.model, feature: ARTICLE_AI_FEATURE, ...usage, date: toJstDateOnly(new Date(batch.createdAt))! });
    save(json, { ...batch, reported: batch.usage });
  }
}

async function main() {
  const from = value("--from");
  const render = value("--render");
  const out = value("--out");
  if (from) return reflect(from, args.includes("--apply"));
  if (args.includes("--apply")) fail("--apply は --from <一覧>.json と一緒に使います");
  if (render) return save(render, read(render));
  if (!out && !args.includes("--estimate")) fail("--estimate か --out <一覧> か --from <一覧>.json を渡してください");
  return generate(args.includes("--estimate") ? null : out!);
}

main()
  .catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => Promise.all([prisma.$disconnect(), prismaInternal.$disconnect()]));
