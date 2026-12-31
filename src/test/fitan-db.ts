import type Anthropic from "@anthropic-ai/sdk";
import type { PrismaClient } from "@prisma/client";
import type { CallModel, ModelReply } from "@/lib/fitan/model";
import type { OperationCard, StreamEvent, Viewing } from "@/lib/fitan/types";
import { setupRlsDb, untilQuiet } from "./rls-db";

/**
 * ふぃたんの操作を、本番と同じ RLS をかけた使い捨ての DB で確かめる土台。AI は台本どおりに返す偽物。
 * `next/cache` と `@/lib/drive` の偽物は、使う側のテストで `vi.mock` する (書いた場所のファイルにしか効かないため)。
 */
export const OWNER = { id: "owner", role: "admin", clearance: "restricted" };
export const ADMIN2 = { id: "admin2", role: "admin", clearance: "restricted" };
export const MEMBER = { id: "member", role: "member", clearance: "internal" };

export type Use = [tool: string, input: object];
const usage = { input_tokens: 1_000, output_tokens: 100 };
let useNo = 0;
export const use = (...uses: Use[]): ModelReply => ({
  content: uses.map(([name, input]) => ({ type: "tool_use", id: `tu_${++useNo}`, name, input }) as Anthropic.ToolUseBlock),
  stopReason: "tool_use",
  usage,
});
export const say = (text: string): ModelReply => ({ content: [{ type: "text", text, citations: null }], stopReason: "end_turn", usage });

/** カードの、その見出しの行 */
export const lines = (c: { rows: { label: string; lines: string[] }[] } | undefined, label: string) => c?.rows.filter((r) => r.label.startsWith(label)).flatMap((r) => r.lines);

export async function openFitanDb(adminUrl: string, name: string) {
  const { PrismaClient: Client } = await import("@prisma/client");
  const url = new URL(adminUrl);
  const root = new Client({ datasources: { db: { url: url.href } } });
  await root.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await root.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  await root.$disconnect();
  url.pathname = `/${name}`;
  const { runtimeUrl } = await setupRlsDb(url.href);
  process.env.DATABASE_URL = runtimeUrl;
  process.env.DIRECT_URL = url.href;
  const lib = await import("@/lib/db");
  const db: PrismaClient = lib.prismaInternal;
  await db.$executeRaw`CREATE FUNCTION fake_match(text, text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT strpos($1, $2) > 0 $$`;
  await db.$executeRaw`CREATE OPERATOR &@ (LEFTARG = text, RIGHTARG = text, FUNCTION = fake_match)`;
  const [service, store, confirm] = await Promise.all([import("@/lib/fitan/service"), import("@/lib/fitan/store"), import("@/lib/fitan/confirm")]);

  return {
    db,
    close: () => Promise.all([lib.prisma.$disconnect(), lib.prismaInternal.$disconnect()]),
    /** 全部の表を空にして、利用者 3 人を置く */
    async reset() {
      await untilQuiet(db);
      await db.$executeRaw`TRUNCATE "User", "Asset", "Dossier", "Article", "Entity", "DictionaryEntry", "WordCandidate", "FitanLedger", "AuditLog", "LlmUsageDaily" CASCADE`;
      await db.user.createMany({ data: [OWNER, ADMIN2, MEMBER].map((u) => ({ id: u.id, email: `${u.id}@example.com`, name: u.id, passwordHash: "", role: u.role as never, clearance: u.clearance as never })) });
    },
    /** 頼む。`replies` は AI の返事の台本 (最後のものを使い回す) */
    async ask(text: string, replies: ModelReply[], opts: { user?: typeof OWNER; viewing?: Viewing | null; threadId?: string | null; path?: string } = {}) {
      const results: { error: boolean; body: string }[] = [];
      const offered: string[][] = [];
      let n = 0;
      let turn = "";
      const callModel: CallModel = async (req, { onText }) => {
        offered.push(req.tools.map((t) => t.name));
        const last = req.messages.at(-1)!;
        if (Array.isArray(last.content)) {
          for (const b of last.content) if (b.type === "tool_result") results.push({ error: !!b.is_error, body: String(b.content) });
        } else turn = last.content;
        const r = replies[Math.min(n++, replies.length - 1)];
        for (const b of r.content) if (b.type === "text") onText(b.text);
        return r;
      };
      const events: StreamEvent[] = [];
      const job = await service.ask(opts.user ?? OWNER, { threadId: opts.threadId ?? null, text, viewing: opts.viewing ?? null, path: opts.path ?? "/search" }, { callModel });
      await job.run((e) => events.push(e));
      const cards = events.flatMap((e) => (e.t === "op" ? [e.card] : []));
      return { ...job, results, cards, turn, offered, done: events.find((e) => e.t === "done") as Extract<StreamEvent, { t: "done" }> };
    },
    press: (c: Pick<OperationCard, "id">, user = OWNER) => confirm.pressConfirm(user, c.id),
    cancel: (c: Pick<OperationCard, "id">, user = OWNER) => confirm.cancelConfirm(user, c.id),
    undo: (c: Pick<OperationCard, "id">, user = OWNER) => store.undoOperation(user, c.id),
  };
}
export type FitanDb = Awaited<ReturnType<typeof openFitanDb>>;
