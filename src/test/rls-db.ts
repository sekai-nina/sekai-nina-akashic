import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";

/**
 * 使い捨ての Postgres に、本番と同じ表と RLS のポリシーを作る (権限のテスト用)。
 *
 * マイグレーションは空の DB に頭から流せない (`20260504_simplify_categories` がデータに依存する) ので、
 * 表は schema から、ポリシーはマイグレーションから**ポリシーの文だけ**を順に流して作る。
 *
 * **ローカルの使い捨て DB だけ。** localhost 以外なら落とす (`.env` の URL は本番なので取り違えない)。
 */
const ROOT = join(__dirname, "../..");
const RUNTIME_PASSWORD = "app_runtime_test";

export function assertLocalDb(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`ローカルの使い捨て DB だけで動かす: ${host}`);
}

/** 表・ポリシー・ロールを作り、`app_runtime` でつなぐ URL を返す */
export async function setupRlsDb(adminUrl: string): Promise<{ runtimeUrl: string }> {
  assertLocalDb(adminUrl);
  const ddl = execFileSync("npx", ["prisma", "migrate", "diff", "--from-empty", "--to-schema-datamodel", "prisma/schema.prisma", "--script"], {
    cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, DATABASE_URL: adminUrl, DIRECT_URL: adminUrl },
  });
  const db = new PrismaClient({ datasources: { db: { url: adminUrl } } });
  try {
    await db.$executeRawUnsafe(`DROP SCHEMA public CASCADE`);
    await db.$executeRawUnsafe(`CREATE SCHEMA public`);
    // 本番 (Supabase) と同じ時間帯にする。日付の比べ方が変わるため
    await db.$executeRawUnsafe(`DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO ''UTC''', current_database()); END $$`);
    // 2 つのテストファイルが同時に作ることがある
    await db.$executeRawUnsafe(
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN CREATE ROLE app_runtime LOGIN PASSWORD '${RUNTIME_PASSWORD}' NOBYPASSRLS; END IF; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`,
    );
    for (const sql of statements(ddl)) await db.$executeRawUnsafe(sql);
    for (const sql of policyStatements()) await db.$executeRawUnsafe(sql).catch(ignoreGone);
    await db.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO app_runtime`);
    await db.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime`);
    await db.$executeRawUnsafe(`REVOKE DELETE ON "FitanLedger", "FitanRemote", "FitanPress" FROM app_runtime`);
  } finally {
    await db.$disconnect();
  }
  const url = new URL(adminUrl);
  url.username = "app_runtime";
  url.password = RUNTIME_PASSWORD;
  return { runtimeUrl: url.toString() };
}

const statements = (sql: string) =>
  sql
    .replace(/^\s*--.*$/gm, "")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);

function policyStatements(): string[] {
  const dir = join(ROOT, "prisma/migrations");
  const files = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  return files.flatMap((name) => {
    const sql = readFileSync(join(dir, name, "migration.sql"), "utf8");
    const fn = sql.match(/CREATE OR REPLACE FUNCTION clearance_rank[\s\S]*?\$\$[\s\S]*?\$\$/g) ?? [];
    return [...fn, ...statements(sql).filter((s) => /^(?:CREATE|DROP|ALTER) POLICY|ROW LEVEL SECURITY$/i.test(s))];
  });
}

/** 今はもう無い表・列へのポリシーだけ飛ばす */
function ignoreGone(e: unknown): number {
  if (/does not exist|already exists/.test(e instanceof Error ? e.message : String(e))) return 0;
  throw e;
}

/**
 * 前のテストが残した問い合わせが終わるまで待つ。`TRUNCATE` の前に呼ぶ。
 * `Promise.all` の片方が先に失敗すると (GitHub が落ちた場面など)、もう片方の読み取りは答えのあとも続いていて、
 * そこへ `TRUNCATE` が重なるとデッドロックになる
 */
export async function untilQuiet(db: PrismaClient): Promise<void> {
  // 続けて出す問い合わせの切れ目を、終わりと間違えないように、続けて 2 回確かめる
  for (let quiet = 0, tries = 0; quiet < 2 && tries < 200; tries++) {
    const [{ n }] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend' AND state <> 'idle'`;
    quiet = n === 0 ? quiet + 1 : 0;
    await new Promise((r) => setTimeout(r, 10));
  }
}
