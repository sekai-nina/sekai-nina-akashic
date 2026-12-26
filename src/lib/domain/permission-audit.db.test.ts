/**
 * 権限の変更の記録を、画面と API の入口から実 DB で確かめる。Supabase Auth は偽物。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupRlsDb } from "@/test/rls-db";

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const ADMIN = { id: "boss", role: "admin", clearance: "confidential" };

/** Supabase Auth のログインの偽物 (id → メールアドレス) */
const logins = vi.hoisted(() => new Map<string, string>());
const current = vi.hoisted(() => ({ user: null as null | { id: string; role: string; clearance: string }, failAuth: false, inviteCookie: "", oauthEmail: "", oauthName: null as string | null }));

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/drive", () => ({ backupAssetToDrive: async () => {}, backupTextToDrive: async () => {}, isDriveEnabled: () => false }));
vi.mock("@/lib/auth", () => ({ AUTH_USER_TAG: "auth-user", auth: async () => (current.user ? { user: current.user } : null) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        createUser: async ({ email }: { email: string }) => {
          const id = `login-${email}`;
          logins.set(id, email);
          return { data: { user: { id } }, error: null };
        },
        listUsers: async () => ({ data: { users: [...logins].map(([id, email]) => ({ id, email })) } }),
        updateUserById: async (id: string, { email }: { email?: string }) => {
          if (current.failAuth) return { error: { message: "落ちた" } };
          if (email) logins.set(id, email);
          return { error: null };
        },
        deleteUser: async (id: string) => {
          if (current.failAuth) return { error: { message: "落ちた" } };
          logins.delete(id);
          return { error: null };
        },
      },
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: async () => ({ data: { user: { email: current.oauthEmail, user_metadata: { provider_id: "d1", full_name: current.oauthName } } }, error: null }),
      signOut: async () => {},
    },
  }),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: current.inviteCookie }), delete: () => {} }) }));

const form = (values: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
};

describe.skipIf(!ADMIN_URL)("権限の変更の記録 (ローカル DB)", () => {
  let db: PrismaClient;
  let lib: typeof import("@/lib/db");
  let actions: typeof import("@/lib/actions");
  let audit: typeof import("./permission-audit");

  beforeAll(async () => {
    const { PrismaClient } = await import("@prisma/client");
    const url = new URL(ADMIN_URL!);
    const root = new PrismaClient({ datasources: { db: { url: url.href } } });
    await root.$executeRawUnsafe('DROP DATABASE IF EXISTS "permission_audit" WITH (FORCE)');
    await root.$executeRawUnsafe('CREATE DATABASE "permission_audit"');
    await root.$disconnect();
    url.pathname = "/permission_audit";
    const { runtimeUrl } = await setupRlsDb(url.href);
    process.env.DATABASE_URL = runtimeUrl;
    process.env.DIRECT_URL = url.href;
    lib = await import("@/lib/db");
    db = lib.prismaInternal;
    [actions, audit] = await Promise.all([import("@/lib/actions"), import("./permission-audit")]);
  }, 180_000);
  afterAll(async () => {
    await Promise.all([lib?.prisma.$disconnect(), lib?.prismaInternal.$disconnect()]);
  });

  beforeEach(async () => {
    await db.$executeRaw`ALTER TABLE "AuditLog" DROP CONSTRAINT IF EXISTS no_log`;
    await db.$executeRaw`TRUNCATE "User", "AuditLog" CASCADE`;
    logins.clear();
    logins.set("login-target", "target@example.com");
    Object.assign(current, { user: ADMIN, failAuth: false, inviteCookie: "", oauthEmail: "", oauthName: null });
    await db.user.createMany({
      data: [
        { id: "boss", email: "boss-mail@example.com", name: "見本 管理者", passwordHash: "", role: "admin", clearance: "confidential" },
        { id: "target", email: "target@example.com", name: "見本 太郎", passwordHash: "", role: "viewer", clearance: "internal" },
      ],
    });
  });

  /** これ以降、記録を書けなくする */
  const breakLog = () => db.$executeRaw`ALTER TABLE "AuditLog" ADD CONSTRAINT no_log CHECK (false) NOT VALID`;
  const logs = () => db.auditLog.findMany({ orderBy: { createdAt: "asc" } });
  const edit = (values: Record<string, string> = {}) =>
    actions.updateUser("target", form({ email: "target@example.com", name: "見本 太郎", role: "viewer", clearance: "internal", ...values }));
  const register = async (token: string, email = "new@example.com", name = "見本 花子") => {
    const { POST } = await import("@/app/api/auth/register/route");
    return POST(new Request("http://localhost/api/auth/register", { method: "POST", body: JSON.stringify({ token, email, name, password: "himitsu-no-kotoba" }) }));
  };
  const invite = async () => {
    await actions.createInvitationAction(form({ email: "", role: "viewer", clearance: "confidential", expiresInDays: "7" }));
    return db.invitation.findFirstOrThrow();
  };

  it("役割とクリアランスの変更に、だれが・だれの・前後の値を残す", async () => {
    await edit({ role: "member", clearance: "confidential" });
    const [row, ...rest] = await logs();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ actorId: "boss", action: "user.permissions.update", targetType: "User", targetId: "target" });
    expect(row.metadata).toEqual({
      actorName: "見本 管理者",
      targetName: "見本 太郎",
      before: { role: "viewer", clearance: "internal" },
      after: { role: "member", clearance: "confidential" },
    });
  });

  it("名前・メールアドレス・パスワードだけの変更は、権限の記録に出さない", async () => {
    await edit({ name: "見本 次郎", email: "jiro@example.com", password: "atarashii-himitsu" });
    expect(await db.user.findUnique({ where: { id: "target" } })).toMatchObject({ name: "見本 次郎", email: "jiro@example.com" });
    expect([...logins.values()]).toEqual(["jiro@example.com"]);
    expect(await logs()).toEqual([]);
  });

  it("同時に変えても、前後の値がつながる", async () => {
    await Promise.all([edit({ clearance: "confidential" }), edit({ role: "member" })]);
    const [a, b] = (await logs()).map((r) => r.metadata as { before: object; after: object });
    expect(b.before).toEqual(a.after);
  });

  it("作成・削除を残し、消した後も名前が分かる", async () => {
    await actions.createUser(form({ email: "new@example.com", password: "himitsu-no-kotoba", name: "見本 花子", role: "member", clearance: "internal" }));
    const made = await db.user.findUniqueOrThrow({ where: { email: "new@example.com" } });
    await actions.deleteUser(made.id);
    expect(await db.user.count({ where: { id: made.id } })).toBe(0);
    expect([...logins.values()]).toEqual(["target@example.com"]);
    const rows = await audit.listPermissionChanges(10);
    expect(rows.map((r) => [r.action, r.actorName, r.targetName])).toEqual([
      ["user.delete", "見本 管理者", "見本 花子"],
      ["user.create", "見本 管理者", "見本 花子"],
    ]);
    expect(rows[0].metadata.before).toEqual({ role: "member", clearance: "internal" });
  });

  it("操作した管理者が消えても、だれの操作か分かる", async () => {
    await edit({ clearance: "confidential" });
    await db.user.delete({ where: { id: "boss" } });
    expect((await audit.listPermissionChanges(10))[0]).toMatchObject({ actorName: "見本 管理者" });
  });

  it("招待の作成 → 登録 → 招待の削除を残す", async () => {
    const inv = await invite();
    expect((await register(inv.token)).status).toBe(200);
    const made = await db.user.findUniqueOrThrow({ where: { email: "new@example.com" } });
    expect(made).toMatchObject({ role: "viewer", clearance: "confidential" });
    expect(await db.invitation.findUnique({ where: { id: inv.id } })).toMatchObject({ usedById: made.id });
    expect((await register(inv.token, "other@example.com")).status).toBe(400);
    await actions.deleteInvitationAction(inv.id);

    const rows = await logs();
    expect(rows.map((r) => [r.action, r.actorId, r.targetId])).toEqual([
      ["invitation.create", "boss", inv.id],
      ["user.register", made.id, made.id],
      ["invitation.delete", "boss", inv.id],
    ]);
    expect(rows[1].metadata).toMatchObject({ after: { role: "viewer", clearance: "confidential" }, invitationId: inv.id, invitedBy: "見本 管理者" });
  });

  it("Discord での登録も残す。名前が無いときのメールアドレス由来の名前は残さない", async () => {
    const inv = await invite();
    Object.assign(current, { inviteCookie: inv.token, oauthEmail: "secret.person@example.com" });
    const { GET } = await import("@/app/api/auth/callback/route");
    const res = await GET(new Request("http://localhost/api/auth/callback?code=x"));
    expect(res.headers.get("location")).toBe("http://localhost/search");
    const row = (await logs()).at(-1)!;
    expect(row.action).toBe("user.register");
    expect(JSON.stringify(row)).not.toContain("secret.person");
  });

  it("同じ招待を同時に使っても、登録できるのは 1 人だけ", async () => {
    const inv = await invite();
    const res = await Promise.all([register(inv.token, "a@example.com"), register(inv.token, "b@example.com")]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await db.user.count()).toBe(3);
    expect(logins.size).toBe(2);
    expect((await logs()).filter((r) => r.action === "user.register")).toHaveLength(1);
  });

  it("メールアドレス・招待のトークン・パスワードは残らない", async () => {
    const inv = await invite();
    await register(inv.token);
    await actions.createUser(form({ email: "mail-name@example.com", password: "himitsu-no-kotoba", name: "mail-name@example.com", role: "member", clearance: "internal" }));
    await edit({ clearance: "confidential", password: "himitsu-no-kotoba" });
    await actions.deleteUser("target");
    const text = JSON.stringify(await logs());
    expect(await logs()).toHaveLength(5);
    expect(text).not.toContain("@");
    expect(text).not.toContain(inv.token);
    expect(text).not.toContain("himitsu");
  });

  describe("記録を書けないとき", () => {
    it("権限もログインのメールアドレスも変わらない", async () => {
      await breakLog();
      await expect(edit({ clearance: "confidential", email: "jiro@example.com" })).rejects.toThrow();
      expect([...logins.values()]).toEqual(["target@example.com"]);
      expect(await db.user.findUnique({ where: { id: "target" } })).toMatchObject({ clearance: "internal" });
    });
    it("ユーザーは作られず、ログインも残らない", async () => {
      await breakLog();
      await expect(actions.createUser(form({ email: "new@example.com", password: "himitsu-no-kotoba", name: "花子" }))).rejects.toThrow();
      expect(await db.user.count()).toBe(2);
      expect(logins.size).toBe(1);
    });
    it("ユーザーは消えず、ログインも残る", async () => {
      await breakLog();
      await expect(actions.deleteUser("target")).rejects.toThrow();
      expect(await db.user.count()).toBe(2);
      expect(logins.size).toBe(1);
    });
    it("招待は作られず、使われず、消えない", async () => {
      const inv = await invite();
      await breakLog();
      await expect(invite()).rejects.toThrow();
      expect((await register(inv.token)).status).toBe(500);
      await expect(actions.deleteInvitationAction(inv.id)).rejects.toThrow();
      expect(await db.invitation.findMany()).toMatchObject([{ id: inv.id, usedAt: null }]);
      expect(await db.user.count()).toBe(2);
      expect(logins.size).toBe(1);
    });
  });

  it("ログインの変更・削除に失敗したら、行も記録も元のまま", async () => {
    current.failAuth = true;
    await expect(edit({ clearance: "confidential", email: "jiro@example.com" })).rejects.toThrow("落ちた");
    expect(await db.user.findUnique({ where: { id: "target" } })).toMatchObject({ clearance: "internal", email: "target@example.com" });
    await expect(actions.deleteUser("target")).rejects.toThrow("落ちた");
    expect(await db.user.count()).toBe(2);
    expect(await logs()).toEqual([]);
  });

  it("管理者以外は変えられず、自分より上のクリアランスも付けられない", async () => {
    await expect(edit({ clearance: "restricted" })).rejects.toThrow();
    current.user = { id: "target", role: "member", clearance: "internal" };
    await expect(edit({ role: "admin" })).rejects.toThrow("Forbidden");
    await expect(invite()).rejects.toThrow("Forbidden");
    expect(await logs()).toEqual([]);
  });
});
