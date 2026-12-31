"use client";

import Link from "next/link";
import { useOptimistic, useState, useTransition } from "react";
import { TAGGED_GROUPS, watchGroup, type WatchGroupKey } from "@/lib/watch/groups";
import { videoHref } from "@/lib/watch/video";
import { setAssetWatchGroup } from "./watch-group-actions";

/** 動画のページ (`/watch`) のどこに並べるか。押すとそのまとまりのタグが付き、もう一度押すと外れる */
export function WatchGroupPanel({ assetId, placed, playable }: { assetId: string; /** 再生できる元 (YouTube か Drive) がある */ playable: boolean; placed: { group: WatchGroupKey; byTag: boolean } | null }) {
  const [current, setCurrent] = useOptimistic(placed);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function press(key: WatchGroupKey) {
    const off = current?.byTag && current.group === key;
    setError(null);
    startTransition(async () => {
      setCurrent(off ? null : { group: key, byTag: true });
      try {
        const res = await setAssetWatchGroup(assetId, off ? null : key);
        if (res.error) setError(res.error);
      } catch {
        setError("記録に失敗しました。時間をおいてもう一度試してください");
      }
    });
  }

  return (
    <div className="side-sec">
      <h2 id="watch-group-heading" className="label">
        動画のページ
      </h2>
      <div role="group" aria-labelledby="watch-group-heading" className="flex flex-wrap gap-1.5">
        {TAGGED_GROUPS.map((g) => (
          <button key={g.key} type="button" disabled={pending} onClick={() => press(g.key)} aria-pressed={current?.group === g.key} className="chip">
            {g.short}
          </button>
        ))}
      </div>
      {current && !current.byTag && <p className="meta mt-2">題名から自動で「{watchGroup(current.group)!.name}」に入っています</p>}
      {current && playable && !pending && (
        <Link href={videoHref({ group: current.group, id: assetId })} prefetch={false} className="section-link">
          動画のページで見る
        </Link>
      )}
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </div>
  );
}
