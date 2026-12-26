import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";

/**
 * ログインの確認 (`auth()` と middleware) を、手元に立てた認証サーバーの代わりと、本物の
 * `@supabase/ssr` / `supabase-js` で通す。外にはつながらない。
 */
type Claims = Record<string, unknown>;

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  findUnique: vi.fn(async ({ where }: { where: { email: string } }) =>
    where.email.endsWith("@example.com")
      ? { id: `id-${where.email}`, email: where.email, name: "見本", role: where.email.startsWith("admin") ? "admin" : "member", clearance: "internal", avatarUrl: null }
      : null,
  ),
}));

vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...h.jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void (value ? h.jar.set(name, value) : h.jar.delete(name)),
  }),
}));
vi.mock("./db", () => ({ prisma: { user: { findUnique: h.findUnique } } }));

const real = generateKeyPairSync("ec", { namedCurve: "P-256" });
const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
// 公開鍵の控えは SDK の中に残るので、テストごとに名前を変えて取り直させる
let KID = "";
let round = 0;
const HS_SECRET = "test-shared-secret";
const now = () => Math.floor(Date.now() / 1000);
const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** 認証サーバーの代わりの状態 */
const server = {
  calls: [] as string[],
  mode: "ok" as "ok" | "down" | "hang",
  factors: [{ id: "f1", factor_type: "totp", status: "verified" }] as { id: string; factor_type: string; status: string }[],
  refreshed: null as null | object,
};

function claims(over: Claims = {}): Claims {
  return { sub: "u1", email: "member@example.com", aal: "aal2", aud: "authenticated", role: "authenticated", session_id: "s1", iat: now(), exp: now() + 3600, ...over };
}
function jwt(payload: Claims, opts: { key?: KeyObject; kid?: string } = {}) {
  const body = `${b64({ alg: "ES256", typ: "JWT", kid: opts.kid ?? KID })}.${b64(payload)}`;
  return `${body}.${sign("sha256", Buffer.from(body), { key: opts.key ?? real.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
function hs256(payload: Claims, secret: string) {
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
/** 中身だけ差し替えて、署名は元のまま */
function tamper(token: string, over: Claims) {
  const [head, body, sig] = token.split(".");
  return `${head}.${b64({ ...JSON.parse(Buffer.from(body, "base64url").toString()), ...over })}.${sig}`;
}
function session(token: string, over: Claims = {}) {
  return {
    access_token: token, token_type: "bearer", expires_in: 3600, expires_at: now() + 3600, refresh_token: "r1",
    user: { id: "u1", email: "member@example.com", factors: [{ id: "f1", factor_type: "totp", status: "verified" }] },
    ...over,
  };
}
const cookie = (s: unknown) => `base64-${b64(s)}`;

let http: Server;
let url: string;
let auth: typeof import("./auth").auth;
let middleware: typeof import("../middleware").middleware;

beforeAll(async () => {
  http = createServer((req, res) => {
    const path = req.url!.split("?")[0];
    server.calls.push(path);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (server.mode === "hang") return;
    if (server.mode === "down") return json(503, { msg: "down" });
    if (path.endsWith("/jwks.json")) return json(200, { keys: [{ ...real.publicKey.export({ format: "jwk" }), kid: KID, alg: "ES256", use: "sig", key_ops: ["verify"] }] });
    if (path.endsWith("/user")) {
      // 本物と同じく、署名が合うものだけ通す
      const [head, body, sig] = (req.headers.authorization ?? "").replace("Bearer ", "").split(".");
      const alg = head && JSON.parse(Buffer.from(head, "base64url").toString()).alg;
      const good = alg === "ES256"
        ? verify("sha256", Buffer.from(`${head}.${body}`), { key: real.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))
        : alg === "HS256" && createHmac("sha256", HS_SECRET).update(`${head}.${body}`).digest("base64url") === sig;
      if (!good) return json(403, { code: 403, error_code: "bad_jwt", msg: "invalid JWT" });
      const p = JSON.parse(Buffer.from(body, "base64url").toString());
      return json(200, { id: p.sub, email: p.email, factors: server.factors });
    }
    if (path.endsWith("/token")) return server.refreshed ? json(200, server.refreshed) : json(400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
    json(404, {});
  }).listen(0, "127.0.0.1");
  await new Promise((r) => http.once("listening", r));
  ({ auth } = await import("./auth"));
  ({ middleware } = await import("../middleware"));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(() => {
  http.closeAllConnections();
  http.close();
});

beforeEach(async () => {
  KID = `key-${++round}`;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.jar.clear();
  h.findUnique.mockClear();
  Object.assign(server, { calls: [], mode: "ok", refreshed: null, factors: [{ id: "f1", factor_type: "totp", status: "verified" }] });
});

const NAME = "sb-127-auth-token";
const login = (s: unknown) => h.jar.set(NAME, cookie(s));
async function visit(path = "/search") {
  const req = new NextRequest(`https://akashic.test${path}`, { headers: { cookie: [...h.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
  const res = await middleware(req);
  const to = res.headers.get("location");
  return { to: to && new URL(to).pathname, res };
}

describe("確かめられない Cookie", () => {
  const cases: [string, () => unknown][] = [
    ["別の鍵で署名した", () => session(jwt(claims({ email: "admin@example.com" }), { key: other.privateKey }))],
    ["別の鍵で署名し、知らない kid を名乗る", () => session(jwt(claims({ email: "admin@example.com" }), { key: other.privateKey, kid: "unknown" }))],
    ["当てずっぽうの共通鍵で署名した", () => session(hs256(claims({ email: "admin@example.com" }), "guess"))],
    ["署名なし (alg: none)", () => session(`${b64({ alg: "none", typ: "JWT" })}.${b64(claims({ email: "admin@example.com" }))}.`)],
    ["署名なし (ES256 を名乗る)", () => session(`${b64({ alg: "ES256", typ: "JWT", kid: KID })}.${b64(claims({ email: "admin@example.com" }))}.`)],
    ["公開鍵を共通鍵に使った", () => session(hs256(claims({ email: "admin@example.com" }), JSON.stringify(real.publicKey.export({ format: "jwk" }))))],
    ["JWT は期限切れで expires_at だけ先", () => session(jwt(claims({ exp: now() - 60 })))],
    ["メールアドレスだけ書き換えた", () => session(tamper(jwt(claims()), { email: "admin@example.com" }))],
    ["aal だけ書き換えた", () => session(tamper(jwt(claims({ aal: "aal1" })), { aal: "aal2" }))],
    ["JWT の形をしていない", () => session("not-a-jwt")],
  ];
  it.each(cases)("%s: auth() は null、DB も引かない", async (_, make) => {
    login(make());
    expect(await auth()).toBeNull();
    expect(h.findUnique).not.toHaveBeenCalled();
  });
  it.each(cases)("%s: middleware は落ちない", async (_, make) => {
    login(make());
    await expect(visit()).resolves.toBeDefined();
  });

  it("session.user だけ書き換えても、JWT の本人のまま", async () => {
    login(session(jwt(claims()), { user: { id: "x", email: "admin@example.com", factors: [] } }));
    expect((await auth())?.user.email).toBe("member@example.com");
  });
  it("session.user の因子を消しても足しても、MFA の判定は変わらない", async () => {
    login(session(jwt(claims({ aal: "aal1" })), { user: { id: "u1", email: "member@example.com", factors: [] } }));
    expect((await visit()).to).toBe("/mfa/verify");
    server.factors = [];
    login(session(jwt(claims({ aal: "aal1" }))));
    expect((await visit()).to).toBe("/mfa/setup");
  });
});

describe("MFA", () => {
  it.each(["aal1", undefined])("aal が %s なら、middleware を通らない入口でも auth() は null", async (aal) => {
    login(session(jwt(claims({ aal }))));
    expect(await auth()).toBeNull();
  });
  it("コードの入力前は /mfa/verify、未登録・未検証の因子だけなら /mfa/setup へ", async () => {
    login(session(jwt(claims({ aal: "aal1" }))));
    expect((await visit()).to).toBe("/mfa/verify");
    server.factors = [{ id: "f1", factor_type: "totp", status: "unverified" }];
    expect((await visit()).to).toBe("/mfa/setup");
  });
  it.each(["/login", "/invite/abc", "/mfa/verify", "/mfa/setup", "/api/auth/callback"])("%s は途中の人も開ける", async (path) => {
    login(session(jwt(claims({ aal: "aal1" }))));
    expect((await visit(path)).to).toBeNull();
  });
});

describe("ふだんのログイン", () => {
  it("MFA まで済んでいれば通る。鍵は 1 回だけ取り、/user には聞かない", async () => {
    login(session(jwt(claims())));
    expect((await visit()).to).toBeNull();
    for (let i = 0; i < 3; i++) expect((await auth())?.user).toMatchObject({ email: "member@example.com", role: "member" });
    expect(server.calls).toEqual(["/auth/v1/.well-known/jwks.json"]);
  });
  it("共通鍵の JWT は認証サーバーに聞いて通す", async () => {
    login(session(hs256(claims(), HS_SECRET)));
    expect((await visit()).to).toBeNull();
    expect((await auth())?.user.email).toBe("member@example.com");
  });
  it("ログインしていなければ、認証サーバーに聞かずに null", async () => {
    expect((await visit()).to).toBeNull();
    expect(await auth()).toBeNull();
    expect(server.calls).toEqual([]);
  });
  it("期限が切れたら更新し、新しい Cookie を画面とブラウザーに渡す", async () => {
    login(session(jwt(claims({ exp: now() - 60 })), { expires_at: now() - 60 }));
    server.refreshed = session(jwt(claims()), { refresh_token: "r2" });
    const { to, res } = await visit();
    expect(to).toBeNull();
    expect(res.cookies.get(NAME)?.value).toBeTruthy();
    h.jar.set(NAME, res.cookies.get(NAME)!.value);
    expect((await auth())?.user.email).toBe("member@example.com");
  });
  it("更新と MFA への転送が重なっても、新しい Cookie を落とさない", async () => {
    login(session(jwt(claims({ aal: "aal1", exp: now() - 60 })), { expires_at: now() - 60 }));
    server.refreshed = session(jwt(claims({ aal: "aal1" })), { refresh_token: "r2" });
    const { to, res } = await visit();
    expect(to).toBe("/mfa/verify");
    expect(res.cookies.get(NAME)?.value).toBeTruthy();
  });
  it("更新を断られたら (ログアウト済みなど) 通さない", async () => {
    login(session(jwt(claims({ exp: now() - 60 })), { expires_at: now() - 60 }));
    expect(await auth()).toBeNull();
  });
  it("アプリに登録の無い人は通さない", async () => {
    login(session(jwt(claims({ email: "stranger@example.org" }))));
    expect(await auth()).toBeNull();
  });
});

describe("認証サーバーに届かない", () => {
  it.each(["down", "hang"] as const)("%s: 通さない。待ち続けない", async (mode) => {
    login(session(jwt(claims())));
    server.mode = mode;
    expect(await auth()).toBeNull();
    expect(h.findUnique).not.toHaveBeenCalled();
  }, 10_000);
  it("鍵を取ったあとなら、つながらなくても控えで確かめる", async () => {
    login(session(jwt(claims())));
    await auth();
    server.mode = "down";
    expect((await auth())?.user.email).toBe("member@example.com");
    login(session(tamper(jwt(claims()), { email: "admin@example.com" })));
    expect(await auth()).toBeNull();
  });
  it("因子の有無を聞けないときは /mfa/verify で止める", async () => {
    login(session(hs256(claims({ aal: "aal1" }), HS_SECRET)));
    await visit();
    login(session(jwt(claims({ aal: "aal1" }))));
    await visit();
    server.mode = "down";
    expect((await visit()).to).toBe("/mfa/verify");
  });
});
