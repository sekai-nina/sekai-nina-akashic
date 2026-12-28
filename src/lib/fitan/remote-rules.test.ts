import { describe, expect, it, vi } from "vitest";
import { base32, checkCode, codeAt, isOneThing, otpUri, stepOf } from "./remote-rules";

vi.mock("@/lib/db", () => ({}));

describe("認証アプリの 6 桁", () => {
  // RFC 6238 の例 (SHA-1)。8 桁の例の下 6 桁
  const secret = Buffer.from("12345678901234567890");
  it("RFC 6238 の例と同じ番号になる", () => {
    expect([59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000].map((t) => codeAt(secret, stepOf(t * 1000)))).toEqual(["287082", "081804", "050471", "005924", "279037", "353130"]);
    expect(base32(secret)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(otpUri(secret)).toMatch(/^otpauth:\/\/totp\/.+\?secret=GEZD/);
  });

  it("前後 30 秒まで。使った枠と、それより古い枠の番号は通さない", () => {
    const now = 1_800_000_000_000;
    const step = stepOf(now);
    const at = (n: number) => codeAt(secret, step + n);
    expect(checkCode(secret, at(0), 0, now)).toEqual({ ok: true, step });
    expect(checkCode(secret, at(-1), 0, now)).toEqual({ ok: true, step: step - 1 });
    expect(checkCode(secret, at(1), 0, now)).toEqual({ ok: true, step: step + 1 });
    expect(checkCode(secret, at(0), step, now)).toEqual({ ok: false, used: true });
    expect(checkCode(secret, at(-1), step, now)).toEqual({ ok: false, used: true });
    expect(checkCode(secret, at(-2), 0, now)).toEqual({ ok: false, used: false });
    expect(checkCode(secret, at(2), 0, now)).toEqual({ ok: false, used: false });
    expect(checkCode(secret, "", 0, now)).toEqual({ ok: false, used: false });
  });
});

it("1 回に 1 件だけ", () => {
  expect(isOneThing("article.push", { publish: ["a"], update: [] })).toBe(true);
  expect(isOneThing("article.push", { publish: ["a"], update: ["b"] })).toBe(false);
  expect(isOneThing("asset.delete", { assetIds: ["a", "b"] })).toBe(false);
  expect(isOneThing("clip.delete", { clipIds: [] })).toBe(false);
  expect(isOneThing("dossier.delete", { dossierId: "a" })).toBe(true);
});
