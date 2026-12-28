import * as z from "zod";
import type { ClearanceLevel } from "@prisma/client";
import type { TransactionClient } from "@/lib/db";
import type { Intent, Topic } from "@/lib/fitan/intents";
import { isLeftover, pointsBack, type Pointed } from "./picked";

/**
 * ふぃたんに渡す操作の形 (docs/fitan-pane-design.md の 3・4・6)。
 *
 * - `read` … そのまま答える
 * - `undoable` … 聞かずに実行し、「元に戻す」を出す。`undo` が要る。20 件を超えるときは確認カードになる (`bulk`)
 * - `confirm` … 戻しにくい・外に出る。**AI の道具は確認カードを作るところまで。** 実行 (`execute`) を呼ぶのは、
 *   人がカードのボタンを押したときの `src/lib/fitan/confirm.ts` だけ
 */
export type Risk = "read" | "undoable" | "confirm";

export interface OpUser {
  id: string;
  role: string;
  clearance: ClearanceLevel;
}

/** この会話でサーバーが見せたもの。**書き込みに使えるのはここにある ID だけ** */
export interface Seen {
  assets: Map<string, { title: string; meta: string }>;
  dossiers: Map<string, { title: string }>;
  articles: Map<string, { title: string }>;
  /** 辞典の項目 */
  words: Map<string, { title: string }>;
  /** クリップ (まとめたものは先頭の行の ID) */
  clips: Map<string, { title: string }>;
  announcements: Map<string, { title: string }>;
  anniversaries: Map<string, { title: string }>;
  meetGreets: Map<string, { title: string }>;
  lives: Map<string, { title: string }>;
  /** 記事化の進捗の 1 件 (`progress.ts` の `progressId`) */
  progress: Map<string, { title: string }>;
  /** 動画から切り抜いた 1 本 (`VideoSceneFile` の ID) */
  scenes: Map<string, { title: string }>;
  /** X のレポの収集と、その中のポスト */
  collections: Map<string, { title: string }>;
  reports: Map<string, { title: string }>;
  /** X 言及監視の監視語 */
  watches: Map<string, { title: string }>;
  songs: Map<string, { title: string }>;
  /** 口コミ */
  testimonials: Map<string, { title: string }>;
  /** 収集日を見る相手 (`DataSource.key`) */
  sources: Map<string, { title: string }>;
  /** 登録済みの聖地 */
  places: Map<string, { title: string; meta: string }>;
  /** 地図の検索か、渡された URL で見つけた場所。**座標と住所はここからだけ取る** (AI には書かせない) */
  spots: Map<string, SeenSpot>;
  /** 字幕にある時刻のうち、見せたもの。assetId → 秒 → 再生 URL */
  moments: Map<string, Map<number, string>>;
  /** 中身 (本文・字幕) まで開いたもの。**本文の提案の出典にできるのはここにあるものだけ** */
  opened: Set<string>;
  /** ネットで見つけたページ。**Akashic の素材ではないので、素材の操作には使えない** */
  web: Map<string, SeenPage>;
}

export interface SeenSpot {
  name: string;
  /** 取れなければ空 */
  address: string;
  lat: number;
  lng: number;
  /** 開いて確かめる Google マップの URL */
  url: string;
  /** 地図の検索の言葉。null = 渡された URL */
  query: string | null;
  /** 一緒に見つかったほかの候補。空なら 1 つに決まっている */
  rivals: string[];
  /** 候補として画面に出した順番 (1 から)。0 = まだ見せていない */
  offered: number;
  /** もう登録がある聖地の ID */
  registered: string | null;
}

/** 1 回の頼みで地図を検索できる残りの回数と、まだ 1 つに決まっていない候補 */
export interface MapUse {
  left: number;
  used: number;
  open: string[];
}

export interface SeenPage {
  url: string;
  title: string;
  date: string | null;
  /** ページの文の一部 (本文に写していないかを見る) */
  quotes: string[];
}

/** 開いている作業台 */
export interface Desk {
  dossierId: string;
  /** null = 記事がまだ無い */
  article: { shortId: string; published: boolean } | null;
}

export interface OpContext {
  user: OpUser;
  seen: Seen;
  /** 頼んだ人の文 (AI の文ではない)。トークの写しの検査で、人が自分で書いた文を数えないのに使う */
  request: string;
  /** `request` に、短い返事 (「2 つ目」) が受けている前の頼みの文を足したもの。名前・エリア・URL を頼んだ人が言ったかを見る */
  said: string;
  /** 人が確認カードを押した (または、カードの中身を作り直している)。見せたものかどうかは、カードを作るときに確かめてある */
  confirmed: boolean;
  maps: MapUse;
  /** 画面で本文を直している途中の記事 (shortId)。外から変えると、あとの保存で消えたり消したりするので触らない */
  editing: readonly string[];
  /** 作業台から頼まれたとき */
  desk: Desk | null;
  /** 頼んだ人が画面で開いている記事 (shortId)。「この記事」と名指ししたとみなす */
  onScreen: readonly string[];
  /** 頼んだ人が画面で指しているものと、前の返事で見せたもの。前の話のものを勝手に使わないために見る */
  pointed: Pointed;
}

/** AI に渡して直させてよい失敗 (文言は画面にも出しうる) */
export class OpError extends Error {}

/**
 * 聞かずに実行してよい範囲を超えた (件数が多い・サイトに出ているもの)。何も変えずに投げると、確認カードになる。
 * `op` を渡すと、その操作のカードにする (渡さなければ、同じ操作の `bulk`)
 */
export class NeedsConfirm extends Error {
  constructor(readonly op?: ConfirmOp) {
    super("確認カードが要ります");
  }
}

export interface Change {
  /** 画面に出す文。改行のあとは小さい字の補足 */
  summary: string;
  href: string;
  /** 実際に変わった件数 */
  count: number;
  before?: object;
  after: object;
}

export interface WriteContext extends OpContext {
  operationId: string;
  /** この回で、あと何件まで聞かずに変えてよいか。`count` に出ない分で超えるなら `NeedsConfirm` を投げる */
  limit: number;
  /** 変える前と後の値を、変更と同じトランザクションで記録する */
  record(tx: TransactionClient, change: Change): Promise<void>;
}

/** カードの 1 行 (「記事」「今」「一緒に起きること」など) */
export interface CardRow {
  label: string;
  lines: string[];
  strong?: boolean;
  /** 目立たせる (トークと同じ文がある、など) */
  warn?: boolean;
}

export interface CardStop {
  shortId: string;
  title: string;
  copies: string[];
}

/** 確認カードの中身。**ふぃたんの文は入れない。** すべて Akashic が今の DB から作る */
export interface CardDraft {
  title: string;
  /** 押すボタンの文 */
  button: string;
  rows: CardRow[];
  /** ボタンの下の注意 */
  note: string;
  href: string | null;
  /** 変わったら出し直すもの (画面には出さない)。押されたときに作り直して、`rows` と一緒に比べる */
  state: object;
  /** トークと同じ文がある記事。押す人が 1 本ずつ「直す」(初め。送らない) か「それでも出す」を選ぶ */
  stops?: CardStop[];
  /** 送れない記事を直しに行くリンク */
  links?: { label: string; href: string }[];
  /**
   * 押すと、公開サイトに出ているもの (これから出るものも) が変わるか、見られる人が広がる。
   * Discord からは押せない (relay-ops.ts)。`NeedsConfirm` を件数以外の理由で投げる操作は、必ず書く
   */
  exposes?: boolean;
  /** 送る記事 (画面に保存前の本文があれば、そのことを添えるため) */
  articles?: string[];
}

/** 実行したあとのカード */
export interface CardResult {
  title: string;
  rows: CardRow[];
  note?: string;
  links?: { label: string; href: string }[];
  /** 続けて出せる確認カード (「サイトから隠す」) */
  follow?: { label: string; op: string; input: object };
  href: string | null;
}

interface OpBase<S extends z.ZodType> {
  name: string;
  /** AI の道具の名前。null は AI に見せない (ほかの操作から切り替わるだけ) */
  tool: string | null;
  label: string;
  description: string;
  roles: readonly string[];
  input: S;
  /** 途中経過に出す文。何を探しているかまで出す */
  step: string | ((input: z.output<S>) => string);
  /** 作業台で本文を書く頼みのときは渡さない (道具を増やすと費用が増え、選び違える) */
  notWhileWriting?: boolean;
  /** 何についての操作か。頼みの文 (か開いている画面) がその話だと分かるときだけ動かす (`isAbout`) */
  about?: Topic | readonly Topic[];
  /**
   * その話のときだけ AI に渡す道具。無ければいつも渡す。道具が増えると、選び違えと費用が増えるため
   * (画面か頼みの文がその話のとき、または AI が `open_tools` で開いたとき。`fitan/areas.ts`)
   */
  area?: Topic | readonly Topic[];
  /**
   * AI の入力を、サーバーが持っている値に置き換える (場所の座標など)。返したものがそのまま実行・確認カードに渡る。
   * ここで足した欄は道具の定義に無いので、AI からは渡せない
   */
  resolve?(ctx: OpContext, input: z.output<S>): Promise<z.output<S>>;
}

export interface ReadOp<S extends z.ZodType = z.ZodType> extends OpBase<S> {
  risk: "read";
  run(ctx: Pick<OpContext, "user" | "seen" | "request" | "said" | "maps">, input: z.output<S>): Promise<unknown>;
}

export interface UndoableOp<S extends z.ZodType = z.ZodType> extends OpBase<S> {
  risk: "undoable";
  /** 頼みの文にこのどれかが無ければ動かさない */
  intents: readonly Intent[];
  /** 変える件数。1 回の頼みの中で足して数える */
  count(input: z.output<S>): number;
  /** 返すのは AI に見せる結果。何も変わらなければ record を呼ばない */
  run(ctx: WriteContext, input: z.output<S>): Promise<unknown>;
  /** 件数が多いときの確認カード。押されたら `run` が動く */
  bulk(ctx: OpContext, input: z.output<S>): Promise<CardDraft>;
  /** 戻す。あとから変わっていたら OpError。`withSession` の中で呼ばれる */
  undo(tx: TransactionClient, user: OpUser, saved: { before: unknown; after: unknown }): Promise<void>;
  /**
   * 今戻すと、公開サイトに出ているものが変わるか、見られる人が広がるか。Discord からは戻さず、画面へ案内する。
   * カードに `exposes` を付けうる操作は、これを書くか、`undo` の中で断る
   */
  undoExposes?(user: OpUser, saved: { before: unknown; after: unknown }): Promise<boolean>;
  /** 戻した変更が保存されたあとの片付け (RLS の外の後始末など)。失敗しても、戻したことは取り消さない */
  afterUndo?(saved: { before: unknown; after: unknown }): Promise<void>;
}

export interface ConfirmOp<S extends z.ZodType = z.ZodType> extends OpBase<S> {
  risk: "confirm";
  intents: readonly Intent[];
  /** 今の中身からカードを作る (何も変えない)。できない頼みなら OpError */
  prepare(ctx: OpContext, input: z.output<S>): Promise<CardDraft>;
  /**
   * 実行する。`draft` は押された時点で作り直した、人が見たのと同じカード。中身が変わっていたら `CardStale`。
   * `allowed` は、`draft.stops` のうち「それでも出す」を選んだ記事
   */
  execute(ctx: OpContext, input: z.output<S>, draft: CardDraft, allowed: readonly string[]): Promise<CardResult>;
}

/** 確認したあとで中身が変わっていた。何も実行していない */
export class CardStale extends Error {}

export type Op = ReadOp | UndoableOp | ConfirmOp;

export function defineOp<S extends z.ZodType>(op: ReadOp<S>): ReadOp;
export function defineOp<S extends z.ZodType>(op: UndoableOp<S>): UndoableOp;
export function defineOp<S extends z.ZodType>(op: ConfirmOp<S>): ConfirmOp;
export function defineOp(op: unknown): unknown {
  return op;
}

/** 題名だけを覚えるもの。足すときは `Seen` とここに書けば、会話の記録にも残る */
export const TITLED_KINDS = ["dossiers", "articles", "words", "clips", "announcements", "anniversaries", "scenes", "meetGreets", "lives", "progress", "collections", "reports", "watches", "songs", "testimonials", "sources"] as const;
export type TitledKind = (typeof TITLED_KINDS)[number];

export function emptySeen(): Seen {
  const titled = Object.fromEntries(TITLED_KINDS.map((k) => [k, new Map()])) as Pick<Seen, TitledKind>;
  return { ...titled, assets: new Map(), places: new Map(), spots: new Map(), moments: new Map(), opened: new Set(), web: new Map() };
}

/** `about` / `area` は 1 つでも並びでもよい (ミーグリとライブの両方で使う操作など) */
export const topicsOf = (t: Topic | readonly Topic[] | undefined): readonly Topic[] => (t === undefined ? [] : typeof t === "string" ? [t] : t);

/** 渡された ID は、この会話でサーバーが見せたものだけ */
export function assertSeen(ctx: OpContext, kind: "assets" | "places" | TitledKind, ids: readonly string[]) {
  if (ctx.confirmed) return;
  const unknown = ids.filter((id) => !ctx.seen[kind].has(id));
  if (unknown.length) throw new OpError(`この会話で見ていないものです: ${unknown.slice(0, 5).join(", ")}。先に探すか読んでください`);
  if (kind !== "assets" || !ctx.pointed.searched) return;
  // 新しく探したのに見つからず、前の返事のものを代わりに使おうとした
  const left = ids.filter((id) => isLeftover(ctx.pointed, id, ctx.seen.assets.get(id)) && !pointsBack(ctx.said, ctx.seen.assets.get(id)!.title));
  if (left.length) throw new OpError(`前の話で見せただけの素材で、今回探したものではありません: ${left.slice(0, 5).join(", ")}。頼みに合うものが見つからなければ、何も変えずにそう伝えてください`);
}

export const ID = z.string().min(1).max(64);

/** 題名の並び。多いときは先頭だけ */
export function titleLines(titles: readonly string[], max = 8): string[] {
  return titles.length > max ? [...titles.slice(0, max), `ほか ${titles.length - max} 件`] : [...titles];
}

/** 鍵の順番によらない比べ方 (jsonb は鍵の順番を覚えない) */
export function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x,
  ) ?? "";
}
