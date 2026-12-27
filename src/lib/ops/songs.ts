import * as z from "zod";
import { prisma, prismaInternal, withSession } from "@/lib/db";
import { getSong, listSongs, mergeSongs, updateSong } from "@/lib/domain/songs";
import { MAX_SONG_NOTE, MAX_SONG_TITLE } from "@/lib/live/config";
import { SONG_PARTICIPATION_LABELS } from "@/lib/utils";
import { assertSeen, canonical, defineOp, ID, OpError, type CardDraft, type CardResult, type OpContext, type Seen } from "./define";
import { asked } from "./events";
import { WRITERS } from "./write";

/** 曲マスタ (docs/fitan-pane-design.md の 16)。公開サイトは読まない。使うのはセットリストの初期値とライブの記事 */
const hrefOf = (id: string) => `/songs/${id}`;
const PAGE = 30;
const PARTICIPATION = z.enum(["unknown", "member", "none"]);

export async function songForAi(user: OpContext["user"], id: string, seen: Seen) {
  const s = await getSong(user, id);
  if (!s) return null;
  seen.songs.set(s.id, { title: s.title });
  return {
    id: s.id, title: s.title, artist: s.artist, participation: SONG_PARTICIPATION_LABELS[s.participation], note: s.note,
    releases: s.tracks.slice(0, 10).map((t) => `${t.release.title} (${t.release.releaseDate}) ${t.trackNo} 曲目`),
    lives: s.lives.slice(0, 15).map((l) => ({ name: l.name, dates: l.performances.map((p) => p.date).slice(0, 10) })),
  };
}

export const readSongsOp = defineOp({
  name: "song.read",
  tool: "read_songs",
  label: "曲を見る",
  risk: "read",
  roles: WRITERS,
  area: "song",
  step: (i) => (i.q ? `「${i.q}」の曲を探しています` : "曲を見ています"),
  description: "曲マスタを見る。id なしなら 30 曲ずつ (新しい作品の順。q は曲名の一部、participation は坂井新奈の参加、unreleased: true はどの作品にも入っていない曲 = 誤字の候補)、id ありなら収録作品と披露したライブも返す。",
  input: z.object({ id: ID.optional(), q: z.string().trim().max(60).default(""), participation: PARTICIPATION.optional().describe("unknown=未確認・member=参加・none=不参加"), unreleased: z.boolean().default(false), page: z.number().int().min(1).max(50).default(1) }),
  async run({ user, seen }, i) {
    if (i.id) {
      const song = await songForAi(user, i.id, seen);
      if (!song) throw new OpError("その曲は見つかりません");
      return { song };
    }
    const all = await listSongs(user, { q: i.q, participation: i.participation, orphan: i.unreleased });
    return {
      total: all.length, page: i.page,
      songs: all.slice((i.page - 1) * PAGE, i.page * PAGE).map((s) => {
        seen.songs.set(s.id, { title: s.title });
        return { id: s.id, title: s.title, participation: SONG_PARTICIPATION_LABELS[s.participation], release: s.firstRelease && `${s.firstRelease.title} (${s.firstRelease.releaseDate})`, performed: s.performanceCount, ...(s.note ? { note: s.note.slice(0, 80) } : {}) };
      }),
    };
  },
});

const EDIT = z
  .object({
    ids: z.array(ID).min(1).max(100).transform((x) => [...new Set(x)]).describe("read_songs の id"),
    title: z.string().trim().min(1).max(MAX_SONG_TITLE).optional(),
    participation: PARTICIPATION.optional().describe("坂井新奈の参加。member=参加・none=不参加・unknown=未確認"),
    note: z.string().trim().max(MAX_SONG_NOTE).optional().describe("直したあとのメモの全文。空なら消す"),
  })
  .refine((i) => i.title !== undefined || i.participation !== undefined || i.note !== undefined, "変えることを渡してください")
  .refine((i) => i.ids.length === 1 || (i.title === undefined && i.note === undefined), "曲名とメモは 1 曲ずつ変えてください");
const FIELDS = { id: true, title: true, normalizedTitle: true, participation: true, note: true } as const;
const Row = z.object({ id: z.string(), title: z.string(), normalizedTitle: z.string(), participation: PARTICIPATION, note: z.string() });
const rowsOf = (ids: string[]) => prisma.song.findMany({ where: { id: { in: ids } }, orderBy: { normalizedTitle: "asc" }, select: FIELDS });

export const editSongOp = defineOp({
  name: "song.edit",
  tool: "edit_song",
  label: "曲の名前・参加・メモを直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "mark", "add"],
  about: "song",
  area: "song",
  step: "曲を直しています",
  description: "曲の名前・坂井新奈の参加 (参加 / 不参加 / 未確認)・メモを直す。参加かどうかを自分で決めない。頼んだ人が言ったとおりに付ける。1 公演だけの参加は set_live_setlist。作品に入っている曲の名前は、表記の違いしか直せない。",
  input: EDIT,
  count: (i) => i.ids.length,
  async bulk(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "songs", i.ids);
    const rows = await rowsOf(i.ids);
    return {
      title: `${rows.length} 曲を直しますか？`, button: `${rows.length} 曲を直す`,
      rows: [{ label: "変えること", lines: [i.participation ? `参加: ${SONG_PARTICIPATION_LABELS[i.participation]}` : "曲名・メモ"], strong: true }, { label: "曲", lines: rows.map((r) => `${r.title}（今: ${SONG_PARTICIPATION_LABELS[r.participation]}）`) }],
      note: "押したあとも「元に戻す」で戻せます。", href: "/songs", state: { rows },
    };
  },
  async run(ctx, i) {
    assertSeen(ctx, "songs", i.ids);
    const before = await rowsOf(i.ids);
    if (before.length !== i.ids.length) throw new OpError("見つからない曲があります");
    const failed: string[] = [];
    for (const s of before) {
      try {
        await asked(() => updateSong(ctx.user, s.id, { title: i.title, participation: i.participation, note: i.note }));
      } catch (e) {
        if (before.length === 1) throw e;
        // 途中で止めると、もう変えた曲を戻せない。できた分の記録は必ず残す
        if (!(e instanceof OpError)) console.error("[fitan] 曲を直せませんでした", e);
        failed.push(`${s.title}（${e instanceof OpError ? e.message : "うまくいきませんでした"}）`);
      }
    }
    const after = await rowsOf(i.ids);
    const old = new Map(before.map((r) => [r.id, r]));
    const changed = after.filter((r) => canonical(old.get(r.id)) !== canonical(r));
    if (!changed.length) return { ok: true, note: "もうそのとおりなので、何も変えていない" };
    const label = i.participation && SONG_PARTICIPATION_LABELS[i.participation];
    const fixed = [i.title !== undefined && "名前", i.note !== undefined && "メモ"].filter(Boolean).join("・");
    const name = changed.length === 1 ? `曲「${changed[0].title}」` : `${changed.length} 曲`;
    const did = [label && `${name}を「${label}」にしました`, fixed && `${label ? "" : name + "の"}${fixed}${label ? "も" : "を"}直しました`].filter(Boolean).join("。");
    await withSession(ctx.user, (tx) => ctx.record(tx, {
      summary: `${did}${failed.length ? `\nできなかったもの: ${failed.slice(0, 5).join("、")}` : ""}`,
      href: changed.length === 1 ? hrefOf(changed[0].id) : "/songs", count: changed.length,
      before: { rows: changed.map((r) => old.get(r.id)!) }, after: { rows: changed },
    }));
    return { ok: true, changed: changed.length, ...(failed.length ? { failed } : {}) };
  },
  async undo(tx, _user, saved) {
    const [before, after] = [saved.before, saved.after].map((x) => z.object({ rows: z.array(Row) }).parse(x).rows);
    const now = new Map((await tx.song.findMany({ where: { id: { in: after.map((r) => r.id) } }, select: FIELDS })).map((r) => [r.id, r]));
    if (after.some((r) => canonical(now.get(r.id)) !== canonical(r))) throw new OpError("そのあとで直されたか、消えた曲があるので戻せません");
    for (const { id, ...data } of before) {
      if (await tx.song.findFirst({ where: { id: { not: id }, OR: [{ title: data.title }, { normalizedTitle: data.normalizedTitle }] }, select: { id: true } })) throw new OpError(`「${data.title}」という曲が別にできているので戻せません`);
      await tx.song.update({ where: { id }, data });
    }
  },
});

export const mergeSongsOp = defineOp({
  name: "song.merge",
  tool: "prepare_song_merge",
  label: "2 つの曲を 1 つにまとめる",
  risk: "confirm",
  roles: ["admin"],
  intents: ["unify"],
  about: "song",
  area: "song",
  step: "まとめる曲を確かめています",
  description: "誤字などで 2 つに分かれた曲を 1 つにまとめる確認カードを出す。sourceId (消えるほう) は作品に入っていない曲だけ。targetId が残るほう。先に read_songs で両方を確かめる。",
  input: z.object({ sourceId: ID, targetId: ID }).refine((i) => i.sourceId !== i.targetId, "同じ曲です"),
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "songs", [i.sourceId, i.targetId]);
    const select = { ...FIELDS, _count: { select: { tracks: true } } } as const;
    const [source, target, performed, setlist] = await Promise.all([
      prisma.song.findUnique({ where: { id: i.sourceId }, select }),
      prisma.song.findUnique({ where: { id: i.targetId }, select }),
      // 数えるのは見えるライブの分だけ (付け替えは全部で起きる)
      withSession(ctx.user, (tx) => tx.liveSong.count({ where: { songId: i.sourceId } })),
      withSession(ctx.user, (tx) => tx.liveSetlistItem.count({ where: { songId: i.sourceId } })),
    ]);
    if (!source || !target) throw new OpError("曲が見つかりません");
    if (source._count.tracks) throw new OpError(`「${source.title}」は作品に入っている曲なので、消すほうにできません。逆向き (残すほう) にしてください`);
    const inherits = [...(target.participation === "unknown" && source.participation !== "unknown" ? [`参加（${SONG_PARTICIPATION_LABELS[source.participation]}）`] : []), ...(!target.note && source.note ? ["メモ"] : [])];
    return {
      title: "この 2 曲を 1 つにまとめますか？",
      button: "まとめる",
      rows: [
        { label: "消える曲", lines: [source.title], strong: true, warn: true },
        { label: "残る曲", lines: [target.title], strong: true },
        { label: "付け替わるもの", lines: [`見えるライブの披露の記録 ${performed} 件・セットリスト ${setlist} 件。ほかのライブで使っていれば、それも付け替わります`] },
        ...(inherits.length ? [{ label: "引き継ぐもの", lines: [inherits.join("・")] }] : []),
        ...(source.note && target.note ? [{ label: "消えるメモ", lines: [source.note], warn: true }] : []),
      ],
      note: "「元に戻す」はありません。まとめたあとは、2 つに分け直せません。",
      href: hrefOf(target.id),
      state: { source, target },
    };
  },
  async execute(ctx, i): Promise<CardResult> {
    const r = await asked(() => mergeSongs(ctx.user, i.sourceId, i.targetId));
    return { title: "2 曲を 1 つにまとめました", rows: [{ label: "残った曲", lines: [r.targetTitle], strong: true }], href: hrefOf(i.targetId) };
  },
});
