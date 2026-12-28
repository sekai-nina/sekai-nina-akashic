import { createHash, createHmac, randomBytes } from "node:crypto";
import { canonical, type CardDraft } from "@/lib/ops/define";
import type { DecideKind } from "./relay-ops";

/**
 * Discord から公開・削除を押すときの決まり (純粋関数)。docs/discord-fitan-design.md の 6。
 */

/** 公開・削除の入口だけを通す鍵の権限。中継の鍵 (`fitan_relay`) とは分ける。**押せるのは、この鍵の持ち主 1 人だけ** */
export const PUBLISH_PERMISSION = "fitan_publish";

/** 1 日 (JST) に Discord から押せる件数。公開には push と「隠す」も数える */
export const DAILY_LIMIT: Record<DecideKind, number> = { publish: 5, delete: 3 };
export const KIND_LABEL: Record<DecideKind, string> = { publish: "公開", delete: "削除" };
/** 「本当に」のボタンが使える時間 */
export const TOKEN_TTL_MS = 120_000;
/** 登録の途中の秘密が使える時間 */
export const PENDING_TTL_MS = 600_000;
/** 6 桁を続けて間違えたとき。5 回目から毎回 15 分止め、10 回で Discord からの操作を全部止める */
export const FAILS_TO_LOCK = 5;
export const FAILS_TO_STOP = 10;
export const LOCK_MS = 900_000;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(16).toString("hex");
/** 見せたカードの控え。出し直したカードは期限が違うので、別のものになる */
export const cardHash = (c: { draft: CardDraft; expiresAt: string }) => sha256(canonical([c.draft, c.expiresAt]));

/** 1 回に 1 件だけ。まとめて送る・消すのは画面で */
export function isOneThing(op: string, input: unknown): boolean {
  const i = input as { publish?: string[]; update?: string[]; assetIds?: string[]; clipIds?: string[] };
  if (op === "article.push") return new Set([...(i.publish ?? []), ...(i.update ?? [])]).size === 1;
  if (op === "asset.delete") return new Set(i.assetIds).size === 1;
  if (op === "clip.delete") return new Set(i.clipIds).size === 1;
  return true;
}

// ---------- 認証アプリの 6 桁 (RFC 6238: SHA-1・30 秒・6 桁) ----------

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const newSecret = () => randomBytes(20);

export function base32(bytes: Buffer): string {
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((x) => BASE32[parseInt(x.padEnd(5, "0"), 2)]).join("");
}

export const otpUri = (secret: Buffer) => `otpauth://totp/${encodeURIComponent("Akashic:Discord の削除")}?secret=${base32(secret)}&issuer=Akashic&algorithm=SHA1&digits=6&period=30`;

export const stepOf = (ms: number) => Math.floor(ms / 30_000);

export function codeAt(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const at = mac[mac.length - 1] & 0xf;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

type CodeCheck = { ok: true; step: number } | { ok: false; used: boolean };

/** 時計のずれは前後 1 つ (30 秒) まで。**前に使った枠と、それより古い枠の番号は通さない** */
export function checkCode(secret: Buffer, code: string, lastStep: number, now: number): CodeCheck {
  const step = stepOf(now);
  const hits = [step, step - 1, step + 1].filter((s) => codeAt(secret, s) === code);
  const fresh = hits.find((s) => s > lastStep);
  return fresh === undefined ? { ok: false, used: hits.length > 0 } : { ok: true, step: fresh };
}
