/**
 * ライブの衣装ごとの絵と曲 (docs/live-outfits.md)。
 *
 * 衣装 (`LiveOutfit`) はスケッチの候補と確定を、`LiveOutfitSong` は「どの曲でどの衣装だったか」を持つ。
 * 記事の先頭の画像 (`Live.sketchKey`) は別のもので、ここからは触らない。
 * コマの行 (`LiveFrame`) を書くのは live-frames.ts だけ。
 */
import { withClearance, type TransactionClient } from "@/lib/db";
import {
  MAX_OUTFIT_NAME,
  MAX_OUTFIT_NOTE,
  MAX_OUTFIT_SCENE,
  MAX_OUTFIT_SONGS,
  MAX_OUTFITS,
  outfitsForArticle,
  setlistsForArticle,
  addDraftSongs,
  draftOutfitSongs,
  groupByPerformance,
  outfitsWithChangedSongs,
  songsVersion,
  type OutfitSong,
  type OutfitSongRow,
} from "@/lib/live/outfits";
import { MAX_PERFORMANCE_LABEL, MAX_SONG_TITLE } from "@/lib/live/config";
import { jsonStringArray, MAX_EXTRA_SKETCH_PROMPT } from "@/lib/meetgreet/config";
import { getR2PublicUrl } from "@/lib/r2";
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { isValidDateString } from "@/lib/utils";
import { logAudit } from "./audit";
import { attachFrames, findOutfitFrameKeys, renumberFrames, setOutfitOrder } from "./live-frames";
import { LiveInputError, type ActingUser } from "./lives";
import { generateSketch as generate, selectSketch as select, type GenerateSketchOptions, type SketchStore } from "./sketch";

const ORDER = [{ sortOrder: "asc" }, { createdAt: "asc" }] as const;
const SONG_ORDER = [{ position: "asc" }] as const;

export interface LiveOutfitView {
  id: string;
  /** 着た順 (1 始まり) */
  no: number;
  name: string;
  note: string;
  /** 記事に絵を出さず、名前と曲だけを載せる */
  hidePicture: boolean;
  /** 絵を出さないときの、その行の見出し (「アンコール」など) */
  scene: string;
  sketchKey: string | null;
  sketchUrl: string | null;
  /** 新しい順 */
  candidates: { key: string; url: string }[];
  extraPrompt: string;
  songsChecked: boolean;
}

/** 衣装の一覧 (着た順) と、曲の並び */
export async function listOutfits(user: ActingUser, liveId: string): Promise<{ outfits: LiveOutfitView[]; songs: OutfitSongRow[] }> {
  const [rows, songs] = await withClearance(user.clearance, (tx) =>
    Promise.all([tx.liveOutfit.findMany({ where: { liveId }, orderBy: [...ORDER] }), readSongs(tx, liveId)])
  );
  return {
    songs,
    outfits: rows.map((o, i) => ({
      id: o.id,
      no: i + 1,
      name: o.name,
      note: o.note,
      hidePicture: o.hidePicture,
      scene: o.scene,
      sketchKey: o.sketchKey,
      sketchUrl: o.sketchKey ? getR2PublicUrl(o.sketchKey) : null,
      candidates: jsonStringArray(o.sketchCandidates).map((key) => ({ key, url: getR2PublicUrl(key) })).reverse(),
      extraPrompt: o.extraSketchPrompt,
      songsChecked: o.songsCheckedAt !== null,
    })),
  };
}

async function readSongs(tx: TransactionClient, liveId: string): Promise<OutfitSongRow[]> {
  const rows = await tx.liveOutfitSong.findMany({
    where: { liveId },
    orderBy: [...SONG_ORDER],
    select: { id: true, outfitId: true, date: true, label: true, title: true, unsure: true, song: { select: { title: true } } },
  });
  // 曲マスタの表記を直したら、こちらの表示も変わる
  return rows.map(({ song, ...r }) => ({ ...r, title: song?.title ?? r.title }));
}

/** 記事の `live` ブロックに足す分と、公演ごとの全曲 (`performances` と同じ順)。衣装は、絵を確定し (「絵を出さない」なら要らない)、曲を確かめた衣装だけ */
export async function loadOutfitsForArticle(user: ActingUser, liveId: string, performances: Parameters<typeof setlistsForArticle>[0]) {
  const { outfits, songs } = await listOutfits(user, liveId);
  const extra = outfitsForArticle(outfits.map((o) => ({ id: o.id, name: o.name, note: o.note, image: o.sketchUrl, hidePicture: o.hidePicture, scene: o.scene, songsChecked: o.songsChecked })), songs);
  return { outfits: extra, setlists: setlistsForArticle(performances, songs, new Set(extra.outfits?.map((o) => o.id))) };
}

/** ライブの行を押さえてから書く (並べ替え・まとめる・曲の保存が、同時に走って混ざらないように) */
async function write<T>(user: ActingUser, liveId: string, action: string, work: (tx: TransactionClient) => Promise<{ result: T; metadata?: Record<string, unknown> }>): Promise<T> {
  return withClearance(user.clearance, async (tx) => {
    const found = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Live" WHERE id = ${liveId} FOR UPDATE`;
    if (found.length === 0) throw new LiveInputError("ライブが見つかりません");
    const { result, metadata } = await work(tx);
    await logAudit({ actorId: user.id, action: `live.outfit.${action}`, targetType: "Live", targetId: liveId, metadata }, tx);
    return result;
  });
}

const orderedIds = async (tx: TransactionClient, liveId: string) =>
  (await tx.liveOutfit.findMany({ where: { liveId }, orderBy: [...ORDER], select: { id: true } })).map((o) => o.id);

/**
 * コマの分け方から、まだ衣装になっていない分を衣装にし、着ていた曲の下書きを入れる。
 * もうある衣装と、もうある曲には触らない (何度押してもよい)
 */
export function startOutfits(user: ActingUser, liveId: string): Promise<{ created: number; songs: number }> {
  return write(user, liveId, "start", async (tx) => {
    const { created, frames } = await attachFrames(tx, liveId, true);
    if (created.length === 0) return { result: { created: 0, songs: 0 } };
    const [performances, had] = await Promise.all([
      tx.livePerformance.findMany({
        where: { liveId },
        orderBy: [{ sortOrder: "asc" }, { date: "asc" }],
        select: { date: true, label: true, setlist: { orderBy: { position: "asc" }, select: { participated: true, song: { select: { title: true } } } } },
      }),
      readSongs(tx, liveId),
    ]);
    const draft = draftOutfitSongs(
      frames.filter((f) => f.outfitId !== null && created.includes(f.outfitId)),
      performances.map((p) => ({ date: p.date, label: p.label, setlist: p.setlist.map((s) => ({ title: s.song.title, participated: s.participated })) }))
    ).filter((r) => had.length === 0 || r.outfitId !== null);
    const songs = await writeSongs(tx, liveId, addDraftSongs(had, draft));
    return { result: { created: created.length, songs: songs - had.length }, metadata: { created: created.length, songs: draft.length } };
  });
}

/** コマの無い衣装を足す (映像に映っていない衣装・コマを入れていないライブ) */
export function addOutfit(user: ActingUser, liveId: string): Promise<string> {
  return write(user, liveId, "add", async (tx) => {
    await attachFrames(tx, liveId, false);
    const ids = await orderedIds(tx, liveId);
    if (ids.length >= MAX_OUTFITS) throw new LiveInputError(`衣装は ${MAX_OUTFITS} 着までです`);
    const last = await tx.liveOutfit.aggregate({ where: { liveId }, _max: { sortOrder: true } });
    const { id } = await tx.liveOutfit.create({ data: { liveId, sortOrder: (last._max.sortOrder ?? -1) + 1 }, select: { id: true } });
    await renumberFrames(tx, liveId);
    return { result: id, metadata: { outfitId: id } };
  });
}

export function updateOutfit(user: ActingUser, liveId: string, outfitId: string, input: { name?: string; note?: string; hidePicture?: boolean; scene?: string; extraSketchPrompt?: string }): Promise<void> {
  const one = (v: string | undefined, max: number, what: string) => {
    if (v === undefined) return undefined;
    const t = v.replace(/\s+/g, " ").trim();
    if ([...t].length > max) throw new LiveInputError(`${what}は ${max} 文字までです`);
    return t;
  };
  const extra = input.extraSketchPrompt;
  if (extra !== undefined && extra.length > MAX_EXTRA_SKETCH_PROMPT) throw new LiveInputError(`追加指示は ${MAX_EXTRA_SKETCH_PROMPT} 文字までです`);
  const data = { name: one(input.name, MAX_OUTFIT_NAME, "名前"), note: one(input.note, MAX_OUTFIT_NOTE, "注記"), scene: one(input.scene, MAX_OUTFIT_SCENE, "見出し"), hidePicture: input.hidePicture, extraSketchPrompt: extra };
  return write(user, liveId, "update", async (tx) => {
    const { count } = await tx.liveOutfit.updateMany({ where: { id: outfitId, liveId }, data });
    if (count === 0) throw new LiveInputError("衣装が見つかりません");
    return { result: undefined, metadata: { outfitId } };
  });
}

/** 着た順を 1 つ前・後ろへ */
export function moveOutfit(user: ActingUser, liveId: string, outfitId: string, by: -1 | 1): Promise<void> {
  return write(user, liveId, "move", async (tx) => {
    // CLI で同じ番号に足したコマを、番号が動く前に衣装へ結ぶ (追加・削除でも同じ)
    await attachFrames(tx, liveId, false);
    const ids = await orderedIds(tx, liveId);
    const from = ids.indexOf(outfitId);
    const to = from + by;
    if (from < 0 || to < 0 || to >= ids.length) throw new LiveInputError("これ以上は動かせません");
    [ids[from], ids[to]] = [ids[to], ids[from]];
    // 変わるのは 2 行だけだが、過去の並べ替えで番号が重なっていても直るように全部詰める
    await setOutfitOrder(tx, ids);
    await renumberFrames(tx, liveId);
    return { result: undefined, metadata: { outfitId, by } };
  });
}

/** コマの無い衣装だけ消せる (コマがあるものは、選ぶ画面の「上とまとめる」)。曲は「衣装が分からない曲」に戻る */
export function deleteOutfit(user: ActingUser, liveId: string, outfitId: string): Promise<void> {
  return write(user, liveId, "delete", async (tx) => {
    await attachFrames(tx, liveId, false);
    const row = await tx.liveOutfit.findFirst({ where: { id: outfitId, liveId }, select: { name: true, sketchKey: true, _count: { select: { frames: true, songs: true } } } });
    if (!row) throw new LiveInputError("衣装が見つかりません");
    if (row._count.frames > 0) throw new LiveInputError("映像のコマがある衣装は消せません。違う分け方なら、選ぶ画面で「上とまとめる」を押してください");
    await tx.liveOutfit.delete({ where: { id: outfitId } });
    await renumberFrames(tx, liveId);
    return { result: undefined, metadata: { outfitId, name: row.name, sketchKey: row.sketchKey, songs: row._count.songs } };
  });
}

/** 並びごと入れ替える。返すのは行の数 */
async function writeSongs(tx: TransactionClient, liveId: string, songs: OutfitSong[]): Promise<number> {
  const keys = [...new Set(songs.map((s) => normalizeSongTitle(s.title)))];
  // 曲マスタに無い曲は作らない (名前だけ持つ)。曲を足すのはセトリの画面の役目
  const [known, performances] = await Promise.all([
    tx.song.findMany({ where: { normalizedTitle: { in: keys } }, select: { id: true, normalizedTitle: true } }),
    tx.livePerformance.findMany({ where: { liveId }, orderBy: [{ sortOrder: "asc" }, { date: "asc" }], select: { date: true, label: true } }),
  ]);
  const idOf = new Map(known.map((s) => [s.normalizedTitle, s.id]));
  await tx.liveOutfitSong.deleteMany({ where: { liveId } });
  const { count } = await tx.liveOutfitSong.createMany({
    // position は全公演を通した番号
    data: groupByPerformance(songs, performances).flatMap((g) => g.rows).map((s, position) => ({
      liveId, outfitId: s.outfitId, date: s.date, label: s.label, position, title: s.title, unsure: s.unsure && s.outfitId !== null,
      songId: idOf.get(normalizeSongTitle(s.title)) ?? null,
    })),
  });
  return count;
}

/**
 * 曲の並びを丸ごと保存する。`check` を渡すと、その衣装の曲を「確かめた」にする。曲の組が変わったほかの衣装は、印を外す。
 * `seen` は画面が開いたときの版 (`songsVersion`)。ほかの画面で変わっていたら書かずに断る
 */
export function saveOutfitSongs(user: ActingUser, liveId: string, input: { songs: OutfitSong[]; seen: string; check?: string | null }): Promise<void> {
  if (input.songs.length > MAX_OUTFIT_SONGS) throw new LiveInputError("曲が多すぎます");
  const songs = input.songs.map((s) => {
    const title = s.title.replace(/\s+/g, " ").trim();
    if (!title) throw new LiveInputError("曲名が空の行があります");
    if ([...title].length > MAX_SONG_TITLE) throw new LiveInputError(`曲名は ${MAX_SONG_TITLE} 文字までです`);
    if (!isValidDateString(s.date)) throw new LiveInputError(`日付が不正です: ${s.date}`);
    if ([...s.label].length > MAX_PERFORMANCE_LABEL) throw new LiveInputError("公演の呼び分けが長すぎます");
    return { ...s, title };
  });
  return write(user, liveId, "songs", async (tx) => {
    const [now, ids] = await Promise.all([readSongs(tx, liveId), orderedIds(tx, liveId)]);
    if (songsVersion(now) !== input.seen) throw new LiveInputError("ほかの画面で曲が変わっています。画面を読み込み直してください");
    if (songs.some((s) => s.outfitId !== null && !ids.includes(s.outfitId))) throw new LiveInputError("衣装が見つかりません");
    const changed = outfitsWithChangedSongs(now, songs).filter((id) => id !== input.check);
    if (changed.length > 0) await tx.liveOutfit.updateMany({ where: { liveId, id: { in: changed } }, data: { songsCheckedAt: null } });
    if (input.check) {
      if (!songs.some((s) => s.outfitId === input.check)) throw new LiveInputError("この衣装の曲がまだありません");
      await tx.liveOutfit.updateMany({ where: { id: input.check, liveId }, data: { songsCheckedAt: new Date() } });
    }
    await writeSongs(tx, liveId, songs);
    return { result: undefined, metadata: { songs: songs.length, checked: input.check ?? null } };
  });
}

/** 「確かめた」を外す (記事の一覧から、その衣装が次の保存で抜ける) */
export function uncheckOutfitSongs(user: ActingUser, liveId: string, outfitId: string): Promise<void> {
  return write(user, liveId, "songs.uncheck", async (tx) => {
    await tx.liveOutfit.updateMany({ where: { id: outfitId, liveId }, data: { songsCheckedAt: null } });
    return { result: undefined, metadata: { outfitId } };
  });
}

/** 衣装 1 着のスケッチの書き込み先。切り抜きの枠はライブ (`Live.sketchCrops`) に置く */
export const outfitSketchStore: SketchStore = {
  kind: "live",
  oneOutfit: true,
  targetType: "LiveOutfit",
  noun: "ライブ",
  inputError: LiveInputError,
  async appendCandidates(tx, id, keys) {
    return tx.$executeRaw`
      UPDATE "LiveOutfit"
      SET "sketchCandidates" = "sketchCandidates" || ${JSON.stringify(keys)}::jsonb,
          "updatedAt" = NOW()
      WHERE id = ${id}
    `;
  },
  async selectIfNone(tx, id, key) {
    const { count } = await tx.liveOutfit.updateMany({ where: { id, sketchKey: null }, data: { sketchKey: key } });
    return count > 0;
  },
  // 参考画像のアップロードはライブに 1 つだけ。衣装ごとには持たない
  readRefs: async () => [],
  findFrames: findOutfitFrameKeys,
  async update(tx, id, data) {
    if (data.sketchKey !== undefined) await tx.liveOutfit.update({ where: { id }, data: { sketchKey: data.sketchKey } });
  },
};

/** スケッチの共通処理に渡す形にする。ほかのライブの衣装なら断る */
export async function outfitSketchOwner(user: ActingUser, live: { id: string; dossierId: string; classification: string; sketchCrops: unknown }, outfitId: string) {
  const row = await withClearance(user.clearance, (tx) =>
    tx.liveOutfit.findFirst({ where: { id: outfitId, liveId: live.id }, select: { id: true, extraSketchPrompt: true, sketchCandidates: true } })
  );
  if (!row) throw new LiveInputError("衣装が見つかりません");
  return { ...row, placeId: live.id, dossierId: live.dossierId, classification: live.classification, sketchRefs: [], sketchCrops: live.sketchCrops };
}

type LiveForSketch = Parameters<typeof outfitSketchOwner>[1];

export async function generateOutfitSketch(user: ActingUser, live: LiveForSketch, outfitId: string, options: GenerateSketchOptions) {
  return generate(outfitSketchStore, user, await outfitSketchOwner(user, live, outfitId), options);
}

export async function selectOutfitSketch(user: ActingUser, live: LiveForSketch, outfitId: string, key: string) {
  return select(outfitSketchStore, user, await outfitSketchOwner(user, live, outfitId), key);
}
