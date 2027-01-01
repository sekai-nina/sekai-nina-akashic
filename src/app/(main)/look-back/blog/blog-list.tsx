"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useTransition } from "react";
import { replaceUrl } from "@/components/use-page-back";
import { useReturnState } from "@/components/use-return-state";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import { textAssetKey } from "@/lib/clip-progress/material-items";
import type { BlogWriters } from "@/lib/domain/look-back-blogs";
import {
  arrange, BLOG_ORDERS, countDone, countRead, filterQuery, listHref, MENTION_BLOGS, monthsOf, NINA_BLOGS, ORDER_LABELS, readHref, STATE_LABELS, ymLabel,
  type BlogFilter, type BlogOrder, type BlogRow, type BlogState, type Viewpoint,
} from "@/lib/look-back/blogs";
import { lastDoneAt, matchesMark, stateChoices } from "@/lib/look-back/marks";
import { write } from "@/lib/look-back/write";
import styles from "../look-back.module.css";
import { CircleHead, DoneCircle, useListMarks } from "../list-marks";
import { useReads, withReads } from "../read-store";
import { StateChips } from "../state-chips";
import { useToast } from "../toast";
import { BlogRowBody } from "./blog-row";

const STEP = 60;

export function BlogList({
  rows: saved,
  writers,
  initial,
  viewpoints,
  current,
  now,
  canMark,
  canEditViewpoints,
}: {
  rows: BlogRow[];
  writers: BlogWriters;
  initial: BlogFilter;
  viewpoints: Viewpoint[];
  current: string | null;
  /** 一覧を作った時刻。開いた 1 本の並びを、読み進めても動かさないため */
  now: number;
  /** 右の丸で「クリップし切った」を付けられる */
  canMark: boolean;
  canEditViewpoints: boolean;
}) {
  const router = useRouter();
  const { reads, marks, last } = useReads();
  const rows = useMemo(() => withReads(saved, { reads, marks }), [saved, reads, marks]);
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;
  const [chosen, setChosen] = useReturnState("/look-back/blog", "filter", initial);
  const [limit, setLimit] = useReturnState("/look-back/blog", "limit", STEP);
  const [moving, startMove] = useTransition();
  const [toastBar, say] = useToast();
  const { kept, clearKept, mark } = useListMarks(picked?.id ?? "", say);
  // 観点なしでは「まだ / 済み」を決められない
  const state: BlogState = !picked && (chosen.state === "undone" || chosen.state === "done") ? "all" : chosen.state;
  const filter: BlogFilter = { ...chosen, state, viewpoint: picked?.id ?? "" };

  const change = (next: Partial<BlogFilter>) => {
    const f = { ...filter, ...next };
    setChosen(f);
    clearKept();
    setLimit(STEP);
    if (next.who) startMove(() => router.push(listHref(f)));
    else replaceUrl(listHref(f));
  };
  const list = kept.size > 0 ? arrange(rows, { ...filter, state: "all" }).filter((r) => kept.has(r.id) || matchesMark(r, filter)) : arrange(rows, filter);
  const circles = canMark && !!picked;
  // 前に開いた一覧が手元から出たときも、いま見えている並びで読み始める
  const via = filterQuery({ ...filter, at: Math.max(now, last ? Date.parse(last.at) : 0, kept.size > 0 ? 0 : lastDoneAt(rows, filter.viewpoint)) });
  return (
    <>
      <div className={styles.lead}>
        <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />
        <p className="meta">
          {picked && (
            <>
              <b className={styles.count}>{picked.name}</b> {countDone(rows, picked.id)} / {rows.length}
              <span className="mx-2">・</span>
            </>
          )}
          読んだ {countRead(rows)} / {rows.length}
        </p>
      </div>
      <div className={styles.selects}>
        <select className="input" aria-label="だれのブログ" value={filter.who} onChange={(e) => change({ who: e.target.value, ym: "" })}>
          <option value={NINA_BLOGS}>坂井新奈（{writers.nina}）</option>
          <option value={MENTION_BLOGS}>新奈の話が出るブログ（{writers.mention}）</option>
          <optgroup label="メンバーごと">
            {writers.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}（{m.count}）
              </option>
            ))}
          </optgroup>
        </select>
        <select className="input" aria-label="いつのブログ" value={filter.ym} onChange={(e) => change({ ym: e.target.value })}>
          <option value="">全部の時期</option>
          {monthsOf(rows).map((y) => (
            <optgroup key={y.year} label={`${y.year}年`}>
              <option value={y.year}>{y.year}年ぜんぶ</option>
              {y.months.map((m) => (
                <option key={m} value={m}>
                  {ymLabel(m)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <select className="input" aria-label="並べ方" value={filter.order} onChange={(e) => change({ order: e.target.value as BlogOrder })}>
          {BLOG_ORDERS.map((o) => (
            <option key={o} value={o}>
              {ORDER_LABELS[o]}
            </option>
          ))}
        </select>
      </div>
      <StateChips choices={stateChoices(STATE_LABELS, picked?.name ?? null)} state={state} onPick={(state) => change({ state })} />
      <div className={moving ? "opacity-50" : undefined} aria-busy={moving}>
        <p className={styles.listHead}>
          <span className="meta">{list.length}本</span>
          {list.length > 0 && (
            <Link href={readHref(list[0].id, via)} prefetch={false} className="section-link">
              上から順に読む →
            </Link>
          )}
        </p>
        {circles && list.length > 0 && <CircleHead />}
        <ul>
          {list.slice(0, limit).map((r) => (
            <li key={r.id} className={circles ? styles.marked : undefined}>
              <Link href={readHref(r.id, via)} prefetch={false} className={styles.row} data-scroll-key={r.id}>
                <BlogRowBody row={r} viewpoint={circles ? null : picked} withName={filter.who === MENTION_BLOGS} />
              </Link>
              {circles && (
                <DoneCircle title={r.title} done={!!r.done[picked.id]} onToggle={(done) => mark(r.id, r.title, done, (viewpointId) => write({ kind: "mark", sourceKey: "blog", itemKey: textAssetKey(r.id), done, viewpointId }))} />
              )}
            </li>
          ))}
        </ul>
        {list.length === 0 && <p className="empty">当てはまるブログはありません。</p>}
        {list.length > limit && (
          <button type="button" className="btn-secondary mt-4 w-full" onClick={() => setLimit(limit + STEP)}>
            続きを出す（あと {list.length - limit}本）
          </button>
        )}
      </div>
      {toastBar}
    </>
  );
}
