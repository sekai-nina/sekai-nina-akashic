/**
 * 「どこまで済んだか」の表 (docs/look-back-design.md)。種類ごとに、何件あって、どの観点で何件済んだか。
 *
 * 何が並ぶか (重い) は 5 分覚え、印とクリップ (軽い) は開くたびに読む。印を付けた直後でも数が合う。
 */
import { unstable_cache } from "next/cache";
import { textAssetKey, type MaterialSourceKey } from "@/lib/clip-progress/material-items";
import { withClearance, withSession } from "@/lib/db";
import { filterQuery, DEFAULT_FILTER, listHref, MATERIAL_VIEWPOINT, MENTION_BLOGS, NINA_BLOGS, readHref } from "@/lib/look-back/blogs";
import { MORE_KINDS, moreListHref, moreReadHref, moreTitle } from "@/lib/look-back/more";
import { progressRow, VIDEO_ROWS, type ProgressItem, type ProgressRow } from "@/lib/look-back/progress";
import { DEFAULT_TALK_FILTER, talkDayHref, talkListHref, talkQuery, talkReadHref } from "@/lib/look-back/talks";
import { isLiveVideo } from "@/lib/watch/groups";
import { videoQuery, viewingOrder } from "@/lib/watch/marks";
import { jstDayString } from "@/lib/utils";
import { groupHref, versionsOf, videoHref, type WatchVideo } from "@/lib/watch/video";
import { doneKey } from "./clip-viewpoints";
import { IS_CLIP } from "./clips";
import { listBlogIds } from "./look-back-blogs";
import { addMarkedMore, listCountedMore } from "./look-back-more";
import { clippedNinaTalkDays, listNinaTalkDays } from "./look-back-talks";
import { listRecordings } from "./live-song-clips";
import { listMarkedMaterials, videoMaterials, type VideoMaterial } from "./material-clip-progress";
import { listWatchVideos } from "./watch-videos";

/** 一覧に並ばないのに印が付いている素材を、どの行に数えるか (収集元 → 行) */
const MARKED_ROW = { blog: "mention", hinaai: "hinaai", ninarimashou: "hinanari", hinachan: "hinachan", official_ch: "official", showroom: "showroom", tiktok: "tiktok" } satisfies Partial<Record<MaterialSourceKey, string>>;

interface Actor { id: string; clearance: string }

type CountedVideo = Pick<WatchVideo, "id" | "group" | "clip" | "by"> & VideoMaterial & { assets: string[]; title?: string; date?: string | null };
/** ライブの全編の映像。`liveId` は、曲ごとに見る画面のあるもの */
type CountedShow = { id: string; liveId: string | null } & VideoMaterial;

/** 見る順に並べた、数えるものの全部。人ごとの印は入れない */
const listCounted = (clearance: string) =>
  unstable_cache(
    async () => {
      const [nina, mention, talks, videos, recordings] = await Promise.all([
        listBlogIds(clearance, NINA_BLOGS),
        listBlogIds(clearance, MENTION_BLOGS),
        listNinaTalkDays(clearance),
        listWatchVideos(clearance),
        listRecordings(clearance),
      ]);
      // 曲ごとに切った動画の無いミニライブの映像 (定点カメラなど)。1 本ずつ数える
      const cut = new Set(recordings.map((r) => r.id));
      const whole = videos.filter(isLiveVideo).reverse().flatMap(versionsOf).filter((v) => !cut.has(v.id));
      const shows = [...recordings, ...whole.map((v) => ({ id: v.id, liveId: null }))];
      const keyOf = await withClearance(clearance, (tx) => videoMaterials(tx, [...videos.map((v) => v.id), ...shows.map((r) => r.id)]));
      return {
        nina, mention, talks,
        videos: videos.flatMap((v): CountedVideo[] => { const at = keyOf.get(v.id); return at ? [{ id: v.id, group: v.group, clip: v.clip, by: v.by, ...at, assets: versionsOf(v).flatMap((x) => [x.id, ...(x.same ?? [])]), ...(v.group === "teiten" && { title: v.title, date: v.date }) }] : []; }),
        shows: shows.flatMap((r): CountedShow[] => { const at = keyOf.get(r.id); return at ? [{ ...r, ...at }] : []; }),
      };
    },
    ["look-back-progress-5", clearance],
    { revalidate: 300 }
  )();

/** 数える 1 件と、印の置き場所 */
export interface CountedItem extends ProgressItem {
  sourceKey: string;
  itemKey: string;
  /** クリップが付きうる素材。1 つ目が、開く素材 */
  assets: string[];
  title?: string;
  date?: string | null;
  /** その観点でまだのものだけを順に見る URL */
  open: (viewpoint: string) => string;
}
type CountedRow = Pick<ProgressRow, "key" | "name" | "unit" | "href"> & { items: CountedItem[] };
type Viewer = Actor & { role: string };

/** 種類ごとに、数えるものの全部。「続き」の表もふぃたんもこれを数える。`now` は、開いた先の並びを決める時刻 (読み進めても、付けたばかりの印で並びから消えない) */
async function collect(user: Viewer, now: number): Promise<{ rows: CountedRow[]; done: Map<string, Set<string>>; viewpoints: string[] }> {
  const [all, more, live] = await Promise.all([
    listCounted(user.clearance),
    listCountedMore(user.clearance),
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
  const item = (sourceKey: string, itemKey: string, assets: string[], clipped: boolean, open: CountedItem["open"], more: Pick<CountedItem, "title" | "date"> = {}): CountedItem =>
    ({ key: doneKey(sourceKey, itemKey), sourceKey, itemKey, assets, clipped, open, ...more });
  const hasClip = (assets: string[]) => assets.some((id) => clips.has(id));

  const blogs = (key: string, name: string, who: string, ids: string[]): CountedRow => ({
    key, name, unit: "本", href: listHref({ ...DEFAULT_FILTER, who }),
    items: ids.map((id) => item("blog", textAssetKey(id), [id], clips.has(id), (v) => readHref(id, filterQuery({ ...DEFAULT_FILTER, who, ...undone(v) })))),
  });
  const rows: CountedRow[] = [
    blogs("blog", "坂井新奈のブログ", NINA_BLOGS, all.nina),
    blogs("mention", "新奈の話が出るブログ", MENTION_BLOGS, all.mention),
    {
      key: "talk", name: "トーク", unit: "日", href: talkListHref(DEFAULT_TALK_FILTER),
      items: talkDays.map((day) => item("talk", day, [], live.talkDays.has(day), (v) => !ninaDays.has(day) ? talkDayHref(day) : talkReadHref(day.slice(0, 7), talkQuery({ ...DEFAULT_TALK_FILTER, ...undone(v) }), day), { title: `トーク ${day}`, date: day })),
    },
    ...VIDEO_ROWS.map(({ key, name }): CountedRow => ({
      key, name, unit: "本", href: groupHref(key),
      items: viewingOrder(all.videos.filter((v) => v.group === key)).map((v) => item(v.sourceKey, v.itemKey, v.assets, hasClip(v.assets), (viewpoint) => videoHref(v, videoQuery(undone(viewpoint))), { title: v.title, date: v.date })),
    })),
    {
      key: "live", name: "ライブ", unit: "本", href: "/lives",
      // ライブの映像は、編集できる人にだけ見せる (listSongClipPlaces と同じ)
      items: user.role === "viewer" ? [] : all.shows.map((s) => item(s.sourceKey, s.itemKey, [s.id], clips.has(s.id), () => (s.liveId ? `/lives/${s.liveId}/watch?v=${encodeURIComponent(s.id)}` : videoHref({ group: "minilive", id: s.id })))),
    },
    ...(await Promise.all(
      MORE_KINDS.map(async (r): Promise<CountedRow> => ({
        ...r, href: moreListHref(r.key),
        items: (await addMarkedMore(user.clearance, r.key, more[r.key], live.marks.filter((m) => m.dataSourceKey === r.key).map((m) => m.itemKey)))
          .map((m) => item(r.key, m.itemKey, m.assets, m.assets.some((id) => live.placed.has(id)), () => moreReadHref(r.key, m.itemKey), { title: moreTitle(r.key, m.title), date: m.itemDate })),
      }))
    )),
  ];
  // 名前の出ないブログや、動画のページに並べていない動画にも、素材の画面から印を付けられる。印がある間だけ数える
  const counted = new Set([...rows.flatMap((r) => r.items.map((i) => i.key)), ...all.shows.map((s) => doneKey(s.sourceKey, s.itemKey))]);
  await Promise.all(
    (Object.keys(MARKED_ROW) as (keyof typeof MARKED_ROW)[]).map(async (source) => {
      const keys = [...new Set(live.marks.filter((m) => m.dataSourceKey === source && !counted.has(doneKey(source, m.itemKey))).map((m) => m.itemKey))];
      const row = rows.find((r) => r.key === MARKED_ROW[source]);
      if (!row || keys.length === 0) return;
      for (const m of await listMarkedMaterials(user.clearance, source, keys)) {
        row.items.push(item(source, m.itemKey, m.assets, hasClip(m.assets), () => (m.assets[0] ? `/assets/${m.assets[0]}` : row.href), { title: m.title, date: m.itemDate }));
      }
    })
  );
  return { rows, done, viewpoints };
}

export async function listProgress(user: Viewer, now: number): Promise<ProgressRow[]> {
  const { rows, done, viewpoints } = await collect(user, now);
  return rows.filter((r) => r.items.length > 0).map(({ items, ...row }) => progressRow(row, items, done, viewpoints, (i, v) => i.open(v)));
}

/** ふぃたんが 1 件ずつ読む形。日付の新しい順 */
export interface ProgressEntry { sourceKey: string; itemKey: string; asset: { id: string; title: string; kind: string; canonicalDate: Date | null } | null; title: string; date: string | null; done: boolean; clipped: boolean }

/** 「続き」の表の 1 行 (`ProgressRow.key`) の中身。済みは `viewpoint` の観点で見る */
export async function listProgressEntries(user: Viewer, rowKey: string, viewpoint: string): Promise<ProgressEntry[]> {
  const { rows, done } = await collect(user, 0);
  const items = rows.find((r) => r.key === rowKey)?.items ?? [];
  const ids = items.flatMap((i) => i.assets[0] ?? []);
  const assets = ids.length === 0 ? [] : await withClearance(user.clearance, (tx) => tx.asset.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, kind: true, canonicalDate: true } }));
  const byId = new Map(assets.map((a) => [a.id, a]));
  return items
    .map((i): ProgressEntry => {
      const asset = byId.get(i.assets[0]);
      return {
        sourceKey: i.sourceKey, itemKey: i.itemKey, asset: asset ?? null,
        title: i.title ?? asset?.title ?? "", date: i.date ?? (asset?.canonicalDate ? jstDayString(asset.canonicalDate) : null),
        done: !!done.get(i.key)?.has(viewpoint), clipped: i.clipped,
      };
    })
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.itemKey.localeCompare(b.itemKey));
}
