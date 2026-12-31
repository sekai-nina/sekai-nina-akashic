"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import { arrange, countDone, countRead, DEFAULT_FILTER, listHref, MENTION_BLOGS, readHref, ymLabel, type BlogFilter, type BlogRow, type Viewpoint } from "@/lib/look-back/blogs";
import {
  DEFAULT_TALK_FILTER, matchesTalkDay, MENTION_TALKS, mdwLabel, NINA_TALKS, parseTalkFilter, parseTalkMarkKey, resumeTalkDay, talkListHref, talkReadHref,
  type TalkDayRow, type TalkFilter,
} from "@/lib/look-back/talks";
import { formatTime } from "@/lib/video/watch";
import { useLastWatched } from "../watch/last-watched";
import styles from "./look-back.module.css";
import { useReads, withReads, withTalkReads, type LastRead } from "./read-store";

/** 最後に触れたトーク。`rows` は、坂井新奈でなければその人の日 */
export interface LastTalk { who: string; name: string; via: string; rows: TalkDayRow[] | null }

/** 最後に見た・離れた動画。`position` は離れた所 (秒)、終わりまで見たら 0 */
export interface LastVideo { itemKey: string; position: number; at: string }

export function LookBackHome({
  nina,
  mentions,
  last: saved,
  talks: savedTalks,
  lastTalk,
  lastVideo,
  viewpoints,
  current,
  canEditViewpoints,
}: {
  nina: BlogRow[];
  mentions: number;
  last: LastRead | null;
  /** 坂井新奈のトークの日 */
  talks: TalkDayRow[];
  lastTalk: LastTalk | null;
  lastVideo: LastVideo | null;
  viewpoints: Viewpoint[];
  current: string | null;
  canEditViewpoints: boolean;
}) {
  const { reads, marks, talks: talkReads, last: mine } = useReads();
  const rows = useMemo(() => withReads(nina, { reads, marks }), [nina, reads, marks]);
  const talks = useMemo(() => withTalkReads(savedTalks, NINA_TALKS, { talks: talkReads, marks }), [savedTalks, talkReads, marks]);
  const last = mine && mine.at > (saved?.at ?? "") ? mine : saved;
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;

  const shortcut = (label: string, over: Partial<BlogFilter>, unit = "本") => {
    const filter = { ...DEFAULT_FILTER, viewpoint: picked?.id ?? "", ...over };
    return { label, href: listHref(filter), count: over.who ? `${mentions}${unit}` : `${arrange(rows, filter).length}${unit}` };
  };
  const talkShortcut = (label: string, over: Partial<TalkFilter>) => {
    const filter = { ...DEFAULT_TALK_FILTER, viewpoint: picked?.id ?? "", ...over };
    return { label, href: talkListHref(filter), count: `${talks.filter((t) => matchesTalkDay(t, filter)).length}日` };
  };
  const shortcuts = [
    shortcut("まだ読んでいないブログ", { state: "unread" }),
    ...(picked ? [shortcut(`「${picked.name}」はまだのブログ`, { state: "undone" })] : []),
    shortcut("クリップがまだ無いブログ", { state: "noclip" }),
    { ...shortcut("前に読んだのが古い順に読み直す", { order: "stale" }), count: "" },
    shortcut("新奈の話が出る、ほかのメンバーのブログ", { who: MENTION_BLOGS }),
    ...(talks.length > 0
      ? [
          talkShortcut("まだ読んでいないトークの日", { state: "unread" }),
          ...(picked ? [talkShortcut(`「${picked.name}」はまだのトークの日`, { state: "undone" })] : []),
          talkShortcut("声のトークがある日", { state: "voice" }),
        ]
      : []),
  ];
  const progress = [
    { name: "読んだブログ", n: countRead(rows), of: rows.length, unit: "本" },
    ...(picked ? [{ name: `ブログ「${picked.name}」`, n: countDone(rows, picked.id), of: rows.length, unit: "本" }] : []),
    { name: "読んだトーク", n: talks.filter((t) => t.readAt).length, of: talks.length, unit: "日" },
    ...(picked ? [{ name: `トーク「${picked.name}」`, n: talks.filter((t) => t.done[picked.id]).length, of: talks.length, unit: "日" }] : []),
  ];

  return (
    <>
      <section className="mb-9 max-md:mb-7">
        <div className="section-head">
          <h2>続きから</h2>
        </div>
        <div className={styles.resume}>
          <BlogResume last={last} first={arrange(rows, DEFAULT_FILTER)[0]} />
          <TalkResume talks={talks} last={lastTalk} />
          <VideoResume last={lastVideo} />
        </div>
      </section>
      <section className="mb-9 max-md:mb-7">
        <div className="section-head section-head--rule !mb-0">
          <h2>選んで読む</h2>
        </div>
        <ul>
          {shortcuts.map((s) => (
            <li key={s.label}>
              <Link href={s.href} prefetch={false} className={styles.shortcut}>
                <b>{s.label}</b>
                <span className="meta">{s.count}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <div className="section-head section-head--rule !mb-0 !items-center">
          <h2>どこまで見たか</h2>
          <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />
        </div>
        {progress.map((p) => (
          <div key={p.name} className={styles.progress}>
            <span>{p.name}</span>
            <span className="meta">
              {p.n} / {p.of}
              {p.unit}
            </span>
            <span className={styles.track} aria-hidden>
              <i style={{ width: `${p.of ? (p.n / p.of) * 100 : 0}%` }} />
            </span>
          </div>
        ))}
        <p className="meta mt-2">坂井新奈のブログとトークの数です。「読んだ」は自分だけに見えます。{viewpoints.length > 0 && "観点の印は、みんなで共有します。"}</p>
      </section>
    </>
  );
}

function BlogResume({ last, first }: { last: LastRead | null; first: BlogRow | undefined }) {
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
