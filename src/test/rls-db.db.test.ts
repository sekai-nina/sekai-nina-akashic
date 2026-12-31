import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { assertLocalDb, untilQuiet } from "./rls-db";

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;

describe.skipIf(!ADMIN_URL)("untilQuiet (ローカル DB)", () => {
  let db: PrismaClient;
  beforeAll(async () => {
    assertLocalDb(ADMIN_URL!);
    const root = new PrismaClient({ datasources: { db: { url: ADMIN_URL! } } });
    await root.$executeRawUnsafe('DROP DATABASE IF EXISTS "until_quiet" WITH (FORCE)');
    await root.$executeRawUnsafe('CREATE DATABASE "until_quiet"');
    await root.$disconnect();
    const url = new URL(ADMIN_URL!);
    url.pathname = "/until_quiet";
    db = new PrismaClient({ datasources: { db: { url: url.href } } });
  });
  afterAll(() => db?.$disconnect());

  it("待たずに残した問い合わせが終わるまで返らない", async () => {
    let ended = false;
    const left = db.$executeRaw`SELECT pg_sleep(0.4)`.then(() => (ended = true));
    await new Promise((r) => setTimeout(r, 100));
    expect(ended).toBe(false);
    await untilQuiet(db);
    expect(ended).toBe(true);
    await left;
  });
});
