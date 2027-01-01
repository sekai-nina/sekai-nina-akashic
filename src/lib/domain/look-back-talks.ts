/**
 * 見返す画面のトーク (docs/look-back-design.md)。日の一覧は数だけ、中身は 1 か月分ずつ引く。
 *
 * どのトークかは `prismaInternal` + 機密の条件で引く (RLS 越しに人物と出どころで探すと数秒かかる)。
 * `classificationFilterSql` を外さない。文・写真・声・クリップ・印は RLS を通して読む。
 */
import { unstable_cache } from "next/cache";
import { Prisma, type DataSource } from "@prisma/client";
import { classificationFilter, classificationFilterSql } from "@/lib/classification";
import { talkSpeaker } from "@/lib/clip-progress/talk-day";
import { groupClipRows } from "@/lib/clips/group";
import { prismaInternal, withSession, type TransactionClient } from "@/lib/db";
import { MENTION_TALKS, NINA_TALKS, talkMarkKey, type TalkDayRow, type TalkMessageView } from "@/lib/look-back/talks";
import { AUTHOR_ROLE_LABEL, NINA_ENTITY_ID } from "@/lib/nina";
import { signPlaybackUrl } from "@/lib/r2/videos";
import { jstDayString } from "@/lib/utils";
import { drivePreviewHref } from "@/lib/watch/video";
import { readDoneViewpoints } from "./clip-viewpoints";
import { assetFromSourceSql, TALK_DAY_SQL } from "./coverage";

interface Actor { id: string; clearance: string }

/** 「新奈の話が出る、ほかのメンバーのトークも並べる」を外したか ("0")。端末ごと。既定は並べる */
export const MENTIONS_COOKIE = "akashic-talk-mentions";

const TALK_SOURCE_KEY = "talk";
const NINA_NAME = "坂井新奈";

/** 収集元の「トーク」。機密が足りなければ null (= トークは 1 件も出さない) */
const talkSource = (clearance: string): Promise<DataSource | null> => prismaInternal.dataSource.findFirst({ where: { key: TALK_SOURCE_KEY, ...classificationFilter(clearance) } });

const authored = (entityId: string) => Prisma.sql`SELECT ae."assetId" FROM "AssetEntity" ae WHERE ae."entityId" = ${entityId} AND ae."roleLabel" = ${AUTHOR_ROLE_LABEL}`;
const entityOf = (who: string) => (who === NINA_TALKS ? NINA_ENTITY_ID : who);

/** その人のトークの assetId (トークかどうかは、まだ確かめていない) */
const candidates = (who: string) =>
  who === MENTION_TALKS
    ? Prisma.sql`SELECT m.id AS "assetId" FROM "Asset" m WHERE m."mentionsNina" AND m.id NOT IN (${authored(NINA_ENTITY_ID)})`
    : authored(entityOf(who));

/** 素材 1 件 (別名 a) が、その人のトークか。日付か企画で先に絞った問い合わせで使う */
const isMine = (who: string, source: DataSource) => {
  const by = (id: string) => Prisma.sql`EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."assetId" = a.id AND ae."entityId" = ${id} AND ae."roleLabel" = ${AUTHOR_ROLE_LABEL})`;
  return Prisma.sql`${who === MENTION_TALKS ? Prisma.sql`a."mentionsNina" AND NOT ${by(NINA_ENTITY_ID)}` : by(entityOf(who))} AND ${assetFromSourceSql(source)}`;
};

type Counts = Pick<TalkDayRow, "day" | "text" | "image" | "video" | "audio">;

async function dayCounts(clearance: string, who: string, source: DataSource): Promise<Counts[]> {
  const n = (kind: string) => Prisma.sql`(count(*) FILTER (WHERE a.kind = ${kind}::"AssetKind"))::int`;
  return prismaInternal.$queryRaw<Counts[]>`
    WITH mine AS MATERIALIZED (${candidates(who)})
    SELECT ${TALK_DAY_SQL}::text AS day, ${n("text")} AS text, ${n("image")} AS image, ${n("video")} AS video, ${n("audio")} AS audio
    FROM mine JOIN "Asset" a ON a.id = mine."assetId"
    WHERE a."canonicalDate" IS NOT NULL AND a.kind IN ('text', 'image', 'video', 'audio') AND ${classificationFilterSql(clearance)} AND ${assetFromSourceSql(source)}
    GROUP BY 1 ORDER BY 1`;
}

/** その人のトークがある日の全部と、自分の「読んだ」・みんなの印。古い順。文は入れない */
export async function listTalkDays(user: Actor, who: string): Promise<TalkDayRow[]> {
  const source = await talkSource(user.clearance);
  if (!source) return [];
  // ほかのメンバーは 1 人 1 万件近く、数えるのに 1 秒かかることがある。数だけなので 5 分覚える
  const days = who === NINA_TALKS || who === MENTION_TALKS
    ? await dayCounts(user.clearance, who, source)
    : await unstable_cache(() => dayCounts(user.clearance, who, source), ["look-back-talk-days", user.clearance, who], { revalidate: 300 })();
  if (days.length === 0) return [];
  const { read, clips, done } = await withSession(user, async (tx) => ({
    read: await tx.readingMark.findMany({
      where: { userId: user.id, shelf: "talk", itemKey: { startsWith: `${who}:` } },
      select: { itemKey: true, lastReadAt: true, position: true, updatedAt: true },
    }),
    clips: await clipsByDay(tx, who, source),
    done: await readDoneViewpoints(tx, TALK_SOURCE_KEY, days.map((d) => d.day)),
  }));
  const readOf = new Map(read.map((r) => [r.itemKey, r]));
  const clipOf = new Map(clips.map((c) => [c.day, c]));
  return days.map((d) => {
    const r = readOf.get(talkMarkKey(who, d.day));
    const c = clipOf.get(d.day);
    return {
      ...d,
      clips: c?.n ?? 0,
      clippedAt: c?.at.toISOString() ?? null,
      readAt: r?.lastReadAt?.toISOString() ?? null,
      position: r?.position ?? 0,
      seenAt: r?.updatedAt.toISOString() ?? null,
      done: done.get(d.day) ?? {},
    };
  });
}

/** 坂井新奈のトークがある日。古い順。数えるだけの所で使う */
export async function listNinaTalkDays(clearance: string): Promise<string[]> {
  const source = await talkSource(clearance);
  return source ? (await dayCounts(clearance, NINA_TALKS, source)).map((d) => d.day) : [];
}

/** 坂井新奈のトークのうち、クリップのある日 */
export async function clippedNinaTalkDays(tx: TransactionClient, clearance: string): Promise<Set<string>> {
  const source = await talkSource(clearance);
  return new Set(source ? (await clipsByDay(tx, NINA_TALKS, source)).map((c) => c.day) : []);
}

/** 日ごとのクリップの数。企画に入っている素材 (全体で 2 千件ほど) の側から数える */
function clipsByDay(tx: TransactionClient, who: string, source: DataSource): Promise<{ day: string; n: number; at: Date }[]> {
  return tx.$queryRaw`
    WITH clipped AS MATERIALIZED (
      SELECT "assetId", count(*) AS n, min("createdAt") AS at FROM "DossierItem"
      WHERE kind = 'asset_ref' AND "assetId" IS NOT NULL GROUP BY "assetId"
    )
    SELECT ${TALK_DAY_SQL}::text AS day, sum(c.n)::int AS n, min(c.at) AS at
    FROM clipped c JOIN "Asset" a ON a.id = c."assetId"
    WHERE a."canonicalDate" IS NOT NULL AND ${isMine(who, source)}
    GROUP BY 1`;
}

export interface TalkWriter { id: string; name: string }

/** トークのあるメンバー。人の選択肢に出すだけなので 1 時間覚える */
export function listTalkWriters(clearance: string): Promise<TalkWriter[]> {
  return unstable_cache(
    async () => {
      const source = await talkSource(clearance);
      if (!source) return [];
      return prismaInternal.$queryRaw<TalkWriter[]>`
        SELECT e.id, e."canonicalName" AS name FROM "Entity" e
        WHERE e.type = 'person' AND e.id <> ${NINA_ENTITY_ID} AND EXISTS (
          SELECT 1 FROM "AssetEntity" ae JOIN "Asset" a ON a.id = ae."assetId"
          WHERE ae."entityId" = e.id AND ae."roleLabel" = ${AUTHOR_ROLE_LABEL} AND ${classificationFilterSql(clearance)} AND ${assetFromSourceSql(source)}
        )
        ORDER BY e.generation NULLS LAST, e.reading NULLS LAST, name`;
    },
    ["look-back-talk-writers", clearance],
    { revalidate: 3600 }
  )();
}

const timeFormat = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" });
const DAY_MS = 24 * 3600 * 1000;

/**
 * 1 か月分のトーク。坂井新奈の月には、新奈の話が出るほかのメンバーのトークも入れて返す (並べるかは画面で選ぶ。多い月で 100 件ほど)。
 * 動画と声は R2 の期限つき URL を付けるだけで、Vercel では中継しない
 */
export async function getTalkMonth(user: Actor, who: string, ym: string): Promise<TalkMessageView[]> {
  const source = await talkSource(user.clearance);
  if (!source) return [];
  const [y, m] = ym.split("-").map(Number);
  const start = new Date(`${ym}-01T00:00:00+09:00`);
  const end = new Date(`${m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`}-01T00:00:00+09:00`);
  const idsOf = (from: string) => prismaInternal.$queryRaw<{ id: string }[]>`
    WITH mine AS MATERIALIZED (${candidates(from)})
    SELECT a.id FROM mine JOIN "Asset" a ON a.id = mine."assetId"
    WHERE a."canonicalDate" >= ${start.toISOString()}::text::timestamp AND a."canonicalDate" < ${end.toISOString()}::text::timestamp
      AND a.kind IN ('text', 'image', 'video', 'audio') AND ${classificationFilterSql(user.clearance)} AND ${assetFromSourceSql(source)}`;
  const [mine, others] = await Promise.all([idsOf(who), who === NINA_TALKS ? idsOf(MENTION_TALKS) : []]);
  const inserted = new Set(others.map((o) => o.id));
  const ids = [...new Set([...mine.map((x) => x.id), ...inserted])];
  if (ids.length === 0) return [];

  const { assets, items, siblings } = await withSession(user, async (tx) => {
    const assets = await tx.asset.findMany({
      where: { id: { in: ids } },
      orderBy: [{ canonicalDate: "asc" }, { id: "asc" }],
      select: {
        id: true, kind: true, title: true, canonicalDate: true, thumbnailUrl: true, playbackKey: true, durationSec: true, storageProvider: true, storageKey: true,
        texts: { where: { textType: { in: ["message_body", "transcript"] } }, orderBy: { createdAt: "asc" }, select: { textType: true, content: true } },
      },
    });
    const select = { id: true, assetId: true, note: true, clipGroupId: true, sortOrder: true, mediaStartSec: true, mediaEndSec: true } as const;
    const items = await tx.dossierItem.findMany({ where: { assetId: { in: ids }, kind: "asset_ref" }, orderBy: { createdAt: "asc" }, select });
    const groups = [...new Set(items.flatMap((i) => (i.clipGroupId ? [i.clipGroupId] : [])))];
    // まとめたクリップの残りが別の月・別の人のトークにあっても、メモと件数は全部の行で決める
    const siblings = groups.length ? await tx.dossierItem.findMany({ where: { clipGroupId: { in: groups } }, select }) : [];
    return { assets, items, siblings };
  });
  const groupOf = new Map(groupClipRows([...siblings, ...items.filter((i) => !i.clipGroupId)]).flatMap((g) => g.members.map((x) => [x.id, g] as const)));
  const clipsOf = Map.groupBy(items, (i) => i.assetId!);

  return Promise.all(assets.map(async (a): Promise<TalkMessageView> => {
    const date = a.canonicalDate!;
    const day = jstDayString(date);
    const speaker = talkSpeaker(a.title) ?? "";
    const media = a.kind === "video" || a.kind === "audio";
    const src = media ? await signPlaybackUrl(a.playbackKey) : null;
    const views = (clipsOf.get(a.id) ?? []).map((i) => {
      const g = groupOf.get(i.id);
      return { id: i.clipGroupId ?? i.id, size: g?.members.length ?? 1, note: (g?.head.note ?? i.note).trim(), start: i.mediaStartSec, end: i.mediaEndSec };
    });
    return {
      id: a.id,
      kind: a.kind as TalkMessageView["kind"],
      by: who === MENTION_TALKS || inserted.has(a.id) || (who === NINA_TALKS && speaker !== NINA_NAME) ? speaker : "",
      mention: inserted.has(a.id),
      day,
      at: Math.floor(((date.getTime() + 9 * 3600 * 1000) % DAY_MS) / 1000) + 1,
      time: timeFormat.format(date),
      body: a.texts.find((t) => t.textType === "message_body")?.content.trim() ?? "",
      transcript: a.texts.find((t) => t.textType === "transcript")?.content.trim() ?? "",
      thumb: a.kind === "image" || a.kind === "video" ? a.thumbnailUrl : null,
      src,
      drive: media && !src && a.storageProvider === "gdrive" && a.storageKey ? drivePreviewHref(a.storageKey) : null,
      sec: a.durationSec,
      clips: [...new Map(views.map((v) => [v.id, v])).values()],
    };
  }));
}

/** 動画・声の新しい URL (画面を開いたまま期限が切れたとき)。見えないものは null */
export async function freshTalkMedia(user: Actor, id: string): Promise<string | null> {
  const asset = await withSession(user, (tx) => tx.asset.findUnique({ where: { id }, select: { playbackKey: true } }));
  return signPlaybackUrl(asset?.playbackKey);
}

/** その人のその日に、見えるトークがあるか (読んだ記録を付けてよいか) */
export async function hasTalkOn(tx: TransactionClient, clearance: string, who: string, day: string): Promise<boolean> {
  const source = await talkSource(clearance);
  if (!source) return false;
  const start = new Date(`${day}T00:00:00+09:00`);
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "Asset" a
    WHERE a."canonicalDate" >= ${start.toISOString()}::text::timestamp AND a."canonicalDate" < ${new Date(start.getTime() + DAY_MS).toISOString()}::text::timestamp
      AND ${isMine(who, source)} LIMIT 1`;
  return rows.length > 0;
}
