import * as z from "zod";
import type { TransactionClient } from "@/lib/db";
import { bodyLines } from "@/lib/fitan/proposal";
import type { CandidateGroup } from "@/lib/meetgreet/candidates";
import { previewArticle, saveArticle, type ArticleTarget } from "@/lib/domain/article-generate";
import { WorkflowInputError } from "@/lib/domain/article-workflow";
import { deleteLive, getLive, livePeriodLabel, type LiveDetail } from "@/lib/domain/lives";
import { deleteMeetGreet, getMeetGreet, meetGreetTitle, type MeetGreetDetail } from "@/lib/domain/meetgreets";
import { MEETGREET_CANDIDATE_GROUP_LABELS, todayJst } from "@/lib/utils";
import { assertNotEditing } from "./article";
import { assertSeen, CardStale, defineOp, ID, OpError, titleLines, type CardDraft, type CardResult, type CardRow, type OpContext, type OpUser, type Seen } from "./define";
import { noteAsset } from "./read";
import { SITE_GONE } from "./site";
import { WRITERS } from "./write";

/**
 * ミーグリとライブで共通の操作 (docs/fitan-pane-design.md の 16): 記事を組む・登録を消す・作った企画の後始末。
 * 記事の本文は、画面のボタンと同じく素材から機械が組む (AI は呼ばないので費用はかからない)。
 */

/** ドメイン層の「入力が正しくない」を、AI と画面に見せる失敗にする */
export async function asked<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof WorkflowInputError) throw new OpError(e.message);
    throw e;
  }
}

/**
 * ドメイン層の処理を順に呼ぶ。途中で断られたら、そこまでの変更は残るので、理由を返して呼び出し元に記録させる。
 * 1 つ目で断られたら何も変わっていないので、そのまま投げる
 */
export async function inOrder(steps: readonly (() => Promise<unknown>)[]): Promise<string | null> {
  for (const [n, step] of steps.entries()) {
    try {
      await asked(step);
    } catch (e) {
      if (n && e instanceof OpError) return e.message;
      throw e;
    }
  }
  return null;
}

/** 公開サイトの「次回以降のミーグリ」に出る回か */
export const isUpcoming = (date: string) => date >= todayJst();

/** 題名を見せて、書き込みに使えるようにする */
export function noteContainer(seen: Seen, c: { dossierId: string; dossier: { title: string } | null; article: { shortId: string; title: string } | null }) {
  if (c.dossier) seen.dossiers.set(c.dossierId, { title: c.dossier.title });
  if (c.article) seen.articles.set(c.article.shortId, { title: c.article.title });
}

export function containerForAi(c: {
  dossierId: string;
  dossier: { title: string; itemCount?: number } | null;
  article: { shortId: string; title: string; draft: boolean; dirty: boolean } | null;
  reports: { keep: number; total: number } | null;
  repoCollection: { id: string; name: string; lastFetchedAt: Date | null } | null;
  needsSync: boolean;
}) {
  return {
    dossier: c.dossier ? { id: c.dossierId, title: c.dossier.title } : null,
    article: c.article ? { shortId: c.article.shortId, title: c.article.title, published: !c.article.draft, notSentYet: c.article.dirty, newMaterials: c.needsSync } : null,
    reports: c.reports && c.repoCollection ? { collectionId: c.repoCollection.id, picked: c.reports.keep, total: c.reports.total, fetched: !!c.repoCollection.lastFetchedAt } : null,
  };
}

/** スケッチのために人が用意したもの。どれかがあれば、登録を戻さない */
export const SKETCH = { sketchKey: true, sketchCandidates: true, sketchRefs: true, extraSketchPrompt: true } as const;
export const hasSketch = (s: { sketchKey: string | null; sketchCandidates: unknown; sketchRefs: unknown; extraSketchPrompt: string }) =>
  !!s.sketchKey || !!s.extraSketchPrompt || [s.sketchCandidates, s.sketchRefs].some((v) => Array.isArray(v) && v.length > 0);

const CANDIDATES_SHOWN = 30;

/** まだ企画に入れていない素材の候補。画面で初めからチェックが付くもの (suggested) を先に出す */
export function candidatesForAi(seen: Seen, groups: readonly CandidateGroup[]) {
  const all = groups.flatMap((g) => g.assets.map((a) => ({ g, a })));
  const left = all.filter((x) => !x.a.inDossier).sort((x, y) => Number(y.a.suggested) - Number(x.a.suggested));
  const shown = left.slice(0, CANDIDATES_SHOWN);
  for (const { a } of shown) noteAsset(seen, { ...a, canonicalDate: a.canonicalDate ? new Date(a.canonicalDate) : null });
  return {
    inDossier: all.length - left.length,
    left: left.length,
    items: shown.map(({ g, a }) => ({ id: a.id, group: MEETGREET_CANDIDATE_GROUP_LABELS[g.kind], title: a.title.slice(0, 80), suggested: a.suggested, ...(a.textPreview ? { text: a.textPreview.slice(0, 60) } : {}) })),
  };
}

/**
 * ふぃたんが作った企画と X レポの収集を、作ったときのままなら消す。素材・レポ・記事・メモが入っていれば消さない。
 * `items` は一緒に入れた企画の行
 */
export async function dropFreshContainer(tx: TransactionClient, c: { dossierId: string; title: string; summary: string; collectionId?: string | null; items?: readonly string[] }) {
  const changed = new OpError("作ったあとで、企画に素材・レポ・メモ・記事などが足されているので戻せません。消すときは画面から消してください");
  await tx.$queryRaw`SELECT id FROM "Dossier" WHERE id = ${c.dossierId} FOR UPDATE`;
  const d = await tx.dossier.findUnique({
    where: { id: c.dossierId },
    select: { title: true, summary: true, items: { select: { id: true, note: true, excerpt: true } }, _count: { select: { placeCandidates: true, articles: true, watchNotes: true } } },
  });
  if (!d) throw new OpError("この企画はもうありません");
  const mine = new Set(c.items ?? []);
  if (d.title !== c.title || d.summary !== c.summary || d.items.some((i) => !mine.has(i.id) || i.note || i.excerpt) || d._count.placeCandidates + d._count.articles + d._count.watchNotes > 0) throw changed;
  if (c.collectionId) {
    await tx.$queryRaw`SELECT id FROM "RepoCollection" WHERE id = ${c.collectionId} FOR UPDATE`;
    if (await tx.repoTweet.count({ where: { collectionId: c.collectionId } })) throw changed;
    await tx.repoCollection.deleteMany({ where: { id: c.collectionId } });
  }
  await tx.dossier.delete({ where: { id: c.dossierId } });
}

// ---------- どちらか 1 つ ----------

const WHICH = z.object({ meetGreetId: ID.optional(), liveId: ID.optional() }).refine((i) => !!i.meetGreetId !== !!i.liveId, "meetGreetId か liveId のどちらか 1 つを渡してください");
type Found = { kind: "meetgreet"; row: MeetGreetDetail; name: string; href: string } | { kind: "live"; row: LiveDetail; name: string; href: string };

async function findEvent(ctx: OpContext, i: z.output<typeof WHICH>): Promise<Found> {
  if (i.meetGreetId) {
    assertSeen(ctx, "meetGreets", [i.meetGreetId]);
    const row = await getMeetGreet(ctx.user, i.meetGreetId);
    if (row) return { kind: "meetgreet", row, name: meetGreetTitle(row), href: `/meetgreets/${row.id}` };
  } else {
    assertSeen(ctx, "lives", [i.liveId!]);
    const row = await getLive(ctx.user, i.liveId!);
    if (row) return { kind: "live", row, name: row.name, href: `/lives/${row.id}` };
  }
  throw new OpError("その回・ライブは見つかりません");
}

// ---------- 消す ----------

export const deleteEventOp = defineOp({
  name: "event.delete",
  tool: "prepare_event_delete",
  label: "ミーグリ・ライブの登録を消す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["remove"],
  about: ["meetgreet", "live"],
  area: ["meetgreet", "live"],
  step: "登録を確かめています",
  description: "ミーグリの 1 回か、ライブの登録を消す確認カードを出す。企画・X レポの収集・記事は残る。ライブの公演 1 つだけを消すなら save_live の removePerformances。",
  input: WHICH,
  async prepare(ctx, i): Promise<CardDraft> {
    const f = await findEvent(ctx, i);
    if (ctx.user.role !== "admin" && f.row.createdBy.id !== ctx.user.id) throw new OpError("消せるのは、作った人か管理者だけです");
    const lost: string[] = [];
    if (f.kind === "live") {
      const songs = f.row.performances.filter((p) => p.setlist.length).length;
      lost.push(`公演 ${f.row.performances.length} つ（${livePeriodLabel(f.row)}）`, ...(songs ? [`セットリスト ${songs} 公演分`] : []));
    } else if (f.row.previewOutfit) lost.push("予告（コーデ）");
    if (f.row.sketchKey) lost.push("スケッチ");
    if (f.row.article) lost.push("記事とのつながり（記事は残る）");
    return {
      title: f.kind === "live" ? "このライブの登録を消しますか？" : "この回の登録を消しますか？",
      button: "消す",
      rows: [
        { label: f.kind === "live" ? "ライブ" : "ミーグリ", lines: [f.name], strong: true },
        ...(lost.length ? [{ label: "一緒に消えるもの", lines: lost }] : []),
        { label: "残るもの", lines: [`企画「${f.row.dossier?.title ?? "(見えない企画)"}」`, ...(f.row.repoCollection ? [`X レポの収集「${f.row.repoCollection.name}」`] : []), ...(f.row.article ? [`記事「${f.row.article.title}」`] : [])] },
      ],
      note: `「元に戻す」はできません。${f.kind === "meetgreet" && isUpcoming(f.row.date) ? `公開サイトの「次回以降のミーグリ」からも消えます。${SITE_GONE}` : ""}`,
      href: f.href,
      state: { id: f.row.id, updatedAt: f.row.updatedAt.toISOString() },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const f = await findEvent(ctx, i);
    await asked(() => (f.kind === "live" ? deleteLive(ctx.user, f.row.id) : deleteMeetGreet(ctx.user, f.row.id)));
    return { title: `「${f.name}」の登録を消しました`, rows: draft.rows.filter((r) => r.label === "残るもの"), href: `/studio/${f.row.dossierId}` };
  },
});

// ---------- 記事を組む ----------

const BODY_SHOWN = 1_500;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…（続きは記事で見られます）` : s);

export const composeArticleOp = defineOp({
  name: "event.article",
  tool: "prepare_event_article",
  label: "ミーグリ・ライブの記事を組む",
  risk: "confirm",
  roles: WRITERS,
  intents: ["create", "add"],
  about: ["meetgreet", "live"],
  area: ["meetgreet", "live"],
  step: "素材から記事を組んでいます",
  description:
    "ミーグリの回かライブの記事を、企画の素材・選んだレポから機械で組む確認カードを出す (画面の「記事」のボタンと同じ。AI の費用はかからない)。記事が無ければ非公開で作り、あれば足りない分だけを足す。" +
    "素材がまだ企画に無ければ、先に read_meetgreets / read_lives の候補を add_to_dossier で入れるか聞く。",
  input: WHICH,
  async prepare(ctx, i): Promise<CardDraft> {
    const f = await findEvent(ctx, i);
    if (f.row.article) assertNotEditing(ctx, f.row.article.shortId);
    const p = await asked(() => previewArticle(ctx.user, targetOf(f)));
    if (p.mode === "append" && p.empty) throw new OpError(`記事「${f.row.article?.title ?? f.name}」に足すものはありません。企画の素材か、選んだレポが増えたら頼んでください`);
    const added = bodyLines(p.body).filter((_, n) => p.addedLines.includes(n)).filter((l) => l.trim());
    const rows: CardRow[] = [
      { label: f.kind === "live" ? "ライブ" : "ミーグリ", lines: [f.name], strong: true },
      ...(p.mode === "create"
        ? [{ label: "作る記事", lines: [p.title] }, { label: "本文", lines: clip(p.body, BODY_SHOWN).split("\n").filter((l) => l.trim()) }]
        : [
            { label: "記事", lines: [`${f.row.article?.title ?? p.title}（${f.row.article?.draft === false ? "公開中" : "非公開"}）`] },
            { label: `足すもの ${p.additions.length} 件`, lines: titleLines(p.additions.map((a) => a.label), 20) },
            added.length || p.newSources.length
              ? { label: "増える行", lines: clip(added.join("\n"), BODY_SHOWN).split("\n") }
              : { label: "変わる所", lines: ["ライブの情報（公演・衣装の絵と曲）だけ。本文は変わらない"] },
          ]),
      { label: "足す出典", lines: [p.newSources.length ? `${p.newSources.length} 件` : "なし"] },
      ...(p.droppedByClearance ? [{ label: "載せないもの", lines: [`機密が上の素材 ${p.droppedByClearance} 件`], warn: true }] : []),
    ];
    return {
      title: p.mode === "create" ? "この記事を作りますか？" : "この記事に足しますか？",
      button: p.mode === "create" ? "記事を作る" : "記事に足す",
      rows,
      note: p.mode === "create" ? "非公開で作るので、サイトにはまだ出ません。作った記事は、画面からは消せません。" : "「元に戻す」はできません。サイトには、記事を push するまで出ません。",
      href: f.href,
      state: { digest: p.digest, mode: p.mode },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const f = await findEvent(ctx, i);
    const { digest } = draft.state as { digest: string };
    const r = await asked(() => saveArticle(ctx.user, targetOf(f), digest));
    if (!r.ok) throw r.changed ? new CardStale(r.error) : new OpError(r.error);
    const live = f.row.article?.draft === false;
    return {
      title: r.mode === "create" ? "記事を非公開で作りました" : "記事に足しました",
      rows: [{ label: "出典", lines: [`${r.sources} 件`] }, ...(r.failed.length ? [{ label: "入れられなかった出典", lines: titleLines(r.failed), warn: true }] : [])],
      links: [{ label: "記事を開く", href: `/articles/${r.shortId}` }],
      ...(r.mode === "append" && live ? { follow: { label: "この記事を push する", op: "article.push", input: { publish: [], update: [r.shortId] } } } : {}),
      href: `/articles/${r.shortId}`,
    };
  },
});

const targetOf = (f: Found): ArticleTarget => (f.kind === "live" ? { kind: "live", live: f.row } : { kind: "meetgreet", meetGreet: f.row });

/** 開いている画面の回・ライブ */
export async function eventForScreen(user: OpUser, kind: "meetgreet" | "live", id: string, seen: Seen) {
  const row = kind === "live" ? await getLive(user, id) : await getMeetGreet(user, id);
  if (!row) return null;
  const title = "name" in row ? row.name : meetGreetTitle(row);
  seen[kind === "live" ? "lives" : "meetGreets"].set(row.id, { title });
  noteContainer(seen, row);
  return { title, data: { id: row.id, title, ...("name" in row ? { period: livePeriodLabel(row) } : { date: row.date }), ...containerForAi(row) } };
}
