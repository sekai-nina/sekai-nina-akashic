"use client";

import Link from "next/link";
import { useDeferredValue, useMemo } from "react";
import { Search } from "lucide-react";
import { useReturnState } from "@/components/use-return-state";
import { WATCH_GROUPS, type WatchGroupKey } from "@/lib/watch/groups";
import { findVideos, groupHref, metaText, versionsOf, videoHref, videoTitle, type WatchVideo } from "@/lib/watch/video";
import { requestPlay } from "../lives/play-request";
import { useLastWatched } from "./last-watched";
import { Thumb, VideoRow } from "./video-row";
import { VideoYears } from "./video-years";
import styles from "./watch.module.css";

/** 入口に並べる「前に開いた回」の数 */
const RECENT = 3;
/** まとまりごとに入口へ出す数 */
const PER_GROUP = 2;

/** 番組・YouTube・配信の入口。手元の一覧から探すので、打つたびの問い合わせは無い */
export function WatchHome({ videos, thisYear }: { videos: WatchVideo[]; thisYear: string }) {
  const [text, setText] = useReturnState("/watch", "q", "");
  const query = useDeferredValue(text.trim());
  const found = useMemo(() => (query ? findVideos(videos, query) : []), [videos, query]);
  const watched = useLastWatched();
  const byId = useMemo(() => new Map(videos.flatMap(versionsOf).map((v) => [v.id, v])), [videos]);
  // 見えなくなったもの (消した・機密を上げた) は、番号が端末に残っていても出さない
  const recent = watched.flatMap((w) => (byId.has(w.id) ? [{ video: byId.get(w.id)!, at: w.at }] : [])).slice(0, RECENT);
  const groups = WATCH_GROUPS.map((g) => ({ ...g, videos: videos.filter((v) => v.group === g.key && !v.clip) })).filter((g) => g.videos.length > 0);
  const all = (key: WatchGroupKey, count: number) => (
    <Link href={groupHref(key)} prefetch={false} className="section-link tap">
      すべて（{count}本）
    </Link>
  );

  return (
    <>
      <label className="search-box mb-4 max-w-[600px]">
        <Search size={20} strokeWidth={1.8} aria-hidden />
        <span className="sr-only">番組名・題名・年でさがす</span>
        <input type="search" placeholder="番組名・題名・年でさがす" value={text} onChange={(e) => setText(e.target.value)} className="pr-4" />
      </label>

      {query ? (
        <div className="mt-8">
          <VideoYears videos={found.filter((v) => !v.clip)} thisYear={thisYear} withGroup />
          {found.some((v) => v.clip) && (
            <section className="mb-8">
              <div className="section-head section-head--rule !mb-0">
                <h2>ショート・1分ほどの動画</h2>
              </div>
              <ul>
                {found.filter((v) => v.clip).map((v) => (
                  <VideoRow key={v.id} video={v} thisYear={thisYear} withGroup />
                ))}
              </ul>
            </section>
          )}
          {found.length === 0 && <p className="empty">「{query}」は見つかりません。</p>}
        </div>
      ) : (
        <>
          <nav aria-label="番組" className={styles.jump}>
            {groups.map((g) => (
              <Link key={g.key} href={groupHref(g.key)} prefetch={false} className="section-link tap">
                {g.short}
              </Link>
            ))}
          </nav>

          <section className="mb-9 max-md:mb-7">
            <div className="section-head">
              <h2>新しい回</h2>
            </div>
            <ul className={styles.fresh}>
              {groups.filter((g) => g.weekly).map((g) => {
                const v = g.videos.find((x) => x.by) ?? g.videos[0];
                return (
                  <li key={g.key}>
                    <Link href={videoHref(v)} prefetch={false} onClick={requestPlay} className={styles.open}>
                      <Thumb video={v} />
                      <span className={styles.text}>
                        <span className={styles.name}>{g.name}</span>
                        <span className={styles.title}>{videoTitle(v)}</span>
                        <span className={styles.meta}>{metaText(v, thisYear)}</span>
                      </span>
                    </Link>
                    <div className={styles.all}>{all(g.key, g.videos.length)}</div>
                  </li>
                );
              })}
            </ul>
          </section>

          {recent.length > 0 && (
            <section className="mb-9 max-md:mb-7">
              <div className="section-head section-head--rule !mb-0">
                <h2>前に開いた回</h2>
              </div>
              <ul>
                {recent.map((r) => (
                  <VideoRow key={r.video.id} video={r.video} thisYear={thisYear} withGroup at={r.at} />
                ))}
              </ul>
            </section>
          )}

          <div className={styles.groups}>
            {groups.filter((g) => !g.weekly).map((g) => (
              <section key={g.key} className="mb-9 max-md:mb-7">
                <div className="section-head section-head--rule !mb-0">
                  <h2>{g.name}</h2>
                  {all(g.key, g.videos.length)}
                </div>
                <ul>
                  {g.videos.slice(0, PER_GROUP).map((v) => (
                    <VideoRow key={v.id} video={v} thisYear={thisYear} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
