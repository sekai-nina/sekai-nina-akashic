"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import { arrange, countDone, countRead, DEFAULT_FILTER, listHref, MENTION_BLOGS, readHref, type BlogFilter, type BlogRow, type Viewpoint } from "@/lib/look-back/blogs";
import { formatTime } from "@/lib/video/watch";
import { useLastWatched } from "../watch/last-watched";
import styles from "./look-back.module.css";
import { useReads, withReads, type LastRead } from "./read-store";

export function LookBackHome({
  nina,
  mentions,
  last: saved,
  viewpoints,
  current,
  canEditViewpoints,
}: {
  nina: BlogRow[];
  mentions: number;
  last: LastRead | null;
  viewpoints: Viewpoint[];
  current: string | null;
  canEditViewpoints: boolean;
}) {
  const { reads, marks, last: mine } = useReads();
  const rows = useMemo(() => withReads(nina, { reads, marks }), [nina, reads, marks]);
  const last = mine && mine.at > (saved?.at ?? "") ? mine : saved;
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;

  const shortcut = (label: string, over: Partial<BlogFilter>, unit = "本") => {
    const filter = { ...DEFAULT_FILTER, viewpoint: picked?.id ?? "", ...over };
    return { label, href: listHref(filter), count: over.who ? `${mentions}${unit}` : `${arrange(rows, filter).length}${unit}` };
  };
  const shortcuts = [
    shortcut("まだ読んでいないブログ", { state: "unread" }),
    ...(picked ? [shortcut(`「${picked.name}」はまだのブログ`, { state: "undone" })] : []),
    shortcut("クリップがまだ無いブログ", { state: "noclip" }),
    { ...shortcut("前に読んだのが古い順に読み直す", { order: "stale" }), count: "" },
    shortcut("新奈の話が出る、ほかのメンバーのブログ", { who: MENTION_BLOGS }),
  ];
  const progress = [
    { name: "読んだブログ", n: countRead(rows) },
    ...(picked ? [{ name: picked.name, n: countDone(rows, picked.id) }] : []),
  ];

  return (
    <>
      <section className="mb-9 max-md:mb-7">
        <div className="section-head">
          <h2>続きから</h2>
        </div>
        <div className={styles.resume}>
          <BlogResume last={last} first={arrange(rows, DEFAULT_FILTER)[0]} />
          <VideoResume />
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
              {p.n} / {rows.length}
            </span>
            <span className={styles.track} aria-hidden>
              <i style={{ width: `${rows.length ? (p.n / rows.length) * 100 : 0}%` }} />
            </span>
          </div>
        ))}
        <p className="meta mt-2">坂井新奈のブログの数です。「読んだ」は自分だけに見えます。{viewpoints.length > 0 && "観点の印は、みんなで共有します。"}</p>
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

/** 動画の「続き」は、この端末に残した分だけ */
function VideoResume() {
  const watched = useLastWatched()[0];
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
  if (!video || video.id !== id) return null;
  return (
    <Link href={video.href} prefetch={false} className={`card ${styles.resumeCard}`}>
      <span className="meta">{video.meta}</span>
      <span className={styles.title}>{video.title}</span>
      <span className={styles.go}>{watched.at > 0 ? `${formatTime(watched.at)} から見る` : "見る"} →</span>
    </Link>
  );
}
