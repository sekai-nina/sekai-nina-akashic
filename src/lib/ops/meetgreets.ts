import * as z from "zod";
import type { MeetGreet } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { createMeetGreet, dossierTitleFor, getMeetGreet, listMaterialCandidates, listMeetGreets, meetGreetTitle, updateMeetGreet } from "@/lib/domain/meetgreets";
import { getPreviewSources, setMeetGreetPreview } from "@/lib/domain/meetgreet-preview";
import { isValidDateString, MEETGREET_EDITION_LABELS, MEETGREET_FORMAT_LABELS, normalizeText } from "@/lib/utils";
import { assertNoCopy } from "./copy";
import { assertSeen, canonical, defineOp, ID, NeedsConfirm, OpError, type CardDraft, type CardRow, type OpContext } from "./define";
import { asked, candidatesForAi, containerForAi, dropFreshContainer, hasSketch, inOrder, isUpcoming, noteContainer } from "./events";
import { SITE_NOTE } from "./site";
import { audit, WRITERS } from "./write";

/**
 * ミーグリ (docs/fitan-pane-design.md の 16)。
 *
 * - **開催日が今日以降の回は、登録しただけで公開サイトの「次回以降のミーグリ」に出る。** 足す・直すは確認カード
 * - 過ぎた回でも、公開サイトのミーグリの表示に使う欄 (`ON_SITE`) と、同じ日・同じ形式の 2 つ目の回は確認カード
 * - ほかは聞かずに変えて、戻せる
 * - 日付と形式は、画面と同じく変えられない (消して作り直す)
 */
const hrefOf = (id: string) => `/meetgreets/${id}`;
const LIST_SHOWN = 25;

export const readMeetGreetsOp = defineOp({
  name: "meetgreet.read",
  tool: "read_meetgreets",
  label: "ミーグリを見る",
  risk: "read",
  roles: WRITERS,
  area: "meetgreet",
  step: "ミーグリを見ています",
  description:
    "ミーグリ (オンライン・リアル) の登録を読む。id か dossierId を渡すと、その 1 回の全部と、まだ企画に入れていない素材の候補 (candidates。入れるのは add_to_dossier) を返す。渡さなければ一覧を新しい順に返す (q は日付・シングル・呼び分け・会場の一部。when: upcoming=今日以降・past=過ぎた回)。",
  input: z.object({ id: ID.optional(), dossierId: ID.optional(), q: z.string().trim().max(60).default(""), when: z.enum(["all", "upcoming", "past"]).default("all") }),
  async run({ user, seen }, i) {
    if (i.id || i.dossierId) {
      const id = i.id ?? (await withSession(user, (tx) => tx.meetGreet.findUnique({ where: { dossierId: i.dossierId! }, select: { id: true } })))?.id;
      const m = id ? await getMeetGreet(user, id) : null;
      if (!m) throw new OpError("そのミーグリは見つかりません");
      const title = meetGreetTitle(m);
      seen.meetGreets.set(m.id, { title });
      noteContainer(seen, m);
      return {
        id: m.id, title, ...fields(m), date: m.date, format: MEETGREET_FORMAT_LABELS[m.format], onSite: isUpcoming(m.date), hasSketch: !!m.sketchKey,
        previewSources: m.previewSourceAssetIds.length, ...containerForAi(m), candidates: candidatesForAi(seen, await listMaterialCandidates(user, m)),
      };
    }
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const hit = (await listMeetGreets(user)).filter(
      (m) => (i.when === "all" || (i.when === "upcoming") === isUpcoming(m.date)) && words.every((w) => normalizeText(`${m.date} ${meetGreetTitle(m)} ${m.single} ${m.venue ?? ""} ${m.pairMember}`).includes(w)),
    );
    const shown = hit.slice(0, LIST_SHOWN);
    for (const m of shown) {
      seen.meetGreets.set(m.id, { title: meetGreetTitle(m) });
      noteContainer(seen, m);
    }
    return {
      total: hit.length,
      items: shown.map((m) => ({
        id: m.id, title: meetGreetTitle(m), date: m.date, single: m.single, ...(m.venue ? { venue: m.venue } : {}), dossierId: m.dossierId,
        article: m.article ? { shortId: m.article.shortId, published: !m.article.draft, newMaterials: m.needsSync } : null, reports: m.reports && `${m.reports.keep}/${m.reports.total}`,
      })),
    };
  },
});

const SAVE = z.object({
  id: ID.optional().describe("直すとき。新しく登録するなら省く"),
  date: z.string().refine(isValidDateString, "暦にある YYYY-MM-DD で渡してください").optional().describe("開催日。新しく登録するときだけ"),
  format: z.enum(["online", "real"]).optional().describe("新しく登録するときだけ"),
  single: z.string().trim().max(200).optional().describe("シングル名。例: 17thシングル「Kind of love」"),
  label: z.string().trim().max(50).optional().describe("同じ日の別の回との呼び分け。例: 通常、京都"),
  venue: z.string().trim().max(100).optional().describe("会場の正式な名前 (リアル)"),
  edition: z.enum(["regular", "limited", "none"]).optional().describe("盤 (オンライン)。regular=通常盤、limited=初回限定盤"),
  pairMember: z.string().trim().max(50).optional().describe("ペアレーンの相手"),
  outfit: z.string().trim().max(200).optional().describe("本人が予告したコーデ (短い語句。トークの文を写さない)"),
  outfitSources: z.array(ID).max(10).optional().describe("予告の出典の素材。今の出典と入れ替わる"),
});
type Save = z.output<typeof SAVE>;

const FIELDS = ["single", "label", "venue", "edition", "pairMember", "previewOutfit", "previewSourceAssetIds"] as const;
const LABEL: Record<(typeof FIELDS)[number], string> = { single: "シングル", label: "呼び分け", venue: "会場", edition: "盤", pairMember: "ペアの相手", previewOutfit: "予告コーデ", previewSourceAssetIds: "予告の出典" };
/** 過ぎた回でも、公開サイトがビルドのたびに読む欄 */
const ON_SITE: readonly (typeof FIELDS)[number][] = ["label", "venue", "edition", "pairMember"];
type Fields = Pick<MeetGreet, (typeof FIELDS)[number]>;
const savedFields = (m: Fields): Fields => ({ single: m.single, label: m.label, venue: m.venue, edition: m.edition, pairMember: m.pairMember, previewOutfit: m.previewOutfit, previewSourceAssetIds: m.previewSourceAssetIds });
const fields = (m: Fields) => ({ single: m.single, label: m.label, venue: m.venue, edition: m.edition && MEETGREET_EDITION_LABELS[m.edition], pairMember: m.pairMember, outfit: m.previewOutfit });
const EMPTY: Fields = { single: "", label: "", venue: null, edition: null, pairMember: "", previewOutfit: "", previewSourceAssetIds: [] };

/** 頼みを入れたあとの値 */
const merged = (now: Fields, i: Save): Fields => ({
  single: i.single ?? now.single,
  label: i.label ?? now.label,
  venue: i.venue === undefined ? now.venue : i.venue || null,
  edition: i.edition === undefined ? now.edition : i.edition === "none" ? null : i.edition,
  pairMember: i.pairMember ?? now.pairMember,
  previewOutfit: i.outfit ?? now.previewOutfit,
  previewSourceAssetIds: i.outfitSources ? [...new Set(i.outfitSources)] : now.previewSourceAssetIds,
});
const show = (f: Fields, k: (typeof FIELDS)[number]) => (k === "previewSourceAssetIds" ? (f[k].length ? `素材 ${f[k].length} 件` : "なし") : k === "edition" ? (f.edition ? MEETGREET_EDITION_LABELS[f.edition] : "なし") : f[k] || "なし");
const changedKeys = (a: Fields, b: Fields) => FIELDS.filter((k) => canonical(a[k]) !== canonical(b[k]));

async function plan(ctx: OpContext, i: Save) {
  await assertNoCopy(ctx, "予告コーデ", i.outfit);
  if (i.outfitSources?.length) assertSeen(ctx, "assets", i.outfitSources);
  if (i.id) {
    assertSeen(ctx, "meetGreets", [i.id]);
    if (i.date || i.format) throw new OpError("日付と形式は変えられません。違っていれば、この登録を消してから、正しい日付で登録し直してください");
    const row = await withSession(ctx.user, (tx) => tx.meetGreet.findUnique({ where: { id: i.id! } }));
    if (!row) throw new OpError("そのミーグリは見つかりません");
    const [before, after] = [savedFields(row), merged(row, i)];
    if (!changedKeys(before, after).length) throw new OpError("もうその内容です");
    return { row, date: row.date, format: row.format, before, after, twins: [] };
  }
  const { date, format } = i;
  if (!date || !format) throw new OpError("新しく登録するには、開催日と、オンラインかリアルかが要ります。分からなければ聞いてください");
  const same = await withSession(ctx.user, (tx) => tx.meetGreet.findUnique({ where: { date_format_label: { date, format, label: i.label ?? "" } }, select: { id: true } }));
  if (same) {
    ctx.seen.meetGreets.set(same.id, { title: meetGreetTitle({ date, format, label: i.label }) });
    throw new OpError(`同じ日・形式・呼び分けの回が、もう登録されています (id: ${same.id})。同じ日の別の回なら、呼び分け (label) を聞いてください`);
  }
  const twins = await withSession(ctx.user, (tx) => tx.meetGreet.findMany({ where: { date, format }, select: { date: true, format: true, label: true } }));
  return { row: null, date, format, before: EMPTY, after: merged(EMPTY, i), twins: twins.map(meetGreetTitle) };
}

type Plan = Awaited<ReturnType<typeof plan>>;
const showsOnSite = (p: Plan) => isUpcoming(p.date) || p.twins.length > 0 || changedKeys(p.before, p.after).some((k) => ON_SITE.includes(k));

const Created = z.object({ created: z.literal(true), id: z.string(), dossierId: z.string(), collectionId: z.string().nullable(), title: z.string(), summary: z.string(), search: z.unknown(), fields: z.unknown() });
/** レポを集める条件。人が直していれば、登録を戻さない */
const SEARCH = { name: true, groups: true, groupOp: true, query: true, startDate: true, endDate: true, extra: true } as const;

export const saveMeetGreetOp = defineOp({
  name: "meetgreet.save",
  tool: "save_meetgreet",
  label: "ミーグリを登録する・直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add", "create", "edit", "remove"],
  about: "meetgreet",
  area: "meetgreet",
  step: "ミーグリを登録しています",
  description:
    "ミーグリの 1 回を登録する (企画と X レポの収集も一緒にできる。レポは集めない)、または登録済みの回のシングル名・呼び分け・会場・盤・ペアの相手・予告コーデを直す。渡した欄だけが変わり、空文字で消える。" +
    "登録と予告は 1 回で渡す。公開サイトに出る変更は確認カードになる。言われていない欄を埋めない。",
  input: SAVE,
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const p = await plan(ctx, i);
    const rows: CardRow[] = [
      { label: "ミーグリ", lines: [meetGreetTitle({ date: p.date, format: p.format, label: p.row ? p.before.label : p.after.label })], strong: true },
      ...changedKeys(p.before, p.after).map((k) => ({ label: LABEL[k], lines: [p.row ? `${show(p.before, k)} → ${show(p.after, k)}` : show(p.after, k)] })),
      ...(p.twins.length ? [{ label: "同じ日の回", lines: [...p.twins, "同じ日・同じ形式の回が 2 つになると、公開サイトは会場・盤などを出さなくなることがあります"], warn: true }] : []),
    ];
    return {
      title: p.row ? "この回を直しますか？" : "この回を登録しますか？",
      button: p.row ? "直す" : "登録する",
      rows,
      note: `${isUpcoming(p.date) ? `公開サイトの「次回以降のミーグリ」に${p.row ? "出ている" : "出る"}回です。${SITE_NOTE}` : showsOnSite(p) ? `公開サイトの、この日のミーグリの表示にも使われます。${SITE_NOTE}` : ""}押したあとも「元に戻す」で戻せます。`,
      href: p.row ? hrefOf(p.row.id) : "/meetgreets",
      state: { before: p.before, upcoming: isUpcoming(p.date) },
      exposes: showsOnSite(p),
    };
  },
  async run(ctx, i) {
    const p = await plan(ctx, i);
    if (showsOnSite(p) && !ctx.confirmed) throw new NeedsConfirm();
    const made = p.row ? null : await asked(() => createMeetGreet(ctx.user, { date: p.date, format: p.format, single: i.single, label: i.label }));
    // 確かめたあとに、ほかの人が同じ回を登録していた
    if (made?.reused) throw new OpError(`同じ日・形式・呼び分けの回が、もう登録されています (id: ${made.id})`);
    const id = p.row?.id ?? made!.id;
    const change = { ...(p.row && i.single !== undefined ? { single: i.single } : {}), ...(p.row && i.label !== undefined ? { label: i.label } : {}), ...(i.venue !== undefined ? { venue: i.venue } : {}), ...(i.edition !== undefined ? { edition: p.after.edition } : {}), ...(i.pairMember !== undefined ? { pairMember: i.pairMember } : {}) };
    // 頼まれていない出典は今のまま。見えないもの・消えたものは渡さない (渡すと断られる。見えないものは関数の側が残す)
    const sources = i.outfitSources ? p.after.previewSourceAssetIds : (await getPreviewSources(ctx.user.clearance, p.before.previewSourceAssetIds)).map((s) => s.assetId);
    const failed = await inOrder([
      ...(made ? [async () => {}] : []),
      ...(Object.keys(change).length ? [() => updateMeetGreet(ctx.user, id, change)] : []),
      ...(i.outfit !== undefined || i.outfitSources ? [() => setMeetGreetPreview(ctx.user, id, { outfit: p.after.previewOutfit, sourceAssetIds: sources })] : []),
    ]);
    return withSession(ctx.user, async (tx) => {
      const now = await tx.meetGreet.findUniqueOrThrow({ where: { id }, include: { dossier: { select: { title: true, summary: true } }, repoCollection: { select: SEARCH } } });
      const title = meetGreetTitle(now);
      ctx.seen.meetGreets.set(id, { title });
      ctx.seen.dossiers.set(now.dossierId, { title: now.dossier.title });
      const keys = changedKeys(p.before, savedFields(now));
      const lines = keys.map((k) => `${LABEL[k]}: ${show(savedFields(now), k)}`);
      await ctx.record(tx, {
        summary: [`${title}を${p.row ? "直し" : "登録し"}ました`, ...lines, ...(failed ? [`できなかったこと: ${failed}`] : []), ...(showsOnSite(p) ? ["公開サイトには、次にサイトが作り直されたときに出ます"] : [])].join("\n"),
        href: hrefOf(id),
        count: 1,
        before: p.before,
        after: p.row ? { id, fields: savedFields(now) } : { created: true, id, dossierId: now.dossierId, collectionId: now.repoCollectionId, title: now.dossier.title, summary: now.dossier.summary, search: now.repoCollection, fields: savedFields(now) },
      });
      await audit(tx, ctx, p.row ? "meetgreet.update" : "meetgreet.create", "MeetGreet", id, { fields: keys });
      return { ok: true, id, title, dossierId: now.dossierId, ...(failed ? { failed } : {}), note: p.row ? undefined : `企画「${dossierTitleFor(now)}」と X レポの収集も作った。レポはまだ集めていない` };
    });
  },
  async undo(tx, _user, saved) {
    const s = saved.after as { id: string; fields: Fields };
    const now = await lockMeetGreet(tx, s.id);
    if (canonical(savedFields(now)) !== canonical(s.fields)) throw new OpError("そのあとでこの回が直されているので戻せません");
    const made = Created.safeParse(saved.after);
    if (!made.success) {
      await tx.meetGreet.update({ where: { id: s.id }, data: savedFields(saved.before as Fields) });
      return;
    }
    const search = now.repoCollectionId ? await tx.repoCollection.findUnique({ where: { id: now.repoCollectionId }, select: SEARCH }) : null;
    if (now.articleId || hasSketch(now) || now.repoCollectionId !== made.data.collectionId || canonical(search) !== canonical(made.data.search)) throw new OpError("登録したあとで、記事・スケッチ・レポの収集が足されたか変えられているので戻せません。消すときは「登録を消して」と頼んでください");
    await tx.meetGreet.delete({ where: { id: s.id } });
    await dropFreshContainer(tx, made.data);
  },
});

async function lockMeetGreet(tx: TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "MeetGreet" WHERE id = ${id} FOR UPDATE`;
  const now = await tx.meetGreet.findUnique({ where: { id } });
  if (!now) throw new OpError("この回の登録はもうありません");
  return now;
}
