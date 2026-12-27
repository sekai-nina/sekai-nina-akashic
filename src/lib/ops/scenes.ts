import * as z from "zod";
import { withSession } from "@/lib/db";
import type { TransactionClient } from "@/lib/db";
import { toDateOnlyString } from "@/lib/domain/coverage";
import { getVideoScenes, listSceneVideos, requestSceneTask, SCENE_PAGE_SIZE, SceneInputError } from "@/lib/domain/video-scenes";
import { SCENE_LABELS } from "@/lib/video-scenes/labels";
import { ExportRange, MAX_EXPORT_SECONDS, SceneManifest, sceneTime, type VideoScenesView } from "@/lib/video-scenes/policy";
import { SCENE_VIDEO_KIND_LABELS, SCENE_VIDEO_KINDS } from "@/lib/video-scenes/filters";
import { assertSeen, defineOp, ID, OpError, titleLines, type CardDraft, type CardResult, type OpContext, type OpUser } from "./define";
import { noteAsset } from "./read";
import { audit, WRITERS } from "./write";

/**
 * 動画の場面 (docs/fitan-pane-design.md の 16)。
 *
 * - 場面に分ける・範囲を書き出すのは、sekai の常駐の処理が長い時間動くので確認カード
 * - 切り抜き 1 本の「坂井新奈は写っていない」は、印を置くだけなので、すぐ変えて戻せる
 */
const SCENES_SHOWN = 50;
const href = (id: string) => `/video-scenes/${id}`;
const statusOf = (s: string | undefined) => (s && s in SCENE_LABELS ? SCENE_LABELS[s as "queued"] : SCENE_LABELS.none);
const guard = <T>(p: Promise<T>): Promise<T> =>
  p.catch((e: unknown) => {
    throw e instanceof SceneInputError ? new OpError(e.message) : e;
  });

export const listSceneVideosOp = defineOp({
  name: "scene.listVideos",
  tool: "list_scene_videos",
  label: "場面に分けた動画の一覧を見る",
  risk: "read",
  roles: WRITERS,
  area: "scene",
  step: "動画の場面の一覧を見ています",
  description: `坂井新奈の動画と、場面に分けたか (status) の一覧を新しい順に返す (1 ページ 25 本)。kind: ${SCENE_VIDEO_KINDS.map((k) => `${k}=${SCENE_VIDEO_KIND_LABELS[k]}`).join("・")}。題名で 1 本を探すなら search_assets (kinds: video) を使う。`,
  input: z.object({ kind: z.enum(SCENE_VIDEO_KINDS).optional(), page: z.number().int().min(1).max(50).default(1) }),
  async run({ user, seen }, i) {
    const rows = await listSceneVideos(user.clearance, i.page, { kind: i.kind ?? null, length: null, sort: "new" });
    for (const a of rows) noteAsset(seen, { ...a, kind: "video" });
    return {
      page: i.page,
      more: rows.length === SCENE_PAGE_SIZE,
      items: rows.map((a) => ({ id: a.id, title: a.title, date: toDateOnlyString(a.canonicalDate), length: a.durationSec === null ? null : sceneTime(a.durationSec), status: statusOf(a.videoSceneTasks[0]?.status) })),
    };
  },
});

async function readScenes(user: OpUser, id: string): Promise<VideoScenesView> {
  const v = await getVideoScenes(user.clearance, id);
  if (!v) throw new OpError("その動画は見つからないか、元のファイルが Google Drive に無いので、場面に分けられません");
  return v;
}

export const readScenesOp = defineOp({
  name: "scene.read",
  tool: "read_video_scenes",
  label: "動画の場面を見る",
  risk: "read",
  roles: WRITERS,
  area: "scene",
  step: "動画の場面を見ています",
  description: "動画 1 本の、坂井新奈が出ている場面 (何分何秒から何分何秒まで) と、書き出した範囲を返す。clipId は切り抜き 1 本の ID、ninaAbsent は「写っていない」の印。まだ分けていなければ status が「未生成」。場面は 50 ずつで、page で続きを読む。",
  input: z.object({ assetId: ID, page: z.number().int().min(1).max(20).default(1) }),
  async run({ user, seen }, i) {
    const v = await readScenes(user, i.assetId);
    const ids = v.scenes.flatMap((s) => (s.video ? [s.video.id] : []));
    const [asset, absent] = await withSession(user, async (tx) => [
      await tx.asset.findUniqueOrThrow({ where: { id: i.assetId }, select: { id: true, title: true, kind: true, canonicalDate: true } }),
      new Set((await tx.videoSceneFile.findMany({ where: { id: { in: ids }, ninaAbsentAt: { not: null } }, select: { id: true } })).map((f) => f.id)),
    ]);
    noteAsset(seen, asset);
    const from = (i.page - 1) * SCENES_SHOWN;
    for (const [n, s] of v.scenes.entries()) if (s.video) seen.scenes.set(s.video.id, { title: `「${asset.title}」の場面 ${n + 1}（${sceneTime(s.start)}〜${sceneTime(s.end)}）` });
    return {
      title: asset.title,
      status: statusOf(v.task?.status),
      ...(v.task?.error ? { error: v.task.error } : {}),
      length: v.duration === null ? null : sceneTime(v.duration),
      total: v.scenes.length,
      scenes: v.scenes.slice(from, from + SCENES_SHOWN).map((s, n) => ({ no: from + n + 1, from: sceneTime(s.start), to: sceneTime(s.end), ...(s.video ? { clipId: s.video.id, ...(absent.has(s.video.id) ? { ninaAbsent: true } : {}) } : {}) })),
      exports: v.exports.map((e) => ({ from: sceneTime(e.start), to: sceneTime(e.end), status: statusOf(e.status) })),
      screen: href(i.assetId),
    };
  },
});

// ---------- 場面に分ける・範囲を書き出す ----------

const CUT_INPUT = z
  .object({
    assetIds: z.array(ID).min(1).max(5).transform((ids) => [...new Set(ids)]),
    start: z.number().min(0).max(86_400).optional().describe("書き出す範囲の始め (秒)"),
    end: z.number().min(0).max(86_400).optional().describe("書き出す範囲の終わり (秒)"),
  })
  .refine((i) => (i.start === undefined) === (i.end === undefined), "start と end は両方渡すか、両方省いてください")
  .refine((i) => i.start === undefined || i.assetIds.length === 1, "範囲の書き出しは、動画 1 本ずつです");

/** 同じ依頼がもう動いているか済んでいれば、もう一度は動かさない (画面のボタンと同じ) */
async function pending(ctx: OpContext, i: z.output<typeof CUT_INPUT>) {
  assertSeen(ctx, "assets", i.assetIds);
  const range = i.start === undefined ? null : ExportRange.safeParse({ start: Math.round(i.start * 10) / 10, end: Math.round(i.end! * 10) / 10 });
  if (range && !range.success) throw new OpError(range.error.issues[0].message);
  const views = await Promise.all(i.assetIds.map((id) => readScenes(ctx.user, id)));
  if (range && views[0].duration !== null && range.data.end > views[0].duration) throw new OpError(`この動画の長さは ${sceneTime(views[0].duration)} です。その中の範囲にしてください`);
  // 書き出しの一覧は新しい 20 件だけなので、同じ範囲があるかは直接見る
  const done = range && (await withSession(ctx.user, (tx) => tx.videoSceneTask.findFirst({ where: { assetId: i.assetIds[0], kind: "export", startSec: range.data.start, endSec: range.data.end }, orderBy: { createdAt: "desc" }, select: { status: true } })));
  const statusFor = (v: VideoScenesView) => (range ? done?.status : v.task?.status);
  const todo = views.filter((v) => [undefined, "failed"].includes(statusFor(v)));
  const skipped = views.filter((v) => !todo.includes(v)).map((v) => `「${v.asset.title}」は、もう${statusOf(statusFor(v))}です`);
  if (!todo.length) throw new OpError(`${skipped.join("。")}。${href(i.assetIds[0])} で見られます`);
  return { range: range?.data ?? null, todo, skipped };
}

export const cutScenesOp = defineOp({
  name: "scene.cut",
  tool: "prepare_video_scenes",
  label: "動画を場面に分ける・範囲を書き出す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["cut"],
  area: "scene",
  step: "動画の場面を確かめています",
  description:
    "動画から坂井新奈が出ている場面を探して切り抜く確認カードを出す (5 本まで)。「1:20 から 1:45 を切り出して」のように範囲を言われたら start・end (秒) を入れ、その範囲を 1 本の動画として書き出すカードにする" +
    ` (${MAX_EXPORT_SECONDS} 秒まで)。言われていない範囲を自分で決めない。場面の時刻を使うなら、先に read_video_scenes で読む。`,
  input: CUT_INPUT,
  async prepare(ctx, i): Promise<CardDraft> {
    const { range, todo, skipped } = await pending(ctx, i);
    const titles = todo.map((v) => v.asset.title || "(題名なし)");
    return {
      title: range ? `${sceneTime(range.start)}〜${sceneTime(range.end)} を動画に書き出しますか？` : `動画 ${todo.length} 本を場面に分けますか？`,
      button: range ? "書き出す" : `${todo.length} 本を分ける`,
      rows: [
        { label: "動画", lines: titles, strong: true },
        ...(range ? [{ label: "範囲", lines: [`${sceneTime(range.start)} から ${sceneTime(range.end)} まで（${Math.round((range.end - range.start) * 10) / 10} 秒）`], strong: true }] : []),
        ...(skipped.length ? [{ label: "飛ばすもの", lines: skipped }] : []),
        { label: "かかる時間", lines: [range ? "順番が来てから数分" : "順番が来てから、長い動画は 1〜2 時間"] },
      ],
      note: "sekai（処理用のパソコン）が動きます。AI の費用はかかりません。頼んだあとで取り消すボタンはありません。",
      href: href(todo[0].asset.id),
      state: { ids: todo.map((v) => v.asset.id), range },
    };
  },
  async execute(ctx, _i, draft): Promise<CardResult> {
    const { ids, range } = draft.state as { ids: string[]; range: { start: number; end: number } | null };
    for (const id of ids) await guard(requestSceneTask(ctx.user, id, range ?? undefined));
    return { title: range ? "書き出しを頼みました" : `${ids.length} 本を頼みました`, rows: draft.rows.filter((r) => ["動画", "範囲"].includes(r.label)), note: "できたら、動画の場面の画面に出ます。", links: ids.map((id, n) => ({ label: ids.length > 1 ? `${n + 1} 本目を見る` : "動画の場面を見る", href: href(id) })), href: href(ids[0]) };
  },
});

// ---------- 切り抜き 1 本の印 ----------

const ABSENT_INPUT = z.object({ clipIds: z.array(ID).min(1).max(50).transform((ids) => [...new Set(ids)]), absent: z.boolean() });

/** 「〇〇」の 1:20〜1:45。押したときに作り直しても同じ文になるよう、DB から作る */
async function clipFiles(tx: TransactionClient, ids: readonly string[]) {
  const files = await tx.videoSceneFile.findMany({
    where: { id: { in: [...ids] }, mimeType: "video/mp4" },
    select: { id: true, ninaAbsentAt: true, ninaAbsentById: true, task: { select: { assetId: true, result: true, asset: { select: { title: true } } } } },
    orderBy: { id: "asc" },
  });
  if (files.length !== ids.length) throw new OpError("もう無い切り抜きが混ざっています。read_video_scenes で読み直してください");
  return files.map(({ task, ...f }) => {
    const m = SceneManifest.safeParse(task.result);
    const s = m.success ? m.data.scenes.find((x) => x.videoFileId === f.id) : undefined;
    return { ...f, assetId: task.assetId, name: `「${task.asset.title || "題名なし"}」${s ? `の ${sceneTime(s.start)}〜${sceneTime(s.end)}` : "の切り抜き"}` };
  });
}

const AbsentSaved = z.object({ absent: z.boolean(), rows: z.array(z.object({ id: z.string(), at: z.string().nullable(), byId: z.string().nullable() })) });

export const setSceneAbsentOp = defineOp({
  name: "scene.setAbsent",
  tool: "set_scene_clip_absent",
  label: "切り抜き 1 本に、坂井新奈が写っていない印を付ける・外す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["appear"],
  about: "scene",
  area: "scene",
  step: "切り抜きに印を付けています",
  description: "動画から切り抜いた 1 本ごとに「坂井新奈は写っていない」の印を付ける (absent: true)・外す (false)。印のある切り抜きはギャラリーに出ない。動画全体に付けるなら set_nina_appearance。頼んだ人が場面を言ったときだけ使い、写っているかを自分で判断しない。",
  input: ABSENT_INPUT,
  count: (i) => i.clipIds.length,
  async bulk(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "scenes", i.clipIds);
    const names = (await withSession(ctx.user, (tx) => clipFiles(tx, i.clipIds))).map((f) => f.name);
    return {
      title: `切り抜き ${i.clipIds.length} 本を「写っていない」${i.absent ? "にしますか" : "から戻しますか"}？`,
      button: `${i.clipIds.length} 本変える`,
      rows: [{ label: "切り抜き", lines: titleLines(names), strong: true }],
      note: "押したあとも「元に戻す」で戻せます。",
      href: "/gallery",
      state: { ids: i.clipIds },
    };
  },
  async run(ctx, i) {
    assertSeen(ctx, "scenes", i.clipIds);
    const changed = await withSession(ctx.user, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "VideoSceneFile" WHERE id = ANY(${i.clipIds}) ORDER BY id FOR UPDATE`;
      const rows = (await clipFiles(tx, i.clipIds)).filter((f) => !!f.ninaAbsentAt !== i.absent);
      if (!rows.length) return 0;
      await tx.videoSceneFile.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: i.absent ? { ninaAbsentAt: new Date(), ninaAbsentById: ctx.user.id } : { ninaAbsentAt: null, ninaAbsentById: null } });
      const name = rows.length === 1 ? rows[0].name : `切り抜き ${rows.length} 本`;
      await ctx.record(tx, {
        summary: `${name}を「坂井新奈は写っていない」${i.absent ? "にしました" : "から戻しました"}`,
        href: href(rows[0].assetId),
        count: rows.length,
        after: { absent: i.absent, rows: rows.map((r) => ({ id: r.id, at: r.ninaAbsentAt?.toISOString() ?? null, byId: r.ninaAbsentById })) } satisfies z.infer<typeof AbsentSaved>,
      });
      await audit(tx, ctx, "scene_clip.nina_absent", "VideoSceneFile", rows[0].id, { ids: rows.map((r) => r.id), absent: i.absent });
      return rows.length;
    });
    return { ok: true, changed, ...(changed ? {} : { note: "もう、そのとおりになっています" }) };
  },
  async undo(tx, _user, saved) {
    const s = AbsentSaved.parse(saved.after);
    const ids = s.rows.map((r) => r.id);
    await tx.$queryRaw`SELECT id FROM "VideoSceneFile" WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
    const same = await tx.videoSceneFile.count({ where: { id: { in: ids }, ninaAbsentAt: s.absent ? { not: null } : null } });
    if (same !== ids.length) throw new OpError("そのあとで印が変わったか、場面を分け直したので戻せません");
    for (const r of s.rows) await tx.videoSceneFile.update({ where: { id: r.id }, data: { ninaAbsentAt: r.at ? new Date(r.at) : null, ninaAbsentById: r.byId } });
  },
});
