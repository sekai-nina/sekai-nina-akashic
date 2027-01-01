/**
 * 「どこまで済んだか」の表 (docs/look-back-design.md)。種類ごとに、何件あって、どの観点で何件済んだか。
 *
 * 何が並ぶか (重い) は 5 分覚え、印とクリップ (軽い) は開くたびに読む。印を付けた直後でも数が合う。
 */
import { unstable_cache } from "next/cache";
import { textAssetKey, type MaterialSourceKey } from "@/lib/clip-progress/material-items";
import { withClearance, withSession } from "@/lib/db";
import { filterQuery, DEFAULT_FILTER, listHref, MATERIAL_VIEWPOINT, MENTION_BLOGS, NINA_BLOGS, readHref } from "@/lib/look-back/blogs";
import { progressRow, type ProgressItem, type ProgressRow } from "@/lib/look-back/progress";
import { DEFAULT_TALK_FILTER, talkListHref, talkQuery, talkReadHref } from "@/lib/look-back/talks";
import type { WatchGroupKey } from "@/lib/watch/groups";
import { videoQuery, viewingOrder } from "@/lib/watch/marks";
import { groupHref, videoHref, type WatchVideo } from "@/lib/watch/video";
import { doneKey } from "./clip-viewpoints";
import { IS_CLIP } from "./clips";
import { listBlogIds } from "./look-back-blogs";
import { clippedNinaTalkDays, listNinaTalkDays } from "./look-back-talks";
import { listRecordings } from "./live-song-clips";
import { listCountedMaterials, listMarkedMaterials, videoMaterials, type CountedMaterial } from "./material-clip-progress";
import { listWatchVideos } from "./watch-videos";

interface Actor { id: string; clearance: string }

/** 表に出す動画のまとまり (出す順) */
const VIDEO_ROWS: { key: WatchGroupKey; name: string }[] = [
  { key: "hinaai", name: "ひなあい" },
  { key: "madamada", name: "まだまだ" },
  { key: "hinanari", name: "ひななり" },
  { key: "hinachan", name: "日向坂ちゃんねる" },
  { key: "official", name: "公式チャンネル" },
  { key: "tv", name: "外番組" },
  { key: "showroom", name: "SHOWROOM" },
  { key: "insta", name: "インスタライブ" },
  { key: "mv", name: "MV・メイキング・個人PV" },
  { key: "bluray", name: "Blu-ray" },
];
const MORE_ROWS: { key: MaterialSourceKey; name: string; unit: string }[] = [
  { key: "magazine", name: "雑誌", unit: "冊" },
  { key: "radio", name: "ラジオ", unit: "回" },
  { key: "tiktok", name: "TikTok", unit: "本" },
  { key: "instagram", name: "Instagram", unit: "件" },
  { key: "x_official", name: "X 公式", unit: "件" },
];

type CountedVideo = Pick<WatchVideo, "id" | "group" | "clip" | "by"> & { key: string; assets: string[] };
interface CountedShow { id: string; liveId: string; key: string }

/** 見る順に並べた、数えるものの全部。人ごとの印は入れない */
const listCounted = (clearance: string) =>
  unstable_cache(
    async () => {
      const [nina, mention, talks, videos, recordings, more] = await Promise.all([
        listBlogIds(clearance, NINA_BLOGS),
        listBlogIds(clearance, MENTION_BLOGS),
        listNinaTalkDays(clearance),
        listWatchVideos(clearance),
        listRecordings(clearance),
        Promise.all(MORE_ROWS.map((r) => listCountedMaterials(clearance, r.key))),
      ]);
      const keyOf = await withClearance(clearance, (tx) => videoMaterials(tx, [...videos.map((v) => v.id), ...recordings.map((r) => r.id)]));
      const at = (id: string) => { const m = keyOf.get(id); return m ? doneKey(m.sourceKey, m.itemKey) : null; };
      return {
        nina, mention, talks,
        videos: videos.flatMap((v): CountedVideo[] => { const key = at(v.id); return key ? [{ id: v.id, group: v.group, clip: v.clip, by: v.by, key, assets: [v.id, ...(v.same ?? [])] }] : []; }),
        shows: recordings.flatMap((r): CountedShow[] => { const key = at(r.id); return key ? [{ ...r, key }] : []; }),
        more,
      };
    },
    ["look-back-progress", clearance],
    { revalidate: 300 }
  )();

/** `now` は、開いた先の並びを決める時刻 (読み進めても、付けたばかりの印で並びから消えない) */
export async function listProgress(user: Actor & { role: string }, now: number): Promise<ProgressRow[]> {
  const [all, live] = await Promise.all([
    listCounted(user.clearance),
    withSession(user, async (tx) => {
      const viewpoints = await tx.clipViewpoint.findMany({ where: { archivedAt: null }, select: { id: true } });
      const material = await tx.materialClipStatus.findMany({ where: { done: true }, select: { dataSourceKey: true, itemKey: true } });
      const marks = await tx.clipViewpointMark.findMany({ select: { dataSourceKey: true, itemKey: true, viewpointId: true } });
      const clips = await tx.dossierItem.findMany({ where: { assetId: { not: null }, ...IS_CLIP }, distinct: ["assetId"], select: { assetId: true } });
      // 雑誌の誌面や投稿の写真は、言葉もメモも無いまま企画に入れることが多い
      const placed = await tx.dossierItem.findMany({ where: { assetId: { not: null }, kind: "asset_ref" }, distinct: ["assetId"], select: { assetId: true } });
      return { viewpoints: viewpoints.map((v) => v.id), marks: [...material.map((m) => ({ ...m, viewpointId: MATERIAL_VIEWPOINT })), ...marks], clips: new Set(clips.map((c) => c.assetId!)), placed: new Set(placed.map((c) => c.assetId!)), talkDays: await clippedNinaTalkDays(tx, user.clearance) };
    }),
  ]);
  const { viewpoints, clips } = live;
  const done = new Map<string, Set<string>>();
  for (const m of live.marks) {
    const key = doneKey(m.dataSourceKey, m.itemKey);
    done.set(key, (done.get(key) ?? new Set()).add(m.viewpointId));
  }
  // 坂井新奈のトークが無い日でも、印が付いている間は数える (ほかのメンバーのトークだけの日に付けた印を落とさない)
  const ninaDays = new Set(all.talks);
  const talkDays = [...new Set([...all.talks, ...live.marks.filter((m) => m.dataSourceKey === "talk").map((m) => m.itemKey)])].sort();
  const undone = (viewpoint: string) => ({ state: "undone" as const, viewpoint, at: now });

  const blogs = (key: string, name: string, who: string, ids: string[]) =>
    progressRow(
      { key, name, unit: "本", href: listHref({ ...DEFAULT_FILTER, who }) },
      ids.map((id) => ({ id, key: doneKey("blog", textAssetKey(id)), clipped: clips.has(id) })), done, viewpoints,
      (b, v) => readHref(b.id, filterQuery({ ...DEFAULT_FILTER, who, ...undone(v) }))
    );
  const rows = [
    blogs("blog", "坂井新奈のブログ", NINA_BLOGS, all.nina),
    blogs("mention", "新奈の話が出るブログ", MENTION_BLOGS, all.mention),
    progressRow(
      { key: "talk", name: "トーク", unit: "日", href: talkListHref(DEFAULT_TALK_FILTER) },
      talkDays.map((day) => ({ day, key: doneKey("talk", day), clipped: live.talkDays.has(day) })), done, viewpoints,
      (t, v) => !ninaDays.has(t.day) ? `/progress/materials/talk/${t.day}` : talkReadHref(t.day.slice(0, 7), talkQuery({ ...DEFAULT_TALK_FILTER, ...undone(v) }), t.day)
    ),
    ...VIDEO_ROWS.map(({ key, name }) =>
      progressRow({ key, name, unit: "本", href: groupHref(key) }, viewingOrder(all.videos.filter((v) => v.group === key)).map((v) => ({ ...v, clipped: v.assets.some((id) => clips.has(id)) })), done, viewpoints, (v, viewpoint) =>
        videoHref(v, videoQuery(undone(viewpoint)))
      )
    ),
    progressRow(
      { key: "live", name: "ライブ", unit: "公演", href: "/lives" },
      // 動画のある公演は、編集できる人にだけ見せる (listSongClipPlaces と同じ)
      user.role === "viewer" ? [] : all.shows.map((s) => ({ ...s, clipped: clips.has(s.id) })), done, viewpoints,
      (s) => `/lives/${s.liveId}/watch?v=${encodeURIComponent(s.id)}`
    ),
    ...(await Promise.all(
      MORE_ROWS.map(async (r, i) => {
        const href = `/progress/materials/${r.key}`;
        const known = new Set(all.more[i].map((m) => m.itemKey));
        const added = await listMarkedMaterials(user.clearance, r.key, [...new Set(live.marks.filter((m) => m.dataSourceKey === r.key && !known.has(m.itemKey)).map((m) => m.itemKey))]);
        const items = [...all.more[i], ...added].map((m: CountedMaterial): ProgressItem => ({ key: doneKey(r.key, m.itemKey), clipped: m.assets.some((id) => live.placed.has(id)) }));
        return progressRow({ ...r, href }, items, done, viewpoints, () => href);
      })
    )),
  ];
  return rows.filter((r) => r.total > 0);
}
