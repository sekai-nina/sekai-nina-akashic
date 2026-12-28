import * as z from "zod";
import type { ClearanceLevel, Prisma } from "@prisma/client";
import { prismaInternal, withSession, type TransactionClient } from "@/lib/db";
import { isAboveClearance } from "@/lib/classification";
import { toDateOnlyString } from "@/lib/domain/coverage";
import { APPEARS_ROLE_LABEL, applyNinaAppearanceIn, NinaAuthorConflictError } from "@/lib/domain/nina-appearance";
import { ocrAssetForUser, ocrBlockedReason, requestOcr } from "@/lib/domain/ocr";
import { transcribeAssetForUser, transcribeBlockedReason } from "@/lib/domain/transcribe";
import { NINA_APPEARANCES, NINA_ENTITY_ID, ninaAppearanceOf } from "@/lib/nina";
import { isOcrConfigured } from "@/lib/ocr/claude";
import { isTranscribeConfigured, TRANSCRIBE_MAX_BYTES } from "@/lib/transcribe/openai";
import { askedPart } from "@/lib/fitan/intents";
import { CLEARANCE_LABELS, toJstDateOnly } from "@/lib/utils";
import { assertSeen, CardStale, defineOp, ID, NeedsConfirm, OpError, titleLines, type CardDraft, type CardResult, type CardRow, type OpContext } from "./define";
import { DESCRIPTION_SHOWN } from "./read";
import { backupLater } from "./tags";
import { ASSET_IDS, audit, visibleAssets, WRITERS } from "./write";

/**
 * 素材の題名・日付、坂井新奈の印、文字起こし・OCR、機密、削除 (docs/fitan-pane-design.md の 15)。
 * ふぃたんに見えるのは internal までなので、限定・極秘の素材には触れない。
 */
const titleOf = (a: { title: string }) => a.title || "(題名なし)";
const hrefOf = (ids: readonly string[]) => (ids.length === 1 ? `/assets/${ids[0]}` : null);
const nameOf = (assets: readonly { title: string }[]) => (assets.length === 1 ? `「${titleOf(assets[0])}」` : `素材 ${assets.length} 件`);
/** カードで消す・機密を変える・文字にする数の上限。中身を人が見られる数にする */
const CARD_IDS = z.array(ID).min(1).max(20).transform((ids) => [...new Set(ids)]);

/** 公開サイトに出ている所。素材の題名・日付は、記事の出典・記念日・今日の発見・辞典の使用例に出る */
async function siteUses(ids: string[]): Promise<string[]> {
  const [sources, anniversaries, discoveries, examples] = await Promise.all([
    prismaInternal.articleSource.findMany({ where: { assetId: { in: ids }, status: "applied", article: { draft: false } }, select: { article: { select: { title: true, path: true } } }, distinct: ["articleId"] }),
    prismaInternal.anniversary.count({ where: { assetId: { in: ids } } }),
    prismaInternal.discovery.count({ where: { assetId: { in: ids }, reviewedAt: { not: null }, rejectedAt: null } }),
    prismaInternal.dictionaryExample.count({ where: { assetId: { in: ids }, entry: { published: true } } }),
  ]);
  return [
    ...titleLines(sources.map((s) => `公開中の記事「${s.article.title || s.article.path}」の出典`), 4),
    ...(anniversaries ? [`記念日 ${anniversaries} 件`] : []),
    ...(discoveries ? [`今日の発見 ${discoveries} 件`] : []),
    ...(examples ? [`辞典の使用例 ${examples} 件`] : []),
  ];
}
const siteRow = (uses: string[], label = "サイトに出ている所"): CardRow[] => (uses.length ? [{ label, lines: uses, warn: true }] : []);

// ---------- 題名・説明・日付 ----------

const FIELDS = { id: true, title: true, description: true, canonicalDate: true } as const;
type Fields = Prisma.AssetGetPayload<{ select: typeof FIELDS }>;

const EDIT_INPUT = z
  .object({
    assetIds: ASSET_IDS,
    title: z.string().trim().min(1).max(300).optional(),
    description: z.string().trim().max(DESCRIPTION_SHOWN).optional(),
    date: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).optional().describe("YYYY-MM-DD。空なら日付を消す"),
  })
  .refine((i) => i.title !== undefined || i.description !== undefined || i.date !== undefined, "title・description・date のどれかを渡してください")
  .refine((i) => i.assetIds.length === 1 || (i.title === undefined && i.description === undefined), "題名と説明は 1 件ずつです。まとめて変えられるのは date だけです");
type EditInput = z.output<typeof EDIT_INPUT>;

function editData(i: EditInput): { title?: string; description?: string; canonicalDate?: Date | null } {
  const canonicalDate = i.date === undefined ? undefined : i.date ? new Date(`${i.date}T00:00:00Z`) : null;
  // 2 月 31 日は 3 月 3 日にずれる
  if (canonicalDate && (Number.isNaN(canonicalDate.getTime()) || toDateOnlyString(canonicalDate) !== i.date)) throw new OpError(`${i.date} という日付はありません`);
  return { ...(i.title !== undefined ? { title: i.title } : {}), ...(i.description !== undefined ? { description: i.description } : {}), ...(canonicalDate !== undefined ? { canonicalDate } : {}) };
}

/** 変わる素材だけ。日付は画面と同じ JST の日で比べる (取り込みには時刻の付いたものがある) */
async function editTargets(tx: TransactionClient, ctx: OpContext, i: EditInput, lock = false): Promise<{ rows: Fields[]; data: ReturnType<typeof editData> }> {
  assertSeen(ctx, "assets", i.assetIds);
  const data = editData(i);
  await visibleAssets(tx, i.assetIds);
  if (lock) await tx.$queryRaw`SELECT id FROM "Asset" WHERE id = ANY(${i.assetIds}) ORDER BY id FOR UPDATE`;
  const all = await tx.asset.findMany({ where: { id: { in: i.assetIds } }, select: FIELDS, orderBy: { id: "asc" } });
  // 見せていない説明は、書き換えると消える
  if (data.description !== undefined && all[0].description && !ctx.confirmed && !ctx.seen.opened.has(all[0].id)) throw new OpError("先に read_asset で今の説明を読んでください");
  if (data.description !== undefined && all[0].description.length > DESCRIPTION_SHOWN) throw new OpError("今の説明が長く、全部は見せていないので書き換えられません。素材の編集画面で直してもらってください");
  const rows = all.filter(
    (a) =>
      (data.title !== undefined && data.title !== a.title) ||
      (data.description !== undefined && data.description !== a.description) ||
      (data.canonicalDate !== undefined && toJstDateOnly(data.canonicalDate) !== toJstDateOnly(a.canonicalDate)),
  );
  return { rows, data };
}
const dateText = (d: Date | null | undefined) => toJstDateOnly(d) ?? "（なし）";

export const editAssetOp = defineOp({
  name: "asset.edit",
  tool: "edit_asset",
  label: "素材の題名・説明・日付を直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit"],
  about: "asset",
  notWhileWriting: true,
  step: "素材を直しています",
  description:
    "素材の題名・説明・日付を直す。渡した欄だけが変わる。date は複数の素材にまとめて同じ日を入れられる。頼んだ人が言ったとおりにし、言っていない欄は渡さない。" +
    "公開サイトに出ている素材は確認カードになる。",
  input: EDIT_INPUT,
  count: (i) => i.assetIds.length,
  async bulk(ctx, i): Promise<CardDraft> {
    const [{ rows, data }, uses] = await Promise.all([withSession(ctx.user, (tx) => editTargets(tx, ctx, i)), siteUses(i.assetIds)]);
    if (!rows.length) throw new OpError("もう、そのとおりになっています");
    const dates = [...new Set(rows.map((r) => dateText(r.canonicalDate)))];
    return {
      title: `${nameOf(rows)}を直しますか？`,
      button: "直す",
      rows: [
        { label: "素材", lines: titleLines(rows.map(titleOf)), strong: true },
        ...(data.title !== undefined ? [{ label: "題名", lines: [`今: ${titleOf(rows[0])}`, `あと: ${data.title}`] }] : []),
        ...(data.description !== undefined ? [{ label: "説明", lines: [`今: ${rows[0].description || "（なし）"}`, `あと: ${data.description || "（消す）"}`] }] : []),
        ...(data.canonicalDate !== undefined ? [{ label: "日付", lines: [`${titleLines(dates, 5).join("、")} → ${dateText(data.canonicalDate)}`] }] : []),
        ...siteRow(uses, "次の組み直しでサイトも変わりうる所"),
      ],
      note: "押したあとも「元に戻す」で戻せます。",
      href: hrefOf(rows.map((r) => r.id)),
      state: { rows },
      exposes: uses.length > 0,
    };
  },
  async run(ctx, i) {
    if (!ctx.confirmed) {
      assertSeen(ctx, "assets", i.assetIds);
      if ((await siteUses(i.assetIds)).length) throw new NeedsConfirm();
    }
    const changed = await withSession(ctx.user, async (tx) => {
      const { rows, data } = await editTargets(tx, ctx, i, true);
      if (!rows.length) return [];
      const ids = rows.map((r) => r.id);
      await tx.asset.updateMany({ where: { id: { in: ids } }, data: { ...data, updatedById: ctx.user.id } });
      const what = [
        ...(data.title !== undefined ? [`題名: ${data.title}`] : []),
        ...(data.description !== undefined ? [`説明: ${data.description.slice(0, 60) || "消しました"}`] : []),
        ...(data.canonicalDate !== undefined ? [`日付: ${dateText(data.canonicalDate)}`] : []),
      ];
      await ctx.record(tx, {
        summary: `${nameOf(rows)}を直しました\n${what.join(" ／ ")}`,
        href: hrefOf(ids) ?? "/assets",
        count: ids.length,
        before: { rows },
        after: { ids, data },
      });
      await audit(tx, ctx, "asset.update", "Asset", ids[0], { assetIds: ids, updatedFields: Object.keys(data) });
      if (data.title !== undefined) ctx.seen.assets.set(ids[0], { title: data.title, meta: ctx.seen.assets.get(ids[0])?.meta ?? "" });
      return ids;
    });
    if (changed.length) backupLater(changed);
    return { ok: true, changed: changed.length, ...(changed.length ? {} : { note: "もう、そのとおりになっています" }) };
  },
  undoExposes: async (_user, saved) => (await siteUses((saved.after as { ids: string[] }).ids)).length > 0,
  async undo(tx, user, saved) {
    const { rows } = saved.before as { rows: (Omit<Fields, "canonicalDate"> & { canonicalDate: string | null })[] };
    const { ids, data } = saved.after as { ids: string[]; data: { title?: string; description?: string; canonicalDate?: string | null } };
    await tx.$queryRaw`SELECT id FROM "Asset" WHERE id = ANY(${ids}) FOR UPDATE`;
    const now = await tx.asset.findMany({ where: { id: { in: ids } }, select: FIELDS });
    if (now.length !== ids.length) throw new OpError("直した素材がもう無いか、見られなくなっているので戻せません");
    const same = (a: Fields) =>
      (data.title === undefined || a.title === data.title) &&
      (data.description === undefined || a.description === data.description) &&
      (data.canonicalDate === undefined || (a.canonicalDate?.toISOString() ?? null) === data.canonicalDate);
    if (!now.every(same)) throw new OpError("直したあとで書き換えられているので戻せません");
    const back = (r: (typeof rows)[number]) => ({
      ...(data.title !== undefined ? { title: r.title } : {}),
      ...(data.description !== undefined ? { description: r.description } : {}),
      ...(data.canonicalDate !== undefined ? { canonicalDate: r.canonicalDate ? new Date(r.canonicalDate) : null } : {}),
      updatedById: user.id,
    });
    // 同じ値に戻すものはまとめる
    const groups = new Map<string, { ids: string[]; data: ReturnType<typeof back> }>();
    for (const r of rows) {
      const d = back(r);
      const g = groups.get(JSON.stringify(d)) ?? { ids: [], data: d };
      g.ids.push(r.id);
      groups.set(JSON.stringify(d), g);
    }
    for (const g of groups.values()) await tx.asset.updateMany({ where: { id: { in: g.ids } }, data: g.data });
    backupLater(ids);
  },
});

// ---------- 坂井新奈が出ているか ----------

const NINA_LABEL = { appears: "出ている", absent: "出ていない", unchecked: "未確認" } as const;
/** 1 件ずつ行を握って書くので、まとめて変えられる数は少なめにする */
const NINA_INPUT = z.object({ assetIds: z.array(ID).min(1).max(50).transform((ids) => [...new Set(ids)]), state: z.enum(NINA_APPEARANCES) });
const NinaSaved = z.object({
  state: z.enum(NINA_APPEARANCES),
  rows: z.array(z.object({ id: z.string(), before: z.enum(NINA_APPEARANCES), removedRoleLabel: z.string().nullable(), pendedFaceIds: z.array(z.string()), linked: z.boolean() })),
});
const NINA_STATE = { id: true, title: true, ninaAbsent: true, entities: { where: { entityId: NINA_ENTITY_ID }, select: { entityId: true, roleLabel: true } } } as const;

export const setNinaOp = defineOp({
  name: "asset.setNina",
  tool: "set_nina_appearance",
  label: "坂井新奈が出ているかの印を付ける",
  risk: "undoable",
  roles: WRITERS,
  intents: ["appear"],
  notWhileWriting: true,
  step: "坂井新奈の印を付けています",
  description:
    "素材に、坂井新奈が出ている (appears)・出ていない (absent)・未確認 (unchecked) の印を付ける。頼んだ人が、出ている・いないをはっきり言ったときだけ使い、素材を読んで自分で判断しない。",
  input: NINA_INPUT,
  count: (i) => i.assetIds.length,
  async bulk(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "assets", i.assetIds);
    const rows = await withSession(ctx.user, async (tx) => {
      await visibleAssets(tx, i.assetIds);
      return tx.asset.findMany({ where: { id: { in: i.assetIds } }, select: NINA_STATE, orderBy: { id: "asc" } });
    });
    const change = rows.filter((r) => ninaAppearanceOf(r) !== i.state);
    const written = i.state === "unchecked" ? change.filter((r) => r.entities[0]?.roleLabel === "author") : [];
    if (written.length) throw new OpError(`坂井新奈が書いたものは未確認にできません: ${titleLines(written.map(titleOf), 5).join("、")}`);
    if (!change.length) throw new OpError(`もう全部、「${NINA_LABEL[i.state]}」になっています`);
    return {
      title: `${change.length} 件を、坂井新奈が「${NINA_LABEL[i.state]}」にしますか？`,
      button: `${change.length} 件変える`,
      rows: [
        { label: "素材", lines: titleLines(change.map(titleOf)), strong: true },
        { label: "今の印", lines: NINA_APPEARANCES.flatMap((s) => { const n = change.filter((r) => ninaAppearanceOf(r) === s).length; return n ? [`${NINA_LABEL[s]} ${n} 件`] : []; }) },
        ...(change.length < rows.length ? [{ label: "飛ばすもの", lines: [`もう「${NINA_LABEL[i.state]}」の ${rows.length - change.length} 件`] }] : []),
      ],
      note: "押したあとも「元に戻す」で戻せます。",
      href: null,
      state: { ids: change.map((r) => r.id) },
    };
  },
  async run(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    try {
      const changed = await withSession(ctx.user, async (tx) => {
        const assets = await visibleAssets(tx, i.assetIds);
        const rows: z.infer<typeof NinaSaved>["rows"] = [];
        // 1 件ずつ行を握ってから読む (bot・顔の確認と同時に来ても、印が両立しないように)。順番をそろえて、すくみを防ぐ
        for (const id of [...i.assetIds].sort()) {
          const r = await applyNinaAppearanceIn(tx, id, i.state, ctx.user.id);
          if (!r) throw new OpError("素材がもう無いか、見られなくなっています");
          if (r.before !== i.state) rows.push({ id, ...r });
        }
        if (!rows.length) return [];
        const mine = assets.filter((a) => rows.some((r) => r.id === a.id));
        await ctx.record(tx, {
          summary: `${nameOf(mine)}を、坂井新奈が「${NINA_LABEL[i.state]}」にしました`,
          href: hrefOf(mine.map((a) => a.id)) ?? "/gallery",
          count: rows.length,
          after: { state: i.state, rows } satisfies z.infer<typeof NinaSaved>,
        });
        await tx.auditLog.createMany({
          data: rows.map((r) => ({ actorId: ctx.user.id, action: "asset.nina_appearance", targetType: "Asset", targetId: r.id, metadata: { from: r.before, to: i.state, via: "fitan", operationId: ctx.operationId } })),
        });
        return rows.map((r) => r.id);
      });
      if (changed.length) backupLater(changed);
      return { ok: true, changed: changed.length, state: NINA_LABEL[i.state], ...(changed.length ? {} : { note: "もう、その印になっています" }) };
    } catch (e) {
      throw e instanceof NinaAuthorConflictError ? new OpError(e.message) : e;
    }
  },
  async undo(tx, user, saved) {
    const s = NinaSaved.parse(saved.after);
    const ids = s.rows.map((r) => r.id);
    await tx.$queryRaw`SELECT id FROM "Asset" WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
    const now = new Map((await tx.asset.findMany({ where: { id: { in: ids } }, select: NINA_STATE })).map((a) => [a.id, a]));
    if (now.size !== ids.length) throw new OpError("素材がもう無いか、見られなくなっているので戻せません");
    if ([...now.values()].some((a) => ninaAppearanceOf(a) !== s.state)) throw new OpError("印を付けたあとで変えられているので戻せません");
    const linked = s.rows.filter((r) => r.linked).map((r) => r.id);
    if (linked.some((id) => now.get(id)!.entities[0]?.roleLabel !== APPEARS_ROLE_LABEL)) throw new OpError("印を付けたあとで役割が書き換えられているので戻せません");
    const removed = s.rows.filter((r) => r.removedRoleLabel !== null);
    const faces = s.rows.flatMap((r) => r.pendedFaceIds);
    await tx.assetEntity.deleteMany({ where: { assetId: { in: linked }, entityId: NINA_ENTITY_ID } });
    if (removed.length) await tx.assetEntity.createMany({ data: removed.map((r) => ({ assetId: r.id, entityId: NINA_ENTITY_ID, roleLabel: r.removedRoleLabel || null })), skipDuplicates: true });
    if (faces.length) await tx.faceDetection.updateMany({ where: { id: { in: faces }, assetId: { in: ids }, predictedEntityId: NINA_ENTITY_ID, status: "pending" }, data: { status: "auto" } });
    for (const ninaAbsent of [true, false]) {
      const to = s.rows.filter((r) => (r.before === "absent") === ninaAbsent).map((r) => r.id);
      if (to.length) await tx.asset.updateMany({ where: { id: { in: to } }, data: { ninaAbsent, updatedById: user.id } });
    }
    backupLater(ids);
  },
});

// ---------- 文字起こし・OCR ----------

/** 押したときにその場で待つ数。1 件に 1〜2 分かかるので、並べて動かしてもこれより多くは待てない */
const NOW_OCR = 3;
const NOW_AUDIO = 3;
/** gpt-transcribe の 1 分あたり (src/lib/transcribe/openai.ts) */
const USD_PER_MINUTE = 0.0045;
/** OCR の 1 枚の高いほう (src/lib/ocr/claude.ts) */
const USD_PER_IMAGE = 0.05;

const RECOGNIZE = {
  id: true, title: true, kind: true, storageProvider: true, storageKey: true, classification: true, fileSize: true, durationSec: true, ocrAt: true, ocrError: true, ocrRequestedAt: true, transcribedAt: true, transcribeError: true,
  texts: { where: { textType: { in: ["ocr", "transcript"] } }, select: { textType: true } },
} satisfies Prisma.AssetSelect;
type Recognizable = Prisma.AssetGetPayload<{ select: typeof RECOGNIZE }>;

const isAudio = (a: { kind: string }) => a.kind === "audio" || a.kind === "video";
const hasText = (a: Recognizable) => a.texts.some((t) => t.textType === (isAudio(a) ? "transcript" : "ocr"));
/** まとめて頼まれたときに飛ばす理由。文字・言葉が無くて空だったものにも、もう一度は払わない */
function already(a: Recognizable): string | null {
  if (hasText(a)) return "もう済んでいます";
  const [at, error] = isAudio(a) ? [a.transcribedAt, a.transcribeError] : [a.ocrAt, a.ocrError];
  if (at) return error ? "前にできませんでした。1 件だけで頼めば、やり直せます" : "もう済んでいます（文字・言葉が無かったもの）";
  return a.ocrRequestedAt ? "もう順番待ちです" : null;
}
/** できない理由。画面のボタンと同じ判定 */
function blocked(a: Recognizable): string | null {
  if (!isAudio(a)) return a.kind === "image" ? (isOcrConfigured() ? ocrBlockedReason(a) : "OCR の設定がありません") : "画像・音声・動画ではありません";
  if (!isTranscribeConfigured()) return "文字起こしの設定がありません";
  return transcribeBlockedReason(a) ?? (a.fileSize != null && a.fileSize > TRANSCRIBE_MAX_BYTES ? "25 MB を超えています" : null);
}

export const recognizeOp = defineOp({
  name: "asset.recognize",
  tool: "prepare_text_recognition",
  label: "文字起こし・OCR をする",
  risk: "confirm",
  roles: WRITERS,
  intents: ["recognize"],
  notWhileWriting: true,
  step: "文字にするものと費用を確かめています",
  description:
    `画像の文字を読み取る (OCR)・音声や動画を文字に起こす確認カードを出す。画像か音声かは素材から決まる。費用がかかるので、頼んだ人が「文字起こしして」「OCR して」と言ったときだけ使う。画像は 20 枚まで、音声・動画は ${NOW_AUDIO} 件まで。` +
    "ブログや雑誌の写真なら、read_asset の children の画像を渡す。もう文字があるかを知りたいだけなら read_asset で読む。",
  input: z.object({ assetIds: CARD_IDS }),
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "assets", i.assetIds);
    const all = await withSession(ctx.user, async (tx) => {
      await visibleAssets(tx, i.assetIds);
      return tx.asset.findMany({ where: { id: { in: i.assetIds } }, select: RECOGNIZE, orderBy: { id: "asc" } });
    });
    const skipped: { a: Recognizable; why: string }[] = [];
    const targets = all.filter((a) => {
      // 1 件だけを名指しされたら、やり直しとみなす。まとめて頼まれたら、もうあるものには払わない
      const why = blocked(a) ?? (all.length > 1 ? already(a) : null);
      if (why) skipped.push({ a, why });
      return !why;
    });
    if (!targets.length) throw new OpError(`できるものがありません: ${[...new Set(skipped.map((s) => s.why))].join("、")}`);
    const audio = targets.filter(isAudio);
    const images = targets.filter((a) => !isAudio(a));
    if (audio.length > NOW_AUDIO) throw new OpError(`音声・動画は 1 回に ${NOW_AUDIO} 件までです。分けて頼んでもらってください`);
    const seconds = audio.reduce((n, a) => n + (a.durationSec ?? 0), 0);
    const unknown = audio.filter((a) => a.durationSec == null).length;
    const queued = images.length > NOW_OCR;
    const redo = targets.filter(hasText).length;
    return {
      title: `${[...(images.length ? [`画像 ${images.length} 枚の文字を読み取り`] : []), ...(audio.length ? [`音声・動画 ${audio.length} 件を文字に起こし`] : [])].join("、")}ますか？`,
      button: "費用をかけて始める",
      rows: [
        { label: "対象", lines: titleLines(targets.map(titleOf)), strong: true },
        {
          label: "費用の目安",
          lines: [
            ...(images.length ? [`OCR: 1 枚 約 $0.03〜0.05、合わせて $${(images.length * USD_PER_IMAGE).toFixed(2)} くらいまで`] : []),
            ...(audio.length ? [seconds ? `文字起こし: 約 ${Math.ceil(seconds / 60)} 分で $${Math.max(0.01, (seconds / 60) * USD_PER_MINUTE).toFixed(2)} くらい` : "文字起こし: 長さが分からず、額を出せません"] : []),
            ...(unknown ? [`うち ${unknown} 件は長さが分からないので、この金額に含まれていません（1 分 $0.0045）`] : []),
          ],
          strong: true,
        },
        { label: "送り先", lines: [...(images.length ? ["OCR は Anthropic"] : []), ...(audio.length ? ["文字起こしは OpenAI"] : [])] },
        { label: "かかる時間", lines: [queued ? "画像は順番待ちに入れます。15 分ごとに少しずつ進みます" : "1〜2 分。終わるまでこのカードで待ちます"] },
        ...(redo ? [{ label: "気をつけること", lines: ["もう文字があります。新しい文に替わり、今の文は前の版に残ります"], warn: true }] : []),
        ...(skipped.length ? [{ label: `飛ばすもの ${skipped.length} 件`, lines: titleLines(skipped.map((s) => `${titleOf(s.a)}: ${s.why}`), 5) }] : []),
      ],
      note: "かかった費用は戻せません。ふぃたんの今月の残りとは別に、/costs に載ります。",
      href: hrefOf(targets.map((a) => a.id)),
      state: { now: [...audio, ...(queued ? [] : images)].map((a) => a.id), queue: queued ? images.map((a) => a.id) : [], audio: audio.map((a) => a.id) },
    };
  },
  async execute(ctx, _i, draft): Promise<CardResult> {
    const s = draft.state as { now: string[]; queue: string[]; audio: string[] };
    const titles = new Map((await withSession(ctx.user, (tx) => visibleAssets(tx, [...s.now, ...s.queue]))).map((a) => [a.id, titleOf(a)]));
    const [queued, results] = await Promise.all([
      requestOcr(s.queue, ctx.user),
      Promise.all(
        s.now.map(async (id) => {
          const r = await (s.audio.includes(id) ? transcribeAssetForUser : ocrAssetForUser)(id, ctx.user).catch((e: unknown) => {
            console.error("[fitan] 文字にできませんでした", e instanceof Error ? e.message : e);
            return { error: "途中でうまくいかなくなりました", text: undefined };
          });
          return { id, ...r };
        }),
      ),
    ]);
    const failed = results.filter((r) => r.error);
    if (!queued.length && failed.length === results.length) throw new OpError(`できませんでした: ${[...new Set(failed.map((r) => r.error))].join("、") || "対象がもう変わっています"}`);
    await prismaInternal.auditLog.createMany({
      data: [...results.filter((r) => !r.error).map((r) => r.id), ...queued].map((id) => ({ actorId: ctx.user.id, action: "asset.recognize", targetType: "Asset", targetId: id, metadata: { via: "fitan", queued: queued.includes(id) } })),
    });
    const done = results.length - failed.length;
    return {
      title: [...(done ? [`${done} 件を文字にしました`] : []), ...(queued.length ? [`画像 ${queued.length} 枚を順番待ちに入れました`] : [])].join("。"),
      rows: [
        ...(done ? [{ label: "結果", lines: results.filter((r) => !r.error).map((r) => `${titles.get(r.id)}: ${r.text ? `${r.text.length.toLocaleString("ja-JP")} 字` : "文字・言葉がありませんでした"}`) }] : []),
        ...(failed.length ? [{ label: "できなかったもの", lines: failed.map((r) => `${titles.get(r.id)}: ${r.error}`), warn: true }] : []),
      ],
      ...(queued.length ? { note: "15 分ごとに少しずつ進みます。済んだかは、素材のページで見られます。" } : {}),
      href: draft.href,
    };
  },
});

// ---------- 機密 ----------

export const CLEARANCE_LEVELS = ["public", "internal", "confidential", "restricted"] as const satisfies readonly ClearanceLevel[];

/** 押した人の本当の権限。ふぃたんの操作は internal に下げて動くので、「限定」にするときだけ読み直す */
export async function realClearance(userId: string): Promise<ClearanceLevel> {
  const u = await prismaInternal.user.findUnique({ where: { id: userId }, select: { clearance: true } });
  if (!u) throw new OpError("利用者が見つかりません");
  return u.clearance;
}

export const setClassificationOp = defineOp({
  name: "asset.setClassification",
  tool: "prepare_asset_classification",
  label: "素材の機密を変える",
  risk: "confirm",
  roles: WRITERS,
  intents: ["classify"],
  about: "asset",
  notWhileWriting: true,
  step: "機密を変えると何が起きるか確かめています",
  description:
    "素材の機密 (見える人の範囲) を変える確認カードを出す。public = 公開、internal = 一般、confidential = 限定、restricted = 極秘。" +
    "どの段にするかを頼んだ人が言わなければ聞く。限定・極秘の素材はここから見えないので、下げるのは素材の画面で。20 件まで。",
  input: z.object({ assetIds: CARD_IDS, level: z.enum(CLEARANCE_LEVELS) }),
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "assets", i.assetIds);
    if (isAboveClearance(i.level, await realClearance(ctx.user.id))) throw new OpError(`「${CLEARANCE_LABELS[i.level]}」にする権限がありません`);
    const assets = await withSession(ctx.user, (tx) => visibleAssets(tx, i.assetIds));
    const rows = assets.filter((a) => a.classification !== i.level);
    if (!rows.length) throw new OpError(`もう「${CLEARANCE_LABELS[i.level]}」です`);
    const ids = rows.map((r) => r.id);
    const up = rows.filter((r) => isAboveClearance(i.level, r.classification));
    const down = rows.length - up.length;
    // 上げても、企画・クリップ・記事の出典に抜いた文は、そちらの機密のまま残る
    const lower = { classification: { in: CLEARANCE_LEVELS.filter((l) => isAboveClearance(i.level, l)) } };
    const [items, sources, uses, children] = up.length
      ? await Promise.all([
          prismaInternal.dossierItem.count({ where: { assetId: { in: up.map((r) => r.id) }, dossier: lower, OR: [{ excerpt: { not: "" } }, { caption: { not: "" } }, { note: { not: "" } }] } }),
          prismaInternal.articleSource.count({ where: { assetId: { in: up.map((r) => r.id) }, ...lower } }),
          siteUses(up.map((r) => r.id)),
          prismaInternal.assetRelation.count({ where: { sourceId: { in: up.map((r) => r.id) }, relationType: "parent_child", targetId: { notIn: ids }, target: lower } }),
        ])
      : [0, 0, [], 0];
    const label = CLEARANCE_LABELS[i.level];
    return {
      title: `${nameOf(rows)}の機密を「${label}」に${up.length ? (down ? "変え" : "上げ") : "下げ"}ますか？`,
      button: `「${label}」にする`,
      rows: [
        { label: "素材", lines: titleLines(rows.map(titleOf)), strong: true },
        { label: "機密", lines: CLEARANCE_LEVELS.flatMap((l) => { const n = rows.filter((r) => r.classification === l).length; return n ? [`${CLEARANCE_LABELS[l]} → ${label}（${n} 件）`] : []; }), strong: true },
        {
          label: "変わること",
          lines: [
            ...(down ? [`権限が「${label}」の人にも見えるようになります`] : []),
            ...(up.length ? [`権限が「${label}」より下の人には見えなくなります`] : []),
            ...(up.length && isAboveClearance(i.level, ctx.user.clearance) ? ["ふぃたんからも見えなくなります。元に戻すのは素材の編集画面です"] : []),
          ],
          warn: down > 0,
        },
        ...(items || sources || children ? [{ label: "そのまま見えるもの", lines: [...(children ? [`ブログの写真など、子の素材 ${children} 件（機密は変わりません）`] : []), ...(items ? [`企画・クリップに入っている題名・メモ・抜粋 ${items} 件`] : []), ...(sources ? [`記事の出典 ${sources} 件`] : [])], warn: true }] : []),
        ...siteRow(uses, "いまサイトに出ている所"),
      ],
      note: "「元に戻す」はありません。",
      href: isAboveClearance(i.level, ctx.user.clearance) ? null : hrefOf(ids),
      state: { rows: rows.map((r) => [r.id, r.classification]) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const { rows } = draft.state as { rows: [string, ClearanceLevel][] };
    const ids = rows.map(([id]) => id);
    const clearance = await realClearance(ctx.user.id);
    if (isAboveClearance(i.level, clearance)) throw new OpError(`「${CLEARANCE_LABELS[i.level]}」にする権限がありません`);
    // RLS は書いたあとの行も見るので、「限定」以上にするときは押した人の本当の権限で書く。相手は、カードを作るときに internal の権限で見えた素材だけ
    await withSession({ ...ctx.user, clearance }, async (tx) => {
      const { count } = await tx.asset.updateMany({
        where: { OR: CLEARANCE_LEVELS.map((l) => ({ classification: l, id: { in: rows.filter(([, c]) => c === l).map(([id]) => id) } })) },
        data: { classification: i.level, updatedById: ctx.user.id },
      });
      if (count !== ids.length) throw new CardStale();
      await tx.auditLog.createMany({ data: rows.map(([id, from]) => ({ actorId: ctx.user.id, action: "asset.classification.update", targetType: "Asset", targetId: id, metadata: { from, to: i.level, via: "fitan" } })) });
    });
    backupLater(ids);
    return { title: `${ids.length} 件の機密を「${CLEARANCE_LABELS[i.level]}」にしました`, rows: draft.rows.slice(0, 2), href: draft.href };
  },
});

// ---------- 削除 ----------

/** 消すと一緒に消える・つながりが切れる行の数。見えない企画の分も数える (中身は出さない)。1 往復で数える */
async function usedBy(ids: string[]) {
  const [n] = await prismaInternal.$queryRaw<
    Record<"items" | "watch" | "texts" | "annotations" | "discoveries" | "examples" | "testimonials" | "clips" | "faces" | "sources" | "anniversaries" | "tiktok" | "related", number>[]
  >`
    SELECT
      (SELECT COUNT(*)::int FROM "DossierItem" WHERE "assetId" = ANY(${ids})) AS items,
      (SELECT COUNT(*)::int FROM "DossierWatchNote" WHERE "assetId" = ANY(${ids})) AS watch,
      (SELECT COUNT(*)::int FROM "AssetText" WHERE "assetId" = ANY(${ids})) AS texts,
      (SELECT COUNT(*)::int FROM "Annotation" WHERE "assetId" = ANY(${ids})) AS annotations,
      (SELECT COUNT(*)::int FROM "Discovery" WHERE "assetId" = ANY(${ids})) AS discoveries,
      (SELECT COUNT(*)::int FROM "DictionaryExample" WHERE "assetId" = ANY(${ids})) AS examples,
      (SELECT COUNT(*)::int FROM "Testimonial" WHERE "assetId" = ANY(${ids})) AS testimonials,
      (SELECT COUNT(*)::int FROM "VideoSceneFile" f JOIN "VideoSceneTask" t ON t.id = f."taskId" WHERE t."assetId" = ANY(${ids})) AS clips,
      (SELECT COUNT(*)::int FROM "FaceDetection" WHERE "assetId" = ANY(${ids}) AND "reviewedAt" IS NOT NULL) AS faces,
      (SELECT COUNT(*)::int FROM "ArticleSource" WHERE "assetId" = ANY(${ids})) AS sources,
      (SELECT COUNT(*)::int FROM "Anniversary" WHERE "assetId" = ANY(${ids})) AS anniversaries,
      (SELECT COUNT(*)::int FROM "TiktokVideo" WHERE "assetId" = ANY(${ids})) AS tiktok,
      (SELECT COUNT(*)::int FROM "AssetRelation" WHERE "sourceId" = ANY(${ids})) AS related`;
  const rows = await prismaInternal.asset.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" }, select: { id: true, updatedAt: true } });
  return { n, state: { counts: n, rows: rows.map((r) => [r.id, r.updatedAt.toISOString()]) } };
}

export const deleteAssetsOp = defineOp({
  name: "asset.delete",
  tool: "prepare_asset_delete",
  label: "素材を消す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["remove"],
  about: "asset",
  notWhileWriting: true,
  step: "消すと何が起きるか確かめています",
  description:
    "Akashic から素材そのものを消す確認カードを出す。頼んだ人が素材を「消して」「削除して」と言ったときだけ使う。「外して」は企画・タグ・出典から外すことなので、これは使わない。20 件まで。",
  input: z.object({ assetIds: CARD_IDS }),
  async prepare(ctx, i): Promise<CardDraft> {
    if (!ctx.confirmed && !/消[しすせそ]|削除/.test(askedPart(ctx.said))) throw new OpError("素材を消すことは頼まれていません。どこから外すのかを聞いてください");
    assertSeen(ctx, "assets", i.assetIds);
    const assets = await withSession(ctx.user, (tx) => visibleAssets(tx, i.assetIds));
    const [{ n, state }, uses] = await Promise.all([usedBy(i.assetIds), siteUses(i.assetIds)]);
    const line = (count: number, label: string) => (count ? [`${label} ${count} 件`] : []);
    const gone = [
      ...line(n.items, "企画・クリップの中のこの素材（メモ・抜粋も）"),
      ...line(n.watch, "企画の動画メモ"),
      ...line(n.texts, "本文・文字起こしなどの文"),
      ...line(n.annotations, "注釈"),
      ...line(n.clips, "この動画からの切り抜き"),
      ...line(n.faces, "人が確かめた顔"),
      ...line(n.discoveries, "今日の発見"),
      ...line(n.examples, "辞典の使用例"),
      ...line(n.testimonials, "口コミ"),
    ];
    const cut = [...line(n.sources, "記事の出典（題名と番号は残り、素材が開けなくなる）"), ...line(n.anniversaries, "記念日の元の素材"), ...line(n.tiktok, "TikTok の監視の記録")];
    return {
      title: `${nameOf(assets)}を消しますか？`,
      button: `${assets.length} 件消す`,
      rows: [
        { label: "消す素材", lines: titleLines(assets.map(titleOf), 20), strong: true },
        ...(gone.length ? [{ label: "一緒に消えるもの", lines: gone, warn: true }] : []),
        ...(cut.length ? [{ label: "つながりが切れるもの", lines: cut, warn: true }] : []),
        ...siteRow(uses),
        ...(n.related ? [{ label: "残るもの", lines: [`子や関連の素材 ${n.related} 件は消えません`] }] : []),
      ],
      note: "「元に戻す」はありません。Google Drive の元のファイルは消しません。",
      href: hrefOf(i.assetIds),
      state,
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    await withSession(ctx.user, async (tx) => {
      const assets = await visibleAssets(tx, i.assetIds);
      // 行を握ると、この素材を指す行はもう足せない。カードを作り直したあとに増えたものを、黙って消さない
      await tx.$queryRaw`SELECT id FROM "Asset" WHERE id = ANY(${i.assetIds}) ORDER BY id FOR UPDATE`;
      if (JSON.stringify((await usedBy(i.assetIds)).state) !== JSON.stringify(draft.state)) throw new CardStale();
      const { count } = await tx.asset.deleteMany({ where: { id: { in: i.assetIds } } });
      if (count !== i.assetIds.length) throw new CardStale();
      await tx.auditLog.createMany({ data: assets.map((a) => ({ actorId: ctx.user.id, action: "asset.delete", targetType: "Asset", targetId: a.id, metadata: { title: a.title, via: "fitan" } })) });
    });
    return { title: `素材 ${i.assetIds.length} 件を消しました`, rows: draft.rows.slice(0, 1), href: null };
  },
});
