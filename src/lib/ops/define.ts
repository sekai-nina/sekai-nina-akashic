import * as z from "zod";
import type { ClearanceLevel } from "@prisma/client";
import type { TransactionClient } from "@/lib/db";
import type { Intent } from "@/lib/fitan/intents";

/**
 * ふぃたんに渡す操作の形 (docs/fitan-pane-design.md の 3・6)。
 *
 * - `read` … そのまま答える
 * - `undoable` … 聞かずに実行し、「元に戻す」を出す。`undo` が要る
 * - `confirm` … 戻しにくい・外に出る・お金がかかる。人が確認カードを押す。**段階 1 には 1 つも無い** (実行する側も断る)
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
  /** 字幕にある時刻のうち、見せたもの。assetId → 秒 → 再生 URL */
  moments: Map<string, Map<number, string>>;
  /** 中身 (本文・字幕) まで開いたもの。**本文の提案の出典にできるのはここにあるものだけ** */
  opened: Set<string>;
}

export interface OpContext {
  user: OpUser;
  seen: Seen;
}

/** AI に渡して直させてよい失敗 (文言は画面にも出しうる) */
export class OpError extends Error {}

export interface Change {
  summary: string;
  href: string;
  /** 実際に変わった件数 */
  count: number;
  before?: object;
  after: object;
}

export interface WriteContext extends OpContext {
  operationId: string;
  /** 変える前と後の値を、変更と同じトランザクションで記録する */
  record(tx: TransactionClient, change: Change): Promise<void>;
}

interface OpBase<S extends z.ZodType> {
  name: string;
  /** AI の道具の名前 */
  tool: string;
  label: string;
  description: string;
  roles: readonly string[];
  input: S;
  /** 途中経過に出す文。何を探しているかまで出す */
  step: string | ((input: z.output<S>) => string);
}

export interface ReadOp<S extends z.ZodType = z.ZodType> extends OpBase<S> {
  risk: "read";
  run(ctx: OpContext, input: z.output<S>): Promise<unknown>;
}

export interface UndoableOp<S extends z.ZodType = z.ZodType> extends OpBase<S> {
  risk: "undoable";
  /** 頼みの文にこのどれかが無ければ動かさない */
  intents: readonly Intent[];
  /** 変える件数。1 回の頼みの中で足して数える */
  count(input: z.output<S>): number;
  /** 返すのは AI に見せる結果。何も変わらなければ record を呼ばない */
  run(ctx: WriteContext, input: z.output<S>): Promise<unknown>;
  /** 戻す。あとから変わっていたら OpError。`withSession` の中で呼ばれる */
  undo(tx: TransactionClient, user: OpUser, saved: { before: unknown; after: unknown }): Promise<void>;
}

/** 段階 3 で実装する。型だけ置き、登録されたら実行側とテストが止める */
export interface ConfirmOp<S extends z.ZodType = z.ZodType> extends OpBase<S> {
  risk: "confirm";
}

export type Op = ReadOp | UndoableOp | ConfirmOp;

export function defineOp<S extends z.ZodType>(op: ReadOp<S>): ReadOp;
export function defineOp<S extends z.ZodType>(op: UndoableOp<S>): UndoableOp;
export function defineOp(op: unknown): unknown {
  return op;
}

export function emptySeen(): Seen {
  return { assets: new Map(), dossiers: new Map(), articles: new Map(), moments: new Map(), opened: new Set() };
}

export const ID = z.string().min(1).max(64);
