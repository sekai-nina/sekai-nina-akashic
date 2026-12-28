import * as z from "zod";
import { prisma, withSession, type TransactionClient } from "@/lib/db";
import { cleanHitokoto, HITOKOTO_NONE, hasHitokotoField, hitokotoError, hitokotoState, planHitokoto, publishableHitokoto } from "@/lib/articles/hitokoto";
import { HITOKOTO_RULE } from "@/lib/article-workflow/hitokoto-rule";
import { HITOKOTO_STATE_LABELS, normalizeText } from "@/lib/utils";
import { assertNotEditing, SHORT_ID, titleOf } from "./article";
import { assertNoCopy } from "./copy";
import { assertSeen, defineOp, OpError, type CardDraft, type OpContext } from "./define";
import { audit, WRITERS } from "./write";

/**
 * スナップの「ひとこと」を直す (docs/fitan-pane-design.md の 15)。
 *
 * 変わるのは Akashic の中だけで、サイトに出るのは次に push したとき → すぐ実行して「元に戻す」。
 * 頼んだ人が言葉を自分で書いたときだけ「確認済み」になる。ふぃたんが考えた言葉は「未確認」で、人が編集画面で確かめるまでサイトに出ない
 */
const SELECT = {
  id: true, shortId: true, title: true, path: true, type: true, body: true, hitokoto: true, hitokotoBodyHash: true, needsReview: true, dirty: true, editedAt: true, updatedAt: true,
} as const;

const shown = (v: string | null) => (v === null ? "まだ書いていない" : v === "" ? HITOKOTO_NONE : `「${v}」`);

async function load(tx: Pick<TransactionClient, "article">, shortId: string) {
  const a = await tx.article.findUnique({ where: { shortId }, select: SELECT });
  if (!a) throw new OpError("その記事は見つかりません");
  if (!hasHitokotoField(a.type)) throw new OpError(`「${titleOf(a)}」はスナップではないので、ひとことはありません`);
  return a;
}

const flat = (s: string) => normalizeText(s).replace(/\s/g, "");

/** 頼んだ人が、その言葉 (「なし」なら、消す・なしにする) を自分で書いたか */
export function saidHitokoto(said: string, value: string): boolean {
  if (value === "") return /(?:なし|無し|空)に|ひと(?:こと|言)(?:「[^」]*」)?[をはも]?(?:全部)?(?:消|外|はず|削除|なし|無し|やめ)|出さない/.test(flat(said));
  // 「餅巾着と大根、合うほうで」のように候補を挙げただけなら、選んだのはふぃたん
  const text = flat(said);
  const v = flat(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`[「『"“]${v}[」』"”]|${v}(?:に(?:し|直|なお|変|書|戻)|と(?:書|し[てた])|で(?:お願い|いい|[。!！]|$)|[。!！]|$)`, "u").test(text);
}

const Saved = z.object({ id: z.string(), hitokoto: z.string().nullable(), hitokotoBodyHash: z.string().nullable(), updatedAt: z.string() });
const Before = z.object({ hitokoto: z.string().nullable(), hitokotoBodyHash: z.string().nullable(), dirty: z.boolean(), editedAt: z.string().nullable() });

const INPUT = z.object({ shortId: SHORT_ID, hitokoto: z.string().min(1).max(100).describe(`新しいひとこと。サイトに出さないなら「${HITOKOTO_NONE}」`) });

async function check(ctx: OpContext, i: z.output<typeof INPUT>): Promise<string> {
  assertSeen(ctx, "articles", [i.shortId]);
  assertNotEditing(ctx, i.shortId);
  const value = cleanHitokoto(i.hitokoto);
  const error = hitokotoError(value);
  if (error) throw new OpError(`${error}。短く書き直してください`);
  await assertNoCopy(ctx, "ひとこと", value || undefined);
  return value;
}

export const setHitokotoOp = defineOp({
  name: "article.setHitokoto",
  tool: "set_article_hitokoto",
  label: "スナップのひとことを直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "add", "remove", "tag"],
  about: "hitokoto",
  area: "hitokoto",
  notWhileWriting: true,
  step: "ひとことを直しています",
  description:
    "スナップの記事のひとことを書く・直す・「なし」にする。先に read_article で本文と今のひとことを読む。頼んだ人が言葉を言ったら、一字も変えずにそのまま入れる。「短くして」「書いて」なら、次の決まりで自分で書く。\n" +
    HITOKOTO_RULE,
  input: INPUT,
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const value = await check(ctx, i);
    const a = await load(prisma, i.shortId);
    return {
      title: "ひとことを直しますか？",
      button: "直す",
      rows: [
        { label: "記事", lines: [titleOf(a)], strong: true },
        { label: "ひとこと", lines: [`${shown(a.hitokoto)} → ${shown(value)}`] },
      ],
      note: "サイトに出るのは、次に push したときです。",
      href: `/articles/${a.shortId}`,
      state: { updatedAt: a.updatedAt.toISOString() },
    };
  },
  async run(ctx, i) {
    const value = await check(ctx, i);
    return withSession(ctx.user, async (tx) => {
      const a = await load(tx, i.shortId);
      const plan = planHitokoto(a, { value, confirm: !a.needsReview && saidHitokoto(ctx.said, value) });
      const state = hitokotoState({ ...a, ...plan.data });
      if (!plan.changed) return { ok: true, changed: false, hitokoto: shown(value), state: HITOKOTO_STATE_LABELS[state] };
      const now = new Date();
      const { count } = await tx.article.updateMany({
        where: { id: a.id, updatedAt: a.updatedAt },
        data: { ...plan.data, updatedAt: now, ...(plan.outputChanged ? { dirty: true, editedAt: now } : {}) },
      });
      if (!count) throw new OpError("ほかの保存が先に入りました。もう一度頼んでもらってください");
      await ctx.record(tx, {
        summary: `「${titleOf(a)}」のひとことを${shown(value)}にしました\n${state === "ok" ? "サイトに出るのは、次に push したときです" : "未確認です。編集画面で「確認済みにする」を付けて保存すると、サイトに出せます"}`,
        href: `/articles/${a.shortId}`,
        count: 1,
        before: { hitokoto: a.hitokoto, hitokotoBodyHash: a.hitokotoBodyHash, dirty: a.dirty, editedAt: a.editedAt?.toISOString() ?? null } satisfies z.infer<typeof Before>,
        after: { id: a.id, ...plan.data, updatedAt: now.toISOString() } satisfies z.infer<typeof Saved>,
      });
      await audit(tx, ctx, "article.hitokoto", "Article", a.shortId, { before: a.hitokoto, after: value, confirmed: plan.data.hitokotoBodyHash !== null });
      return { ok: true, changed: true, hitokoto: shown(value), state: HITOKOTO_STATE_LABELS[state], onSite: false };
    });
  },
  async undo(tx, _user, saved) {
    const s = Saved.parse(saved.after);
    const b = Before.parse(saved.before);
    const a = await tx.article.findUnique({ where: { id: s.id }, select: SELECT });
    if (!a) throw new OpError("記事が見つからないので戻せません");
    if (a.hitokoto !== s.hitokoto || a.hitokotoBodyHash !== s.hitokotoBodyHash) throw new OpError("直したあとでひとことが書き換えられているので戻せません。記事の画面で直してください");
    const back = { hitokoto: b.hitokoto, hitokotoBodyHash: b.hitokotoBodyHash };
    const changes = publishableHitokoto({ ...a, ...back }) !== publishableHitokoto(a);
    // ほかに何も変わっていなければ、「送っていない変更」の印も前に戻す。push は updatedAt を進めないので、
    // 送ったあと (dirty が落ちている) は、戻した分をもう一度送れるように印を立てる
    const flags = a.dirty && a.updatedAt.toISOString() === s.updatedAt ? { dirty: b.dirty, editedAt: b.editedAt ? new Date(b.editedAt) : null } : changes ? { dirty: true, editedAt: new Date() } : {};
    const { count } = await tx.article.updateMany({ where: { id: a.id, updatedAt: a.updatedAt }, data: { ...back, ...flags } });
    if (!count) throw new OpError("ほかの保存が先に入りました。もう一度押してください");
  },
});
