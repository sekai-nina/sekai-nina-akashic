/** 残りがこれより短い所で離れたら、見終わったとみなして次は頭から */
export const NEARLY_DONE_SEC = 10;

/** 控える所。終わりの間際なら 0 (次は頭から) */
export const placeOf = (at: number, duration: number) => (at > duration - NEARLY_DONE_SEC ? 0 : at);

/** 再生画面への頼み。時刻が分からない・まだ読み込んでいないときは `time()` が null */
export interface PlayerHandle {
  time(): number | null;
  /** 終わりの間際。ここで離れたら、見終わったとみなす */
  nearlyDone(): boolean;
  /** その時刻へ移って再生する */
  seek(sec: number): void;
}

/** 位置の分かる再生画面 (YouTube・R2 のコピー) に共通 */
export interface PlayerProps {
  assetId: string;
  autoplay: boolean;
  /** その動画を始める所 (秒) */
  startAt: (assetId: string) => number;
  /** 今の位置。流れている間は数秒ごと、止めた・離れたときにも */
  onAt: (assetId: string, sec: number) => void;
  onEnded: () => void;
  onFailed: () => void;
}
