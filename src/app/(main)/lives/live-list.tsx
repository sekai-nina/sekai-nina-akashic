"use client";

import Link from "next/link";
import { useDeferredValue, useMemo, useState } from "react";
import { Play, Search } from "lucide-react";
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { frameDay } from "@/lib/live/frames";
import { watchHref } from "@/lib/live/watch";
import { replaceUrl } from "@/components/use-page-back";
import { useReturnState } from "@/components/use-return-state";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import type { Viewpoint } from "@/lib/look-back/blogs";
import { countDone, countRead, needsViewpoint, stateChoices, type MarkState } from "@/lib/look-back/marks";
import { MINI_LIVE_CUTS } from "@/lib/watch/mini-live";
import { matchesAny, NO_VIDEO_MARK, VIDEO_STATE_LABELS, type VideoMark } from "@/lib/watch/marks";
import { cn } from "@/lib/utils";
import type { LiveThumbView } from "@/lib/live/thumbs";
import look from "../look-back/look-back.module.css";
import { useReads, withVideoReads } from "../look-back/read-store";
import { StateChips } from "../look-back/state-chips";
import styles from "../watch/watch.module.css";
import { requestPlay } from "./play-request";
import { SketchImage } from "@/components/sketch-image";
import { LiveThumbImage } from "./live-thumb-image";

export interface LiveListRow {
  id: string;
  /** 押したときに開く画面 */
  href: string;
  name: string;
  year: string;
  period: string;
  /** 年の見出しの下に出す、短い日付 */
  days: string;
  venue: string;
  performances: { name: string; date: string; label: string; songs: { title: string; video: boolean }[] }[];
  /** 曲ごとの動画のある公演の、元の全編の動画と、ミニライブの全編の映像 */
  recordings: string[];
  /** ミニライブの全編の映像の呼び名 (「ふつうの映像」「定点カメラ」「解説付き」) */
  whole: string[];
  /** 一覧に出す 1 枚。無ければ日付の入った無地の枠 */
  cover: LiveThumbView | null;
  /** 衣装の絵。`cover` が無いときだけ出す */
  images: string[];
}

/** 曲名でさがしたときに並べる曲の数 */
const MAX_SONGS = 8;

function videoText(l: LiveListRow): string {
  const all = l.performances.length;
  const seen = l.performances.filter((p) => p.songs.some((s) => s.video)).length;
  if (seen === 0) return l.whole.join("・") || (l.cover?.fromVideo ? "曲ごとの動画なし" : "動画なし");
  const songs = all === 1 ? "動画あり" : seen === all ? `${all}公演の動画` : `${all}公演のうち${seen}公演の動画`;
  // ふつうの映像は、曲ごとの動画の元。同じ種類が 2 本あると、名前の後ろに番号が付く
  return [songs, ...l.whole.filter((name) => !name.startsWith(MINI_LIVE_CUTS.full))].join("・");
}

/** ライブの一覧と、ライブ名・曲名の検索。どちらも手元の一覧から探すので、打つたびの問い合わせは無い */
export function LiveList({
  rows,
  marks: saved,
  state: initial,
  viewpoints,
  current,
  canSeeVideo,
  canEditViewpoints,
}: {
  rows: LiveListRow[];
  /** 全編の動画ごとの印 */
  marks: Record<string, VideoMark>;
  state: MarkState;
  viewpoints: Viewpoint[];
  current: string | null;
  canSeeVideo: boolean;
  canEditViewpoints: boolean;
}) {
  const [text, setText] = useState("");
  const [chosen, setChosen] = useReturnState("/lives", "state", initial);
  const { videos: reads, marks: done } = useReads();
  const marks = useMemo(() => withVideoReads(saved, { videos: reads, marks: done }), [saved, reads, done]);
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;
  // 観点なしでは「まだ / 済み」を決められない
  const state: MarkState = !picked && needsViewpoint(chosen) ? "all" : chosen;
  const marksOf = (l: LiveListRow) => l.recordings.map((id) => marks[id] ?? NO_VIDEO_MARK);
  const shows = Object.values(marks);
  const pick = (state: MarkState) => {
    setChosen(state);
    replaceUrl(state === "all" ? "/lives" : `/lives?state=${state}`);
  };
  const query = useDeferredValue(text.trim());
  const q = query && normalizeSongTitle(query);
  const songs = useMemo(() => (q ? findSongs(rows, q) : []), [rows, q]);
  const lives = rows.filter((l) => (!q || normalizeSongTitle(l.name).includes(q)) && matchesAny(marksOf(l), { state, viewpoint: picked?.id ?? "", at: 0 }));
  const years = [...new Set(lives.map((l) => l.year))];

  return (
    <>
      {shows.length > 0 && (
        <>
          <div className={look.lead}>
            <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />
            <p className="meta">
              {picked && (
                <>
                  <b className={look.count}>{picked.name}</b> {countDone(shows, picked.id)} / {shows.length}本
                  <span className="mx-2">・</span>
                </>
              )}
              見た {countRead(shows)} / {shows.length}本
            </p>
          </div>
          <StateChips choices={stateChoices(VIDEO_STATE_LABELS, picked?.name ?? null)} state={state} onPick={pick} />
        </>
      )}
      <label className="search-box mb-8 mt-4 max-w-[600px]">
        <Search size={20} strokeWidth={1.8} aria-hidden />
        <span className="sr-only">ライブ名・曲名でさがす</span>
        <input type="search" placeholder="ライブ名・曲名でさがす" value={text} onChange={(e) => setText(e.target.value)} className="pr-4" />
      </label>

      {songs.map((s) => (
        <section key={s.key} className="mb-8">
          <div className="section-head section-head--rule !mb-0">
            <h2>{s.title}</h2>
          </div>
          <ul>
            {s.lives.map(({ live, takes }) => (
              <li key={live.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-slate-200 py-3">
                <Link href={watchHref(live.id)} prefetch={false} className="min-w-0 flex-[1_1_14rem] font-semibold hover:text-teal-600">
                  {live.name}
                  <span className="meta block font-normal">{live.period}</span>
                </Link>
                {takes.some((t) => t.video) ? (
                  <span className="flex flex-wrap gap-1.5">
                    {takes.filter((t) => t.video).map((t) => (
                      <Link key={`${t.date} ${t.label} ${t.no}`} href={watchHref(live.id, t)} prefetch={false} onClick={requestPlay} className="chip" aria-label={`${s.title} ${t.name} を再生`}>
                        <Play size={11} fill="currentColor" aria-hidden /> {t.name}
                      </Link>
                    ))}
                  </span>
                ) : (
                  canSeeVideo && <span className="meta">{live.whole.length > 0 ? "曲ごとの動画なし" : "動画なし"}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}

      {years.map((year) => (
        <section key={year} className="mb-8">
          <div className="section-head section-head--rule !mb-0">
            <h2>{q ? "ライブ" : ""}{q && year ? " " : ""}{year ? `${year}年` : "公演未設定"}</h2>
          </div>
          <ul>
            {lives.filter((l) => l.year === year).map((l) => {
              const video = canSeeVideo ? videoText(l) : "";
              return (
                <li key={l.id}>
                  <Link href={l.href} prefetch={false} className={styles.row}>
                    <Cover live={l} />
                    <span className="flex min-w-0 flex-col gap-x-4 gap-y-1.5 md:flex-row md:items-center md:justify-between">
                      <span className="min-w-0">
                        <span className={cn(styles.title, "!line-clamp-none")}>{l.name}</span>
                        <span className={styles.meta}>{[l.days, l.venue].filter(Boolean).join("　")}</span>
                        {video && <span className={styles.meta}>{video}</span>}
                        <LiveMarks marks={marksOf(l)} viewpoint={picked} />
                      </span>
                      {!l.cover && l.images.length > 0 && (
                        <span className="flex shrink-0 gap-1">
                          {l.images.map((src) => (
                            <SketchImage key={src} src={src} alt="" className="h-12 w-8 rounded bg-white object-contain md:h-[60px] md:w-10" />
                          ))}
                        </span>
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {rows.length === 0 ? <p className="empty">ライブはまだありません。</p> : lives.length === 0 && (!q || songs.length === 0) && <p className="empty">{q ? `「${query}」は見つかりません。` : "当てはまるライブはありません。"}</p>}
    </>
  );
}

/** 1 つのライブの、動画をまとめた印。何も無ければ行を足さない */
function LiveMarks({ marks, viewpoint }: { marks: VideoMark[]; viewpoint: { id: string; name: string } | null }) {
  const of = (n: number) => (marks.length > 1 ? ` ${n} / ${marks.length}本` : "");
  const [seen, clips, done] = [countRead(marks), marks.reduce((n, m) => n + m.clips, 0), viewpoint ? countDone(marks, viewpoint.id) : 0];
  const partway = marks.some((m) => m.position > 0);
  if (!seen && !clips && !done && !partway) return null;
  return (
    <span className={styles.marks}>
      {partway && <b className={styles.partway}>途中</b>}
      {seen > 0 && <span>見た{of(seen)}</span>}
      {clips > 0 && <b>クリップ {clips}</b>}
      {done > 0 && <b>✓ {viewpoint!.name}{of(done)}</b>}
    </span>
  );
}

/** 絵の無いライブは、初日の日付だけの無地の枠。題はすぐ横にある */
function Cover({ live: l }: { live: LiveListRow }) {
  if (l.cover) return <LiveThumbImage thumb={l.cover} className={styles.thumb} />;
  return (
    <span className={cn(styles.thumb, styles.blank, "!text-base")} aria-hidden>
      {l.performances[0] ? frameDay(l.performances[0].date) : "ライブ"}
    </span>
  );
}

type Take = { name: string; date: string; label: string; no: number; video: boolean };

/** 曲名に当たった曲ごとに、披露したライブ。動画のあるライブを先に */
function findSongs(rows: LiveListRow[], q: string) {
  const found = new Map<string, { key: string; title: string; lives: Map<string, { live: LiveListRow; takes: Take[] }> }>();
  for (const live of rows)
    for (const p of live.performances)
      p.songs.forEach((s, i) => {
        const key = normalizeSongTitle(s.title);
        if (!key.includes(q)) return;
        if (!found.has(key)) found.set(key, { key, title: s.title, lives: new Map() });
        const at = found.get(key)!.lives;
        if (!at.has(live.id)) at.set(live.id, { live, takes: [] });
        at.get(live.id)!.takes.push({ name: p.name, date: p.date, label: p.label, no: i + 1, video: s.video });
      });
  const has = (l: { takes: Take[] }) => (l.takes.some((t) => t.video) ? 1 : 0);
  return [...found.values()]
    .map((s) => ({ ...s, lives: [...s.lives.values()].sort((a, b) => has(b) - has(a)) }))
    .sort((a, b) => Number(b.key === q) - Number(a.key === q) || has(b.lives[0]) - has(a.lives[0]) || b.lives.length - a.lives.length)
    .slice(0, MAX_SONGS);
}
