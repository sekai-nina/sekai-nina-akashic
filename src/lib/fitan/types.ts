import type { ProposalSet } from "./proposal";

/** ふぃたんのペーンの、画面とサーバーで共有する型 (DB・SDK を import しない) */

/** 見ているもの。渡すのは種類と ID だけで、中身はサーバーが頼んだ人の権限で読み直す */
export type Viewing =
  | { kind: "assets"; ids: string[] }
  | { kind: "asset"; id: string }
  | { kind: "dossier"; id: string }
  | { kind: "article"; id: string }
  | { kind: "entity"; id: string }
  | { kind: "word"; id: string }
  | { kind: "place"; id: string }
  | { kind: "announcement"; id: string }
  | { kind: "anniversary"; id: string }
  | { kind: "meetgreet"; id: string }
  | { kind: "live"; id: string }
  | { kind: "song"; id: string }
  | { kind: "repo"; id: string }
  | { kind: "clips"; ids: string[]; /** 画面で選んでいる数 (渡せる数を超えたとき) */ total?: number }
  | { kind: "page"; path: string }
  | StudioViewing;

/**
 * 作業台。**保存前の本文だけは画面から送る** (本人の書いた文として渡す)。企画・出典の題名はサーバーが読み直す
 */
export interface StudioViewing {
  kind: "studio";
  dossierId: string;
  /** null = 記事がまだ無い */
  articleId: string | null;
  body: string;
  /** 選んだ部分 (本文の先頭からの文字数) */
  selection: { from: number; to: number } | null;
  /** 本文の番号が指すアセット */
  citations: { no: number; assetId: string | null }[];
  /** 「メモ」タブで選んだ見返しメモ (DossierWatchNote の ID)。中身と前後の字幕はサーバーが読む */
  watchNoteIds?: string[];
}

/** 見つけたもの 1 件のカード。文言・リンクはサーバーが ID から作る */
export interface FoundCard {
  /** web = ネットのページ、spot = 地図の候補 (まだ登録していない場所)。どちらも `href` は外の URL */
  type: "asset" | "dossier" | "article" | "web" | "place" | "spot";
  id: string;
  title: string;
  /** 日付・種別など */
  meta: string;
  href: string;
  /** 動画のその時刻から見る */
  play?: { label: string; href: string; sec?: number };
  /** 地図の候補を選ぶボタン。`text` がそのまま頼みになる */
  ask?: { label: string; text: string };
}

/**
 * 変更の状態。
 *
 * - すぐ実行したもの: pending (途中で落ちた) → done → undone / failed
 * - 確認カード: confirm (押すのを待つ) → running → done / error、または canceled (やめた)・stale (中身が変わった)・expired (時間切れ)
 */
export type OperationStatus = "pending" | "done" | "undone" | "failed" | "confirm" | "running" | "canceled" | "stale" | "expired" | "error";

/** 確認カード。文はすべて Akashic が今の DB から作る (ふぃたんの文ではない) */
export interface ConfirmView {
  title: string;
  button: string;
  rows: { label: string; lines: string[]; strong?: boolean; warn?: boolean }[];
  note: string;
  /** トークと同じ文がある記事。1 本ずつ「直す」か「それでも出す」を選んでから押す */
  stops?: { shortId: string; title: string; copies: string[] }[];
  /** 送れない記事を直しに行くリンク */
  links?: { label: string; href: string }[];
  /** 送る記事の数 (`stops` も入れて) */
  sending?: number;
  /** 保存前の本文があるなど、画面のほうの注意 */
  caution?: string;
  expiresAt: string;
}

export interface ResultView {
  title: string;
  rows: ConfirmView["rows"];
  note?: string;
  links?: { label: string; href: string }[];
  /** 続けて出せる確認カードのボタン */
  follow?: string;
}

/** 「✓ 入れました ［元に戻す］」と、確認カード */
export interface OperationCard {
  id: string;
  /** src/lib/ops の操作の名前 */
  op: string;
  summary: string;
  href: string | null;
  status: OperationStatus;
  confirm?: ConfirmView;
  result?: ResultView;
  /** 実行しなかった・できなかった理由 */
  message?: string;
  /** 7 日たっていない */
  undoable: boolean;
  createdAt: string;
}

export type RunStatus = "running" | "done" | "stopped" | "failed";

export interface MessageView {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  runId: string | null;
  /** user: 頼んだときに見ていたもの */
  viewing?: string;
  /** user: 頼んだ画面の名前 (画面が変わったところに線を引く) */
  screen?: string;
  found?: FoundCard[];
  choices?: string[];
  /** 本文への提案 */
  proposals?: ProposalSet;
  /** 時間切れで止まったので「続きから」を出せる */
  resumable?: boolean;
}

export interface RunView {
  id: string;
  status: RunStatus;
  steps: string[];
  createdAt: string;
  error: string | null;
}

export interface BudgetView {
  /** 使った割合 (押さえている分を含む)。0〜100 */
  percent: number;
  usedUsd: number;
  limitUsd: number;
  /** もう 1 回分を押さえられない */
  exhausted: boolean;
  /** 本文を書く・直す 1 回分を押さえられない (探す頼みはまだ受けられることがある)。作業台は「AI に頼む」を出す */
  writeExhausted: boolean;
  /** 翌月 1 日 (JST) */
  resetsOn: string;
}

export interface ThreadView {
  threadId: string | null;
  messages: MessageView[];
  run: RunView | null;
  operations: (OperationCard & { runId: string })[];
  budget: BudgetView;
}

/** `POST /api/fitan/chat` が 1 行ずつ流す JSON */
export type StreamEvent =
  | { t: "start"; threadId: string; runId: string; viewing: string }
  | { t: "step"; label: string }
  | { t: "text"; delta: string }
  /** 道具を使う前の独り言だったので、出しかけの文を消す */
  | { t: "clear" }
  | { t: "op"; card: OperationCard }
  | { t: "done"; status: RunStatus; text: string; found: FoundCard[]; choices: string[]; error: string | null; budget: BudgetView; proposals?: ProposalSet; resumable?: boolean };

/** 上限などで始められなかったとき (HTTP 4xx の JSON) */
export interface StartError {
  error: string;
  code: "busy" | "crowded" | "budget" | "budget_write" | "off" | "input" | "forbidden" | "failed";
  budget?: BudgetView;
}
