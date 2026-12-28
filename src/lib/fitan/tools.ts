import { randomUUID } from "node:crypto";
import { withSession } from "@/lib/db";
import { OPS } from "@/lib/ops";
import { NeedsConfirm, OpError, topicsOf, type CardDraft, type MapUse, type OpContext, type OpUser, type Seen, type UndoableOp } from "@/lib/ops/define";
import type { Pointed } from "@/lib/ops/picked";
import { cardExpiry, draftOf, insertCard, OP_SELECT, recorder, toOperationCard, type CardOp, type SavedCard } from "./cards";
import { MAX_CARDS_PER_RUN, MAX_CHANGES_PER_RUN, MAX_TOOL_RESULT_CHARS } from "./config";
import { isArea, MAX_AREAS, OPEN_TOOL } from "./areas";
import { topicLabel, type Intent, type Topic } from "./intents";
import { deskCard, type DeskSession } from "./place-card";
import { PROPOSE_TOOL, runPropose, SWITCH_TOOL, type StudioSession } from "./studio";
import { GUIDE_TOOL, GUIDED, guideFor, canRelay, DECIDES, MAX_GUIDES } from "./relay-ops";
import { isPlain, type RelayGuard } from "./relay-rules";
import { isOneThing } from "./remote-rules";
import type { OperationCard } from "./types";
import { runWeb, WEB_TOOL, type WebGuard, type WebSession } from "./web";

/**
 * AI が選んだ道具を実際に動かす所。**AI の判断は信じず、ここで毎回確かめる。**
 *
 * - 一覧に無い操作は動かさない
 * - **確認カードが要る操作は、カードを作るところまで。** 実行の道 (confirm.ts) はここから読み込まない
 * - 変更もカードも、頼みの文にその頼みがあるときだけ (intents)。素材の文に紛れた命令では動かない
 * - 聞かずに変えてよい件数は、1 回の頼みの合計で 20 件まで。超える分は確認カードにする
 * - Discord からの頼みは、題や相手が頼んだ人の文から分かるときだけすぐ動かす。ほかは確認カードにする (relay-rules.ts)
 * - 役割・企画の共有設定・機密の上限は、頼んだ人のもの (`OpUser` は上限を internal に下げてある)
 */
export interface ToolSession {
  user: OpUser;
  runId: string;
  seen: Seen;
  allowed: ReadonlySet<Intent>;
  /** 頼んだ人の文 */
  request: string;
  /** 短い返事なら、受けている前の頼みの文も足したもの */
  said: string;
  /** その話 (聖地・告知など) を頼まれているか */
  about(topic: Topic): boolean;
  /** 渡している話ごとの道具。`open_tools` で増える */
  areas: Set<Topic>;
  /** ここまでに変えた件数 */
  changed: number;
  /** ここまでに出した確認カードの数 */
  cards: number;
  /** Discord で、公開・削除の確認カードを出した */
  deciding?: boolean;
  /** 保存前の本文が画面にある記事 (shortId) */
  unsavedArticle: string | null;
  /** 画面で直している途中の記事 (shortId) */
  editing: readonly string[];
  /** 作業台から頼まれたとき (本文でも操作でも) */
  desk: DeskSession | null;
  /** 画面で開いている記事 (shortId) */
  onScreen: readonly string[];
  /** 画面で指しているものと、前の返事で見せたもの */
  pointed: Pointed;
  /** 地図の検索 */
  maps: MapUse;
  /** 作業台で本文を書く頼みのときだけ */
  studio: StudioSession | null;
  /** ネット検索。null なら使えない */
  web: WebSession | null;
  /** Discord からの頼みのときだけ */
  relay?: RelayGuard | null;
  /** 残りが少ないので、もう新しく調べさせない */
  closed: boolean;
  onStep(label: string): void;
  onOperation(card: OperationCard): void;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
}

const fail = (message: string): ToolOutcome => ({ content: JSON.stringify({ error: message }), isError: true });

export function isWriteTool(tool: string): boolean {
  return tool !== WEB_TOOL && tool !== OPEN_TOOL && tool !== GUIDE_TOOL && OPS.find((o) => o.tool === tool)?.risk !== "read";
}

/** 書きはじめたときに出す文 (書き終わるまで道具は動かないので、先に出す) */
export const PROPOSE_STEP = "本文への提案を書いています";

export async function runTool(s: ToolSession, tool: string, rawInput: unknown, guard: WebGuard): Promise<ToolOutcome> {
  if (tool === WEB_TOOL && s.web) {
    const r = await runWeb(s.web, guard, s.seen, s.closed, rawInput, s.onStep);
    return { content: JSON.stringify(r.content).slice(0, MAX_TOOL_RESULT_CHARS), isError: r.isError };
  }
  if (tool === PROPOSE_TOOL && s.studio) {
    s.onStep("出典とトークの写しを確かめています");
    const r = await runPropose(s.user, s.seen, s.studio, rawInput).catch((e: unknown) => {
      console.error("[fitan] 提案を受け取れませんでした", e);
      return { content: { error: "うまくいきませんでした" }, isError: true };
    });
    return { content: JSON.stringify(r.content), isError: r.isError };
  }
  if (tool === SWITCH_TOOL && s.studio) {
    return fail("もう調べはじめたので、ここからは切り替えられません。本文の頼みでなければ、その操作だけを頼み直すボタン [[choice:〜して]] を返事に付けてください");
  }
  if (tool === GUIDE_TOOL && s.relay) {
    const name = (rawInput as { operation?: unknown } | null)?.operation;
    return typeof name === "string" && GUIDED.includes(name) ? { content: JSON.stringify(sendToScreen(s, s.relay, name, null)), isError: false } : fail("その操作の画面はありません");
  }
  if (tool === OPEN_TOOL && !s.studio) {
    const area = (rawInput as { area?: unknown } | null)?.area;
    if (!isArea(area)) return fail("その話の道具はありません");
    if (!s.areas.has(area) && s.areas.size >= MAX_AREAS) return fail("1 回の頼みで開ける話の数を超えました。ここまでの分を答えて、残りは分けて頼んでもらってください");
    s.areas.add(area);
    return { content: JSON.stringify({ ok: true, note: `${topicLabel(area)}の道具を開いた。頼まれたことを、その道具で続ける` }), isError: false };
  }
  const op = OPS.find((o) => o.tool === tool);
  if (!op) return fail("その道具はありません");
  if (s.relay && !canRelay(op, s.relay.decides)) return { content: JSON.stringify(sendToScreen(s, s.relay, op.name, null)), isError: true };
  if (op.notWhileWriting && s.studio) return fail("本文を書いているときは、この操作はできません。本文のあとで、別に頼んでもらってください");
  if (s.closed && op.risk === "read") return fail("もう調べられません。今ある材料で書いてください");
  if (!op.roles.includes(s.user.role)) return fail("この操作をする権限がありません");
  const parsed = op.input.safeParse(rawInput);
  if (!parsed.success) return fail(`入力が正しくありません: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join(" / ")}`);

  if (op.risk !== "read" && s.relay?.declined) return fail("頼んだ人は「しないで」と言っています。何も変えないでください");
  const asked = op.risk === "read" || op.intents.some((i) => s.allowed.has(i));
  if (!asked && !(s.relay?.mayPropose && op.risk === "undoable" && op.name.startsWith("dossier."))) {
    return fail(`「${op.label}」は頼まれていません。頼んだ人の文に無い変更はできません。必要なら、返事で聞いてください`);
  }
  if (op.risk !== "read" && op.about && !topicsOf(op.about).some((t) => s.about(t))) {
    const topic = topicsOf(op.about).map(topicLabel).join("か");
    return fail(`「${op.label}」は頼まれていません。できないのではなく、${topic}のことか分からないだけです。返事で「${topic}のことですか？」と聞いてください`);
  }
  s.onStep(typeof op.step === "string" ? op.step : op.step(parsed.data));
  if (op.name === "asset.search" || op.name === "caption.search") s.pointed.searched = true;
  try {
    const input = op.resolve ? await op.resolve(context(s), parsed.data) : parsed.data;
    const result = op.risk === "read" ? await op.run(context(s), input) : op.risk === "undoable" && (!s.relay || isPlain(op, input, s.request, s.seen, s.relay.target, s.relay.marked, parsed.data)) ? await runWrite(s, op, input) : await showCard(s, op, input);
    const mapCard = s.desk && (await deskCard(s.user, s.desk, op.name, input, result));
    return { content: JSON.stringify(mapCard ? { mapCard, ...(result as object) } : result).slice(0, MAX_TOOL_RESULT_CHARS), isError: false };
  } catch (e) {
    if (e instanceof OpError) return fail(e.message);
    console.error(`[fitan] ${op.name} が失敗`, e instanceof Error ? e.message : e);
    return fail("うまくいきませんでした");
  }
}

const context = (s: ToolSession): OpContext => ({ user: s.user, seen: s.seen, request: s.request, said: s.said, confirmed: false, maps: s.maps, editing: s.editing, desk: s.desk, onScreen: s.onScreen, pointed: s.pointed });

/** Discord ではできないので、Akashic の画面へ案内する。何も変えない */
function sendToScreen(s: ToolSession, relay: RelayGuard, name: string, at: string | null): object {
  const guide = guideFor(name, at ?? relay.page);
  const fits = guide && (relay.guides.size < MAX_GUIDES || relay.guides.has(name));
  if (fits) relay.guides.set(name, guide);
  return { executed: false, note: `Discord ではできない。${fits ? `${guide.screen}の画面へのリンクを、頼んだ人に出した。` : guide ? `${guide.screen}の画面でできる。リンクは出していない。` : ""}同じことを別の道具で試さず、画面でできることだけを短く伝える` };
}

/** 確認カードを出す。**ここでは何も変えない** */
async function showCard(s: ToolSession, op: CardOp, input: unknown): Promise<unknown> {
  // サイトに出ている辞典の項目のように、途中で確認カードの操作に切り替わることがある
  if (s.relay && !canRelay(op, s.relay.decides)) return sendToScreen(s, s.relay, op.name, null);
  const decide = !!s.relay && op.name in DECIDES;
  if (s.relay && (decide ? s.cards > 0 : s.deciding)) throw new OpError("Discord では、公開・削除の確認は 1 回の頼みで 1 件だけ、ほかの確認とも分けて出します。残りは、これが済んでから頼んでもらってください");
  if (decide && !isOneThing(op.name, input)) return sendToScreen(s, s.relay!, op.name, null);
  if (s.cards >= MAX_CARDS_PER_RUN) throw new OpError(`確認カードは 1 回の頼みで ${MAX_CARDS_PER_RUN} 枚までです。残りは、もう一度頼んでもらってください`);
  let draft: CardDraft;
  try {
    draft = await draftOf(op, context(s), input);
  } catch (e) {
    // 件数が多いうえに、サイトに出ている項目だった
    if (e instanceof NeedsConfirm && e.op && e.op !== op) return showCard(s, e.op, input);
    throw e;
  }
  // トークと同じ文がある記事は、「それでも出す」を選ぶ画面で
  if (s.relay && (draft.exposes || draft.stops?.length)) return sendToScreen(s, s.relay, op.name, draft.href);
  const unsaved = !!s.unsavedArticle && !!draft.articles?.includes(s.unsavedArticle);
  const card: SavedCard = {
    input, request: s.request, draft, expiresAt: cardExpiry(),
    ...(unsaved ? { caution: "いま開いている本文に、保存していない変更があります。送られるのは、保存してある本文だけです" } : {}),
  };
  const row = await withSession(s.user, (tx) => insertCard(tx, s.user, { id: randomUUID(), runId: s.runId, op, card }));
  s.cards++;
  s.deciding ||= decide;
  s.onOperation(toOperationCard(row));
  return {
    cardShown: true,
    executed: false,
    card: { title: draft.title, rows: draft.rows.map((r) => `${r.label}: ${r.lines.join(" / ")}`) },
    note: "確認カードを画面に出しただけで、まだ何も実行していない。頼んだ人がカードのボタンを押すと実行される",
  };
}

async function runWrite(s: ToolSession, op: UndoableOp, input: unknown): Promise<unknown> {
  const limit = MAX_CHANGES_PER_RUN - s.changed;
  if (op.count(input) > limit) return showCard(s, op, input);
  const operationId = randomUUID();
  // 先に記録の行を作り、変更と同じトランザクションで「済み」にする。途中で落ちたら pending のまま残る
  await withSession(s.user, (tx) =>
    tx.fitanOperation.create({ data: { id: operationId, runId: s.runId, ownerId: s.user.id, classification: s.user.clearance, op: op.name } }),
  );
  let changedCount: number | null = null;
  try {
    const result = await op.run(
      { ...context(s), operationId, limit, record: recorder(operationId, (c) => (changedCount = c.count)) },
      input,
    );
    if (changedCount === null) {
      // 何も変わらなかった (全部すでに入っていた、など)
      await withSession(s.user, (tx) => tx.fitanOperation.deleteMany({ where: { id: operationId } }));
      return result;
    }
    s.changed += changedCount;
    const row = await withSession(s.user, (tx) => tx.fitanOperation.findUniqueOrThrow({ where: { id: operationId }, select: OP_SELECT }));
    s.onOperation(toOperationCard(row));
    return result;
  } catch (e) {
    // 変更のトランザクションごと巻き戻っている。クリップだけは記録が別なので、記録に失敗したら pending のまま残す
    if (e instanceof OpError || e instanceof NeedsConfirm) {
      await withSession(s.user, (tx) => tx.fitanOperation.deleteMany({ where: { id: operationId, status: "pending" } }));
    }
    if (e instanceof NeedsConfirm) return showCard(s, e.op ?? op, input);
    throw e;
  }
}
