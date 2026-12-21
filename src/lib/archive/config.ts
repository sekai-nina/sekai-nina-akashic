/**
 * Sekai Nina Archive (公開サイトの年鑑。sekai-nina-site#9) の巻ごとの設定。
 *
 * 1 巻は誕生日から誕生日まで (3/14 0:00 JST 〜 翌年 3/14 0:00 JST)。公開は翌年 3/14 0:00 で、
 * 自動で作る部分は 3/13 23:45 に締める (締めの時刻は呼び出し側が `until` で渡す)。
 * 人が選ぶ章 (年表・名言・はじめて) は章ごとに企画 (Dossier) を 1 つ持ち、オーナーがそこに足す。
 * 毎年、巻を 1 つ足して企画を 3 つ作る
 */
export interface ArchiveVolume {
  year: number;
  /** 期間の始まり (JST の日付。この日の 0:00 から) */
  from: string;
  /** 期間の終わり (JST の日付。この日の翌日 0:00 の手前まで) */
  to: string;
  dossiers: { timeline: string; quotes: string; firsts: string };
}

export const ARCHIVE_VOLUMES: Record<number, ArchiveVolume> = {
  2026: {
    year: 2026,
    from: "2026-03-14",
    to: "2027-03-13",
    dossiers: {
      timeline: "cmxxpv09p0001d5zzhk99ywcz",
      quotes: "cmxxpv0kh0005d5zzth5mqgzn",
      firsts: "cmxxpv0q60009d5zz50mu7brg",
    },
  },
};

const JST_OFFSET_MS = 9 * 3600 * 1000;

/** JST の日付 "YYYY-MM-DD" のその日 0:00 (JST) */
export function jstMidnight(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - JST_OFFSET_MS);
}

/** 時刻 → JST の日付 "YYYY-MM-DD" */
export function jstDay(d: Date): string {
  return new Date(d.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

export interface ArchiveRange {
  volume: ArchiveVolume;
  /** 含む */
  start: Date;
  /** 含まない。期間の終わりか、渡された締めの時刻の早いほう */
  end: Date;
  /** 文字列の日付 (LivePerformance.date・MeetGreet.date) を比べる用。含む */
  startDay: string;
  /** 含む。end の直前の時刻の JST の日付 */
  endDay: string;
}

/**
 * 巻と締めの時刻から、集計に使う範囲を決める。`until` を省くと期間の終わりまで
 * (まだ来ていない日は単に何も無い)。期間より前の `until` は始まりに寄せる (空の範囲)
 */
export function archiveRange(volume: ArchiveVolume, until?: Date): ArchiveRange {
  const start = jstMidnight(volume.from);
  const periodEnd = new Date(jstMidnight(volume.to).getTime() + 24 * 3600 * 1000);
  let end = until && until < periodEnd ? until : periodEnd;
  if (end < start) end = start;
  return {
    volume,
    start,
    end,
    startDay: volume.from,
    endDay: jstDay(new Date(end.getTime() - 1)),
  };
}
