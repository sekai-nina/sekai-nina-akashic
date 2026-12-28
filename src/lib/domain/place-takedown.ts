import { Prisma } from "@prisma/client";
import { prisma, withClearance, type TransactionClient } from "@/lib/db";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { placeTraces, redactMarkdown, type PlaceIdentity } from "@/lib/articles/place-redact";
import { buildCommitMessage } from "@/lib/articles/push";
import { mapWithConcurrency } from "@/lib/async";
import { gitBlobSha } from "@/lib/github/blob";
import { GithubApiError, commitFiles, getBlobText, isGithubConfigured } from "@/lib/github/client";
import { PLACE_IDENTITY_SELECT, markPushed, readUpstream, renderArticlesForPush, toPlaceIdentity } from "./articles";
import { logAudit } from "./audit";

/**
 * 聖地を限定にした・消したときに、公開リポジトリの**今あるファイル**からすぐ取り除く。
 *
 * 記事の push を待たない。記事に「未送信」の印を付けるだけだと、人が push するまでサイトに残り続けるため。
 * - Akashic の本文を送るのではなく、**GitHub のファイルからサイトに出さない場所だけを抜いて**送る。書きかけの変更・衝突・
 *   「AI 書きたて」・非公開 (draft) のどの記事でも、余計なものを出さずに消せる
 * - 出しているものを減らすだけなので、トークの写しの検査も告知ツイートも通らない。`updated_at` も変えない
 *   (サイトの更新マークは付かない)
 * - コミットの文に聖地の名前を書かない (公開リポジトリなので)。過去のコミットには残る
 * - 公開リポジトリへの push が、サイトのビルドを始める (`notify-site.yml`)
 *
 * 失敗しても例外にしない。聖地の変更はもう保存されているので、結果を監査ログ (`place.takedown`) に残し、
 * 聖地の画面に出す。もう一度「保存」を押すとやり直す
 */
export type TakedownResult =
  /** 載っていそうな記事が無い・公開リポジトリのファイルにもう無い */
  | ({ state: "clean" } & Traces)
  | ({ state: "removed"; articles: string[]; commitUrl: string } & Traces)
  | { state: "failed"; message: string };

/** 記事の文章に残っているもの (記事の題名)。`locates` = どこにあるか分かるもの (URL・住所・座標) / `mentions` = 名前だけ */
interface Traces {
  mentions: string[];
  /** 前の監査ログには無い */
  locates?: string[];
}

const SUBJECT = "地図の情報を更新";
/** 読んでから書くまでに別の push が入ったとき、読み直す回数 */
const ATTEMPTS = 3;

/** この聖地が載っていそうな記事 (広めに拾い、実際にあるかはファイルで見る) */
export function articlesCarrying(p: PlaceIdentity): Prisma.ArticleWhereInput {
  const inline = [{ place_id: p.id }, { name: p.name }, { lat: p.latitude, lng: p.longitude }, ...(p.googleMapsUrl ? [{ google_maps_url: p.googleMapsUrl }] : [])];
  const texts = [p.id, p.name, p.name.replace(/"/g, "'"), ...(p.googleMapsUrl ? [p.googleMapsUrl] : [])];
  return {
    OR: [
      { places: { some: { placeId: p.id } } },
      ...inline.map((v) => ({ frontmatterExtra: { path: ["locations"], array_contains: [v] } })),
      ...[...new Set(texts)].map((t) => ({ body: { contains: t } })),
    ],
  };
}

export async function findCarryingArticleIds(tx: Pick<TransactionClient, "article">, p: PlaceIdentity): Promise<string[]> {
  return (await tx.article.findMany({ where: articlesCarrying(p), select: { id: true } })).map((a) => a.id);
}

/**
 * 公開リポジトリのファイルのうち、サイトに出さない場所が残っているもの (書き込まない)。
 * `place` はいま限定にした・消した聖地。null なら、登録済みで公開の聖地と合わない場所だけを見る
 */
export async function planTakedown(place: PlaceIdentity | null, articleIds: string[]) {
  const [published, articles, { head, tree }] = await Promise.all([
    withClearance("internal", (tx) => tx.place.findMany({ select: PLACE_IDENTITY_SELECT })).then((rows) => rows.map(toPlaceIdentity)),
    // ArticlePlace は限定の聖地だと見えないので、ID で引く
    prisma.article.findMany({ where: { id: { in: articleIds } }, orderBy: { path: "asc" }, select: { id: true, shortId: true, title: true, path: true, githubSha: true } }),
    readUpstream(),
  ]);
  const present = articles.flatMap((a) => (tree.has(a.path) ? [{ ...a, treeSha: tree.get(a.path)! }] : []));
  // 一斉に取ると GitHub の同時接続の制限に当たる
  const files = await mapWithConcurrency(present, 8, async (a) => {
    const before = await getBlobText(a.treeSha);
    const content = redactMarkdown(before, place ? [place] : [], published);
    return { ...a, content, changed: content !== before, traces: place && placeTraces(content, place) };
  });
  return { head, files };
}

/** `articleIds` は、聖地を消したあとに呼ぶとき (つながりがもう無い) に、消す前の記事を渡す */
export async function takeDownPlace(place: PlaceIdentity, options: { articleIds?: string[]; actorId?: string | null } = {}): Promise<TakedownResult> {
  let result: TakedownResult;
  let tried = false;
  try {
    const carrying = options.articleIds ?? (await withClearance("restricted", (tx) => findCarryingArticleIds(tx, place)));
    // 一度も公開リポジトリに載っていない記事は見に行かない。未送信の記事は、Akashic で外した場所が
    // 公開リポジトリにだけ残っていることがあるので、いつも見る
    const ids = (await prisma.article.findMany({ where: { githubSha: { not: null }, OR: [{ id: { in: carrying } }, { dirty: true }] }, select: { id: true } })).map((a) => a.id);
    if (ids.length === 0) {
      result = { state: "clean", mentions: [], locates: [] };
      // 前の失敗の知らせを、画面に残さない
      tried = (await lastTakedown(place.id)) !== null;
    } else {
      tried = true;
      result = await run(place, ids);
    }
  } catch (e) {
    console.error("[place-takedown] サイトから消せませんでした:", e);
    result = { state: "failed", message: e instanceof Error ? e.message : String(e) };
  }
  if (tried || result.state === "failed") {
    await logAudit({ actorId: options.actorId, action: "place.takedown", targetType: "Place", targetId: place.id, metadata: { ...result } }).catch((e: unknown) =>
      console.error("place.takedown の監査ログに失敗:", e),
    );
  }
  return result;
}

/**
 * 記事 1 本の公開リポジトリのファイルから、聖地に登録していない場所・限定の聖地・消した聖地を取り除く
 * (`pnpm cli:takedown-places --article`。限定にしたときの自動の取り除きに失敗し、画面からやり直せないときにも使う)
 */
export async function takeDownUnregistered(articleId: string): Promise<TakedownResult> {
  const result = await run(null, [articleId]);
  await logAudit({ action: "place.takedown", targetType: "Article", targetId: articleId, metadata: { ...result } });
  return result;
}

async function run(place: PlaceIdentity | null, ids: string[]): Promise<TakedownResult> {
  if (!isGithubConfigured()) return { state: "failed", message: "ARTICLES_GITHUB_TOKEN が設定されていません" };
  for (let attempt = 1; ; attempt++) {
    const { head, files } = await planTakedown(place, ids);
    const changed = files.filter((f) => f.changed);
    const titles = (kind: "name" | "where") => files.filter((f) => f.traces === kind).map((f) => f.title || f.path);
    const traces = { mentions: titles("name"), locates: titles("where") };
    let commitUrl = "";
    if (changed.length) {
      try {
        const commit = await commitFiles({ head, message: buildCommitMessage(SUBJECT, changed.map((f) => f.path)), files: changed.map(({ path, content }) => ({ path, content })) });
        commitUrl = commit.url;
      } catch (e) {
        if (e instanceof GithubApiError && e.status === 422 && attempt < ATTEMPTS) continue;
        throw e;
      }
    }
    // GitHub からはもう消えている。DB の印だけ合わせられなくても、消せなかったことにはしない
    await settle(files).catch((e: unknown) => console.error("[place-takedown] push の印を合わせられませんでした:", e));
    return changed.length ? { state: "removed", articles: changed.map((f) => f.title || f.path), ...traces, commitUrl } : { state: "clean", ...traces };
  }
}

/**
 * DB の印を、送ったファイルに合わせる。Akashic の出力と同じになった記事は「未送信」を外し、
 * ほかに書きかけのある記事は `githubSha` だけ進める (次の push が衝突にならないように)。
 * もともと GitHub 側が先に進んでいた記事 (衝突) は触らない
 */
async function settle(files: { id: string; content: string; treeSha: string; githubSha: string | null; changed: boolean }[]) {
  const ours = files.filter((f) => f.githubSha === f.treeSha).map((f) => ({ id: f.id, sha: gitBlobSha(f.content), old: f.treeSha, changed: f.changed }));
  if (ours.length === 0) return;
  const rendered = new Map((await renderArticlesForPush({ id: { in: ours.map((f) => f.id) } })).map((r) => [r.id, r]));
  const same = ours.flatMap((f) => {
    const r = rendered.get(f.id);
    return r?.ok && r.blobSha === f.sha ? [{ id: f.id, updatedAt: r.updatedAt, blobSha: f.sha, changed: f.changed }] : [];
  });
  await markPushed(same.filter((f) => f.changed), same.filter((f) => !f.changed));
  const done = new Set(same.map((f) => f.id));
  for (const f of ours) {
    if (!f.changed || done.has(f.id)) continue;
    // 開いている編集画面を「ほかで変わった」にしないよう、updatedAt は動かさない
    await prisma.$executeRaw`UPDATE "Article" SET "githubSha" = ${f.sha} WHERE id = ${f.id} AND "githubSha" = ${f.old}`;
  }
}

/** この聖地がサイトに出ない公開範囲なら、公開リポジトリから取り除く。出る聖地なら何もしない */
export async function takeDownIfHidden(placeId: string, actorId?: string | null): Promise<TakedownResult | null> {
  const place = await withClearance("restricted", (tx) => tx.place.findUnique({ where: { id: placeId }, select: { ...PLACE_IDENTITY_SELECT, classification: true } }));
  if (!place || isPublishablePlace(place)) return null;
  return takeDownPlace(toPlaceIdentity(place), { actorId });
}

/** 最後に取り除いた結果 (聖地の画面に出す) */
export async function lastTakedown(placeId: string): Promise<{ at: Date; result: TakedownResult } | null> {
  const row = await prisma.auditLog.findFirst({
    where: { targetType: "Place", targetId: placeId, action: "place.takedown" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, metadata: true },
  });
  return row ? { at: row.createdAt, result: row.metadata as unknown as TakedownResult } : null;
}

/** 失敗していたら画面に出す文。成功・対象なしは null */
export function takedownError(r: TakedownResult | null): string | null {
  return r?.state === "failed" ? `公開範囲は変えましたが、サイトからまだ消せていません: ${r.message}。聖地の画面で「保存」を押すとやり直します` : null;
}
