import * as z from "zod";
import { withSession, type TransactionClient } from "@/lib/db";
import { CoverageInputError, CoverageNotFoundError, CoveragePermissionError, parseCollectedUntil } from "@/lib/coverage/collection";
import { getCollectionStatus, setCollectedUntil, toDateOnlyString, type CollectionSourceDTO } from "@/lib/domain/coverage";
import { normalizeText, toJstDateOnly } from "@/lib/utils";
import { assertSeen, canonical, defineOp, NeedsConfirm, OpError, type CardDraft, type OpContext } from "./define";
import { WRITERS } from "./write";

/** 収集日 =「いつまでの分を取り込んだか」(docs/fitan-pane-design.md の 16)。公開サイトの /status に出るソースは確認カード */
const HREF = "/coverage";
const onSite = (s: CollectionSourceDTO) => s.public && s.active && ["public", "internal"].includes(s.classification);
const dayLabel = (d: string | null) => d ?? "未確認";

export const readCollectedOp = defineOp({
  name: "collected.read",
  tool: "read_collection_dates",
  label: "どこまで集めたかを見る",
  risk: "read",
  roles: WRITERS,
  area: "collected",
  step: "どこまで集めたかを見ています",
  description: "ブログ・トーク・番組などを、いつの分まで集めたか (収集日) を返す。auto: true のものは bot の動きから自動で決まり、手では変えられない。",
  input: z.object({ q: z.string().trim().max(60).default("").describe("名前の一部") }),
  async run({ user, seen }, i) {
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const hit = (await getCollectionStatus(user.clearance)).filter((s) => words.every((w) => normalizeText(`${s.name} ${s.key} ${s.description ?? ""}`).includes(w)));
    return {
      total: hit.length,
      sources: hit.map((s) => {
        seen.sources.set(s.key, { title: s.name });
        return { key: s.key, name: s.name, collectedUntil: s.collectedUntil, auto: !!s.auto, ...(s.auto ? { lastOk: s.auto.lastOkAt && toJstDateOnly(new Date(s.auto.lastOkAt)), status: s.auto.lastStatus } : {}), onSite: onSite(s), ...(s.active ? {} : { active: false }) };
      }),
    };
  },
});

const INPUT = z.object({
  keys: z.array(z.string().min(1).max(100)).min(1).max(20).transform((x) => [...new Set(x)]).describe("read_collection_dates の key"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().describe("この日の分まで集めた (JST)。null なら未確認に戻す"),
});
type Input = z.output<typeof INPUT>;

async function covered<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof CoverageInputError || e instanceof CoverageNotFoundError || e instanceof CoveragePermissionError) throw new OpError(e.message);
    throw e;
  }
}

async function find(ctx: OpContext, i: Input) {
  assertSeen(ctx, "sources", i.keys);
  await covered(() => parseCollectedUntil(i.date));
  const all = new Map((await getCollectionStatus(ctx.user.clearance)).map((s) => [s.key, s]));
  const rows = i.keys.map((k) => all.get(k));
  if (rows.some((r) => !r)) throw new OpError("見つからないものがあります。read_collection_dates で確かめてください");
  const auto = rows.filter((r) => r!.auto);
  if (auto.length) throw new OpError(`${auto.map((r) => r!.name).join("・")}の収集日は bot の動きから自動で決まるので、手では変えられません`);
  return (rows as CollectionSourceDTO[]).filter((r) => r.collectedUntil !== i.date);
}

const SELECT = { key: true, collectedUntil: true, collectedUntilUpdatedAt: true, collectedUntilUpdatedById: true } as const;
const Rows = z.object({ rows: z.array(z.object({ key: z.string(), collectedUntil: z.string().nullable(), updatedAt: z.string().nullable(), updatedById: z.string().nullable() })) });
async function snapshot(tx: TransactionClient, keys: string[]): Promise<z.output<typeof Rows>["rows"]> {
  const rows = await tx.dataSource.findMany({ where: { key: { in: keys } }, orderBy: { key: "asc" }, select: SELECT });
  return rows.map((r) => ({ key: r.key, collectedUntil: toDateOnlyString(r.collectedUntil), updatedAt: r.collectedUntilUpdatedAt?.toISOString() ?? null, updatedById: r.collectedUntilUpdatedById }));
}

export const setCollectedOp = defineOp({
  name: "collected.set",
  tool: "set_collection_date",
  label: "収集日を変える",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "mark"],
  about: "collected",
  area: "collected",
  step: "収集日を直しています",
  description: "番組などを「この日の分まで集めた」とする日付 (収集日) を変える。先に read_collection_dates で key を確かめる。日付は頼んだ人が言ったもの (「昨日まで」なら今日から数える)。言われていなければ聞く。公開サイトに出るものは確認カードになる。",
  input: INPUT,
  count: (i) => i.keys.length,
  async bulk(ctx, i): Promise<CardDraft> {
    const rows = await find(ctx, i);
    if (!rows.length) throw new OpError("もう、その日付になっています");
    const live = rows.some(onSite);
    const back = rows.some((r) => r.collectedUntil && (!i.date || i.date < r.collectedUntil));
    return {
      title: "収集日を変えますか？",
      button: "変える",
      rows: [
        { label: "変える日付", lines: rows.map((r) => `${r.name}: ${dayLabel(r.collectedUntil)} → ${dayLabel(i.date)}`), strong: true },
        ...(back ? [{ label: "気をつけること", lines: ["今より前の日付に戻るものがあります"], warn: true }] : []),
      ],
      note: `${live ? "公開サイトの「収集状況」に、30 分ほどで出ます。" : ""}押したあとも「元に戻す」で戻せます。`,
      href: HREF,
      state: {},
      exposes: live,
    };
  },
  async run(ctx, i) {
    const rows = await find(ctx, i);
    if (!rows.length) return { ok: true, note: "もうその日付なので、何も変えていない" };
    if (!ctx.confirmed && rows.some(onSite)) throw new NeedsConfirm();
    const keys = rows.map((r) => r.key);
    const before = await withSession(ctx.user, (tx) => snapshot(tx, keys));
    const failed: string[] = [];
    for (const r of rows) {
      try {
        await covered(() => setCollectedUntil(r.key, i.date, ctx.user.clearance, ctx.user.id));
      } catch (e) {
        if (!(e instanceof OpError) || rows.length === 1) throw e;
        failed.push(`${r.name}（${e.message}）`);
      }
    }
    return withSession(ctx.user, async (tx) => {
      const after = (await snapshot(tx, keys)).filter((a) => a.updatedAt !== before.find((b) => b.key === a.key)?.updatedAt);
      if (!after.length) throw new OpError(`変えられませんでした: ${failed.join("、")}`);
      const names = rows.filter((r) => after.some((a) => a.key === r.key)).map((r) => r.name);
      await ctx.record(tx, {
        summary: `${names.join("・")}の収集日を ${dayLabel(i.date)} にしました${failed.length ? `\nできなかったもの: ${failed.join("、")}` : ""}`,
        href: HREF, count: after.length,
        before: { rows: before.filter((b) => after.some((a) => a.key === b.key)) }, after: { rows: after },
      });
      return { ok: true, changed: after.length, ...(failed.length ? { failed } : {}) };
    });
  },
  async undo(tx, _user, saved) {
    const [before, after] = [saved.before, saved.after].map((x) => Rows.parse(x).rows);
    const now = await snapshot(tx, after.map((r) => r.key));
    if (canonical(now) !== canonical(after)) throw new OpError("そのあとで日付が変えられているので戻せません");
    for (const r of before) await tx.dataSource.update({ where: { key: r.key }, data: { collectedUntil: r.collectedUntil ? new Date(`${r.collectedUntil}T00:00:00Z`) : null, collectedUntilUpdatedAt: r.updatedAt ? new Date(r.updatedAt) : null, collectedUntilUpdatedById: r.updatedById } });
  },
});
