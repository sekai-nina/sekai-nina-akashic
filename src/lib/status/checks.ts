import { Prisma } from "@prisma/client";
import { isArticlePath } from "@/lib/articles/files";
import { classificationFilterSql } from "@/lib/classification";
import { prisma, prismaInternal } from "@/lib/db";
import { sourcePatternConds } from "@/lib/domain/coverage";
import { listFailedArticleTweets } from "@/lib/domain/article-tweets";
import { getBranchHead, getTreeBlobs, isGithubConfigured } from "@/lib/github/client";
import { ALL_PROVIDERS, getProviderSummaries } from "@/lib/costs/report";
import { isFitanEnabled } from "@/lib/fitan/config";
import { readBudgetInternal } from "@/lib/fitan/ledger";
import { isR2Configured } from "@/lib/r2";
import { thumbnailPendingWhere } from "@/lib/thumbnails";
import { CHECK_GROUPS, LLM_POSTPAID_PROVIDERS, LLM_PROVIDER_LABELS } from "@/lib/utils";
import { judgeFitanBudget, judgeFreshness, judgeHeartbeat } from "./judge";
import {
  ARTICLE_DIRTY_MAX_AGE_DAYS,
  CHECK_TIMEOUT_MS,
  EVALUATION_BUDGET_MS,
  DETAIL_LIMIT,
  DISCOVERY_WINDOW_DAYS,
  EXPECTED_JOBS,
  SOURCE_FRESHNESS_MAX_AGE_HOURS,
  type CheckContext,
  type CheckDefinition,
  type CheckOutcome,
} from "./types";

/**
 * チェックの実装。
 *
 * 保護テーブルは `prismaInternal` で数える。cron はユーザーのセッション外で走るので素の `prisma` では
 * 保護テーブルが RLS で 0 行になる (全体統計と同じ扱い。`docs/security-dev.md`)。
 * ただし結果は非保護の StatusCheckState に写ってログイン済み全員に見えるので、
 * **detail に載せる名前・タイトルは `internal` 以下のものに限る** (`STATUS_VISIBLE_CLEARANCE`)。
 * confidential 以上の行は件数にも入れない。Job / StatusCheckState は非保護なので素の `prisma`。
 */

/** /status に写してよい上限。全ユーザーが internal 以上の前提はここだけに閉じる */
const STATUS_VISIBLE_CLEARANCE = "internal" as const;

// ---------------------------------------------------------------------------
// 収集: DataSource ごとの最終登録
// ---------------------------------------------------------------------------

async function sourceFreshnessChecks(): Promise<CheckDefinition[]> {
  const sources = await prismaInternal.dataSource.findMany({
    where: {
      key: { in: Object.keys(SOURCE_FRESHNESS_MAX_AGE_HOURS) },
      active: true,
      // 名前を StatusCheckState に写すので、全員に見せてよい DataSource だけ
      classification: { in: ["public", STATUS_VISIBLE_CLEARANCE] },
    },
    orderBy: { sortOrder: "asc" },
    select: { key: true, name: true, publisherPattern: true, titlePattern: true },
  });
  return sources.map((ds) => ({
    key: `collect.${ds.key}`,
    group: "collect" as const,
    name: ds.name,
    description: "SourceRecord の最終登録時刻 (DataSource の publisher / title パターンで絞る)",
    notify: true,
    async run({ now }) {
      // パターンは埋め込む。バインド変数だと汎用の計画で前方一致の索引が使えず、表を全部読むことがある
      const conds = sourcePatternConds(ds, { inline: true });
      const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}` : Prisma.empty;
      const rows = await prismaInternal.$queryRaw<{ last: Date | null }[]>`
        SELECT MAX(sr."createdAt") AS last FROM "SourceRecord" sr ${where}`;
      return judgeFreshness(rows[0]?.last ?? null, SOURCE_FRESHNESS_MAX_AGE_HOURS[ds.key], now);
    },
  }));
}

// ---------------------------------------------------------------------------
// ハートビート: 期待ジョブ + 報告があった未知のジョブ
// ---------------------------------------------------------------------------

async function heartbeatChecks(): Promise<CheckDefinition[]> {
  const jobs = await prisma.job.findMany({
    select: {
      key: true,
      name: true,
      intervalSec: true,
      lastRunAt: true,
      lastOkAt: true,
      lastStatus: true,
      lastMessage: true,
    },
  });
  const byKey = new Map(jobs.map((j) => [j.key, j]));
  const expectedKeys = new Set(EXPECTED_JOBS.map((j) => j.key));
  const entries = [
    ...EXPECTED_JOBS,
    // 期待表に無い key で報告が来たジョブも見せる (報告側が先に増えても取りこぼさない)
    ...jobs.filter((j) => !expectedKeys.has(j.key)).map((j) => ({ key: j.key, name: j.name, group: "workers" as const })),
  ];
  return entries.map((e) => {
    const job = byKey.get(e.key) ?? null;
    // 報告側が name を省くと Job.name は key になる。それでは期待表の表示名を潰さない
    const reportedName = job && job.name !== job.key ? job.name : null;
    return {
      key: `job.${e.key}`,
      group: e.group,
      name: reportedName ?? e.name,
      description: "ハートビート (POST /api/v1/jobs/{key}/runs) の最終成功と最後の結果",
      notify: true,
      async run({ now }) {
        return judgeHeartbeat(job, now);
      },
    };
  });
}

// ---------------------------------------------------------------------------
// 加工
// ---------------------------------------------------------------------------

const discoveryUnextracted: CheckDefinition = {
  key: "process.discovery_unextracted",
  group: "process",
  name: "今日の発見の抽出",
  description: `直近 ${DISCOVERY_WINDOW_DAYS} 日の坂井新奈ブログで、本文に「今日の発見」(誤字の「今日の発券」「今日発見」を含む) があるのにタグが無いもの`,
  notify: true,
  async run({ now }) {
    const since = new Date(now.getTime() - DISCOVERY_WINDOW_DAYS * 86_400_000);
    // 発見なしの回 (「今日の発見はお休み」等) もここに乗るが、期間を過ぎれば消える。
    // bot は新着から数分で抽出するので、期間内に残っているものは抽出待ちか失敗。
    // 本文の検索は EXISTS にして、body が複数行あっても同じアセットを 2 度出さない
    const rows = await prismaInternal.$queryRaw<{ id: string; title: string; canonicalDate: Date | null }[]>`
      SELECT a.id, a.title, a."canonicalDate"
      FROM "Asset" a
      WHERE a.kind = 'text'
        AND a."createdAt" >= ${since}
        AND ${classificationFilterSql(STATUS_VISIBLE_CLEARANCE, "a")}
        AND EXISTS (
          SELECT 1 FROM "AssetEntity" pe JOIN "Entity" p ON p.id = pe."entityId"
          WHERE pe."assetId" = a.id AND p.type = 'person' AND p."canonicalName" = '坂井新奈'
        )
        AND EXISTS (
          SELECT 1 FROM "AssetText" t
          WHERE t."assetId" = a.id AND t."textType" = 'body'
            -- bot の DISCOVERY_MARKER と同じ揺れ (今日の発券 / 今日発見) を拾う
            AND t.content ~ '今日の?発[見券]|今日のはっけん'
        )
        AND NOT EXISTS (
          SELECT 1 FROM "AssetEntity" te JOIN "Entity" tg ON tg.id = te."entityId"
          WHERE te."assetId" = a.id AND tg.type = 'tag' AND tg."canonicalName" = '今日の発見'
        )
      ORDER BY a."canonicalDate" DESC NULLS LAST
      LIMIT ${DETAIL_LIMIT}`;
    const assets = rows.map((r) => ({ id: r.id, title: r.title, date: r.canonicalDate?.toISOString() ?? null }));
    if (assets.length === 0) return { status: "ok", summary: "未抽出なし", detail: { assets } };
    return { status: "warn", summary: `未抽出 ${assets.length} 件`, detail: { assets } };
  },
};

const thumbnailsPending: CheckDefinition = {
  key: "process.thumbnails_pending",
  group: "process",
  name: "サムネイル未生成",
  description: "R2 にサムネイルが無い Drive 上の画像・動画 (pnpm cli:thumbnails の対象と同じ条件)",
  notify: false,
  async run(): Promise<CheckOutcome> {
    if (!isR2Configured() || !process.env.R2_PUBLIC_URL) return { status: "unknown", summary: "R2 未設定", detail: {} };
    const count = await prismaInternal.asset.count({ where: thumbnailPendingWhere() });
    return { status: "ok", summary: count === 0 ? "未生成なし" : `未生成 ${count} 件`, detail: { count } };
  },
};

const inboxBacklog: CheckDefinition = {
  key: "process.inbox_backlog",
  group: "process",
  name: "Inbox 滞留",
  description: "status = inbox のアセット数",
  notify: false,
  async run() {
    const count = await prismaInternal.asset.count({ where: { status: "inbox" } });
    return { status: "ok", summary: `${count} 件`, detail: { count } };
  },
};

// ---------------------------------------------------------------------------
// 記事 (Article は非保護テーブル)
// ---------------------------------------------------------------------------

const articleTweetsFailed: CheckDefinition = {
  key: "articles.tweet_failed",
  group: "articles",
  name: "止まった告知ツイート",
  description: "新しい記事の告知ツイート (#463) のうち、3 回失敗した・サイトにページが出ないなどで止まったもの。/articles/tweets で直す",
  notify: true,
  async run() {
    const { rows, count } = await listFailedArticleTweets(DETAIL_LIMIT);
    // 記事の一覧は既存の描き方 (articles: shortId / title) に乗せる
    const articles = rows.map((r) => ({ shortId: r.article.shortId, title: r.article.title || r.article.shortId }));
    if (count === 0) return { status: "ok", summary: "止まった告知なし", detail: { count, articles } };
    return { status: "warn", summary: `止まった告知 ${count} 件 (/articles/tweets): ${rows[0].lastError}`, detail: { count, articles } };
  },
};

const articlesDirty: CheckDefinition = {
  key: "articles.dirty",
  group: "articles",
  name: "未 push の記事",
  description: `dirty な記事の件数と最古の編集日。${ARTICLE_DIRTY_MAX_AGE_DAYS} 日以上放置で注意`,
  notify: true,
  async run({ now }) {
    // 非公開の記事は「公開する」まで送らないので、放置の数に入れない
    const rows = await prisma.article.findMany({
      where: { dirty: true, draft: false },
      orderBy: [{ editedAt: "asc" }, { updatedAt: "asc" }],
      take: DETAIL_LIMIT,
      select: { shortId: true, title: true, path: true, editedAt: true, updatedAt: true },
    });
    const count = await prisma.article.count({ where: { dirty: true, draft: false } });
    const articles = rows.map((a) => ({
      shortId: a.shortId,
      title: a.title || a.path,
      editedAt: a.editedAt?.toISOString() ?? null,
    }));
    if (count === 0) return { status: "ok", summary: "未 push なし", detail: { count, articles } };
    // 取り込み由来の dirty は editedAt が無い (正規化差分だけ) ので updatedAt で代用する
    const oldest = rows.reduce<Date | null>((acc, a) => {
      const d = a.editedAt ?? a.updatedAt;
      return acc == null || d < acc ? d : acc;
    }, null);
    const ageDays = oldest ? (now.getTime() - oldest.getTime()) / 86_400_000 : 0;
    if (ageDays > ARTICLE_DIRTY_MAX_AGE_DAYS) {
      return {
        status: "warn",
        summary: `未 push ${count} 件 (最古 ${Math.floor(ageDays)} 日前)`,
        detail: { count, articles },
      };
    }
    return { status: "ok", summary: `未 push ${count} 件`, detail: { count, articles } };
  },
};

const articlesPending: CheckDefinition = {
  key: "articles.pending",
  group: "articles",
  name: "未反映の紐づけ",
  description: "ArticleSource が pending のまま本文に反映されていない件数",
  notify: false,
  async run() {
    // ArticleSource は保護テーブル。件数と記事 (非保護) しか出さない
    const rows = await prismaInternal.articleSource.groupBy({
      by: ["articleId"],
      where: { status: "pending" },
      _count: { _all: true },
    });
    const count = rows.reduce((n, r) => n + r._count._all, 0);
    if (count === 0) return { status: "ok", summary: "未反映なし", detail: { count, articles: [] } };
    const articles = await prisma.article.findMany({
      where: { id: { in: rows.slice(0, DETAIL_LIMIT).map((r) => r.articleId) } },
      select: { shortId: true, title: true, path: true },
    });
    return {
      status: "ok",
      summary: `未反映 ${count} 件 (${rows.length} 記事)`,
      detail: { count, articles: articles.map((a) => ({ shortId: a.shortId, title: a.title || a.path })) },
    };
  },
};

const articlesGithubDrift: CheckDefinition = {
  key: "articles.github_drift",
  group: "articles",
  name: "GitHub との差",
  description: "GitHub 側 (origin/main) の blob が akashic の取り込み時点 (githubSha) から進んでいる記事",
  notify: true,
  async run(): Promise<CheckOutcome> {
    if (!isGithubConfigured()) return { status: "unknown", summary: "ARTICLES_GITHUB_TOKEN 未設定", detail: {} };
    const head = await getBranchHead();
    const tree = await getTreeBlobs(head.treeSha);
    const articles = await prisma.article.findMany({
      select: { shortId: true, title: true, path: true, githubSha: true },
    });
    const known = new Set(articles.map((a) => a.path));
    // githubSha が無い記事は akashic で作られて未 push のもの。GitHub に無いのは正常
    const changed = articles.filter((a) => {
      const upstream = tree.get(a.path);
      if (a.githubSha == null) return upstream != null;
      return upstream !== a.githubSha;
    });
    // 取り込みは short_id の無い .md も飛ばすが、tree からは分からないので path の規則だけで見る
    const added = [...tree.keys()].filter((p) => isArticlePath(p) && !known.has(p));
    const detail = {
      commitSha: head.commitSha,
      changed: changed.slice(0, DETAIL_LIMIT).map((a) => ({ shortId: a.shortId, title: a.title || a.path, path: a.path })),
      added: added.slice(0, DETAIL_LIMIT),
      changedCount: changed.length,
      addedCount: added.length,
    };
    if (changed.length === 0 && added.length === 0) return { status: "ok", summary: "GitHub と一致", detail };
    const parts = [];
    if (changed.length) parts.push(`GitHub 側が進んだ (または消えた) 記事 ${changed.length} 本`);
    if (added.length) parts.push(`未取り込みの新規 ${added.length} 本`);
    return { status: "warn", summary: `${parts.join(" / ")} → 取り込みが必要`, detail };
  },
};

// ---------------------------------------------------------------------------
// コスト (残クレジット)
// ---------------------------------------------------------------------------

/**
 * プロバイダごとの「あと何日もつか」。判定は `src/lib/costs/summary.ts` の judgeCredit。
 *
 * **要約に金額を入れない。** この 1 行は Discord にも流れるので、残高そのものは
 * /costs (admin のみ) でだけ見せる。detail にも金額は入れない。
 */
function creditChecks(): CheckDefinition[] {
  // **定義を組み立てる時点では DB を触らない。** ここで await すると runAllChecks の
  // per-check の try / タイムアウトの外になり、失敗が評価全体を巻き込む
  // (2026-09-17 の往復事故と同じ形)。3 本のチェックで 1 回だけ引くよう promise を使い回す
  let cache: Promise<Awaited<ReturnType<typeof getProviderSummaries>>> | null = null;
  const load = () => (cache ??= getProviderSummaries());

  // 後払いのプロバイダには残高が無いので見ない
  return ALL_PROVIDERS.filter((p) => !LLM_POSTPAID_PROVIDERS.has(p)).map((provider) => ({
    key: `costs.${provider}`,
    group: "costs" as const,
    name: `${LLM_PROVIDER_LABELS[provider]} の残クレジット`,
    description: "最新の残高スナップショットと直近 7 日のバーンレートから「あと何日もつか」を見る",
    notify: true,
    async run() {
      const s = (await load()).find((x) => x.provider === provider);
      if (!s) return { status: "unknown" as const, summary: "集計できません", detail: {} };
      return {
        status: s.judgement.status,
        summary: s.judgement.summary,
        detail: {
          days: s.days,
          snapshotAt: s.snapshotAt?.toISOString() ?? null,
          unpricedModels: s.unpricedModels,
        },
      };
    },
  }));
}

/** ふぃたんのペーンの月の上限 (docs/fitan-pane-design.md の 7)。上限で止めるのは台帳のほうで、ここは知らせるだけ */
const fitanBudget: CheckDefinition = {
  key: "costs.fitan_pane",
  group: "costs",
  name: "ふぃたんのペーンの今月の分",
  description: "月の上限の 80% を超えたら知らせる。使い切ると翌月 1 日まで頼めない (画面のほかの操作は使える)",
  notify: true,
  async run() {
    if (!isFitanEnabled()) return { status: "ok", summary: "止めています", detail: {} };
    const b = await readBudgetInternal();
    return { ...judgeFitanBudget(b), detail: { percent: b.percent, resetsOn: b.resetsOn } };
  },
};

// ---------------------------------------------------------------------------
// akashic 自身
// ---------------------------------------------------------------------------

/**
 * `prismaInternal` が本当に RLS をバイパスしているかの番犬。
 * `DIRECT_URL` 未設定だと `DATABASE_URL` (app_runtime) に無言でフォールバックし、上のチェックが
 * 全件 0 で「未抽出なし」(fail-open) になる。Asset が 0 件ならその状態とみなして error にする
 */
const internalDbAccess: CheckDefinition = {
  key: "system.internal_db",
  group: "system",
  name: "内部 DB 接続 (prismaInternal)",
  description: "DIRECT_URL 経由で保護テーブルが読めているか (0 件なら RLS に落ちている)",
  notify: true,
  async run() {
    const count = await prismaInternal.asset.count();
    if (count === 0) {
      return { status: "error", summary: "Asset が 0 件。DIRECT_URL 未設定で RLS に落ちている可能性", detail: { count } };
    }
    return { status: "ok", summary: `Asset ${count.toLocaleString("ja-JP")} 件`, detail: { count } };
  },
};

// ---------------------------------------------------------------------------

/**
 * 評価対象のチェック一覧。ハートビートは Job 行に応じて増えるので毎回組み立てる。
 * 並びはグループ順 → 定義順。/status は保存された行を読むので、この並びは cron の応答にだけ出る
 */
export async function getCheckDefinitions(): Promise<CheckDefinition[]> {
  const [freshness, heartbeats] = await Promise.all([sourceFreshnessChecks(), heartbeatChecks()]);
  const all = [
    ...creditChecks(),
    fitanBudget,
    ...freshness,
    ...heartbeats,
    discoveryUnextracted,
    thumbnailsPending,
    inboxBacklog,
    articlesDirty,
    articleTweetsFailed,
    articlesPending,
    articlesGithubDrift,
    internalDbAccess,
  ];
  return all
    .map((c, i) => ({ c, i }))
    .sort((a, b) => CHECK_GROUPS.indexOf(a.c.group) - CHECK_GROUPS.indexOf(b.c.group) || a.i - b.i)
    .map(({ c }) => c);
}

/** 評価できたら outcome、できなかったら failure (理由)。両方入ることはない */
export type CheckRun = { def: CheckDefinition; outcome?: CheckOutcome; failure?: string };

/**
 * 全チェックを**直列で**走らせる。
 *
 * 並列 (Promise.all) にすると 19 本のクエリが同時に Prisma の接続プールを奪い合う。
 * 本番の接続数は 1 なので、待たされたチェックが 10 秒でプールのタイムアウトに当たり
 * 「評価に失敗」になっていた (実際に 2026-09-17 に日中ずっと ok ↔ 異常が往復した)。
 * 直列なら 19 本でも実測 8 秒ほどで、cron の 15 分間隔から見れば充分速い。
 *
 * 例外・タイムアウト・予算切れは `failure` として返す (**error にはしない**)。
 * 測れなかったことと「パイプラインが壊れている」ことは別なので、呼び出し側が
 * 前回の状態を保つ (`evaluate.ts`)。
 */
export async function runAllChecks(ctx: CheckContext): Promise<CheckRun[]> {
  const defs = await getCheckDefinitions();
  const started = Date.now();
  const runs: CheckRun[] = [];
  const durations: { key: string; ms: number }[] = [];
  for (const def of defs) {
    const left = EVALUATION_BUDGET_MS - (Date.now() - started);
    if (left <= 0) {
      runs.push({ def, failure: "評価の時間切れ (予算内に順番が回らなかった)" });
      continue;
    }
    const t = Date.now();
    try {
      runs.push({ def, outcome: await withTimeout(def.run(ctx), Math.min(CHECK_TIMEOUT_MS, left)) });
    } catch (e) {
      runs.push({ def, failure: e instanceof Error ? e.message : String(e) });
    }
    durations.push({ key: def.key, ms: Date.now() - t });
  }
  logRunSummary(runs, durations, Date.now() - started);
  return runs;
}

/**
 * どのチェックが遅い・測れなかったかを Vercel のログに残す (#433)。
 * /status には「N 件を測れず」しか出ず、どれが遅いかは後から分からなかったため。
 * キーと所要時間・理由だけで、detail (記事名など) は出さない
 */
function logRunSummary(runs: CheckRun[], durations: { key: string; ms: number }[], totalMs: number) {
  const slowest = [...durations]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5)
    .map((d) => `${d.key}=${d.ms}ms`)
    .join(" ");
  const failed = runs.filter((r) => r.failure).map((r) => `${r.def.key} (${r.failure})`);
  const line = `[status] ${runs.length} 本 / 計 ${totalMs}ms / 遅い順: ${slowest}`;
  if (failed.length) console.warn(`${line} / 測れず ${failed.length} 件: ${failed.join(", ")}`);
  else console.log(line);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${ms / 1000} 秒以内に終わりませんでした`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
