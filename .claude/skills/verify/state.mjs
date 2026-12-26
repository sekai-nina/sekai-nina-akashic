// 置き場所と、動いているものの控え
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "../../..");
const ID = `${basename(ROOT).replace(/[^\w-]/g, "") || "wt"}-${createHash("sha1").update(ROOT).digest("hex").slice(0, 6)}`;
/** ログ・画像・控え。worktree ごとに別 */
export const DIR = `/tmp/akashic-verify/${ID}`;
export const CONTAINER = `akashic-verify-${ID}`;
export const STATE = join(DIR, "state.json");
/** 控えが無ければ null。壊れていたら、片付けだけはできる空の控えを返す */
export function readState() {
  if (!existsSync(STATE)) return null;
  try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return { ready: false, pids: {} }; }
}
