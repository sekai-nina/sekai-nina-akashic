import { createHash } from "node:crypto";
import type { Seen } from "@/lib/ops/define";
import { askedPart, intentsOf, type Intent } from "./intents";
import type { OperationStatus } from "./types";

/**
 * Discord からの頼みの決まり (純粋関数)。docs/discord-fitan-design.md。
 *
 * Discord のふぃたん (AI) が書いた文は、ここには来ない。届くのは、Discord 側のプログラムが受け取った
 * 発言者の ID・元の文・その場所の発言だけ。
 */
export const RELAY_PERMISSION = "fitan_relay";

/** 今 Discord から使える操作。どれも読むだけか、すぐ戻せる */
export const RELAY_OPS: ReadonlySet<string> = new Set([
  "asset.search", "asset.read", "caption.search", "caption.read", "dossier.list", "dossier.read",
  "dossier.create", "dossier.addAssets", "dossier.edit", "dossier.addLink",
]);

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const THREAD_PREFIX = "dc-";
/** Discord の 1 つの場所 (チャンネル・スレッド・DM) が 1 つの会話 */
export const relayThreadId = (userId: string, place: string) => `${THREAD_PREFIX}${digest(userId, place)}`;
/** 同じ発言からは同じ番号になるので、2 回届いても 1 回しか動かない */
export const relayRunId = (userId: string, messageId: string) => `dcr-${digest(userId, messageId)}`;
export const NOT_RELAY_THREAD = { NOT: { id: { startsWith: THREAD_PREFIX } } };
export const isRelayThread = (id: string | null) => !!id?.startsWith(THREAD_PREFIX);

/** 頼んだ人の発言に付ける画面の名前。選択肢を押した文は、本人が書いた言葉ではないので分ける */
export const RELAY_SCREEN = "Discord";
export const RELAY_CHOICE_SCREEN = "Discord の選択肢";

/** その場所で、今回の頼みより前に流れた発言。頼みではなく材料 */
export interface RelayLine {
  who: "requester" | "member" | "fitan";
  text: string;
}

/** 1 回の頼みで、道具を動かす所 (tools.ts) に渡す決まり */
export interface RelayGuard {
  /** 頼みの言葉がはっきりしなくても、確認カードなら出してよいか */
  mayPropose: boolean;
  /** 「〜しないで」とだけ言っている。前の頼みを引き継いで動かさない */
  declined: boolean;
  /** 今回指している企画 (返信したカード・貼ったリンク・直前に触ったもの) */
  target: string | null;
}

const flat = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
/** その言葉が文に入っているか。1 文字や記号だけの題は、どの文にも当たるので数えない */
export function saysWords(text: string, words: string): boolean {
  const w = flat(words);
  return w.length >= 2 && flat(text).includes(w);
}

const negates = (text: string) => askedPart(text) !== text.normalize("NFKC") || /企画に?(?:は|も)?(?:しな|しては|でき?な|してほしくな)/.test(text.normalize("NFKC"));
/** 企画の話をしていて、打ち消し (「作らないで」) が無い */
export const mayPropose = (text: string, pointed: boolean) => (pointed || /企画/.test(text.normalize("NFKC"))) && !negates(text);
export const isDeclined = (text: string) => negates(text) && intentsOf(text).size === 0;

/** 「作るのはやめて」「入れるな」「作っちゃだめ」。頼みの言葉が残るので、打ち消し (NEGATED) では拾えない */
const FORBIDS = /[るすくむ]の?は?(?:やめ|止め|なし|無し)|[るすくむ]な(?=[。！!、\s]|$)|(?:ちゃ|ては|たら)(?:だめ|ダメ|駄目|いけない|いや)/;
const PUTS = /入れ|いれ|足し|たして|追加|加え|まとめ/;

/**
 * 聞かずに実行してよいか。**今の文にその頼みがあり、題・メモ・相手の企画も今の文から分かるときだけ。**
 * 前の発言や AI の返事から推し量ったものは、確認カードにして見てもらう
 */
export function isPlain(op: { name: string; intents: readonly Intent[] }, input: unknown, request: string, seen: Seen, target: string | null): boolean {
  const i = input as { dossierId?: string; title?: string; memo?: string; memoMode?: string; note?: string; assetIds?: string[] };
  const own = intentsOf(request);
  if (!op.intents.some((x) => own.has(x)) || FORBIDS.test(request.normalize("NFKC"))) return false;
  const says = (v: string | undefined) => !v || saysWords(request, v);
  if (op.name === "dossier.create") return !!i.title && says(i.title) && (!i.assetIds?.length || PUTS.test(request));
  if (i.dossierId !== target && !saysWords(request, seen.dossiers.get(i.dossierId ?? "")?.title ?? "")) return false;
  // 「足して」なのに置き換える・頼まれていないのに消す
  if (i.memo !== undefined && i.memoMode !== "append" && PUTS.test(request)) return false;
  if (i.memo === "" && !/消|空に|なくし/.test(request)) return false;
  return says(i.title) && says(i.memo) && says(i.note);
}

/** 文に貼ってある Akashic の企画のリンク。1 つだけのとき */
export function linkedDossier(text: string, baseUrl: string): string | null {
  const ids = new Set<string>();
  for (const [raw] of text.matchAll(/https?:\/\/[^\s<>()「」]+/g)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.host !== new URL(baseUrl).host) continue;
    const id = url.pathname.match(/^\/(?:studio|dossiers)\/([\w-]{8,64})(?:\/|$)/)?.[1];
    if (id) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}
/** 決まらなかったリンク (2 つある・よそのもの) もあるか */
export const hasDossierLink = (text: string) => /\/(?:studio|dossiers)\//.test(text);

// ------------------------------------------------------------
// ほかの人のいる場所に出すカード
// ------------------------------------------------------------

export type RelayAction = "detail" | "undo" | "run" | "cancel" | "renew";
export type RelayButton = { label: string; url: string } | { label: string; action: RelayAction };

/** ほかの人がいる場所に出してよいもの。**素材の題・日付・調べた答えは入れない** */
export interface RelayCard {
  tone: "done" | "wait" | "info" | "error";
  title: string;
  lines: string[];
  buttons: RelayButton[];
}

/** 1 つの操作の、出してよいかを決めるのに要る分 */
export interface RelayOp {
  op: string;
  status: OperationStatus;
  undoable: boolean;
  dossierId: string | null;
  /** 企画の題 (出す前に、見えている言葉かを確かめる) */
  dossierTitle: string;
  /** 入れた・入れる素材の数 */
  assets: number;
  changed: { title: boolean; memo: boolean };
  /** 確認カードのボタンの文 */
  button: string;
}

const LABEL = (o: RelayOp, tail: { create: string; add: string; edit: string; link: string }): string => {
  if (o.op === "dossier.create") return `企画を${tail.create}${o.assets ? `（素材 ${o.assets} 件）` : ""}`;
  if (o.op === "dossier.addAssets") return `企画に ${o.assets} 件${tail.add}`;
  if (o.op === "dossier.addLink") return `企画にリンクを${tail.link}`;
  if (o.op === "dossier.edit") return `企画の${[o.changed.title ? "題名" : "", o.changed.memo ? "メモ" : ""].filter(Boolean).join("と") || "メモ"}を${tail.edit}`;
  return "変更しました";
};
const DONE = { create: "作りました", add: "入れました", edit: "直しました", link: "足しました" };
const ASK = { create: "作りますか？", add: "入れますか？", edit: "直しますか？", link: "足しますか？" };
const LOOK = "くわしくは「中身を見る」で確かめられます";

export function buildCard(input: {
  status: "running" | "done" | "stopped" | "failed";
  error: string | null;
  ops: RelayOp[];
  /** 見つけたものの数 */
  found: number;
  choices: number;
  /** 素材を 1 つも見ていない返事。頼みの文とその場所の発言だけから書いているので、そのまま出せる */
  openText: string | null;
  /** もうその場所に出ている言葉 (頼んだ人の文と、流れた発言) */
  visible: string;
  baseUrl: string;
}): RelayCard {
  const { ops } = input;
  const titleOf = (o: RelayOp) => (saysWords(input.visible, o.dossierTitle) ? o.dossierTitle : null);
  const of = (...s: OperationStatus[]) => ops.filter((o) => s.includes(o.status));
  const [waiting, done, undone, dead, broken] = [of("confirm", "running"), of("done"), of("undone"), of("stale", "expired", "error"), of("pending", "failed")];
  const titles = (list: RelayOp[]) => [...new Set(list.map(titleOf))].flatMap((t) => (t ? [`企画: ${t}`] : []));
  const merge = (list: RelayOp[], words: typeof DONE) => {
    const plain = list.every((o) => o.op === "dossier.create" && !o.assets);
    return plain && list.length > 1 ? [`企画を ${list.length} つ${words.create}`] : list.map((o) => LABEL(o, words));
  };
  const undo: RelayButton[] = done.some((o) => o.undoable) ? [{ label: "元に戻す", action: "undo" }] : [];
  const detail: RelayButton = { label: "中身を見る", action: "detail" };
  const open = [...new Set([...done, ...waiting].flatMap((o) => o.dossierId ?? []))].slice(0, 2)
    .map((id, n, all): RelayButton => ({ label: all.length > 1 ? `作業台で開く ${n + 1}` : "作業台で開く", url: `${input.baseUrl}/studio/${id}` }));
  if (input.status === "running" && !ops.length) return { tone: "info", title: "まだ調べています", lines: [], buttons: [detail] };
  const doneLines = merge(done, DONE).map((l) => `✓ ${l}`);

  if (waiting.length) {
    const [title, ...rest] = merge(waiting, ASK);
    return {
      tone: "wait",
      title,
      lines: [...rest, ...titles(waiting), ...(waiting.some((o) => !titleOf(o) || o.assets || o.op !== "dossier.create") ? [LOOK] : []), ...doneLines, "押すまで何も変わりません。10 分で使えなくなります"],
      buttons: [
        { label: waiting.length === 1 ? waiting[0].button : waiting.every((o) => o.op === "dossier.create") ? `${waiting.length} つ作る` : `${waiting.length} つとも実行する`, action: "run" },
        { label: "やめる", action: "cancel" },
        detail,
        ...undo,
      ],
    };
  }
  if (dead.length) {
    return { tone: "error", title: "使えなくなった確認があります", lines: [...doneLines, "実行していません"], buttons: [{ label: "今の内容で出し直す", action: "renew" }, detail, ...undo] };
  }
  const failed = input.status !== "done" ? [input.error ?? (input.status === "running" ? "まだ続いているか、途中で止まりました" : "途中で止まりました")] : [];
  if (done.length) {
    const [title, ...rest] = merge(done, DONE);
    return { tone: "done", title: `✓ ${title}`, lines: [...rest, ...titles(done), ...(broken.length ? ["ほかに、途中で止まった変更があります"] : []), ...failed], buttons: [...open, detail, ...undo] };
  }
  if (undone.length) return { tone: "info", title: "元に戻しました", lines: titles(undone), buttons: [] };
  if (of("canceled").length) return { tone: "info", title: "やめました。何も変えていません", lines: [], buttons: [] };
  if (failed.length || broken.length) return { tone: "error", title: "うまくいきませんでした", lines: failed, buttons: [] };
  if (input.openText) return { tone: "info", title: "", lines: [input.openText], buttons: input.choices ? [detail] : [] };
  if (input.choices) return { tone: "info", title: "確かめたいことがあります", lines: ["「中身を見る」で選べます"], buttons: [detail] };
  return { tone: "info", title: input.found ? `見つかりました（${input.found} 件）` : "返事があります", lines: [], buttons: [detail] };
}
