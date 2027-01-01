/**
 * 動画のページ (`/watch`) に並べる動画 (docs/watch-design.md)。
 *
 * まとまりの判定は `placeVideo` (純粋関数)。ここは、当たりうる素材を閲覧者の RLS を通して 1 回で引き、
 * 重なりを除いて並べるだけ。返すのは YouTube と Drive の番号までで、動画も YouTube の画像も Vercel を通らない。
 */
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { Prisma } from "@prisma/client";
import { withClearance, type TransactionClient } from "@/lib/db";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { SHOWS } from "@/lib/progress/shows";
import { toJstDateOnly, toJstDateTimeLocal } from "@/lib/utils";
import { CHANNELS, isLiveVideo, placeVideo, SITE_PUBLISHER, TAGGED_GROUPS, TIKTOK, WATCH_GROUPS, youtubeOf, type WatchGroupKey, type WatchSource } from "@/lib/watch/groups";
import { TEITEN_CUTS, TEITEN_WORDS, teitenOf } from "@/lib/watch/teiten";
import { liveOfMini, MINI_LIVE_CUTS, MINI_LIVE_WORDS, miniLiveOf, miniLiveTitle, type MiniLiveRecord } from "@/lib/watch/mini-live";
import { findVideo, versionsOf, videoHref, type WatchVideo } from "@/lib/watch/video";
import { signPlaybackUrl } from "@/lib/r2/videos";
import { liveOfRecording } from "./live-song-clips";

/** Drive に写した YouTube の動画の、出典の名前。並べずに、非公開になった動画の代わりと長さに使う */
const COPY_PUBLISHER = "YouTube";
/** 題から探す言葉。LIKE は RLS の下で索引が使えないので、PGroonga の `&@` で引く */
const WORDS = [...Object.values(SHOWS).map((s) => s.titleMarker), "MUSIC VIDEO", "個人PV", "SHOWROOM", "video 20", "insta_nitan", "インスタライブ", "Instagram Live", ...TEITEN_WORDS, ...MINI_LIVE_WORDS];

interface Row {
  id: string;
  title: string;
  canonicalDate: Date | null;
  createdAt: Date;
  durationSec: number | null;
  storageKey: string | null;
  playbackKey: string | null;
  thumbnailUrl: string | null;
  tags: string[] | null;
  sources: WatchSource[] | null;
  nina: boolean;
}

/** YouTube の側で見られなくなった印 (`pnpm cli:watch-marks` が付ける) */
const isGone = (sources: WatchSource[]) => sources.some((s) => (s.metadata as { youtubeGone?: unknown } | null)?.youtubeGone === true);

/** YouTube より、手元に保存した版を先に流す印 (`pnpm cli:watch-marks --saved` が付ける) */
const playsSaved = (sources: WatchSource[]) => sources.some((s) => (s.metadata as { playSaved?: unknown } | null)?.playSaved === true);

/** 配信の時刻。日付だけのもの (UTC か JST の 0 時ちょうど) には無い */
function timeOf(d: Date | null): string | null {
  const time = d && d.getTime() % 86_400_000 !== 0 ? toJstDateTimeLocal(d).slice(11) : null;
  return time === "00:00" ? null : time;
}

const byNewest = (a: { at: number }, b: { at: number }) => b.at - a.at;

/** 登録してあるミニライブ。古い順 */
async function listMiniLives(tx: TransactionClient): Promise<MiniLiveRecord[]> {
  const rows = await tx.live.findMany({ where: { name: { contains: "ミニライブ" } }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, performances: { orderBy: { date: "asc" }, take: 1, select: { date: true } } } });
  return rows.map((l) => ({ id: l.id, name: l.name, date: l.performances[0]?.date ?? null }));
}

const titleHas = (words: string[]) => Prisma.join(words.map((w) => Prisma.sql`title &@ ${w}`), " OR ");
const WITH_NINA = Prisma.sql`(a."mentionsNina" OR EXISTS (SELECT 1 FROM "AssetEntity" ne WHERE ne."assetId" = a.id AND ne."entityId" = ${NINA_ENTITY_ID}))`;

/** 当たりうる素材 (`hit` は素材の番号を返す SELECT) を、並べる形にする */
async function videosIn(clearance: string, hit: Prisma.Sql): Promise<WatchVideo[]> {
  const [rows, lives] = await withClearance(clearance, async (tx) => [
    await tx.$queryRaw<Row[]>`
      WITH hit AS (${hit})
      SELECT a.id, a.title, a."canonicalDate", a."createdAt", a."durationSec", a."thumbnailUrl", a."playbackKey", ${WITH_NINA} AS nina,
        CASE WHEN a."storageProvider" = 'gdrive' THEN a."storageKey" END AS "storageKey",
        (SELECT array_agg(e."canonicalName") FROM "AssetEntity" ae JOIN "Entity" e ON e.id = ae."entityId"
          WHERE ae."assetId" = a.id AND e.type = 'tag') AS tags,
        (SELECT json_agg(json_build_object('url', s.url, 'publisher', s.publisher, 'metadata', s.metadata)) FROM "SourceRecord" s
          WHERE s."assetId" = a.id) AS sources
      FROM hit JOIN "Asset" a ON a.id = hit.id
      WHERE a.kind = 'video'
    `,
    await listMiniLives(tx),
  ] as const);
  return arrange(rows, lives);
}

/** 全部の動画。まとまりごとに、新しい順 (日付の無いものは最後) */
export const listWatchVideos = cache((clearance: string): Promise<WatchVideo[]> => {
  const tags = [...TAGGED_GROUPS.map((g) => g.tag), ...Object.keys(CHANNELS)];
  const publishers = [...Object.keys(CHANNELS), COPY_PUBLISHER];
  return videosIn(
    clearance,
    Prisma.sql`
      SELECT id FROM "Asset" WHERE ${titleHas(WORDS)}
      UNION
      SELECT ae."assetId" FROM "AssetEntity" ae JOIN "Entity" e ON e.id = ae."entityId"
      WHERE e.type = 'tag' AND e."canonicalName" IN (${Prisma.join(tags)})
      UNION
      SELECT "assetId" FROM "SourceRecord" WHERE publisher IN (${Prisma.join(publishers)})
      UNION
      SELECT a.id FROM "Asset" a JOIN "SourceRecord" s ON s."assetId" = a.id
      WHERE a.title &@ 'メイキング' AND s.publisher = ${SITE_PUBLISHER}
      UNION
      SELECT a.id FROM "SourceRecord" s JOIN "Asset" a ON a.id = s."assetId" WHERE s.publisher = ${TIKTOK} AND ${WITH_NINA}
    `
  );
});

/** この人に見せる動画。ライブの映像は、曲ごとの動画と同じく編集できる人にだけ (viewer には有ることも見せない) */
export async function listVideosFor(user: { role: string; clearance: string }): Promise<WatchVideo[]> {
  const all = await listWatchVideos(user.clearance);
  return user.role === "viewer" ? all.filter((v) => !isLiveVideo(v)) : all;
}

/** ミニライブの全編の映像だけ。ライブの画面で使う (番組の全部を引かない) */
export async function listMiniLiveVideos(user: { role: string; clearance: string }): Promise<WatchVideo[]> {
  if (user.role === "viewer") return [];
  return (await videosIn(user.clearance, Prisma.sql`SELECT id FROM "Asset" WHERE ${titleHas(MINI_LIVE_WORDS)}`)).filter(isLiveVideo);
}

/** 並べる形に直す。テストのために分けてある */
export function arrange(rows: Row[], lives: readonly MiniLiveRecord[] = []): WatchVideo[] {
  const copies = new Map<string, { drive: string; sec: number | null }>();
  for (const r of rows) {
    const yt = r.sources?.some((s) => s.publisher === COPY_PUBLISHER) && r.storageKey ? youtubeOf(r.sources) : null;
    if (yt) copies.set(yt, { drive: r.storageKey!, sec: r.durationSec });
  }

  const placed = rows.flatMap((r) => {
    const sources = r.sources ?? [];
    const place = placeVideo({ ...r, tags: r.tags ?? [], sources });
    if (!place) return [];
    const yt = youtubeOf(sources);
    const copy = yt ? copies.get(yt) : undefined;
    const drive = r.storageKey ?? copy?.drive ?? null;
    const official = place.group === "hinachan" || place.group === "official" || place.group === "mv";
    const gone = !!yt && isGone(sources);
    if (!drive && !yt) return [];
    const teiten = place.group === "teiten" ? teitenOf(r.title, r.canonicalDate) : null;
    const mini = place.group === "minilive" ? miniLiveOf(r.title, r.canonicalDate, r.tags ?? []) : null;
    const live = mini && liveOfMini(mini, lives);
    const day = teiten?.date ?? mini?.date;
    const saved = !!yt && !gone && !!drive && playsSaved(sources);
    const video: WatchVideo = {
      id: r.id,
      group: place.group,
      title: mini ? (live?.name ?? miniLiveTitle(mini)) : place.title,
      no: place.no,
      // ふつうの映像はライブの日、定点と解説付きは配信された日
      date: mini?.cut === "full" && live?.date ? live.date : (day ?? toJstDateOnly(r.canonicalDate)),
      time: place.group === "insta" ? timeOf(r.canonicalDate) : null,
      sec: r.durationSec || copy?.sec || null,
      disc: place.disc,
      thumb: r.thumbnailUrl ?? (yt && !gone ? `https://i.ytimg.com/vi/${yt}/hqdefault.jpg` : null),
      yt,
      drive,
      // 公式の動画は YouTube で見る (続きから・自動で次へが効く)。ほかと、保存した版を流す印のあるものは手元の Drive
      by: yt && !gone && !saved && (official || !drive) ? "youtube" : r.playbackKey && drive ? "file" : drive ? "drive" : null,
      ...(saved && { saved }),
      clip: place.clip,
      ...(teiten && { cut: TEITEN_CUTS[teiten.cut] }),
      ...(mini && { cut: MINI_LIVE_CUTS[mini.cut] }),
      ...(live && { live: live.id }),
    };
    // 日付の無いものは、日付のあるものの後ろに、入れた順で
    const at = day ? Date.parse(day) : (r.canonicalDate?.getTime() ?? r.createdAt.getTime() - 1e13);
    return [{ video, row: teiten?.key ?? (mini && (live?.id ?? mini.single?.toString() ?? mini.date)), at, machine: / video \d{4}-/.test(r.title) }];
  });

  const out: WatchVideo[] = [];
  for (const { key } of WATCH_GROUPS) {
    const own = placed.filter((p) => p.video.group === key).sort((a, b) => byNewest(a, b) || (b.video.no ?? 0) - (a.video.no ?? 0) || (a.video.id < b.video.id ? -1 : 1));
    out.push(...numbered(inRows(dropCopies(key, own)).map((p) => p.video)));
  }
  return out;
}

/** 録画の日付は、配信した日の前後にずれることがある。無いものは長さだけで比べる */
const isNear = (a: string | null, b: string | null) => !a || !b || Math.abs(Date.parse(a) - Date.parse(b)) <= 3 * 86_400_000;

/** 同じ動画を 2 回並べない。YouTube は番号で、インスタライブの別の録画は、日が近く長さが同じ (1 秒以内) もの */
function dropCopies<T extends { video: WatchVideo; machine: boolean }>(group: WatchGroupKey, items: T[]): T[] {
  const kept: T[] = [];
  const first = group === "insta" ? [...items].sort((a, b) => Number(b.machine) - Number(a.machine)) : items;
  for (const p of first) {
    const same = kept.find(
      ({ video: v }) => (v.yt && v.yt === p.video.yt) || (group === "insta" && v.sec && p.video.sec && Math.abs(v.sec - p.video.sec) < 1 && isNear(v.date, p.video.date))
    );
    if (same) same.video.same = [...(same.video.same ?? []), p.video.id];
    else kept.push(p);
  }
  return items.filter((p) => kept.includes(p));
}

const CUTS = [...Object.values(TEITEN_CUTS), ...Object.values(MINI_LIVE_CUTS)];
/** ミーグリの定点は 1 日、ミニライブは 1 つのライブを 1 行に。`CUTS` の順で 1 つ目を先にし、ほかは `others` に入れる */
function inRows<T extends { video: WatchVideo; row: string | null }>(items: T[]): T[] {
  const rows = Map.groupBy(items.filter((p) => p.row), (p) => p.row!);
  return items.flatMap((p) => {
    if (!p.row) return [p];
    const all = rows.get(p.row)!;
    if (all[0] !== p) return [];
    const [first, ...others] = all.map((x) => x.video).sort((a, b) => CUTS.indexOf(a.cut!) - CUTS.indexOf(b.cut!));
    // 同じ切り取り方が 2 本あれば、選べるように番号を付ける
    for (const cut of CUTS) {
      const same = [first, ...others].filter((v) => v.cut === cut);
      if (same.length > 1) same.forEach((v, i) => (v.cut = `${cut}（${i + 1}）`));
    }
    // 絵の無い方でも、同じ行の絵を出す
    const thumb = first.thumb ?? others.find((v) => v.thumb)?.thumb ?? null;
    return [{ ...p, video: others.length > 0 ? { ...first, thumb, others } : first }];
  });
}

/** 日も題も同じものが並ぶと選べないので、番号を付ける (1 つの出演を分けて録ったものなど) */
function numbered(videos: WatchVideo[]): WatchVideo[] {
  const key = (v: WatchVideo) => `${v.date}\n${v.time}\n${v.title}`;
  const total = new Map<string, number>();
  for (const v of videos) total.set(key(v), (total.get(key(v)) ?? 0) + 1);
  const left = new Map(total);
  return videos.map((v) => {
    const k = key(v);
    if (v.no !== null || total.get(k) === 1) return v;
    const n = left.get(k)!;
    left.set(k, n - 1);
    return { ...v, title: `${v.title}（${n}）` };
  });
}

/** Blu-ray の盤 → 同じライブを曲ごとに見返す画面。盤とライブは、同じイベントのエンティティでつながっている */
export async function livesOfDiscs(clearance: string, assetIds: string[]): Promise<Record<string, string>> {
  if (assetIds.length === 0) return {};
  const lives = await withClearance(clearance, (tx) =>
    tx.live.findMany({
      where: { entity: { assets: { some: { assetId: { in: assetIds } } } } },
      select: { id: true, entity: { select: { assets: { where: { assetId: { in: assetIds } }, select: { assetId: true } } } } },
    })
  );
  return Object.fromEntries(lives.flatMap((l) => (l.entity?.assets ?? []).map((a) => [a.assetId, l.id])));
}

/** 再生する Drive のファイル。動画でない素材・見えない素材は null */
export async function watchDriveFile(clearance: string, assetId: string): Promise<string | null> {
  const asset = await withClearance(clearance, (tx) =>
    tx.asset.findUnique({ where: { id: assetId }, select: { kind: true, storageProvider: true, storageKey: true, sourceRecords: { select: { url: true } } } })
  );
  if (asset?.kind !== "video") return null;
  if (asset.storageProvider === "gdrive" && asset.storageKey) return asset.storageKey;
  // 非公開になった YouTube の動画。手元の写しは、一覧と同じ規則で探す
  return youtubeOf(asset.sourceRecords.map((s) => ({ ...s, publisher: null }))) ? ((await listWatchVideos(clearance)).flatMap(versionsOf).find((v) => v.id === assetId)?.drive ?? null) : null;
}

/** R2 の再生用コピーの期限つき URL。動画はブラウザが R2 から直接取る。無い・見えないものは null */
export async function watchFileUrl(clearance: string, assetId: string): Promise<string | null> {
  const asset = await withClearance(clearance, (tx) => tx.asset.findUnique({ where: { id: assetId }, select: { kind: true, playbackKey: true } }));
  return asset?.kind === "video" ? signPlaybackUrl(asset.playbackKey) : null;
}

/** 素材の番号から、見る画面の URL。番組などの動画か、ライブの元の動画。どちらでもなければ素材の画面 */
export async function momentTarget(user: { id: string; role: string; clearance: string }, assetId: string, sec: number | null): Promise<string> {
  const t = sec === null ? "" : `t=${sec}`;
  const video = findVideo(await listVideosFor(user), assetId);
  if (video && !isLiveVideo(video)) return videoHref(video, t);
  // 曲ごとに切った動画のあるライブは、その画面で開く
  const live = await liveOfRecording(user, assetId);
  if (live) return `/lives/${live.id}/watch?v=${encodeURIComponent(assetId)}${t && `&${t}`}`;
  return video ? videoHref(video, t) : `/assets/${encodeURIComponent(assetId)}`;
}

/** 共有が開いているか。共有はオーナーが変えることがあるので、10 分だけ覚える */
export const isDriveOpen = unstable_cache(
  async (fileId: string): Promise<boolean> => {
    // 返事の頭だけを見る。確かめられなければ、開いているとして埋め込む
    const res = await fetch(`https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(2000) }).catch(() => null);
    return !res || ![301, 302, 401, 403, 404].includes(res.status);
  },
  ["watch-drive-open"],
  { revalidate: 600 }
);
