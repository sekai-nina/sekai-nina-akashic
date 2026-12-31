"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useTransition } from "react";
import { replaceUrl } from "@/components/use-page-back";
import { useReturnState } from "@/components/use-return-state";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import type { TalkWriter } from "@/lib/domain/look-back-talks";
import { ymLabel, type Viewpoint } from "@/lib/look-back/blogs";
import {
  hasDayMarks, matchesTalkDay, mdLabel, MENTION_TALKS, NINA_TALKS, resumeTalkDay, TALK_STATE_LABELS, talkListHref, talkMonths, talkQuery, talkReadHref,
  type TalkDayRow, type TalkFilter, type TalkState,
} from "@/lib/look-back/talks";
import styles from "../look-back.module.css";
import { useReads, withTalkReads } from "../read-store";
import own from "./talk.module.css";

export function TalkList({
  rows: saved,
  writers,
  initial,
  viewpoints,
  current,
  now,
  canEditViewpoints,
}: {
  rows: TalkDayRow[];
  writers: TalkWriter[];
  initial: TalkFilter;
  viewpoints: Viewpoint[];
  current: string | null;
  /** 一覧を作った時刻。読み進めても、開いた月の日の並びを動かさないため */
  now: number;
  canEditViewpoints: boolean;
}) {
  const router = useRouter();
  const { talks, marks } = useReads();
  const { who } = initial;
  const rows = useMemo(() => withTalkReads(saved, who, { talks, marks }), [saved, who, talks, marks]);
  const marked = hasDayMarks(who);
  const viewpoint = useViewpoint(current);
  const picked = (marked && viewpoints.find((v) => v.id === viewpoint.id && !v.archived)) || null;
  const [chosen, setChosen] = useReturnState("/look-back/talk", "state", initial.state);
  const [moving, startMove] = useTransition();
  // 観点なしでは「まだ / 済み」を決められない
  const state: TalkState = !picked && (chosen === "undone" || chosen === "done") ? "all" : chosen;
  const filter: TalkFilter = { who, state, viewpoint: picked?.id ?? "", at: 0 };

  const days = rows.filter((r) => matchesTalkDay(r, filter));
  // 前に開いた一覧が手元から出たときも、いま見えている並びで読み始める
  const lastSeen = Math.max(now, ...[...talks.values()].map((t) => Date.parse(t.seenAt)));
  const via = talkQuery({ ...filter, at: state === "all" || state === "voice" ? 0 : lastSeen });
  const resume = state === "all" ? resumeTalkDay(rows) : null;
  const states: { value: TalkState; label: string }[] = [
    ...(["all", "unread", "noclip", "voice"] as const).map((value) => ({ value, label: TALK_STATE_LABELS[value] })),
    ...(picked ? [{ value: "undone" as const, label: `「${picked.name}」はまだ` }, { value: "done" as const, label: `「${picked.name}」は済み` }] : []),
  ];

  return (
    <>
      {marked && (
        <div className={styles.lead}>
          <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />
          {picked && (
            <p className="meta">
              <b className={styles.count}>{picked.name}</b> {rows.filter((r) => r.done[picked.id]).length} / {rows.length}日
            </p>
          )}
        </div>
      )}
      <div className={styles.chips} role="group" aria-label="絞り込み">
        {states.map((s) => (
          <button
            key={s.value}
            type="button"
            className="chip"
            aria-pressed={state === s.value}
            onClick={() => {
              setChosen(s.value);
              replaceUrl(talkListHref({ ...filter, state: s.value }));
            }}
          >
            {s.label}
          </button>
        ))}
      </div>
      <select
        className={`input ${own.who}`}
        aria-label="だれのトーク"
        value={who}
        onChange={(e) => {
          const next = e.target.value;
          startMove(() => router.push(talkListHref({ ...filter, who: next, state: !hasDayMarks(next) && (state === "undone" || state === "done") ? "all" : state })));
        }}
      >
        <option value={NINA_TALKS}>坂井新奈{who === NINA_TALKS && `（${rows.length}日）`}</option>
        <option value={MENTION_TALKS}>新奈の話が出るトーク{who === MENTION_TALKS && `（${rows.length}日）`}</option>
        <optgroup label="ほかのメンバー">
          {writers.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
              {who === w.id && `（${rows.length}日）`}
            </option>
          ))}
        </optgroup>
      </select>
      <div className={moving ? "opacity-50" : undefined} aria-busy={moving}>
        <div className={own.head}>
          <p className="meta">
            {days.length}日　読んだ {days.filter((d) => d.readAt).length}日
          </p>
          {state === "all" && days.length > 0 && (
            <Link href={talkReadHref((resume ?? days[0]).day.slice(0, 7), via)} prefetch={false} className="btn">
              {resume ? `${mdLabel(resume.day)}の続きから読む` : "はじめから読む"}
            </Link>
          )}
        </div>
        <ul className={own.months}>
          {talkMonths(days).map((m) => (
            <li key={m.ym}>
              <Link href={talkReadHref(m.ym, via)} prefetch={false} className={styles.row} data-scroll-key={m.ym}>
                <span className={styles.title}>{ymLabel(m.ym)}</span>
                <span className={styles.meta}>
                  <span>文 {m.text}</span>
                  <span>写真 {m.image}</span>
                  <span>動画 {m.video}</span>
                  <span>声 {m.audio}</span>
                </span>
                <span className={`${styles.end} ${own.monthEnd}`}>
                  <span className={styles.track} aria-hidden>
                    <i style={{ width: `${(m.read / m.days) * 100}%` }} />
                  </span>
                  <span aria-label={`${m.days}日のうち ${m.read}日を読んだ`}>
                    {m.read} / {m.days}日
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {days.length === 0 && <p className="empty">当てはまる日はありません。</p>}
      </div>
    </>
  );
}
