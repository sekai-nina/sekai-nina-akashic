"use client";

import Link from "next/link";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import type { Viewpoint } from "@/lib/look-back/blogs";
import { moreListHref, type MoreKind, type MoreRow } from "@/lib/look-back/more";
import { LookBackLinks } from "../links";
import { useListMarks } from "../list-marks";
import { useToast } from "../toast";
import { MoreRows, useMoreRows } from "./more-rows";

/** 種類ごとに、ここへ出す数 */
const PER_KIND = 3;

export function MoreHome({ kinds, viewpoints, current, canMark, canEditViewpoints }: {
  kinds: { kind: MoreKind; rows: MoreRow[] }[];
  viewpoints: Viewpoint[];
  current: string | null;
  canMark: boolean;
  canEditViewpoints: boolean;
}) {
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived)?.id ?? null;
  const [toastBar, say] = useToast();
  const { mark } = useListMarks(picked ?? "", say);
  return (
    <>
      {kinds.length > 0 && <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />}
      {kinds.map((k) => (
        <Section key={k.kind.key} {...k} picked={picked} mark={canMark ? mark : null} />
      ))}
      <section className="mt-9">
        <div className="section-head !mb-0">
          <h2>探す</h2>
        </div>
        <LookBackLinks
          items={[
            { href: "/gallery", name: "写真", note: "ギャラリーで写真と短い動画を見ます" },
            { href: "/video-scenes", name: "動画の場面", note: "動画の中の新奈の場面を探します" },
          ]}
        />
      </section>
      {toastBar}
    </>
  );
}

function Section({ kind, rows: saved, picked, mark }: { kind: MoreKind; rows: MoreRow[]; picked: string | null; mark: ReturnType<typeof useListMarks>["mark"] | null }) {
  const rows = useMoreRows(saved);
  return (
    <section className="mt-5 mb-9 max-md:mb-7">
      <div className="section-head section-head--rule !mb-0">
        <h2>{kind.name}</h2>
        <span className="meta">
          {picked ? `済み ${rows.filter((r) => r.done[picked]).length} / ${rows.length}` : rows.length}
          {kind.unit}
        </span>
      </div>
      <MoreRows kind={kind} rows={rows.slice(0, PER_KIND)} viewpoint={picked} mark={mark} />
      <Link href={moreListHref(kind.key)} prefetch={false} className="section-link tap">
        {kind.name}を全部見る →
      </Link>
    </section>
  );
}
