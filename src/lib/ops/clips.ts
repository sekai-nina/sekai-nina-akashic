import { rangeText } from "@/lib/look-back/media-time";
import * as z from "zod";
import { DossierKind } from "@prisma/client";
import { withSession } from "@/lib/db";
import { canEditDossier } from "@/lib/auth/dossier-permissions";
import { isAboveClearance } from "@/lib/classification";
import { ClipInputError } from "@/lib/clips/errors";
import { groupClipRows, type ClipGroup } from "@/lib/clips/group";
import { deleteClips, listClips, MAX_CLIPS_PER_BATCH, moveClips, type ClipListRow } from "@/lib/domain/clips";
import { intentsOf } from "@/lib/fitan/intents";
import { normalizeText } from "@/lib/utils";
import { assertSeen, CardStale, defineOp, ID, NeedsConfirm, OpError, titleLines, type CardDraft, type CardResult, type OpContext, type OpUser, type Seen } from "./define";
import { noteAsset } from "./read";
import { assertDossierAsked, assertStillEditable, assertUntouchedDossier, audit, editableDossier, lockDossier, WRITERS } from "./write";

/**
 * クリップの振り分け・メモ・削除 (docs/fitan-pane-design.md の 15)。
 * ここでの「クリップ」は画面のカードと同じで、まとめたクリップ (`clipGroupId`) は 1 つと数え、先頭の行の ID で指す。
 */
const HREF = "/clips";
const LISTED = 30;
/** 一覧の結果の長さ。道具の結果の上限 (7,000 字) で途中から切られないようにする */
const LISTED_CHARS = 6_000;
const EXCERPT_CHARS = 120;
/** メモはここまで見せる。これより長いメモは、全文の書き換えを受けない (見せていない後ろが消えるため) */
const NOTE_CHARS = 300;
const MAX_NOTE = 2_000;
const CLIP_IDS = z.array(ID).min(1).max(100).transform((ids) => [...new Set(ids)]);

type Clip = ClipGroup<ClipListRow>;
/** 素材が見えないクリップ (機密が後から上がったもの) は出さない */
const loadClips = async (user: OpUser, ids?: readonly string[]): Promise<Clip[]> => groupClipRows((await listClips(user, ids)).clips).filter((c) => c.members.every((m) => m.asset));
const titleOf = (c: Clip) => c.head.asset?.title || c.head.caption || "(題名なし)";
const excerptOf = (c: Clip) => c.members.map((m) => m.excerpt).filter(Boolean).join(" / ");
/** カードに出す 1 行。題名が同じクリップを見分けられるように、抜粋かメモを添える */
const lineOf = (c: Clip) => {
  const hint = excerptOf(c) || [rangeText({ start: c.head.mediaStartSec, end: c.head.mediaEndSec }), c.head.note].filter(Boolean).join(" ");
  return `${titleOf(c)}${c.members.length > 1 ? `（${c.members.length} 件のまとまり）` : ""}${hint ? `「${hint.length > 30 ? `${hint.slice(0, 30)}…` : hint}」` : ""}`;
};

/** AI に見せる形にして、見せたものとして覚える。長さの上限で切れたら、`total` より少なく返す */
export async function readClips(user: OpUser, seen: Seen, by: { ids: readonly string[] } | { q?: string; assetId?: string }) {
  const selected = "ids" in by;
  const all = await loadClips(user, selected ? by.ids : undefined);
  const key = selected ? "" : normalizeText(by.q ?? "");
  const picked = all.filter((c) =>
    selected
      ? by.ids.includes(c.head.id)
      : (!by.assetId || c.members.some((m) => m.asset!.id === by.assetId)) && (!key || normalizeText(`${excerptOf(c)}\n${c.head.note}\n${titleOf(c)}`).includes(key)),
  );
  // 選んだものは全部の ID が要るので、多いときは抜粋を短くする
  const excerptChars = selected && picked.length > 10 ? 40 : EXCERPT_CHARS;
  const items: object[] = [];
  let chars = 0;
  for (const c of selected ? picked : picked.slice(0, LISTED)) {
    const { note } = c.head;
    const item = {
      id: c.head.id,
      title: titleOf(c),
      assetId: c.head.asset!.id,
      date: c.head.asset!.canonicalDate?.toISOString().slice(0, 10) ?? null,
      ...(c.members.length > 1 ? { bundled: c.members.length } : {}),
      ...(excerptOf(c) ? { excerpt: excerptOf(c).slice(0, excerptChars) } : {}),
      ...(c.head.mediaStartSec !== null ? { time: rangeText({ start: c.head.mediaStartSec, end: c.head.mediaEndSec }) } : {}),
      ...(note ? { note: note.slice(0, NOTE_CHARS) } : {}),
      ...(note.length > NOTE_CHARS ? { noteCut: true } : {}),
    };
    chars += JSON.stringify(item).length + 1;
    if (!selected && chars > LISTED_CHARS) break;
    items.push(item);
    seen.clips.set(c.head.id, { title: titleOf(c) });
    for (const m of c.members) noteAsset(seen, m.asset!);
  }
  return { total: picked.length, items };
}

/** 見せたクリップを今の中身で読み直す。1 つでも無くなっていれば断る */
async function pick(ctx: OpContext, ids: readonly string[]): Promise<Clip[]> {
  assertSeen(ctx, "clips", ids);
  const byId = new Map((await loadClips(ctx.user, ids)).map((c) => [c.head.id, c]));
  const found = ids.map((id) => byId.get(id));
  if (found.some((c) => !c)) throw new OpError("もう無いか、企画に移したクリップが混ざっています。list_clips で読み直してください");
  return found as Clip[];
}
function rowIds(clips: readonly Clip[]): string[] {
  const ids = clips.flatMap((c) => c.members.map((m) => m.id));
  if (ids.length > MAX_CLIPS_PER_BATCH) throw new OpError(`まとめたクリップの中身まで数えて、一度に ${MAX_CLIPS_PER_BATCH} 件までです。分けて頼んでもらってください`);
  return ids;
}
const guard = <T>(p: Promise<T>): Promise<T> =>
  p.catch((e: unknown) => {
    throw e instanceof ClipInputError ? new OpError(e.message) : e;
  });

export const listClipsOp = defineOp({
  name: "clip.list",
  tool: "list_clips",
  label: "クリップを見る",
  risk: "read",
  roles: WRITERS,
  notWhileWriting: true,
  step: "クリップを見ています",
  description: "クリップの一覧 (あとで企画に振り分けるために取っておいた素材・抜粋) を、クリップした新しい順に返す。q は題名・抜粋・メモの語、assetId はその素材のクリップだけ。bundled は、まとめた素材の数。",
  input: z.object({ q: z.string().max(100).optional(), assetId: ID.optional() }),
  async run({ user, seen }, i) {
    const { total, items } = await readClips(user, seen, i);
    return { total, ...(total > items.length ? { note: `新しい ${items.length} 件だけ。ほかは q で絞る` } : {}), items };
  },
});

const MOVE_INPUT = z
  .object({ clipIds: CLIP_IDS, dossierId: ID.optional(), newTitle: z.string().trim().min(1).max(80).optional() })
  .refine((i) => !i.dossierId !== !i.newTitle, "dossierId か newTitle のどちらか 1 つを渡してください");
const Moved = z.object({
  dossierId: z.string(),
  title: z.string(),
  created: z.boolean(),
  rows: z.array(z.object({ id: z.string(), sortOrder: z.number(), note: z.string(), excerpt: z.string() })),
});

export const moveClipsOp = defineOp({
  name: "clip.move",
  tool: "move_clips",
  label: "クリップを企画に移す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add", "create"],
  about: "clip",
  notWhileWriting: true,
  step: "クリップを移しています",
  description:
    "クリップを企画に移す (クリップの一覧からは消え、抜粋とメモは企画に残る)。今ある企画なら dossierId、「このクリップで〇〇という企画を作って」なら newTitle に題名を入れる。" +
    "どの企画か 1 つに決められないときは、移さずに候補を出して聞く。",
  input: MOVE_INPUT,
  count: (i) => i.clipIds.length,
  async resolve(ctx, i) {
    if (i.dossierId) assertDossierAsked(ctx, i.dossierId);
    return i;
  },
  async bulk(ctx, i): Promise<CardDraft> {
    const clips = await pick(ctx, i.clipIds);
    const to = i.dossierId ? (await withSession(ctx.user, (tx) => editableDossier(tx, ctx.user, i.dossierId!))).title : `${i.newTitle}（新しく作る）`;
    const rows = rowIds(clips);
    return {
      title: `クリップ ${clips.length} 件を企画に移しますか？`,
      button: `${clips.length} 件移す`,
      rows: [
        { label: "企画", lines: [to], strong: true },
        { label: "クリップ", lines: titleLines(clips.map(lineOf)) },
        ...(rows.length > clips.length ? [{ label: "素材の数", lines: [`まとめたものを数えると ${rows.length} 件`] }] : []),
      ],
      note: "クリップの一覧からは消えます。押したあとも「元に戻す」で戻せます。",
      href: i.dossierId ? `/studio/${i.dossierId}` : HREF,
      state: { rows },
    };
  },
  async run(ctx, i) {
    const clips = await pick(ctx, i.clipIds);
    const ids = rowIds(clips);
    // まとめたクリップは、中の素材の数で数える
    if (ids.length > ctx.limit) throw new NeedsConfirm();
    if (i.dossierId) await withSession(ctx.user, (tx) => editableDossier(tx, ctx.user, i.dossierId!));
    const members = new Map(clips.flatMap((c) => c.members.map((m) => [m.id, m])));
    let title = "";
    const r = await guard(
      moveClips(ctx.user, ids, i.dossierId ? { kind: "dossier", dossierId: i.dossierId } : { kind: "new", title: i.newTitle! }, {
        auditMetadata: { via: "fitan", operationId: ctx.operationId },
        onMoved: async (tx, moved) => {
          title = moved.title;
          await ctx.record(tx, {
            summary: `クリップ ${clips.length} 件を${i.newTitle ? "、新しい" : ""}企画「${title}」に移しました`,
            href: `/studio/${moved.dossierId}`,
            count: ids.length,
            after: {
              dossierId: moved.dossierId, title, created: !!i.newTitle,
              rows: moved.before.map((b) => ({ id: b.id, sortOrder: b.sortOrder, note: members.get(b.id)!.note, excerpt: members.get(b.id)!.excerpt })),
            } satisfies z.infer<typeof Moved>,
          });
        },
      }),
    );
    ctx.seen.dossiers.set(r.dossierId, { title });
    return { ok: true, moved: clips.length, dossierId: r.dossierId, title };
  },
  async undo(tx, user, saved) {
    const s = Moved.parse(saved.after);
    const ids = s.rows.map((r) => r.id);
    if (s.created) await assertUntouchedDossier(tx, user, s.dossierId, s.title, ids);
    else {
      await lockDossier(tx, s.dossierId);
      await assertStillEditable(tx, user, s.dossierId);
    }
    const pool = await tx.dossier.findFirst({ where: { kind: DossierKind.clips } });
    if (!pool || !canEditDossier(user, pool)) throw new OpError("クリップに戻す権限がありません");
    const now = new Map((await tx.dossierItem.findMany({ where: { id: { in: ids }, dossierId: s.dossierId }, select: { id: true, note: true, excerpt: true, asset: { select: { classification: true } } } })).map((r) => [r.id, r]));
    if (now.size !== ids.length) throw new OpError("移したあとで、企画から外したか別の企画に動かしたものがあるので戻せません");
    if (s.rows.some((r) => now.get(r.id)!.note !== r.note || now.get(r.id)!.excerpt !== r.excerpt)) throw new OpError("移したあとでメモか抜粋が書き換えられているので戻せません");
    // クリップの一覧は素材が見えない人にも抜粋を出すので、機密が上がったものは戻さない (移すときと同じ)
    const from = await tx.dossier.findUnique({ where: { id: s.dossierId }, select: { classification: true } });
    if (!from || [from.classification, ...[...now.values()].map((r) => r.asset?.classification)].some((c) => !c || isAboveClearance(c, pool.classification))) {
      throw new OpError("移したあとで企画か素材の機密が上がったので、クリップには戻せません");
    }
    // まとめたクリップは中の並びが違うので、並びごとに戻す
    for (const sortOrder of new Set(s.rows.map((r) => r.sortOrder))) {
      await tx.dossierItem.updateMany({ where: { id: { in: s.rows.filter((r) => r.sortOrder === sortOrder).map((r) => r.id) }, dossierId: s.dossierId }, data: { dossierId: pool.id, sortOrder } });
    }
    if (s.created) await tx.dossier.delete({ where: { id: s.dossierId } });
  },
});

const NOTE_INPUT = z.object({ clipId: ID, note: z.string().trim().max(1_000), mode: z.enum(["replace", "append"]).default("replace") });

/** 書き換えたあとのメモ。「消して」「移して」の回に、メモだけ変えさせない */
async function nextNote(ctx: OpContext, i: z.output<typeof NOTE_INPUT>): Promise<{ clip: Clip; note: string }> {
  if (!ctx.confirmed && !/メモ/.test(ctx.said) && !intentsOf(ctx.said).has("edit")) throw new OpError("メモを変えることは頼まれていません");
  const [clip] = await pick(ctx, [i.clipId]);
  const now = clip.head.note;
  if (i.mode === "append") {
    const note = [now.trimEnd(), i.note].filter(Boolean).join("\n");
    if (note.length > MAX_NOTE) throw new OpError(`メモは ${MAX_NOTE} 字までです`);
    return { clip, note };
  }
  if (i.note && now.length > NOTE_CHARS) throw new OpError("メモが長く、全部は見せていないので書き換えられません。後ろに足す (append) か、クリップの画面 (/clips) で直してもらってください");
  return { clip, note: i.note };
}

export const editClipNoteOp = defineOp({
  name: "clip.editNote",
  tool: "edit_clip_note",
  label: "クリップのメモを直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "add", "remove"],
  about: "clip",
  notWhileWriting: true,
  step: "クリップのメモを直しています",
  description: "クリップ 1 件のメモを直す。replace なら note は書き換えたあとの全文 (空ならメモを消す)。「メモに足して」なら append にして、note には足す文だけを入れる。頼んだ人が言った文だけを書き、言っていないことは足さない。",
  input: NOTE_INPUT,
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const { clip: c, note } = await nextNote(ctx, i);
    return {
      title: "クリップのメモを直しますか？",
      button: "この文に直す",
      rows: [
        { label: "クリップ", lines: [lineOf(c)], strong: true },
        { label: "今のメモ", lines: [c.head.note || "（なし）"] },
        { label: "直したあと", lines: [note || "（消す）"], strong: true },
      ],
      note: "押したあとも「元に戻す」で戻せます。",
      href: HREF,
      state: { id: c.head.id },
    };
  },
  async run(ctx, i) {
    const { clip: c, note } = await nextNote(ctx, i);
    if (c.head.note === note) return { ok: true, changed: false, note: "今のメモと同じです" };
    await withSession(ctx.user, async (tx) => {
      const { count } = await tx.dossierItem.updateMany({ where: { id: c.head.id, dossier: { kind: DossierKind.clips }, note: c.head.note }, data: { note: note } });
      if (!count) throw new OpError("メモがいま書き換えられました。list_clips で読み直してください");
      await ctx.record(tx, {
        summary: `「${titleOf(c)}」のメモを${note ? "直し" : "消し"}ました${note ? `\n${note.slice(0, 60)}` : ""}`,
        href: HREF,
        count: 1,
        before: { note: c.head.note },
        after: { id: c.head.id, note: note },
      });
      await audit(tx, ctx, "clip.note.update", "DossierItem", c.head.id, {});
    });
    return { ok: true, changed: true };
  },
  async undo(tx, _user, saved) {
    const before = z.object({ note: z.string() }).parse(saved.before);
    const after = z.object({ id: z.string(), note: z.string() }).parse(saved.after);
    const { count } = await tx.dossierItem.updateMany({ where: { id: after.id, note: after.note, dossier: { kind: DossierKind.clips } }, data: { note: before.note } });
    if (!count) throw new OpError("直したあとで書き換えたか、移したか消したので戻せません");
  },
});

export const deleteClipsOp = defineOp({
  name: "clip.delete",
  tool: "prepare_clip_delete",
  label: "クリップを消す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["remove"],
  about: "clip",
  notWhileWriting: true,
  step: "消すクリップを確かめています",
  description: "クリップを消す確認カードを出す (素材そのものは消えない)。",
  input: z.object({ clipIds: CLIP_IDS }),
  async prepare(ctx, i): Promise<CardDraft> {
    const clips = await pick(ctx, i.clipIds);
    const noted = clips.filter((c) => c.head.note.trim());
    return {
      title: `クリップ ${clips.length} 件を消しますか？`,
      button: `${clips.length} 件消す`,
      rows: [
        { label: "消すクリップ", lines: titleLines(clips.map(lineOf)), strong: true },
        ...(noted.length ? [{ label: "一緒に消えるメモ", lines: titleLines(noted.map((c) => c.head.note.replace(/\s+/g, " ").slice(0, 60)), 5), warn: true }] : []),
      ],
      note: "「元に戻す」はありません。素材そのものは残ります。",
      href: HREF,
      state: { ids: rowIds(clips), rows: clips.flatMap((c) => c.members.map((m) => [m.note, m.excerpt])) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const { ids } = draft.state as { ids: string[] };
    const count = await guard(deleteClips(ctx.user, ids));
    if (!count) throw new CardStale();
    const title = count === ids.length ? `クリップ ${i.clipIds.length} 件を消しました` : `クリップの素材 ${count} 件を消しました（残りは、先に消えたか移されていました）`;
    return { title, rows: draft.rows.slice(0, 1), href: HREF };
  },
});
