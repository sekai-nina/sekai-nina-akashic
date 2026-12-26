import type { ProposalSet } from "./proposal";

/** ふぃたんのペーンの、画面とサーバーで共有する型 (DB・SDK を import しない) */

/** 見ているもの。渡すのは種類と ID だけで、中身はサーバーが頼んだ人の権限で読み直す */
export type Viewing =
  | { kind: "assets"; ids: string[] }
  | { kind: "asset"; id: string }
  | { kind: "dossier"; id: string }
  | { kind: "article"; id: string }
  | { kind: "entity"; id: string }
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
}

/** 見つけたもの 1 件のカード。文言・リンクはサーバーが ID から作る */
export interface FoundCard {
  type: "asset" | "dossier" | "article";
  id: string;
  title: string;
  /** 日付・種別など */
  meta: string;
  href: string;
  /** 動画のその時刻から見る */
  play?: { label: string; href: string };
}

/** 「✓ 入れました ［元に戻す］」 */
export interface OperationCard {
  id: string;
  summary: string;
  href: string | null;
  status: "pending" | "done" | "undone" | "failed";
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
  code: "busy" | "crowded" | "budget" | "budget_write" | "off" | "input" | "forbidden";
  budget?: BudgetView;
}
