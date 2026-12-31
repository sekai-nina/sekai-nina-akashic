"use client";

import { Play } from "lucide-react";
import type { UseViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointMark } from "@/components/viewpoint/viewpoint-mark";
import { headOf, momentOf, songAt } from "@/lib/live/moments";
import type { WatchTake } from "@/lib/live/watch";
import type { Viewpoint } from "@/lib/look-back/blogs";
import type { MediaClipView } from "@/lib/look-back/media-time";
import { write } from "@/lib/look-back/write";
import { resumeAt, type VideoMark } from "@/lib/watch/marks";
import { MediaClipList } from "../../../look-back/media/media-clip-list";
import { SeenToggle } from "../../../look-back/media/seen-toggle";
import { useLastWatched } from "../../../watch/last-watched";
import css from "./live-watch.module.css";

export interface ShowMarksProps {
  /** 元の全編の動画 = 1 公演 */
  recording: string;
  takes: WatchTake[];
  /** 2 公演をまとめた画面で、どちらの公演か */
  shows: { index: number; name: string }[];
  current: number;
  onShow: (show: number) => void;
  mark: VideoMark;
  clips: MediaClipView[];
  /** いま見ている公演。「続きから」は出さない */
  watching: boolean;
  viewpoints: Viewpoint[];
  viewpoint: UseViewpoint;
  canEditViewpoints: boolean;
  onSeek: (sec: number) => void;
  onEdit: (clip: MediaClipView) => void;
  onSeen: (seen: boolean) => void;
  onMark: (viewpointId: string, done: boolean) => void;
  onFailed: () => void;
}

/** 続きから。この端末の控えは再生中に何度も替わるので、読むのはここだけ */
function Resume({ recording, takes, mark, onSeek }: Pick<ShowMarksProps, "recording" | "takes" | "mark" | "onSeek">) {
  const sec = resumeAt(mark, useLastWatched().find((w) => w.id === recording));
  const song = sec > 0 ? songAt(takes, recording, sec)?.clip : null;
  // 曲の少し前から流れている所で離れても、「−0:04」ではなく曲の頭と出す
  const from = song ? momentOf(takes, recording, { start: Math.max(sec, headOf(song)), end: null }) : null;
  return from?.song ? (
    <button type="button" className="btn-secondary mt-3" onClick={() => onSeek(sec)}>
      <Play size={12} fill="currentColor" aria-hidden /> 続きから（{from.song} {from.time}）
    </button>
  ) : null;
}

/** 1 公演のクリップと印。クリップは曲をまたいで、時刻の順に全部出す */
export function ShowMarks({ recording, takes, shows, current, onShow, mark, clips, watching, viewpoints, viewpoint, canEditViewpoints, onSeek, onEdit, onSeen, onMark, onFailed }: ShowMarksProps) {
  const name = shows.find((s) => s.index === current)?.name;
  return (
    <>
      <div className="section-head section-head--rule !mb-0">
        <h2 className="!text-lg">{name ? `${name} のクリップ` : "クリップ"}</h2>
      </div>
      {shows.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="公演">
          {shows.map((s) => (
            <button key={s.index} type="button" className="chip" aria-pressed={s.index === current} onClick={() => onShow(s.index)}>
              {s.name}
            </button>
          ))}
        </div>
      )}
      {!watching && <Resume recording={recording} takes={takes} mark={mark} onSeek={onSeek} />}
      <div className={css.clips}>
        <MediaClipList
          clips={clips}
          time={(c) => momentOf(takes, recording, c).time}
          place={(c) => momentOf(takes, recording, c).song}
          canEdit
          onSeek={onSeek}
          onEdit={onEdit}
          empty="まだありません。曲を見ながら「クリップ」を押すと、時刻つきで残せます。"
        />
      </div>
      <div className="mt-4 grid gap-3">
        <SeenToggle seen={!!mark.readAt} label={shows.length > 1 && name ? `${name} は見た` : "この公演は見た"} onSeen={onSeen} />
        <ViewpointMark
          key={recording}
          sourceKey="video"
          itemKey={recording}
          viewpoints={viewpoints}
          current={viewpoint.id}
          onChoose={viewpoint.choose}
          done={mark.done}
          canMark
          canEdit={canEditViewpoints}
          save={(_, assetId, __, done, viewpointId) => write({ kind: "mark-video", assetId, done, viewpointId })}
          onMark={onMark}
          onFailed={onFailed}
        />
      </div>
    </>
  );
}
