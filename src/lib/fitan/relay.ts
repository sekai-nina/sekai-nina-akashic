import type { Prisma } from "@prisma/client";
import { prisma, withSession } from "@/lib/db";
import { isTalk, type ArticleAssetInput } from "@/lib/article-workflow/render";
import type { TalkText } from "@/lib/article-workflow/talk-copy";
import { findTalkCopies, type TalkCopyScope } from "@/lib/domain/talk-copy";
import { OpError } from "@/lib/ops/define";
import { formatTime } from "@/lib/video/watch";
import { OP_SELECT, savedCard, toOperationCard, type OpRow } from "./cards";
import { canUseFitan, RUN_DEADLINE_MS, RUN_LEASE_MS, toAiUser, type FitanUser } from "./config";
import { FitanBusyError } from "./ledger";
import type { CallModel } from "./model";
import {
  buildCard, hasDossierLink, isDeclined, isRelayThread, linkedDossier, mayPropose, relayRunId, relayThreadId, RELAY_SCREEN,
  type RelayCard, type RelayLine, type RelayOp,
} from "./relay-rules";
import { ask } from "./service";
import { CRASHED, type SeenJson } from "./store";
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
}

const POLL_MS = 1_000;

export async function relayAsk(
  user: FitanUser, input: RelayAskInput, baseUrl: string, deps: { callModel?: CallModel } = {},
): Promise<{ reply: RelayReply; changed: string[] }> {
  const threadId = relayThreadId(user.id, input.place);
  const text = input.choice ? await chosenText(user, threadId, input.choice) : (input.text ?? "").trim();
  if (!text) throw new OpError("何を頼まれたのか分かりませんでした");
  // 選択肢は 1 つにつき 1 回だけ動く
  const runId = relayRunId(user.id, input.choice ? `choice:${input.choice.runId}:${input.choice.index}` : input.messageId);
  const answer = async (changed: string[] = []) => ({
    reply: await view(user, runId, { baseUrl, shown: input.context.map((l) => l.text).join("\n"), private: input.private }),
    changed,
  });
  const [again, replied] = await Promise.all([exists(user, runId), input.replyTo ? dossierOf(user, threadId, { runId: input.replyTo }) : null]);
  if (again) {
    await waitFor(user, runId);
    return answer();
  }

  const pointed = replied ?? (input.choice ? null : linkedDossier(text, baseUrl));
  // カードやリンクで指したのに 1 つに決まらないときは、別の企画に落とさない
  const unclear = !pointed && (!!input.replyTo || hasDossierLink(text));
  const target = pointed ?? (unclear ? null : await dossierOf(user, threadId, { since: new Date(Date.now() - 3_600_000) }));
  const changed = new Set<string>();
  let job: Awaited<ReturnType<typeof ask>>;
  try {
    job = await ask(
      user,
      {
        threadId, text, viewing: target ? { kind: "dossier", id: target } : null, path: target ? `/studio/${target}/materials` : "/studio",
        relay: { runId, chosen: !!input.choice, context: input.context, mayPropose: mayPropose(text, !!pointed), declined: isDeclined(text), target },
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

async function chosenText(user: FitanUser, threadId: string, c: { runId: string; index: number }): Promise<string> {
  const m = await withSession(user, (tx) => tx.fitanMessage.findFirst({ where: { runId: c.runId, threadId, ownerId: user.id, role: "assistant" }, select: { data: true } }));
  const text = (m?.data as { choices?: string[] } | undefined)?.choices?.[c.index];
  if (!text) throw new OpError("その選択肢は、もう使えません");
  return text;
}

/** その回・この 1 時間に触った企画。1 つに決まらない・もう無いなら null */
async function dossierOf(user: FitanUser, threadId: string, by: { runId: string } | { since: Date }): Promise<string | null> {
  const rows = await withSession(user, (tx) =>
    tx.fitanOperation.findMany({
      where: { ownerId: user.id, status: "done", run: { threadId }, ...("runId" in by ? { runId: by.runId } : { createdAt: { gte: by.since } }) },
      orderBy: { createdAt: "desc" }, take: 20, select: OP_SELECT,
    }),
  );
  // 「最後に触った企画」は、いちばん新しい頼みの分だけを見る
  const ids = [...new Set(rows.filter((r) => r.runId === rows[0].runId).flatMap((r) => toRelayOp(r, new Map()).dossierId ?? []))];
  if (ids.length !== 1) return null;
  return (await withSession(user, (tx) => tx.dossier.findFirst({ where: { id: ids[0] }, select: { id: true } })))?.id ?? null;
}

// ------------------------------------------------------------
// 見せるもの
// ------------------------------------------------------------

/** 操作の記録から、カードに要る分だけを取り出す */
function toRelayOp(row: OpRow, titles: ReadonlyMap<string, string>): RelayOp {
  const card = toOperationCard(row);
  const saved = savedCard(row.before);
  const input = (saved?.input ?? {}) as { dossierId?: string; title?: string; memo?: string };
  const before = (row.before ?? {}) as { title?: string; summary?: string };
  const after = (row.after ?? {}) as { dossierId?: string; title?: string; summary?: string; items?: unknown[] };
  const dossierId = after.dossierId ?? input.dossierId ?? null;
  const edit = row.op === "dossier.edit";
  return {
    op: row.op,
    status: card.status,
    undoable: card.undoable,
    dossierId,
    dossierTitle: (row.op === "dossier.create" ? (after.title ?? input.title) : edit ? after.title : undefined) ?? titles.get(dossierId ?? "") ?? "",
    assets: after.items?.length ?? (saved?.draft.state as { assetIds?: string[] } | undefined)?.assetIds?.length ?? 0,
    changed: edit
      ? saved ? { title: input.title !== undefined, memo: input.memo !== undefined } : { title: before.title !== after.title, memo: before.summary !== after.summary }
      : { title: false, memo: false },
    button: card.confirm?.button ?? "",
  };
}

async function load(user: FitanUser, runId: string) {
  return withSession(user, async (tx) => {
    const run = await tx.fitanRun.findFirst({ where: { id: runId, ownerId: user.id }, select: { threadId: true, status: true, error: true, seen: true, createdAt: true } });
    if (!run || !isRelayThread(run.threadId)) throw new OpError("その頼みは見つかりません");
    const [rows, reply, asked, touched, earlier] = await Promise.all([
      tx.fitanOperation.findMany({ where: { runId, ownerId: user.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: OP_SELECT }),
      tx.fitanMessage.findFirst({ where: { runId, role: "assistant" }, select: { text: true, data: true } }),
      // その場所で本人が書いた文。選択肢を押した文は入れない
      tx.fitanMessage.findMany({ where: { threadId: run.threadId!, role: "user" }, orderBy: { createdAt: "desc" }, take: 40, select: { text: true, data: true } }),
      tx.fitanOperation.count({ where: { ownerId: user.id, run: { threadId: run.threadId } } }),
      // 1 回分の記録は 200 件までなので、前の回に見せた素材も合わせてトークの文を確かめる
      tx.fitanRun.findMany({ where: { threadId: run.threadId!, createdAt: { lte: run.createdAt } }, orderBy: { createdAt: "desc" }, take: 8, select: { seen: true } }),
    ]);
    const ids = rows.flatMap((r) => toRelayOp(r, new Map()).dossierId ?? []);
    const dossiers = ids.length ? await tx.dossier.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } }) : [];
    const data = (reply?.data ?? {}) as { found?: FoundCard[]; choices?: string[] };
    const crashed = run.status === "running" && run.createdAt.getTime() < Date.now() - RUN_LEASE_MS;
    return {
      status: crashed ? ("failed" as const) : (run.status as RunStatus),
      error: crashed ? CRASHED : run.error,
      seen: run.seen as SeenJson,
      touched: touched > 0,
      assetIds: [...new Set(earlier.flatMap(({ seen }) => [...((seen as SeenJson).assets ?? []).map(([id]) => id), ...((seen as SeenJson).opened ?? [])]))],
      dossierIds: [...new Set(earlier.flatMap(({ seen }) => ((seen as SeenJson).dossiers ?? []).map(([id]) => id)))],
      rows,
      ops: rows.map((r) => toRelayOp(r, new Map(dossiers.map((d) => [d.id, d.title])))),
      text: reply?.text ?? "",
      found: data.found ?? [],
      choices: data.choices ?? [],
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
  const sawNothing = Object.values(r.seen).every((v) => !Array.isArray(v) || v.length === 0);
  const card = buildCard({
    status: r.status, error: r.error, ops: r.ops, found: r.found.length, choices: r.choices.length,
    openText: !o.private && r.status === "done" && sawNothing && !r.touched ? r.text : null,
    visible: [...r.said, o.shown].join("\n"),
    baseUrl: o.baseUrl,
  });
  return { runId, card, ...(o.private && r.status !== "running" ? { detail: await detailOf(user, r, o.baseUrl) } : {}) };
}

/** 「中身を見る」。頼んだ本人だけに見せる */
export async function relayDetail(user: FitanUser, runId: string, baseUrl: string): Promise<RelayDetail> {
  return detailOf(user, await load(user, runId), baseUrl);
}

const HIDDEN = "（トークの文があるので、ここには出しません）";

async function detailOf(user: FitanUser, r: Loaded, baseUrl: string): Promise<RelayDetail> {
  const url = (href: string | null) => (href ? { url: new URL(href, baseUrl).href } : {});
  const lines: RelayDetail["lines"] = [];
  for (const row of r.rows) {
    const c = toOperationCard(row);
    if (c.confirm && c.status !== "canceled") {
      lines.push({ text: c.confirm.title }, ...c.confirm.rows.flatMap((x) => x.lines.map((l) => ({ text: `${x.label}: ${l}` }))));
      if (c.message) lines.push({ text: c.message });
    } else if (c.status === "done" || c.status === "undone") {
      lines.push({ text: `${c.status === "undone" ? "元に戻しました: " : ""}${c.summary}`, ...url(c.status === "undone" ? null : c.href) });
      const items = (row.after as { items?: { assetId: string | null; caption: string }[] } | null)?.items ?? [];
      items.forEach((x, n) => lines.push({ text: `${n + 1}. ${x.caption || "(題名なし)"}`, ...url(x.assetId && `/assets/${x.assetId}`) }));
    } else if (c.message) lines.push({ text: c.message });
  }
  if (r.text) lines.push(...r.text.split("\n").filter((l) => l.trim()).map((text) => ({ text })));
  for (const f of r.found) lines.push({ text: [f.title, f.meta, f.play && formatTime(f.play.sec ?? 0)].filter(Boolean).join(" · "), ...url(f.play?.href ?? f.href) });
  const choices = r.choices.map((label, index) => ({ index, label }));
  return hideTalk(user, { lines, choices }, async () => ({ assetIds: r.assetIds, talks: await talkExcerpts(user, r.dossierIds) }));
}

/** 見た企画に入っているトークの抜粋。本文の無い動画のトークは、ここにしか文が無い */
async function talkExcerpts(user: FitanUser, dossierIds: string[]): Promise<TalkText[]> {
  if (!dossierIds.length) return [];
  const items = await withSession(user, (tx) =>
    tx.dossierItem.findMany({
      where: { dossierId: { in: dossierIds }, excerpt: { not: "" }, assetId: { not: null } },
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
