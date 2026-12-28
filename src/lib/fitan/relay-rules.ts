import { createHash } from "node:crypto";
import * as z from "zod";
import type { Seen } from "@/lib/ops/define";
import { askedPart, intentsOf, type Intent } from "./intents";
import { targetOfPath, type Target } from "./paths";
import { wording, type DecideKind, type Decides, type Guide } from "./relay-ops";
import type { OperationStatus } from "./types";

/**
 * Discord からの頼みの決まり (純粋関数)。docs/discord-fitan-design.md。
 *
 * Discord のふぃたん (AI) が書いた文は、ここには来ない。届くのは、Discord 側のプログラムが受け取った
 * 発言者の ID・元の文・その場所の発言だけ。
 */
export const RELAY_PERMISSION = "fitan_relay";

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const THREAD_PREFIX = "dc-";
/** Discord の 1 つの場所 (チャンネル・スレッド・DM) が 1 つの会話 */
export const relayThreadId = (userId: string, place: string) => `${THREAD_PREFIX}${digest(userId, place)}`;
/** 同じ発言からは同じ番号になるので、2 回届いても 1 回しか動かない */
export const relayRunId = (userId: string, messageId: string) => `dcr-${digest(userId, messageId)}`;
/** 下書きの案の会話はペーンで続けるので、会話ではなく頼みの番号で見分ける */
export const isRelayRun = (id: string) => id.startsWith("dcr-");
export const NOT_RELAY_THREAD = { NOT: { id: { startsWith: THREAD_PREFIX } } };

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
  /** 今回指しているもの (返信したカード・貼ったリンク・直前に触ったもの) の ID と、その画面 */
  target: string | null;
  page: string | null;
  /** 頼んだ人が指した素材: 付けた写真・貼ったリンク・返信先のカードの番号 */
  marked: Set<string>;
  /** 公開・削除のうち、いま Discord で受けられるもの */
  decides: Decides;
  /** 画面への案内 (道具 `show_screen`) */
  guides: Map<string, Guide>;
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

type Input = { dossierId?: string; title?: string; memo?: string; memoMode?: string; note?: string; assetIds?: string[] };

/**
 * 聞かずに実行してよいか。**今の文にその頼みがあり、書く言葉と相手も今の文から分かるときだけ。**
 * 前の発言や AI の返事から推し量ったものは、確認カードにして見てもらう。`raw` は AI が書いた入力、
 * `input` はサーバーが確かめて直した入力
 */
export function isPlain(op: { name: string; intents: readonly Intent[]; input?: z.ZodType }, input: unknown, request: string, seen: Seen, target: string | null, marked: ReadonlySet<string> = new Set(), raw: unknown = input): boolean {
  const i = input as Input;
  const own = intentsOf(request);
  if (!op.intents.some((x) => own.has(x)) || FORBIDS.test(request.normalize("NFKC"))) return false;
  const says = (v: string | undefined) => !v || saysWords(request, v);
  if (op.name === "dossier.create") return !!i.title && says(i.title) && (!i.assetIds?.length || PUTS.test(request) || i.assetIds.every((id) => marked.has(id)));
  if (!op.name.startsWith("dossier.") || op.name === "dossier.removeAssets") return allSaid(raw, { request, seen, target, marked, choices: choicesOf(op.input), removes: own.has("remove") });
  if (i.dossierId !== target && !saysWords(request, seen.dossiers.get(i.dossierId ?? "")?.title ?? "")) return false;
  // 「足して」なのに置き換える・頼まれていないのに消す
  if (i.memo !== undefined && i.memoMode !== "append" && PUTS.test(request)) return false;
  if (i.memo === "" && !CLEARS.test(request)) return false;
  return says(i.title) && says(i.memo) && says(i.note);
}

const CLEARS = /消|空に|なくし|外し|はずし/;
const ID_KEY = /(?:Ids?|^ids?|^keys?)$/;
/** 決まった形の日付・時刻 */
const WHEN = /^\d{4}-\d{2}(?:-\d{2}(?:T[\d:.Z+-]+)?)?$|^\d{1,2}:\d{2}(?::\d{2})?$/;

/** その操作の入力で、選べる値が決まっているもの (`done`・`replace` など) */
function choicesOf(schema: z.ZodType | undefined): ReadonlySet<string> {
  const found = new Set<string>();
  const walk = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    const { enum: values, const: only } = v as { enum?: unknown; const?: unknown };
    for (const x of [...(Array.isArray(values) ? values : []), only]) if (typeof x === "string") found.add(x);
    Object.values(v).forEach(walk);
  };
  if (schema) walk(z.toJSONSchema(schema, { io: "input" }));
  return found;
}

/**
 * AI が書いた入力の、文と相手がすべて今の文から分かるか。**見逃すのは、選べる値が決まっているものと、日付・時刻だけ** (間違っていれば戻せる)。
 * 消す欄 (`removePerformances` など) は、消す頼みのときだけ
 */
function allSaid(raw: unknown, c: { request: string; seen: Seen; target: string | null; marked: ReadonlySet<string>; choices: ReadonlySet<string>; removes: boolean }): boolean {
  const named = (id: string) => {
    if (id === c.target || c.marked.has(id)) return true;
    const title = Object.values(c.seen).flatMap((m) => (m instanceof Map ? [m.get(id) as { title?: string; name?: string } | undefined] : [])).map((x) => x?.title ?? x?.name).find(Boolean);
    return !!title && saysWords(c.request, title);
  };
  const ok = (v: unknown, key: string): boolean => {
    if (/^remove[A-Z]/.test(key) && !c.removes && (Array.isArray(v) ? v.length > 0 : v)) return false;
    if (Array.isArray(v)) return v.every((x) => ok(x, key));
    if (v && typeof v === "object") return Object.entries(v).every(([k, x]) => ok(x, k));
    if (typeof v !== "string") return true;
    if (ID_KEY.test(key)) return named(v);
    if (v === "" || v === "clear") return CLEARS.test(c.request);
    return c.choices.has(v) || WHEN.test(v) || named(v) || saysWords(c.request, v);
  };
  return ok(raw, "");
}

/** 「2 と 3 を外して」の番号。「4 件」「12 月」のような数え方は違う */
export const numbersIn = (text: string) => new Set([...text.normalize("NFKC").matchAll(/(?<![\d./:-])(\d{1,2})(?:番目?)?(?![\d./:-]|\s*(?:件|枚|つ|個|本|回|月|日|時|分|秒|年|人|行|字|歳))/g)].map((m) => Number(m[1])));

/** 下書き・本文の案を頼んでいるか。「下書きを見せて」「お知らせの下書き」は違う */
const DRAFT = /(?:下書き|草稿|本文|記事の(?:文|文章|案))(?:の?案)?(?:を|も|って|は)?(?:[^。\n「」]{0,10}?(?:作(?:って(?!い|る|あ)|っと|り(?!方))|つくって(?!い|る|あ)|書(?:いて(?!い|る|あ)|いと|き(?!方))|直して(?!い|る|あ)|用意(?:して(?!い|る|あ)|しと|し$)|考えて(?!い|る|あ)|出して(?!い|る|あ)|お願い|頼む)|(?=[。！!\s]*$))/;
const NOT_DRAFT = /お知らせ|口コミ|告知|ツイート|今日の発見|公開|push|プッシュ|隠し|消し|削除|企画(?:を|も)?(?:作|つくっ)/i;
export const wantsDraft = (text: string) => {
  const t = text.normalize("NFKC");
  return DRAFT.test(t) && !NOT_DRAFT.test(t.replace(/「[^」]*」/g, "")) && !negates(t) && !FORBIDS.test(t);
};
/** 付いている写真を、企画などに入れる頼みか */
export const wantsPhotos = (text: string, pointed: boolean) => {
  const own = intentsOf(text);
  return (own.has("add") || own.has("create")) && mayPropose(text, pointed) && !FORBIDS.test(text.normalize("NFKC"));
};

/** 「これも入れて」だけの文。直前に触った企画のことと分かる */
export const isBarePut = (text: string) => /^(?:これ|この|写真|画像|全部|ぜんぶ|[をもはに、。!！\s〜ー]|\d+枚|入れて|いれて|足して|追加して|おいて|ください|ね)+$/.test(text.normalize("NFKC").trim()) && /入れて|いれて|足して|追加して/.test(text);

/** 文に貼ってある Akashic のページ (1 件のもの) のリンク */
export function linkedTargets(text: string, baseUrl: string): Target[] {
  const found = new Map<string, Target>();
  for (const [raw] of text.matchAll(/https?:\/\/[^\s<>()「」]+/g)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.host !== new URL(baseUrl).host) continue;
    const one = targetOfPath(url.pathname)?.target;
    if (one) found.set(`${one.kind}:${one.id}`, one);
  }
  return [...found.values()];
}
/** 決まらなかった企画のリンク (よそのもの) もあるか */
export const hasDossierLink = (text: string) => /\/(?:studio|dossiers)\//.test(text);

// ------------------------------------------------------------
// ほかの人のいる場所に出すカード
// ------------------------------------------------------------

/** `decide` (中身を見て決める) と `hide` (サイトから隠す) は、公開・削除の入口 (remote.ts) に送る */
export type RelayAction = "detail" | "undo" | "run" | "cancel" | "renew" | "decide" | "hide";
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
  /** 操作の名前 (「辞典に言葉を足す」)。何の操作かが分からなくなっていれば空 */
  label: string;
  status: OperationStatus;
  undoable: boolean;
  /** 開く画面。`/studio/<ID>` など。検索の言葉などは付けない */
  path: string | null;
  dossierId: string | null;
  /** 企画の題 (出す前に、見えている言葉かを確かめる) */
  dossierTitle: string;
  /** 企画のほかの、相手の名前。同じく確かめてから出す */
  names: string[];
  /** 入れた・入れる素材の数 */
  assets: number;
  /** 変わる件数 */
  count: number;
  changed: { title: boolean; memo: boolean };
  /** 確認カードのボタンの文 */
  button: string;
  /** 同じ題の企画がもうある */
  twin: boolean;
  /** 押すと、公開サイトに出ているものか、見られる人が変わる。Discord では押せない */
  exposes: boolean;
  /** 公開・削除。中身を見て 2 回押す */
  decide: DecideKind | null;
  /** 済んだあとの見出し (「公開しました」)。名前は入っていない */
  doneTitle: string;
  /** 続けて「サイトから隠す」を出せる */
  hides: boolean;
}

type Tail = "done" | "ask";
const DOSSIER: Record<Tail, { create: string; add: string; edit: string; link: string }> = {
  done: { create: "作りました", add: "入れました", edit: "直しました", link: "足しました" },
  ask: { create: "作りますか？", add: "入れますか？", edit: "直しますか？", link: "足しますか？" },
};

function labelOf(o: RelayOp, tail: Tail): string {
  if (tail === "done" && o.doneTitle) return o.doneTitle;
  const w = DOSSIER[tail];
  if (o.op === "dossier.create") return `企画を${w.create}${o.assets ? `（素材 ${o.assets} 件）` : ""}`;
  if (o.op === "dossier.addAssets") return `企画に ${o.assets} 件${w.add}`;
  if (o.op === "dossier.addLink") return `企画にリンクを${w.link}`;
  if (o.op === "dossier.edit") return `企画の${[o.changed.title ? "題名" : "", o.changed.memo ? "メモ" : ""].filter(Boolean).join("と") || "メモ"}を${w.edit}`;
  return `${o.label ? wording(o.label, tail) : tail === "done" ? "変更しました" : "変更しますか？"}${o.count > 1 ? `（${o.count} 件）` : ""}`;
}
/** 公開したあとで隠したら、隠したことを見出しにする */
const latestFirst = (list: RelayOp[]) => (list.some((o) => o.decide) ? [...list].reverse() : list);
const LOOK = "くわしくは「中身を見る」で確かめられます";
const LABEL_MAX = 30;

export function buildCard(input: {
  status: "running" | "done" | "stopped" | "failed";
  error: string | null;
  ops: RelayOp[];
  /** 見つけたものの数 */
  found: number;
  choices: number;
  /** 何も調べていない返事。頼みの文とその場所の発言だけから書いているので、そのまま出せる */
  openText: string | null;
  /** もうその場所に出ている言葉 (頼んだ人の文と、流れた発言) */
  visible: string;
  baseUrl: string;
  /** Discord ではできない操作の案内 */
  guides?: Guide[];
  /** 用意した本文の案 */
  proposals?: { count: number; dossierId: string; threadId: string } | null;
  /** 付いていた写真。登録できた数と、できなかった数 */
  photos?: { saved: number; failed: number } | null;
}): RelayCard {
  const { guides = [], proposals = null, photos = null } = input;
  // 「サイトから隠す」をもう一度出したら、前のだめだった分は言わない
  const ops = input.ops.filter((o, n) => !(o.decide && ["stale", "expired", "error"].includes(o.status) && input.ops.slice(n + 1).some((x) => x.op === o.op)));
  const titleOf = (o: RelayOp) => (saysWords(input.visible, o.dossierTitle) ? o.dossierTitle : null);
  const of = (...s: OperationStatus[]) => ops.filter((o) => s.includes(o.status));
  const [waiting, done, undone, dead, broken] = [of("confirm", "running"), latestFirst(of("done")), of("undone"), of("stale", "expired", "error"), of("pending", "failed")];
  const titles = (list: RelayOp[]) => [...new Set(list.flatMap((o) => [...(titleOf(o) ? [`企画: ${titleOf(o)}`] : []), ...o.names.filter((n) => saysWords(input.visible, n)).map((n) => `名前: ${n}`)]))].slice(0, 5);
  const merge = (list: RelayOp[], tail: Tail) => {
    const plain = list.every((o) => o.op === "dossier.create" && !o.assets);
    return plain && list.length > 1 ? [`企画を ${list.length} つ${DOSSIER[tail].create}`] : list.map((o) => labelOf(o, tail));
  };
  const undo: RelayButton[] = done.some((o) => o.undoable) ? [{ label: "元に戻す", action: "undo" }] : [];
  const detail: RelayButton = { label: "中身を見る", action: "detail" };
  // ペーンは、いちばん新しい会話を開く。ほかの話をしたあとでも案が見えるように、その会話を指す
  const draftUrl = proposals?.count ? `${input.baseUrl}/studio/${proposals.dossierId}?fitan=${proposals.threadId}` : null;
  const pages = new Map([...done, ...waiting].flatMap((o) => (o.path ? [[o.path, o] as const] : [])));
  const open = [...pages].slice(0, 2).map(([path, o], n): RelayButton => {
    const title = titleOf(o);
    const label = pages.size === 1 ? (o.dossierId ? "作業台で開く" : "画面で開く") : title ? `「${[...title].length > LABEL_MAX ? `${[...title].slice(0, LABEL_MAX).join("")}…` : title}」を開く` : `${o.dossierId ? "作業台" : "画面"}で開く ${n + 1}`;
    return { label, url: draftUrl && path === `/studio/${proposals!.dossierId}` ? draftUrl : `${input.baseUrl}${path}` };
  });
  const draftTitle = draftUrl && `✓ 本文の案を ${proposals!.count} つ用意しました`;
  const DRAFT_NOTE = "作業台を開くと、ふぃたんのペーンに並びます。選ぶまで本文には入りません";
  const notes = [
    ...(draftTitle && ops.length ? [draftTitle, DRAFT_NOTE] : []),
    ...(photos?.failed ? [`写真 ${photos.failed} 枚は取り込めませんでした`] : []),
    ...(photos?.saved ? ["写真は素材に登録しました。元に戻しても、素材には残ります"] : []),
    ...guides.map((g) => `「${g.label}」は Discord ではできません。${g.screen}の画面でできます`),
  ];
  const screens = [...new Map(guides.map((g) => [g.path, g])).values()].slice(0, 2).map((g): RelayButton => ({ label: `${g.screen}を開く`, url: `${input.baseUrl}${g.path}` }));
  if (input.status === "running" && !ops.length) return { tone: "info", title: "まだ調べています", lines: [], buttons: [detail] };
  const doneLines = merge(done, "done").map((l) => `✓ ${l}`);

  const deciding = waiting.find((o) => o.decide);
  if (deciding) {
    if (deciding.status === "running") return { tone: "info", title: "実行しています", lines: [...titles(waiting), ...doneLines, ...notes], buttons: [{ label: "今の状態を見る", action: "decide" }] };
    const what = deciding.op === "article.hide" ? "サイトから隠す" : deciding.decide === "delete" ? "削除の" : "公開の";
    return {
      tone: "wait", title: `${what}確認ができました`,
      lines: [...titles(waiting), "中身は、頼んだ人だけに見せます", ...doneLines, ...notes, "まだ何も変わっていません。10 分で使えなくなります"],
      buttons: [{ label: "中身を見て決める", action: "decide" }, { label: "やめる", action: "cancel" }, ...undo],
    };
  }
  if (waiting.some((o) => o.exposes)) {
    return {
      tone: "info", title: "Akashic の画面でできます",
      lines: ["公開サイトに出ているものか、見られる人が変わるので、Discord では押せません", ...doneLines, ...notes],
      buttons: [...open.slice(0, 1), { label: "やめる", action: "cancel" }, detail, ...undo],
    };
  }
  if (waiting.length) {
    const [title, ...rest] = merge(waiting, "ask");
    const clear = waiting.every((o) => o.op === "dossier.create" && titleOf(o) && !o.assets);
    return {
      tone: "wait",
      title,
      lines: [...rest, ...titles(waiting), ...(waiting.some((o) => o.twin) ? ["同じ題の企画が、もうあります"] : []), ...(clear ? [] : [LOOK]), ...doneLines, ...notes, "押すまで何も変わりません。10 分で使えなくなります"],
      buttons: [
        { label: waiting.length === 1 ? waiting[0].button : waiting.every((o) => o.op === "dossier.create") ? `${waiting.length} つ作る` : `${waiting.length} つとも実行する`, action: "run" },
        { label: "やめる", action: "cancel" },
        detail,
        ...undo,
        ...(draftUrl ? [{ label: "案を開く", url: draftUrl }] : []),
      ],
    };
  }
  // 公開・削除は、外に出たあとで失敗したかもしれない。「実行していません」とは言えない
  const halted = dead.find((o) => o.decide && o.status === "error");
  if (halted) {
    return { tone: "error", title: "うまくいきませんでした", lines: [...doneLines, "途中まで進んだかもしれません。画面で今の状態を確かめてください", ...notes], buttons: [...(halted.path ? [{ label: "画面で開く", url: `${input.baseUrl}${halted.path}` }] : []), detail, ...undo] };
  }
  if (dead.length) {
    return { tone: "error", title: "使えなくなった確認があります", lines: [...doneLines, "実行していません", ...notes], buttons: [{ label: "今の内容で出し直す", action: "renew" }, detail, ...undo] };
  }
  const failed = input.status !== "done" ? [input.error ?? (input.status === "running" ? "まだ続いているか、途中で止まりました" : "途中で止まりました")] : [];
  if (done.length) {
    const [title, ...rest] = merge(done, "done");
    return { tone: "done", title: `✓ ${title}`, lines: [...rest, ...titles(done), ...(broken.length ? ["ほかに、途中で止まった変更があります"] : []), ...failed, ...notes], buttons: [...open, ...(open.length + undo.length < 3 ? screens.slice(0, 1) : []), detail, ...(done[0].hides ? [{ label: "サイトから隠す", action: "hide" } as const] : []), ...undo] };
  }
  if (draftUrl) {
    return {
      tone: "done", title: draftTitle!,
      lines: [DRAFT_NOTE, ...failed, ...notes.filter((n) => n !== draftTitle && n !== DRAFT_NOTE)],
      buttons: [{ label: "作業台で開く", url: draftUrl }, detail],
    };
  }
  if (undone.length) return { tone: "info", title: "元に戻しました", lines: titles(undone), buttons: [] };
  if (of("canceled").length) return { tone: "info", title: "やめました。何も変えていません", lines: [], buttons: [] };
  if (failed.length || broken.length) return { tone: "error", title: "うまくいきませんでした", lines: [...failed, ...notes], buttons: screens };
  if (guides.length) return { tone: "info", title: "Akashic の画面でできます", lines: notes, buttons: [...screens, detail] };
  if (input.openText) return { tone: "info", title: "", lines: [input.openText, ...notes], buttons: input.choices ? [detail] : [] };
  if (input.choices) return { tone: "info", title: "確かめたいことがあります", lines: ["「中身を見る」で選べます", ...notes], buttons: [detail] };
  return { tone: "info", title: input.found ? `見つかりました（${input.found} 件）` : "返事があります", lines: notes, buttons: [detail] };
}
