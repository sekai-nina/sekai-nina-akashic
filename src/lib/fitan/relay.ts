import type { Prisma } from "@prisma/client";
import { prisma, withSession } from "@/lib/db";
import { isTalk, type ArticleAssetInput } from "@/lib/article-workflow/render";
import type { TalkText } from "@/lib/article-workflow/talk-copy";
import { findTalkCopies, type TalkCopyScope } from "@/lib/domain/talk-copy";
import { findOp } from "@/lib/ops";
import { OpError, TITLED_KINDS, type CardResult } from "@/lib/ops/define";
import { formatTime } from "@/lib/video/watch";
import { OP_SELECT, savedCard, toOperationCard, type OpRow, type SavedCard } from "./cards";
import { canUseFitan, RUN_DEADLINE_MS, RUN_LEASE_MS, toAiUser, type FitanUser } from "./config";
import { FitanBusyError } from "./ledger";
import type { CallModel } from "./model";
import type { ProposalSet } from "./proposal";
import { targetOfPath, type Target } from "./paths";
import { DECIDES, NO_DECIDES, wording } from "./relay-ops";
import { draftViewing, dossierNamed, namesDossier } from "./relay-draft";
import { savePhotos } from "./relay-photos";
import { decidesFor } from "./remote-store";
import {
  buildCard, hasDossierLink, isDeclined, isRelayRun, linkedTargets, mayPropose, relayRunId, relayThreadId, RELAY_SCREEN, wantsDraft, wantsPhotos,
  type RelayCard, type RelayLine, type RelayOp, isBarePut, numbersIn,
} from "./relay-rules";
import { ask } from "./service";
import { CRASHED, type RelayNotes, type SeenJson } from "./store";
import type { FoundCard, RunStatus } from "./types";

/**
 * Discord からの頼みの中継 (docs/discord-fitan-design.md)。
 *
 * - 動かすのはペーンと同じ `ask()`。ここは、だれの頼みか・どの企画か・何を見せてよいかだけを決める
 * - **ほかの人のいる場所に出す文は、AI の返事ではなく、操作の記録から組み立てる** (`buildCard`)
 * - 中身 (`detail`) は、頼んだ本人だけに見える所に出す。トークの文は、そこにも出さない
 */
export interface RelayReply {
  runId: string;
  card: RelayCard;
  /** 管理者との DM のときだけ */
  detail?: RelayDetail;
}

export interface RelayDetail {
  lines: { text: string; url?: string }[];
  /** 選ぶと、その文がそのまま頼みになる */
  choices: { index: number; label: string }[];
}

/** Discord の ID から、Akashic の使える人を引く。役割は毎回今のものを見る */
export async function relayUser(discordId: string): Promise<FitanUser | null> {
  const user = await prisma.user.findUnique({ where: { discordId }, select: { id: true, role: true, clearance: true } });
  return user && canUseFitan(user) ? user : null;
}

export interface RelayAskInput {
  /** Discord の発言の番号 */
  messageId: string;
  /** チャンネル・スレッド・DM の番号 */
  place: string;
  /** 管理者との DM か */
  private: boolean;
  /** 頼んだ人の元の文。選択肢を押したときは無い */
  text?: string;
  choice?: { runId: string; index: number };
  /** 返信先が前のカードなら、その番号 */
  replyTo?: string;
  context: RelayLine[];
  /** Discord 側が、公開・削除のボタンを受けられるか */
  decide?: boolean;
  /** 頼みの発言か、その返信先に付いていた写真の URL */
  photos?: string[];
}

const POLL_MS = 1_000;

export async function relayAsk(
  user: FitanUser, input: RelayAskInput, baseUrl: string, deps: { callModel?: CallModel } = {},
): Promise<{ reply: RelayReply; changed: string[] }> {
  const threadId = relayThreadId(user.id, input.place);
  const text = input.choice ? await chosenText(user, input.choice) : (input.text ?? "").trim();
  if (!text) throw new OpError("何を頼まれたのか分かりませんでした");
  // 選択肢は 1 つにつき 1 回だけ動く
  const runId = relayRunId(user.id, input.choice ? `choice:${input.choice.runId}:${input.choice.index}` : input.messageId);
  const answer = async (changed: string[] = []) => ({
    reply: await view(user, runId, { baseUrl, shown: input.context.map((l) => l.text).join("\n"), private: input.private }),
    changed,
  });
  const [again, replied, numbered] = await Promise.all([
    exists(user, runId),
    input.replyTo ? targetOf(user, { runId: input.replyTo }) : null,
    input.replyTo ? numberedIn(user, input.replyTo) : [],
  ]);
  if (again) {
    await waitFor(user, runId);
    return answer();
  }

  const links = input.choice ? [] : linkedTargets(text, baseUrl);
  const dossiers = links.filter((l) => l.kind === "dossier");
  const assets = links.filter((l) => l.kind === "asset");
  // 「<素材> をこの企画に入れて」の素材は、入れる先ではない
  const intoDossier = assets.length === links.length && /企画/.test(text);
  const linked = dossiers.length === 1 ? dossiers[0] : links.length === 1 && !intoDossier ? links[0] : null;
  const drafts = wantsDraft(text);
  const byName = !replied && !linked && !input.replyTo && !input.choice && (drafts || namesDossier(text)) ? await dossierNamed(user, text) : null;
  /** 返信先のカード・貼ったリンク・題で、頼んだ人が指したもの */
  const pointed = replied ?? linked ?? byName?.target ?? null;
  // 指したのに 1 つに決まらないときは、直前に触った企画に落とさない
  const unclear = !pointed && (!!input.replyTo || hasDossierLink(text) || (links.length > 0 && !intoDossier) || !!byName?.many || namesDossier(text));
  const recent = pointed || unclear ? null : await targetOf(user, { threadId, since: new Date(Date.now() - 3_600_000), dossiers: drafts || /企画/.test(text) });
  const target = pointed ?? recent;
  const drafting = drafts ? await draftViewing(user, target) : null;
  const numbers = numbersIn(text);
  const marked = new Set([...assets.map((l) => l.id), ...numbered.filter((n) => numbers.has(n.no)).map((n) => n.assetId)]);
  const changed = new Set<string>();
  const { photos = [] } = input;
  const attaches = photos.length > 0 && wantsPhotos(text, !!pointed || (!!recent && isBarePut(text)));
  const decides = input.decide ? await decidesFor(user) : NO_DECIDES;
  let job: Awaited<ReturnType<typeof ask>>;
  try {
    job = await ask(
      user,
      {
        // 下書きの案は、作業台のペーンで続ける。Discord の会話ではなく、新しい会話にする
        threadId: drafting ? null : threadId, text,
        viewing: drafting ?? target, path: drafting ? `/studio/${drafting.dossierId}` : ((target && pageOf(target)) ?? "/studio"),
        relay: {
          runId, chosen: !!input.choice, context: input.context, mayPropose: !drafting && mayPropose(text, !!pointed), declined: isDeclined(text),
          target: drafting?.dossierId ?? target?.id ?? null,
          // 直前に触っただけのものは、消す画面などへ案内するときに使わない
          page: pointed && pageOf(pointed), numbered, marked, decides, guides: new Map(),
          attach: attaches ? () => savePhotos(user, photos) : null,
          photoNote: photos.length && !attaches ? `写真が ${photos.length} 枚付いているが、企画に入れる頼みとは分からなかったので、取り込んでいない。要りそうなら「この写真を企画に入れて」と頼んでもらう` : null,
        },
      },
      deps,
    );
  } catch (e) {
    // 同じ発言が、確かめたすぐあとに 2 回届いた。先の方が動いている
    const twice = e instanceof FitanBusyError || (e as Prisma.PrismaClientKnownRequestError).code === "P2002";
    if (!twice) throw e;
    // 初めての場所に、別の発言が同時に届いた
    if (!(await exists(user, runId))) throw e instanceof FitanBusyError ? e : new FitanBusyError("busy", "前の頼みがまだ終わっていません");
    await waitFor(user, runId);
    return answer();
  }
  await job.run((e) => {
    if (e.t === "op" && e.card.status === "done") changed.add(e.card.op);
  });
  return answer([...changed]);
}

const exists = async (user: FitanUser, runId: string) => !!(await withSession(user, (tx) => tx.fitanRun.findFirst({ where: { id: runId, ownerId: user.id }, select: { id: true } })));

async function waitFor(user: FitanUser, runId: string) {
  const until = Date.now() + RUN_DEADLINE_MS;
  while (Date.now() < until) {
    const r = await withSession(user, (tx) => tx.fitanRun.findUnique({ where: { id: runId }, select: { status: true, createdAt: true } }));
    if (r?.status !== "running" || r.createdAt.getTime() < Date.now() - RUN_LEASE_MS) return;
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

async function chosenText(user: FitanUser, c: { runId: string; index: number }): Promise<string> {
  const text = (await replyData(user, c.runId)).choices?.[c.index];
  if (!text) throw new OpError("その選択肢は、もう使えません");
  return text;
}

interface ReplyData {
  found?: FoundCard[];
  choices?: string[];
  proposals?: ProposalSet;
  relay?: RelayNotes;
}
/** その頼みの返事に残した中身。本人の、Discord からの頼みだけ */
async function replyData(user: FitanUser, runId: string): Promise<ReplyData> {
  if (!isRelayRun(runId)) return {};
  const m = await withSession(user, (tx) => tx.fitanMessage.findFirst({ where: { runId, ownerId: user.id, role: "assistant" }, select: { data: true } }));
  return (m?.data ?? {}) as ReplyData;
}

const PAGES: Partial<Record<Target["kind"], string>> = { asset: "assets", dossier: "studio", article: "articles", word: "dictionary", place: "places", announcement: "announcements", meetgreet: "meetgreets", live: "lives", song: "songs", repo: "repo" };
const pageOf = (t: Target) => (PAGES[t.kind] ? `/${PAGES[t.kind]}/${t.id}` : null);

/** その回・この 1 時間に触ったもの (企画・聖地・辞典の項目など)。1 つに決まらない・もう無いなら null */
async function targetOf(user: FitanUser, by: { runId: string } | { threadId: string; since: Date; dossiers: boolean }): Promise<Target | null> {
  const rows = await withSession(user, (tx) =>
    tx.fitanOperation.findMany({
      where: { ownerId: user.id, status: "done", ...("runId" in by ? { runId: by.runId } : { run: { threadId: by.threadId }, createdAt: { gte: by.since }, ...(by.dossiers ? { op: { startsWith: "dossier." } } : {}) }) },
      orderBy: { createdAt: "desc" }, take: 20, select: ROW,
    }),
  );
  // 「最後に触ったもの」は、いちばん新しい頼みの分だけを見る
  const found = new Map(rows.filter((r) => r.runId === rows[0].runId).flatMap((r) => {
    const path = toRelayOp(r, new Map()).path;
    const t = path ? targetOfPath(path)?.target : null;
    return t ? [[t.id, t] as const] : [];
  }));
  if (!rows.length && "runId" in by) {
    const { proposals } = await replyData(user, by.runId);
    if (proposals) found.set(proposals.dossierId, { kind: "dossier", id: proposals.dossierId });
  }
  const [one] = found.values();
  if (found.size !== 1) return null;
  if (one.kind !== "dossier") return one;
  return (await withSession(user, (tx) => tx.dossier.findFirst({ where: { id: one.id }, select: { id: true } }))) ? one : null;
}

/** 「中身を見る」に出す番号。「2 と 3 を外して」と言えるように、AI にも同じ番号を渡す */
function numberedLines(rows: readonly OpRow[], found: readonly FoundCard[]): { no: number; assetId: string | null; title: string; row: string | null }[] {
  const items = rows.flatMap((r) => (r.status !== "done" ? [] : ((r.after as { items?: { assetId: string | null; caption: string }[] } | null)?.items ?? []).map((x) => ({ assetId: x.assetId, title: x.caption || "(題名なし)", row: r.id }))));
  return [...items, ...found.map((f) => ({ assetId: f.type === "asset" ? f.id : null, title: f.title, row: null }))].map((x, i) => ({ no: i + 1, ...x }));
}

async function numberedIn(user: FitanUser, runId: string) {
  const [rows, data] = await Promise.all([
    withSession(user, (tx) => tx.fitanOperation.findMany({ where: { runId, ownerId: user.id }, orderBy: ROW_ORDER, select: ROW })),
    replyData(user, runId),
  ]);
  return numberedLines(rows, data.found ?? []).flatMap(({ no, assetId, title }) => (assetId ? [{ no, assetId, title }] : [])).slice(0, 60);
}

// ------------------------------------------------------------
// 見せるもの
// ------------------------------------------------------------

const ROW = { ...OP_SELECT, count: true } as const;
const ROW_ORDER = [{ createdAt: "asc" as const }, { id: "asc" as const }];

/** 画面のパス。検索の言葉などの付け足しは落とす */
const pathOf = (href: string | null) => (href && /^\/[\w/-]*$/.test(href.split(/[?#]/)[0]) ? href.split(/[?#]/)[0] : null);

/** 操作の記録から、カードに要る分だけを取り出す */
function toRelayOp(row: OpRow & { count: number }, titles: ReadonlyMap<string, string>, seen: SeenJson = {}): RelayOp {
  const card = toOperationCard(row);
  const saved = savedCard(row.before);
  const input = (saved?.input ?? {}) as { dossierId?: string; title?: string; memo?: string };
  const before = (row.before ?? {}) as { title?: string; summary?: string };
  const after = (row.after ?? {}) as { dossierId?: string; title?: string; summary?: string; items?: unknown[] };
  const op = findOp(row.op);
  const mine = row.op.startsWith("dossier.");
  const dossierId = mine ? (after.dossierId ?? input.dossierId ?? null) : null;
  const edit = row.op === "dossier.edit";
  const decide = DECIDES[row.op] ?? null;
  /** 消したものの画面は、もう無い */
  const gone = decide === "delete" && card.status === "done";
  const result = (row.after as { result?: CardResult } | null)?.result;
  const state = saved?.draft.state as { assetIds?: string[]; twin?: boolean } | undefined;
  const dossierTitle = (row.op === "dossier.create" ? (after.title ?? input.title) : edit ? after.title : undefined) ?? titles.get(dossierId ?? "") ?? "";
  // 記録の文に出てくる名前。出してよいか (もう見えている言葉か) は buildCard が見る
  const text = [card.summary, ...(card.confirm?.rows.flatMap((r) => r.lines) ?? [])].join("\n");
  const known = [...TITLED_KINDS.filter((k) => k !== "dossiers").flatMap((k) => seen[k] ?? []), ...(seen.places ?? []), ...(seen.assets ?? [])].map(([, title]) => title);
  return {
    op: row.op,
    label: op?.label ?? "",
    status: card.status,
    undoable: card.undoable,
    path: gone ? null : dossierId ? `/studio/${dossierId}` : mine ? null : pathOf(row.href),
    dossierId,
    dossierTitle,
    // 公開・削除は、対象の名前だけ。一緒に見た別のものを、対象のように出さない
    names: [...new Set(decide ? strongLines(saved, result) : known)].filter((t) => t.length >= 2 && t !== dossierTitle && (decide || text.includes(t))).slice(0, 5),
    assets: after.items?.length ?? state?.assetIds?.length ?? 0,
    count: row.count || (saved && op?.risk === "undoable" ? op.count(saved.input) : 0),
    changed: edit
      ? saved ? { title: input.title !== undefined, memo: input.memo !== undefined } : { title: before.title !== after.title, memo: before.summary !== after.summary }
      : { title: false, memo: false },
    button: card.confirm?.button ?? "",
    twin: !!state?.twin,
    exposes: !!saved?.draft.exposes,
    decide,
    // 実行したあとの見出しには、消したものの名前が入ることがある
    doneTitle: decide === "delete" ? wording(op?.label ?? "", "done") : decide ? (result?.title ?? "") : "",
    hides: result?.follow?.op === "article.hide",
  };
}

/** カードの、目立たせた行 (何を公開する・消すか) */
const strongLines = (saved: SavedCard | null, result?: CardResult) => (saved?.draft.rows ?? result?.rows ?? []).filter((r) => r.strong || (!saved && r.label === "記事")).flatMap((r) => r.lines);

/** 調べる前の途中経過。これしか無い回は、道具を 1 つも使っていない */
const IDLE_STEPS = new Set(["考えています", "見ているものを読んでいます"]);

export async function load(user: FitanUser, runId: string) {
  return withSession(user, async (tx) => {
    const run = isRelayRun(runId) ? await tx.fitanRun.findFirst({ where: { id: runId, ownerId: user.id }, select: { threadId: true, status: true, error: true, seen: true, createdAt: true } }) : null;
    if (!run?.threadId) throw new OpError("その頼みは見つかりません");
    const { threadId } = run;
    const [rows, reply, asked, touched, earlier] = await Promise.all([
      tx.fitanOperation.findMany({ where: { runId, ownerId: user.id }, orderBy: ROW_ORDER, select: ROW }),
      tx.fitanMessage.findFirst({ where: { runId, role: "assistant" }, select: { text: true, data: true } }),
      // その場所で本人が書いた文。選択肢を押した文は入れない
      tx.fitanMessage.findMany({ where: { threadId, role: "user" }, orderBy: { createdAt: "desc" }, take: 40, select: { text: true, data: true } }),
      tx.fitanOperation.count({ where: { ownerId: user.id, run: { threadId } } }),
      // 1 回分の記録は 200 件までなので、前の回に見せた素材も合わせてトークの文を確かめる
      tx.fitanRun.findMany({ where: { threadId, createdAt: { lte: run.createdAt } }, orderBy: { createdAt: "desc" }, take: 8, select: { seen: true, steps: true } }),
    ]);
    const ids = rows.flatMap((r) => toRelayOp(r, new Map()).dossierId ?? []);
    const dossiers = ids.length ? await tx.dossier.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } }) : [];
    const data = (reply?.data ?? {}) as ReplyData;
    const crashed = run.status === "running" && run.createdAt.getTime() < Date.now() - RUN_LEASE_MS;
    const seen = run.seen as SeenJson;
    const seenIds = (pick: (s: SeenJson) => string[]) => [...new Set(earlier.flatMap((e) => pick(e.seen as SeenJson)))];
    const firsts = (k: "assets" | "dossiers" | "clips" | "words" | "testimonials") => seenIds((s) => ((s[k] ?? []) as [string, ...string[]][]).map(([id]) => id));
    return {
      threadId,
      status: crashed ? ("failed" as const) : (run.status as RunStatus),
      error: crashed ? CRASHED : run.error,
      // 進捗や X の言及のように、見たものの一覧に残らない道具もあるので、途中経過も見る
      // 項目 (エンティティ) の画面のように、見たものの一覧に残らないものもある
      looked: touched > 0 || asked.some((m) => !!(m.data as { viewing?: string }).viewing) || Object.values(seen).some((v) => Array.isArray(v) && v.length > 0) || earlier.some((e) => (e.steps as string[]).some((s) => !IDLE_STEPS.has(s))),
      assetIds: [...new Set([...firsts("assets"), ...seenIds((s) => s.opened ?? [])])],
      dossierIds: firsts("dossiers"),
      clipIds: firsts("clips"),
      wordIds: firsts("words"),
      testimonialIds: firsts("testimonials"),
      rows,
      ops: rows.map((r) => toRelayOp(r, new Map(dossiers.map((d) => [d.id, d.title])), seen)),
      text: reply?.text ?? "",
      found: data.found ?? [],
      choices: data.choices ?? [],
      proposals: data.proposals ?? null,
      notes: data.relay ?? null,
      said: asked.filter((m) => (m.data as { screen?: string }).screen === RELAY_SCREEN).map((m) => m.text),
    };
  });
}
type Loaded = Awaited<ReturnType<typeof load>>;

export interface ViewOptions {
  baseUrl: string;
  /** もうその場所に出ている言葉 */
  shown: string;
  private: boolean;
}

export async function view(user: FitanUser, runId: string, o: ViewOptions): Promise<RelayReply> {
  const r = await load(user, runId);
  const card = buildCard({
    status: r.status, error: r.error, ops: r.ops, found: r.found.length, choices: r.choices.length,
    openText: !o.private && r.status === "done" && !r.looked ? r.text : null,
    visible: [...r.said, o.shown].join("\n"),
    baseUrl: o.baseUrl,
    guides: r.notes?.guides, photos: r.notes?.photos,
    proposals: r.proposals && { count: r.proposals.items.length, dossierId: r.proposals.dossierId, threadId: r.threadId },
  });
  return { runId, card, ...(o.private && r.status !== "running" ? { detail: await detailOf(user, r, o.baseUrl) } : {}) };
}

/** 「中身を見る」。頼んだ本人だけに見せる */
export async function relayDetail(user: FitanUser, runId: string, baseUrl: string): Promise<RelayDetail> {
  return detailOf(user, await load(user, runId), baseUrl);
}

export const HIDDEN = "（トークの文があるので、ここには出しません）";

async function detailOf(user: FitanUser, r: Loaded, baseUrl: string): Promise<RelayDetail> {
  const url = (href: string | null) => (href ? { url: new URL(href, baseUrl).href } : {});
  const lines: RelayDetail["lines"] = [];
  const numbers = numberedLines(r.rows, r.found);
  for (const row of r.rows) {
    const c = toOperationCard(row);
    if (c.confirm && c.status !== "canceled") {
      lines.push({ text: c.confirm.title }, ...c.confirm.rows.flatMap((x) => x.lines.map((l) => ({ text: `${x.label}: ${l}` }))));
      if (c.message) lines.push({ text: c.message });
    } else if (c.status === "done" || c.status === "undone") {
      lines.push({ text: `${c.status === "undone" ? "元に戻しました: " : ""}${c.summary}`, ...url(c.status === "undone" ? null : c.href) });
      for (const x of numbers.filter((n) => n.row === row.id)) lines.push({ text: `${x.no}. ${x.title}`, ...url(x.assetId && `/assets/${x.assetId}`) });
    } else if (c.message) lines.push({ text: c.message });
  }
  if (r.text) lines.push(...r.text.split("\n").filter((l) => l.trim()).map((text) => ({ text })));
  const mine = numbers.filter((n) => n.row === null);
  for (const [i, f] of r.found.entries()) lines.push({ text: [`${mine[i].no}. ${f.title}`, f.meta, f.play && formatTime(f.play.sec ?? 0)].filter(Boolean).join(" · "), ...url(f.play?.href ?? f.href) });
  const choices = r.choices.map((label, index) => ({ index, label }));
  return hideTalk(user, { lines, choices }, () => talkScope(user, r));
}

/** その場所の会話で見たものから、トークの文を探す範囲 */
export async function talkScope(user: FitanUser, r: Loaded): Promise<TalkCopyScope> {
  const [talks, more] = await Promise.all([talkExcerpts(user, r.dossierIds, r.clipIds), quotedAssets(user, r.wordIds, r.testimonialIds)]);
  return { assetIds: [...r.assetIds, ...more], talks };
}

/** 辞典の使用例・口コミの元の素材。文だけが返事に出て、素材そのものは見ていないことがある */
async function quotedAssets(user: FitanUser, wordIds: string[], testimonialIds: string[]): Promise<string[]> {
  if (!wordIds.length && !testimonialIds.length) return [];
  const [words, testimonials] = await withSession(user, (tx) => Promise.all([
    tx.dictionaryEntry.findMany({ where: { id: { in: wordIds } }, select: { stats: true, examples: { select: { assetId: true } } } }),
    tx.testimonial.findMany({ where: { id: { in: testimonialIds } }, select: { assetId: true } }),
  ]));
  const found = words.flatMap((w) => [...w.examples.map((e) => e.assetId), ...((w.stats as { occurrences?: { assetId: string }[] } | null)?.occurrences ?? []).map((o) => o.assetId)]);
  return [...new Set([...found, ...testimonials.map((t) => t.assetId)].filter((id): id is string => !!id))];
}

/** 見た企画・クリップに入っているトークの抜粋。本文の無い動画のトークは、ここにしか文が無い */
async function talkExcerpts(user: FitanUser, dossierIds: string[], clipIds: string[]): Promise<TalkText[]> {
  if (!dossierIds.length && !clipIds.length) return [];
  const items = await withSession(user, (tx) =>
    tx.dossierItem.findMany({
      where: { OR: [{ dossierId: { in: dossierIds } }, { id: { in: clipIds } }, { clipGroupId: { in: clipIds } }], excerpt: { not: "" }, assetId: { not: null } },
      select: { excerpt: true, asset: { select: { title: true, sourceRecords: { select: { sourceKind: true, title: true, url: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1 } } } },
    }),
  );
  return items.flatMap(({ excerpt, asset }) => {
    if (!asset) return [];
    const s = asset.sourceRecords[0];
    const talk = isTalk({ title: asset.title, source: s ? { kind: s.sourceKind, title: s.title, url: s.url, publishedAt: null } : null } as ArticleAssetInput);
    return talk ? [{ label: asset.title, text: excerpt }] : [];
  });
}

/** トークの文と同じ所がある行を落とす (リンクは残す)。確かめられなければ、文は 1 つも出さない */
export async function hideTalk(user: FitanUser, d: RelayDetail, scopeOf: () => Promise<TalkCopyScope>, find = findTalkCopies): Promise<RelayDetail> {
  const hideAll = { lines: [{ text: HIDDEN }, ...d.lines.flatMap((l) => (l.url ? [{ text: "リンク", url: l.url }] : []))], choices: [] };
  const all = (x: RelayDetail) => [...x.lines.map((l) => l.text), ...x.choices.map((c) => c.label)].join("\n");
  const reader = toAiUser(user);
  try {
    const scope = await scopeOf();
    const copies = await find(reader, all(d), scope);
    if (!copies.length) return d;
    // 写しは行をまたぐことがあるので、どちらかがどちらかを含む行を全部落とす
    const flat = (s: string) => s.replace(/\s/g, "");
    const parts = copies.flatMap((c) => c.text.split("\n")).map(flat).filter(Boolean);
    const hit = (s: string) => parts.some((p) => flat(s).includes(p));
    const rest = { lines: d.lines.map((l) => (hit(l.text) ? { ...l, text: HIDDEN } : l)), choices: d.choices.filter((c) => !hit(c.label)) };
    return (await find(reader, all(rest), scope)).length ? hideAll : rest;
  } catch (e) {
    console.error("[fitan] トークの写しを確かめられませんでした", e instanceof Error ? e.name : e);
    return hideAll;
  }
}
