import { withSession } from "@/lib/db";
import { OpError } from "@/lib/ops/define";
import { articleSiteUrl } from "@/lib/article-tweets/compose";
import { OP_SELECT, savedCard, toOperationCard, type OpRow, type SavedCard } from "./cards";
import type { FitanUser } from "./config";
import { cancelConfirm, followConfirm, pressConfirm } from "./confirm";
import { HIDDEN, hideTalk, load, talkScope, view, type RelayReply, type ViewOptions } from "./relay";
import { DECIDES, guideFor, type DecideKind } from "./relay-ops";
import { isRelayRun } from "./relay-rules";
import { cardHash, DAILY_LIMIT, isOneThing, KIND_LABEL, newToken, sha256, TOKEN_TTL_MS } from "./remote-rules";
import { countToday, decideState, lockRemote, spendCode, stopRemote, today } from "./remote-store";

/**
 * Discord から公開・削除を押す所 (docs/discord-fitan-design.md の 6)。`confirm.ts` を読み込んでよい 3 か所のうちの 1 つ。
 *
 * 1. `show` … 中身を本人だけに見せ、見せた記録を残す
 * 2. `arm` … 見せたカードのままなら、2 分で切れる 1 回だけの番号を渡す
 * 3. `run` … 番号 (削除は認証アプリの 6 桁も) を確かめて実行する
 *
 * 止める・上限・番号・6 桁は、`run` のとき `FitanRemote` の行を握って確かめ、カードを「実行中」にするのと一緒に残す。
 * 同時に押されても、1 つずつしか進まない。Discord 側が言ったことは、だれが・どのカードを・どの番号で押したかしか使わない
 */
export type DecideStep = "show" | "arm" | "run" | "cancel" | "hide";

export type DecideButton = { label: string; url: string } | { label: string; step: "arm" | "run" | "code" | "cancel" | "hide" | "stop"; token?: string; danger?: boolean };
/** 本人だけに見える所に出すもの */
export interface DecidePanel {
  title: string;
  lines: string[];
  danger: boolean;
  buttons: DecideButton[];
}
export interface DecideReply {
  runId: string;
  /** 本人だけに見える所を、これに書き換える。無ければそのまま */
  panel?: DecidePanel;
  /** チャンネルのカードを、これに書き換える */
  reply?: RelayReply;
  /** 本人だけに出す知らせ */
  notice?: string;
  /** 管理者との DM に残す記録 */
  dm?: DecidePanel;
}

const MAX_SHOWN = 3_500;
/** Discord に出すときの長さ。記号は、そのまま出すために 1 つずつ印が付く */
const lengthOf = (lines: string[]) => lines.join("\n").replace(/[\\*_~`|>[\]#]/g, "xx").length;
const RESUME = "再開は、Akashic の「設定 → Discord からの公開・削除」でできます";
const STOPPED = `Discord からの公開と削除は止めてあります。${RESUME}`;
const ON_SCREEN = "Akashic の画面で押してください";
const STOP: DecideButton = { label: "止める", step: "stop", danger: true };
const ABOUT_STOP = "覚えが無ければ、すぐ「止める」を押してください。Discord からの公開と削除が全部止まります";

const clock = () => new Date().toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
const namesOf = (c: SavedCard) => c.draft.rows.filter((r) => r.strong).flatMap((r) => r.lines);

/** その頼みの、公開・削除のカード (「サイトから隠す」を続けて出したら、あとの方) */
async function currentCard(user: FitanUser, runId: string): Promise<{ row: OpRow; card: SavedCard | null; kind: DecideKind }> {
  const row = isRelayRun(runId)
    ? await withSession(user, (tx) => tx.fitanOperation.findFirst({ where: { runId, ownerId: user.id, op: { in: Object.keys(DECIDES) } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: OP_SELECT }))
    : null;
  if (!row) throw new OpError("その確認は見つかりません");
  return { row, card: savedCard(row.before), kind: DECIDES[row.op] };
}

export async function decide(user: FitanUser, i: { runId: string; step: DecideStep; token?: string; code?: string }, o: ViewOptions): Promise<{ reply: DecideReply; changed: string[] }> {
  const channel = () => view(user, i.runId, o);
  if (i.step === "hide") {
    const { row } = await currentCard(user, i.runId);
    // もう出してある確認があれば、それを見せる
    if (toOperationCard(row).status !== "confirm") {
      const pushed = await withSession(user, (tx) => tx.fitanOperation.findFirst({ where: { runId: i.runId, ownerId: user.id, op: "article.push", status: "done" }, select: { id: true } }));
      if (!pushed) throw new OpError("ここから隠せる記事はありません");
      await followConfirm(user, pushed.id);
    }
    return { reply: await show(user, i.runId, o), changed: [] };
  }
  if (i.step === "show") return { reply: await show(user, i.runId, o), changed: [] };
  const { row, card, kind } = await currentCard(user, i.runId);
  if (i.step === "cancel") {
    await cancelConfirm(user, row.id);
    const [now, after] = await Promise.all([channel(), currentCard(user, i.runId)]);
    // やめる前に、もう押してあった
    const late = !["canceled", "expired"].includes(toOperationCard(after.row).status);
    return { reply: { runId: i.runId, reply: now, panel: { title: late ? now.card.title : "やめました。何も変えていません", lines: [], danger: false, buttons: [] } }, changed: [] };
  }
  if (!card || toOperationCard(row).status !== "confirm") return { reply: { runId: i.runId, notice: "もう押してあるか、使えなくなったボタンです", reply: await channel() }, changed: [] };
  return i.step === "arm" ? { reply: await arm(user, i.runId, row, card, kind), changed: [] } : run(user, i, row, card, kind, o);
}

/** Discord では押せないわけ。押せるなら null */
async function whyNot(user: FitanUser, row: OpRow, card: SavedCard, kind: DecideKind): Promise<string | null> {
  const { can, stopped, used } = await decideState(user);
  if (stopped) return STOPPED;
  if (!can[kind]) return kind === "delete" ? "Discord から消すには、先に Akashic の「設定 → Discord からの公開・削除」で 6 桁を登録してください" : ON_SCREEN;
  if (card.draft.stops?.length) return `トークと同じ文があるので、Discord からは公開できません。${ON_SCREEN}`;
  if (!isOneThing(row.op, card.input)) return `Discord からは 1 回に 1 件だけです。${ON_SCREEN}`;
  if (used[kind] >= DAILY_LIMIT[kind]) return `今日、Discord からできる${KIND_LABEL[kind]}（${DAILY_LIMIT[kind]} 件）を使いました。${ON_SCREEN}`;
  return null;
}

async function show(user: FitanUser, runId: string, o: ViewOptions): Promise<DecideReply> {
  const { row, card, kind } = await currentCard(user, runId);
  const { status } = toOperationCard(row);
  if (!card || status !== "confirm") return { runId, notice: status === "running" ? "いま実行しています。少し待ってから、もう一度押してください" : "もう押してあるか、使えなくなった確認です。カードを今の状態に直しました", reply: await view(user, runId, o) };
  const path = row.href ?? guideFor(row.op)?.path;
  const open: DecideButton[] = path ? [{ label: "画面で開く", url: new URL(path, o.baseUrl).href }] : [];
  const cancel: DecideButton = { label: "やめる", step: "cancel" };
  const danger = kind === "delete";
  const panel = (title: string, lines: string[], buttons: DecideButton[]): DecideReply => ({ runId, panel: { title, lines, danger, buttons: [...open, ...buttons, cancel] } });

  const loaded = await load(user, runId);
  const rows = [...card.draft.rows.flatMap((r) => r.lines.map((l) => `${r.label}: ${l}`)), card.draft.note].filter(Boolean);
  const [checked, reason] = await Promise.all([hideTalk(user, { lines: [{ text: card.draft.title }, ...rows.map((text) => ({ text }))], choices: [] }, () => talkScope(user, loaded)), whyNot(user, row, card, kind)]);
  // 全部を見せられないものは、見ずに押すことになるので、画面で
  const hidden = checked.lines.length !== rows.length + 1 || checked.lines.some((l) => l.text === HIDDEN);
  const title = hidden ? `${KIND_LABEL[kind]}の確認` : card.draft.title;
  const long = lengthOf(rows) > MAX_SHOWN;
  const why = reason ?? (hidden ? `トークの文があって、ここには全部を出せません。${ON_SCREEN}` : long ? `長くて、ここには全部を出せません。${ON_SCREEN}` : null);
  if (why) return panel(title, [...(hidden || long ? [] : rows), why], []);

  await withSession(user, async (tx) => {
    // 同時に 2 回押されても、記録は 1 行だけ
    await lockRemote(tx, user);
    const shown = { shownHash: cardHash(card), shownAt: new Date(), tokenHash: null, tokenExpiresAt: null };
    const { count } = await tx.fitanPress.updateMany({ where: { operationId: row.id, ownerId: user.id, pressedAt: null }, data: shown });
    if (!count) await tx.fitanPress.create({ data: { ownerId: user.id, operationId: row.id, op: row.op, kind, ...shown } });
  });
  return panel(title, [...rows, "迷ったら「やめる」。何も変わりません"], [{ label: danger ? "削除へ進む" : row.op === "article.hide" ? "隠すほうへ進む" : "公開へ進む", step: "arm", danger }]);
}

/** 1 回目のボタン。見せたカードのままなら、もう一度確かめて、1 回だけの番号を渡す */
async function arm(user: FitanUser, runId: string, row: OpRow, card: SavedCard, kind: DecideKind): Promise<DecideReply> {
  const why = await whyNot(user, row, card, kind);
  const cancel: DecideButton = { label: "やめる", step: "cancel" };
  if (why) return { runId, panel: { title: card.draft.title, lines: [why], danger: kind === "delete", buttons: [cancel] } };
  const token = newToken();
  const { count, used } = await withSession(user, async (tx) => {
    const { count } = await tx.fitanPress.updateMany({
      where: { operationId: row.id, ownerId: user.id, pressedAt: null, shownHash: cardHash(card) },
      data: { tokenHash: sha256(token), tokenExpiresAt: new Date(Date.now() + TOKEN_TTL_MS) },
    });
    return { count, used: await countToday(tx, user, kind) };
  });
  if (!count) return { runId, notice: "中身を見てから 2 回押します。カードの「中身を見て決める」から押してください" };
  const danger = kind === "delete";
  const [name] = namesOf(card);
  // 目立たせる行 (一緒に消えるもの・サイトに出ている所など) は、ここでも全部言う
  const next = card.draft.rows.filter((r) => r.warn || /^(?:一緒に|外れる|公開中の|今$)/.test(r.label)).flatMap((r) => r.lines.map((l) => `${r.label}: ${l}`));
  return {
    runId,
    panel: {
      title: danger ? `「${name}」を完全に消します` : row.op === "article.hide" ? `「${name}」をサイトから隠します` : `「${name}」をサイトに出します`,
      lines: [...(danger ? ["元に戻せません"] : []), ...next, `今日できる${KIND_LABEL[kind]}は、これを入れてあと ${DAILY_LIMIT[kind] - used} 件です。このボタンは 2 分で使えなくなります`],
      danger,
      buttons: [danger ? { label: "6 桁を入れて完全に消す", step: "code", token, danger } : { label: row.op === "article.hide" ? "本当に隠す" : "本当に公開する", step: "run", token }, cancel],
    },
  };
}

/** 2 回目のボタン。ここだけが実行する */
async function run(user: FitanUser, i: { runId: string; token?: string; code?: string }, row: OpRow, seen: SavedCard, kind: DecideKind, o: ViewOptions): Promise<{ reply: DecideReply; changed: string[] }> {
  const { runId } = i;
  let refused: { message: string; alarm?: string } | null = null;
  let pressId: string | null = null;
  const refuse = (message: string, alarm?: string) => {
    refused = { message, alarm };
    return false;
  };
  const card = await pressConfirm(user, row.id, [], {
    via: "discord",
    async open(tx, saved, now) {
      const remote = await lockRemote(tx, user);
      if (remote.stoppedAt) return refuse(STOPPED);
      const press = i.token ? await tx.fitanPress.findFirst({ where: { ownerId: user.id, operationId: row.id, tokenHash: sha256(i.token), pressedAt: null } }) : null;
      if (!press || press.kind !== kind || !press.tokenExpiresAt || press.tokenExpiresAt.getTime() <= Date.now()) return refuse("確かめてから時間がたったので、実行していません。カードの「中身を見て決める」から、もう一度押してください");
      if (press.shownHash !== cardHash(saved) || DECIDES[now.op] !== kind || saved.draft.stops?.length || !isOneThing(now.op, saved.input)) return refuse("見せた中身と違うので、実行していません。カードの「中身を見て決める」から、もう一度押してください");
      if ((await countToday(tx, user, kind)) >= DAILY_LIMIT[kind]) return refuse(`今日、Discord からできる${KIND_LABEL[kind]}（${DAILY_LIMIT[kind]} 件）を使いました。${ON_SCREEN}`);
      if (kind === "delete") {
        const code = await spendCode(tx, user, remote, i.code ?? "");
        if (!code.ok) return refuse(code.message, code.alarm);
      }
      await tx.fitanPress.update({ where: { id: press.id }, data: { tokenHash: null, tokenExpiresAt: null, pressedAt: new Date(), day: today(), outcome: "running" } });
      pressId = press.id;
      return true;
    },
  });
  if (refused) {
    const { message, alarm } = refused as { message: string; alarm?: string };
    return { reply: { runId, notice: message, ...(alarm ? { dm: { title: "記録: 6 桁の間違い", lines: [alarm, `押した所: Discord・${clock()}`, ABOUT_STOP], danger: true, buttons: [STOP] } } : {}) }, changed: [] };
  }
  // 2 回届いた・ほかの画面で先に押した。今の状態だけを返す
  if (!pressId) return { reply: { runId, notice: "もう押してあります", reply: await view(user, runId, o) }, changed: [] };

  const outcome = card.status === "done" ? "done" : card.status === "stale" ? "stale" : "error";
  // もう実行してある。ここから先で落ちても、済んだことと DM の記録は必ず返す
  const missed = (what: string) => (e: unknown) => void console.error(`[fitan] 公開・削除のあとの${what}に失敗:`, (e as Error).message);
  await withSession(user, (tx) => tx.fitanPress.update({ where: { id: pressId! }, data: { outcome } })).catch(missed("記録"));
  const reply = (await view(user, runId, o).catch(missed("カード"))) ?? undefined;
  const done = outcome === "done";
  const title = done ? (card.result?.title ?? card.summary) : outcome === "stale" ? "実行していません" : "うまくいきませんでした";
  const names = namesOf(seen);
  const warned = (card.result?.rows ?? []).filter((r) => r.warn).flatMap((r) => r.lines.map((l) => `${r.label}: ${l}`));
  const hides = done && card.result?.follow ? [{ label: "サイトから隠す", step: "hide" } as const] : [];
  const site = done && row.op === "article.push" && row.href?.startsWith("/articles/") ? [{ label: "サイトで見る（数分で出ます）", url: articleSiteUrl(row.href.split("/").at(-1)!) }] : [];
  return {
    changed: done ? [card.op] : [],
    reply: {
      runId, reply,
      panel: { title: done ? `✓ ${title}` : title, lines: [...(card.message ? [card.message] : []), ...warned, ...(done && card.result?.note ? [card.result.note] : [])], danger: false, buttons: site },
      dm: {
        title: `記録: ${title}`,
        lines: [...names, ...(card.message ? [card.message] : []), ...warned, `押した所: Discord・${clock()}`, ...(done ? [kind === "delete" ? "元に戻せません" : hides.length ? "取り消すときは「サイトから隠す」を押してください" : row.op === "article.hide" ? "戻すときは、もう一度公開してください" : ""] : []).filter(Boolean), ABOUT_STOP],
        danger: kind === "delete",
        buttons: [...site, ...hides, STOP],
      },
    },
  };
}

/** DM の「止める」。何度押しても同じ */
export async function stop(user: FitanUser): Promise<{ notice: string }> {
  await stopRemote(user, "discord");
  return { notice: `止めました。Discord からの公開と削除は、全部できなくなりました。${RESUME}` };
}
