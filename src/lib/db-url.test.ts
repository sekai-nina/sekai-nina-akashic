import { describe, expect, it, vi } from "vitest";

// db.ts は読み込み時に PrismaClient を作る。CI には DB が無いので差し替える
vi.mock("@prisma/client", () => ({ PrismaClient: class {} }));

const { internalDatabaseUrlFor } = await import("./db");

const SESSION = "postgresql://app_internal.ref:pw@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres";

describe("internalDatabaseUrlFor", () => {
  it("Vercel でなければそのまま", () => {
    expect(internalDatabaseUrlFor(SESSION, { INTERNAL_DB_TRANSACTION_MODE: "1" })).toBe(SESSION);
  });

  it("Vercel の session mode は 2 本まで", () => {
    const url = new URL(internalDatabaseUrlFor(SESSION, { VERCEL: "1" })!);
    expect(url.port).toBe("5432");
    expect(url.searchParams.get("connection_limit")).toBe("2");
    expect(url.searchParams.get("pgbouncer")).toBeNull();
  });

  it("INTERNAL_DB_TRANSACTION_MODE=1 なら transaction mode (6543・pgbouncer) に替える", () => {
    const url = new URL(internalDatabaseUrlFor(SESSION, { VERCEL: "1", INTERNAL_DB_TRANSACTION_MODE: "1" })!);
    expect(url.port).toBe("6543");
    expect(url.searchParams.get("pgbouncer")).toBe("true");
    expect(url.searchParams.get("connection_limit")).toBe("5");
    expect(url.username).toBe("app_internal.ref");
    expect(url.password).toBe("pw");
  });

  it("pooler でない URL は替えない", () => {
    const direct = "postgresql://u:pw@db.ref.supabase.co:5432/postgres";
    const url = new URL(internalDatabaseUrlFor(direct, { VERCEL: "1", INTERNAL_DB_TRANSACTION_MODE: "1" })!);
    expect(url.port).toBe("5432");
    expect(url.searchParams.get("pgbouncer")).toBeNull();
  });

  it("URL に明示した connection_limit を優先する", () => {
    const url = new URL(
      internalDatabaseUrlFor(`${SESSION}?connection_limit=7`, { VERCEL: "1", INTERNAL_DB_TRANSACTION_MODE: "1" })!
    );
    expect(url.searchParams.get("connection_limit")).toBe("7");
  });
});
