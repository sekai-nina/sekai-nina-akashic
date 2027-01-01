"use client";

import Link from "next/link";
import { useReturnState } from "@/components/use-return-state";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import type { Viewpoint } from "@/lib/look-back/blogs";
import { moreListHref, moreReadHref, type MoreKind, type MoreRow } from "@/lib/look-back/more";
import { CircleHead, useListMarks } from "../../list-marks";
import styles from "../../look-back.module.css";
import { StateChips } from "../../state-chips";
import { useToast } from "../../toast";
import { MoreRows, useMoreRows } from "../more-rows";

type State = "all" | "undone" | "done";

export function MoreList({ kind, rows: saved, viewpoints, current, canMark, canEditViewpoints }: {
  kind: MoreKind;
  rows: MoreRow[];
  viewpoints: Viewpoint[];
  current: string | null;
  canMark: boolean;
  canEditViewpoints: boolean;
}) {
  const rows = useMoreRows(saved);
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;
  const [chosen, setChosen] = useReturnState<State>(moreListHref(kind.key), "state", "all");
  const state = picked ? chosen : "all";
  const [toastBar, say] = useToast();
  const { kept, clearKept, mark } = useListMarks(picked?.id ?? "", say);
  const isDone = (r: MoreRow) => !!picked && !!r.done[picked.id];
  const list = rows.filter((r) => state === "all" || kept.has(r.key) || isDone(r) === (state === "done"));
  const undone = picked && rows.find((r) => !isDone(r));
  if (rows.length === 0) return <p className="empty">見られる{kind.name}はまだありません。</p>;
  return (
    <>
      <div className={styles.lead}>
        <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />
        {picked && (
          <p className="meta">
            <b className={styles.count}>{picked.name}</b> {rows.filter(isDone).length} / {rows.length}
          </p>
        )}
      </div>
      {picked && (
        <StateChips
          choices={[
            { value: "all", label: "全部" },
            { value: "undone", label: `「${picked.name}」はまだ` },
            { value: "done", label: `「${picked.name}」は済み` },
          ]}
          state={state}
          onPick={(s) => {
            setChosen(s);
            clearKept();
          }}
        />
      )}
      <p className={styles.listHead}>
        <span className="meta">
          {list.length}
          {kind.unit}
        </span>
        {undone && (
          <Link href={moreReadHref(kind.key, undone.key)} prefetch={false} className="section-link">
            まだの{kind.name}を順に見る →
          </Link>
        )}
      </p>
      {canMark && picked && list.length > 0 && <CircleHead />}
      <MoreRows kind={kind} rows={list} viewpoint={picked?.id ?? null} mark={canMark ? mark : null} />
      {list.length === 0 && <p className="empty">当てはまるものはありません。</p>}
      {toastBar}
    </>
  );
}
