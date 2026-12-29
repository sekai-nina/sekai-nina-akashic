/**
 * ライブを見返す画面 (`/lives`・`/lives/[id]/watch`。docs/live-songs.md) に出す、ライブ・公演・セトリ・衣装の絵。
 * 読むだけ。記事作りの進み具合 (企画・レポ・スケッチの候補) は読まない。動画は `live-song-clips.ts` が別に返す
 */
import type { Prisma } from "@prisma/client";
import { withClearance } from "@/lib/db";
import type { WatchLive, WatchOutfit } from "@/lib/live/watch";
import { getR2PublicUrl } from "@/lib/r2";
import type { ActingUser } from "./lives";

const performances = {
  // 登録した順は日付の順と限らない
  orderBy: [{ date: "asc" }, { sortOrder: "asc" }],
  select: {
    date: true,
    label: true,
    venue: true,
    setlist: { orderBy: { position: "asc" }, select: { section: true, participated: true, center: true, song: { select: { title: true } } } },
  },
} satisfies Prisma.Live$performancesArgs;

/** 絵は、曲を確かめて、記事に出すと決めた衣装の分だけ (docs/live-outfits.md) */
const outfits = {
  orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  select: { id: true, name: true, sketchKey: true, hidePicture: true, songsCheckedAt: true },
} satisfies Prisma.Live$outfitsArgs;

const select = { id: true, name: true, performances, outfits } satisfies Prisma.LiveSelect;

function shape(r: Prisma.LiveGetPayload<{ select: typeof select }>): WatchLive {
  return {
    id: r.id,
    name: r.name,
    performances: r.performances.map((p) => ({ ...p, setlist: p.setlist.map(({ song, ...s }) => ({ ...s, title: song.title })) })),
    outfits: r.outfits.flatMap((o, i): WatchOutfit[] =>
      o.songsCheckedAt ? [{ id: o.id, no: i + 1, name: o.name, imageUrl: o.sketchKey && !o.hidePicture ? getR2PublicUrl(o.sketchKey) : null }] : []
    ),
  };
}

/** 初日の新しい順。公演の無いライブは最後。`ids` を渡せば、そのライブだけ */
export async function listWatchLives(user: ActingUser, ids?: string[]): Promise<WatchLive[]> {
  const rows = await withClearance(user.clearance, (tx) => tx.live.findMany({ where: ids && { id: { in: ids } }, select }));
  const first = (l: WatchLive) => l.performances[0]?.date ?? "";
  return rows.map(shape).sort((a, b) => first(b).localeCompare(first(a)));
}

/** 1 本のライブと、衣装ごとの曲 */
export async function getWatchLive(user: ActingUser, id: string) {
  const row = await withClearance(user.clearance, (tx) =>
    tx.live.findUnique({
      where: { id },
      select: { ...select, outfitSongs: { orderBy: { position: "asc" }, select: { outfitId: true, date: true, label: true, title: true, song: { select: { title: true } } } } },
    })
  );
  // 曲マスタの表記を直したら、セトリと同じ表記になる
  return row && { live: shape(row), worn: row.outfitSongs.map(({ song, ...w }) => ({ ...w, title: song?.title ?? w.title })) };
}
