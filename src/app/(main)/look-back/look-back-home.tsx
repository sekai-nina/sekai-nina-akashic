"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import { readHref, ymLabel, type BlogRow, type Viewpoint } from "@/lib/look-back/blogs";
import {
  matchesTalkDay, MENTION_TALKS, mdwLabel, NINA_TALKS, parseTalkFilter, parseTalkMarkKey, resumeTalkDay, talkReadHref, type TalkDayRow,
} from "@/lib/look-back/talks";
import { formatTime } from "@/lib/video/watch";
import { useLastWatched } from "../watch/last-watched";
import styles from "./look-back.module.css";
import { ProgressTable } from "./progress-table";
import { useReads, withTalkReads, type LastRead } from "./read-store";

/** 最後に触れたトーク。`rows` は、坂井新奈でなければその人の日 */
export interface LastTalk { who: string; name: string; via: string; rows: TalkDayRow[] | null }

/** 最後に見た・離れた動画。`position` は離れた所 (秒)、終わりまで見たら 0 */
export interface LastVideo { itemKey: string; position: number; at: string }

export function LookBackHome({
  first,
  last: saved,
  talks: savedTalks,
  lastTalk,
  lastVideo,
  viewpoints,
  current,
  canEditViewpoints,
  userId,
}: {
  /** まだ 1 本も読んでいないときに出す、いちばん古いブログ */
  first: Pick<BlogRow, "id" | "title"> | null;
  last: LastRead | null;
  /** 坂井新奈のトークの日 */
  talks: TalkDayRow[];
  lastTalk: LastTalk | null;
  lastVideo: LastVideo | null;
  viewpoints: Viewpoint[];
  current: string | null;
  canEditViewpoints: boolean;
  userId: string;
}) {
  const { marks, talks: talkReads, last: mine } = useReads();
  const talks = useMemo(() => withTalkReads(savedTalks, NINA_TALKS, { talks: talkReads, marks }), [savedTalks, talkReads, marks]);
  const last = mine && mine.at > (saved?.at ?? "") ? mine : saved;
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;

  return (
    <>
      <section className="mb-9 max-md:mb-7">
        <div className="section-head">
          <h2>続きから</h2>
        </div>
        <div className={styles.resume}>
          <BlogResume last={last} first={first} />
          <TalkResume talks={talks} last={lastTalk} />
          <VideoResume last={lastVideo} />
        </div>
      </section>
      <section>
        <div className="section-head section-head--rule !mb-0 !items-center">
          <h2>どこまで済んだか</h2>
          <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />
        </div>
        <ProgressTable viewpoint={picked} canChoose={viewpoints.length > 0} userId={userId} />
      </section>
    </>
  );
}

function BlogResume({ last, first }: { last: LastRead | null; first: Pick<BlogRow, "id" | "title"> | null }) {
  const card = (id: string, via: string, title: string, note: string, go: string) => (
    <Link href={readHref(id, via)} prefetch={false} className={`card ${styles.resumeCard}`}>
      <span className="meta">{note}</span>
      <span className={styles.title}>{title}</span>
      <span className={styles.go}>{go} →</span>
    </Link>
  );
  if (last && last.position > 0) return card(last.id, last.via, last.title, "ブログ　途中まで読みました", "続きを読む");
  if (last?.next) return card(last.next.id, last.via, last.next.title, "ブログ　次の 1 本", "読む");
  if (last) return card(last.id, last.via, last.title, "ブログ　この並びは最後まで読みました", "もう一度読む");
  return first ? card(first.id, "", first.title, "ブログ　いちばん古い 1 本から", "読み始める") : null;
}

function TalkResume({ talks, last }: { talks: TalkDayRow[]; last: LastTalk | null }) {
  const { talks: reads, marks } = useReads();
  // この画面を開いてから読んだ分の方が新しければ、そちら
  const mine = [...reads].sort((a, b) => (a[1].seenAt < b[1].seenAt ? 1 : -1))[0];
  const key = mine && parseTalkMarkKey(mine[0]);
  const who = key?.who ?? last?.who ?? NINA_TALKS;
  const via = mine?.[1].via ?? last?.via ?? "";
  const known = who === NINA_TALKS ? talks : last?.who === who && last.rows ? withTalkReads(last.rows, who, { talks: reads, marks }) : null;
  const name = who === NINA_TALKS ? "" : who === MENTION_TALKS ? "新奈の話が出るトーク" : last?.who === who ? last.name : "";
  const filter = parseTalkFilter(Object.fromEntries(new URLSearchParams(via)));
  const listed = known?.filter((r) => matchesTalkDay(r, filter)) ?? [];
  const started = !!key || !!last;
  const day = started ? (known ? resumeTalkDay(listed)?.day : key?.day) : talks[0]?.day;
  if (!day) return null;
  return (
    <Link href={talkReadHref(day.slice(0, 7), via)} prefetch={false} className={`card ${styles.resumeCard}`}>
      <span className="meta">トーク　{name || (started ? `${mdwLabel(day)}から` : "いちばん古い月から")}</span>
      <span className={styles.title}>{ymLabel(day.slice(0, 7))}のトーク</span>
      <span className={styles.go}>{started ? "続きを読む" : "読み始める"} →</span>
    </Link>
  );
}

/** 動画の「続き」。この端末で最後に開いたものと、サーバーに残した所 (ほかの端末の分も) の、新しい方 */
function VideoResume({ last }: { last: LastVideo | null }) {
  const local = useLastWatched()[0];
  const watched = last && Date.parse(last.at) > (local?.t ?? 0) ? { id: last.itemKey, at: last.position } : local;
  const id = watched?.id;
  const [video, setVideo] = useState<{ id: string; title: string; href: string; meta: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    let stale = false;
    fetch(`/api/look-back/video?id=${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((v) => !stale && setVideo(v && { ...v, id }))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [id]);
  if (!watched || !video || video.id !== id) return null;
  return (
    <Link href={video.href} prefetch={false} className={`card ${styles.resumeCard}`}>
      <span className="meta">{video.meta}</span>
      <span className={styles.title}>{video.title}</span>
      <span className={styles.go}>{watched.at > 0 ? `${formatTime(watched.at)} から見る` : "見る"} →</span>
    </Link>
  );
}
