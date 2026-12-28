import * as z from "zod";
import type { Prisma } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { normalizeTrait } from "@/lib/domain/testimonial-traits";
import { normalizeText, TESTIMONIAL_CATEGORY_LABELS, TESTIMONIAL_STATUS_LABELS, toJstDateOnly } from "@/lib/utils";
import { assertSeen, CardStale, defineOp, ID, NeedsConfirm, OpError, titleLines, type CardDraft, type CardResult, type OpContext } from "./define";
import { audit, WRITERS } from "./write";

/**
 * 口コミ (docs/fitan-pane-design.md の 16)。
 *
 * 承認は「人が読んで、坂井新奈の口コミだと確かめた」印で、API から承認済みとして外に出る。だから確認カードで、
 * 読んだ文を全部見せる。どれを承認するかを AI は決めない。
 */
const PAGE = 20;
/** 1 枚のカードで、文を全部読んで押せる数 */
const PER_CARD = 10;
const STATUS = z.enum(["pending", "approved", "rejected"]);
const CATEGORY = z.enum(["personality", "performance", "relationship"]);
const hrefOf = (status: string) => `/testimonials?status=${status}`;
const SELECT = { id: true, quote: true, trait: true, category: true, status: true, speakerName: true, sourceDate: true } satisfies Prisma.TestimonialSelect;
type Row = Prisma.TestimonialGetPayload<{ select: typeof SELECT }>;
const lineOf = (t: Row) => `${t.speakerName}: 「${t.quote}」`;
const kindOf = (t: Pick<Row, "trait" | "category">) => `${TESTIMONIAL_CATEGORY_LABELS[t.category]}・${t.trait || "言われ方なし"}`;

async function rowsOf(tx: TransactionClient, ctx: OpContext, ids: string[]) {
  assertSeen(ctx, "testimonials", ids);
  const rows = await tx.testimonial.findMany({ where: { id: { in: ids } }, select: SELECT });
  if (rows.length !== ids.length) throw new OpError("見つからない口コミが混ざっています");
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)!);
}

export const readTestimonialsOp = defineOp({
  name: "testimonial.read",
  tool: "read_testimonials",
  label: "口コミを見る",
  risk: "read",
  roles: WRITERS,
  area: "testimonial",
  step: "口コミを見ています",
  description: "ほかのメンバーがブログで坂井新奈について書いた口コミを、画面と同じ並びで 20 件ずつ返す。status: pending=未レビュー・approved=承認済・rejected=却下。q は文・書いた人・言われ方の一部。",
  input: z.object({ status: z.enum(["pending", "approved", "rejected", "all"]).default("pending"), category: CATEGORY.optional().describe("personality=人柄・performance=パフォーマンス・relationship=関係性"), q: z.string().trim().max(60).default(""), page: z.number().int().min(1).max(100).default(1) }),
  async run({ user, seen }, i) {
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const where: Prisma.TestimonialWhereInput = {
      ...(i.status === "all" ? {} : { status: i.status }),
      ...(i.category ? { category: i.category } : {}),
      AND: words.map((w) => ({ OR: (["quote", "speakerName", "trait"] as const).map((k) => ({ [k]: { contains: w, mode: "insensitive" as const } })) })),
    };
    const [total, rows] = await withSession(user, async (tx) => [
      await tx.testimonial.count({ where }),
      await tx.testimonial.findMany({ where, orderBy: [{ confidence: "desc" }, { sourceDate: "desc" }, { id: "asc" }], skip: (i.page - 1) * PAGE, take: PAGE, select: SELECT }),
    ]);
    return {
      total, page: i.page,
      items: rows.map((t) => {
        seen.testimonials.set(t.id, { title: `${t.speakerName}: ${t.quote.slice(0, 30)}` });
        return { id: t.id, by: t.speakerName, date: toJstDateOnly(t.sourceDate), quote: t.quote.slice(0, 200), trait: t.trait, category: TESTIMONIAL_CATEGORY_LABELS[t.category], status: TESTIMONIAL_STATUS_LABELS[t.status] };
      }),
    };
  },
});

const EDIT = z
  .object({
    ids: z.array(ID).min(1).max(50).transform((x) => [...new Set(x)]).describe("read_testimonials の id"),
    category: CATEGORY.optional(),
    trait: z.string().trim().min(1).max(60).optional().describe("言われ方 (優しい、など)。頼んだ人が言った言葉"),
  })
  .refine((i) => i.category || i.trait, "category か trait を渡してください");
type Edit = z.output<typeof EDIT>;
const nextOf = (t: Row, i: Edit) => ({ category: i.category ?? t.category, trait: i.trait === undefined ? t.trait : normalizeTrait(i.trait) });
const differs = (t: Row, i: Edit) => { const n = nextOf(t, i); return n.category !== t.category || n.trait !== t.trait; };
const Saved = z.object({ rows: z.array(z.object({ id: z.string(), category: CATEGORY, trait: z.string(), status: STATUS })) });

export const editTestimonialOp = defineOp({
  name: "testimonial.edit",
  tool: "edit_testimonial",
  label: "口コミの分類・言われ方を直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "add"],
  about: "testimonial",
  area: "testimonial",
  step: "口コミを直しています",
  description: "口コミの分類 (人柄 / パフォーマンス / 関係性) と言われ方を直す。先に read_testimonials で id を確かめる。口コミの文は直せない。承認済みのものは確認カードになる。",
  input: EDIT,
  async resolve(ctx, i) {
    if (i.trait && !normalizeText(ctx.said).includes(normalizeText(i.trait))) throw new OpError("その言われ方は、頼んだ人の文にありません");
    return i;
  },
  count: (i) => i.ids.length,
  async bulk(ctx, i): Promise<CardDraft> {
    const rows = (await withSession(ctx.user, (tx) => rowsOf(tx, ctx, i.ids))).filter((t) => differs(t, i));
    if (!rows.length) throw new OpError("もう、そのとおりになっています");
    const live = rows.filter((t) => t.status === "approved").length;
    return {
      title: live ? "承認済みの口コミを直しますか？" : `口コミ ${rows.length} 件を直しますか？`,
      button: rows.length === 1 ? "直す" : `${rows.length} 件を直す`,
      rows: [
        { label: "口コミ", lines: titleLines(rows.map(lineOf), 15), strong: true },
        { label: "直す所", lines: titleLines(rows.map((t) => `${kindOf(t)} → ${kindOf(nextOf(t, i))}`), 15) },
      ],
      note: `${live ? "承認済みの口コミは、API から外に出るデータです。" : ""}押したあとも「元に戻す」で戻せます。`,
      href: hrefOf(rows[0].status),
      state: { rows: rows.map(({ id, category, trait, status }) => ({ id, category, trait, status })) },
      exposes: live > 0,
    };
  },
  async run(ctx, i) {
    return withSession(ctx.user, async (tx) => {
      const rows = (await rowsOf(tx, ctx, i.ids)).filter((t) => differs(t, i));
      if (!rows.length) return { ok: true, note: "もうそのとおりなので、何も変えていない" };
      if (!ctx.confirmed && rows.some((t) => t.status === "approved")) throw new NeedsConfirm();
      const trait = i.trait === undefined ? undefined : normalizeTrait(i.trait);
      await tx.testimonial.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { category: i.category, trait } });
      const pick = ({ id, category, trait: t, status }: Row) => ({ id, category, trait: t, status });
      await ctx.record(tx, {
        summary: `${rows.length === 1 ? `${rows[0].speakerName}の口コミ` : `口コミ ${rows.length} 件`}の${[i.category && `分類を「${TESTIMONIAL_CATEGORY_LABELS[i.category]}」`, trait && `言われ方を「${trait}」`].filter(Boolean).join("、")}にしました`,
        href: hrefOf(rows[0].status), count: rows.length,
        before: { rows: rows.map(pick) }, after: { rows: rows.map((r) => pick({ ...r, ...nextOf(r, i) })) },
      });
      return { ok: true, changed: rows.length };
    });
  },
  async undo(tx, _user, saved) {
    const [before, after] = [saved.before, saved.after].map((x) => Saved.parse(x).rows);
    const now = new Map((await tx.testimonial.findMany({ where: { id: { in: after.map((r) => r.id) } }, select: SELECT })).map((r) => [r.id, r]));
    // 直したあとで承認したものを黙って変えない
    if (after.some((r) => { const n = now.get(r.id); return !n || n.category !== r.category || n.trait !== r.trait || n.status !== r.status; })) throw new OpError("そのあとで直されたか、承認・却下されたものがあるので戻せません");
    for (const { id, category, trait } of before) await tx.testimonial.update({ where: { id }, data: { category, trait } });
  },
});

export const reviewTestimonialsOp = defineOp({
  name: "testimonial.review",
  tool: "prepare_testimonial_review",
  label: "口コミを承認・却下する",
  risk: "confirm",
  roles: WRITERS,
  intents: ["judge"],
  about: "testimonial",
  area: "testimonial",
  step: "口コミを確かめています",
  description: `口コミを承認する・却下する確認カードを出す。1 回に ${PER_CARD} 件まで。どれを承認するかを自分で決めない。頼んだ人が指したものだけ。先に read_testimonials で id を確かめる。`,
  input: z.object({ ids: z.array(ID).min(1).max(PER_CARD).transform((x) => [...new Set(x)]), decision: z.enum(["approved", "rejected"]) }),
  async prepare(ctx, i): Promise<CardDraft> {
    const rows = (await withSession(ctx.user, (tx) => rowsOf(tx, ctx, i.ids))).filter((t) => t.status !== i.decision);
    if (!rows.length) throw new OpError(`もう${TESTIMONIAL_STATUS_LABELS[i.decision]}になっています`);
    const yes = i.decision === "approved";
    return {
      title: `この口コミ${rows.length > 1 ? ` ${rows.length} 件` : ""}を${yes ? "承認" : "却下"}しますか？`,
      button: yes ? "読んだので、承認する" : "却下する",
      rows: rows.map((t, n) => ({ label: rows.length > 1 ? `口コミ ${n + 1}` : "口コミ", lines: [lineOf(t), kindOf(t), ...(t.status === "pending" ? [] : [`今: ${TESTIMONIAL_STATUS_LABELS[t.status]}`])] })),
      note: `${yes ? "承認は、人が読んで確かめたという印です。承認したものは、API から外に出るデータになります。" : "却下しても文は残ります。承認済みだったものは、API に出なくなります。"}変えるときは、もう一度頼むか画面で。`,
      href: hrefOf(rows[0].status),
      state: { rows: rows.map(({ id, status }) => ({ id, status })) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const { rows } = draft.state as { rows: { id: string; status: "pending" | "approved" | "rejected" }[] };
    await withSession(ctx.user, async (tx) => {
      const r = await tx.testimonial.updateMany({ where: { OR: rows }, data: { status: i.decision, reviewedAt: new Date() } });
      if (r.count !== rows.length) throw new CardStale();
      for (const { id } of rows) await audit(tx, ctx, "testimonial.review", "Testimonial", id, { status: i.decision });
    });
    return { title: `口コミ ${rows.length} 件を${i.decision === "approved" ? "承認" : "却下"}しました`, rows: [], href: hrefOf(i.decision) };
  },
});
