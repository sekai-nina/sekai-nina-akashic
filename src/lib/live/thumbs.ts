/** 画面に渡すライブの絵 (docs/live-thumbs.md)。置き場所 (key) は渡さず、URL だけ */
export interface LiveThumbView {
  id: string;
  /** その曲の動画 (`LiveSongClip`)。曲の行にも出す */
  songClipId: string | null;
  caption: string;
  url: string;
  /** 16:9 に切るときの縦の中心 (0〜1) */
  focusY: number;
  /** 映像から切り出した絵か (Akashic の写真なら false) */
  fromVideo: boolean;
  /** 人が選んで一覧に出している */
  chosen: boolean;
}

/** 曲の動画の id → その曲の絵。2 枚あれば先の絵 */
export const thumbsByClip = (thumbs: LiveThumbView[]): Record<string, LiveThumbView> => Object.fromEntries(thumbs.toReversed().flatMap((t) => (t.songClipId ? [[t.songClipId, t]] : [])));
