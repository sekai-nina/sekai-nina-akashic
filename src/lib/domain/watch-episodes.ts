/**
 * 検索の最初の画面の「番組」に並べる回 (docs/video-playback-design.md の「番組をすぐ見る」)。
 *
 * 並べる番組は `SHOWS` の `watchName` があるもの。再生はブラウザが Drive の再生画面を直接開くので、
 * ここで返すのはファイルの番号までで、動画は Vercel を通らない。
 */
import { Prisma, type ClearanceLevel } from "@prisma/client";
import { withClearance } from "@/lib/db";
import { displaySubtitle, episodeOf, SHOWS } from "@/lib/progress/shows";
import { toJstDateOnly } from "@/lib/utils";

export interface WatchEpisode {
  assetId: string;
  driveFileId: string;
  /** 番組の短い名前 (ひなあい) */
  show: string;
  episode: number;
  subtitle: string;
  /** 放送日 (JST の YYYY-MM-DD) */
  date: string;
}

export interface LatestEpisode extends WatchEpisode {
  /** 番組の正式な名前 */
  showName: string;
  thumbnailUrl: string | null;
}

export interface WatchList {
  /** 番組ごとの新しい回 (登録簿の順) */
  latest: LatestEpisode[];
  /** すべての回。放送日の新しい順 */
  episodes: WatchEpisode[];
}

interface Row {
  id: string;
  title: string;
  canonicalDate: Date;
  storageKey: string;
  thumbnailUrl: string | null;
}

const WATCH_SHOWS = Object.values(SHOWS).filter((s) => s.watchName);

export async function listWatchEpisodes(clearance: ClearanceLevel): Promise<WatchList> {
  // LIKE は RLS の下で索引が使えないので、PGroonga の `&@` で候補を引き、番組と回は episodeOf が確かめる
  const matches = WATCH_SHOWS.map((s) => Prisma.sql`title &@ ${s.titleMarker}`);
  const rows = await withClearance(clearance, (tx) =>
    tx.$queryRaw<Row[]>`
      SELECT id, title, "canonicalDate", "storageKey", "thumbnailUrl" FROM "Asset"
      WHERE kind = 'video' AND (${Prisma.join(matches, " OR ")})
        AND "storageProvider" = 'gdrive' AND "storageKey" IS NOT NULL AND "canonicalDate" IS NOT NULL
      ORDER BY "canonicalDate" DESC, id DESC
    `
  );

  const latest: LatestEpisode[] = [];
  const episodes: WatchEpisode[] = [];
  WATCH_SHOWS.forEach((show) => {
    const own = rows.flatMap((r) => {
      const episode = episodeOf(show, r.title);
      if (episode === null) return [];
      const item: WatchEpisode = {
        assetId: r.id,
        driveFileId: r.storageKey,
        show: show.label,
        episode,
        subtitle: displaySubtitle(r.title),
        date: toJstDateOnly(r.canonicalDate)!,
      };
      return [{ item, row: r }];
    });
    episodes.push(...own.map((o) => o.item));
    const first = own.find((o) => !show.isExtra(o.row.title));
    if (first) latest.push({ ...first.item, showName: show.watchName!, thumbnailUrl: first.row.thumbnailUrl });
  });
  // 同じ日に放送された回は、登録簿の順のまま (sort は安定)
  episodes.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
  return { latest, episodes };
}
