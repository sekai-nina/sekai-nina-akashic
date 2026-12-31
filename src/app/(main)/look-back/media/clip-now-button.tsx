"use client";

import { useEffect, useState } from "react";
import { Scissors } from "lucide-react";

/** 今の時刻の出ているクリップのボタン。1 秒ごとに描き直すのは、ここだけ */
export function ClipNowButton({ read, format, onPress }: { /** 今の時刻。分からなければ null */ read: () => number | null; format: (sec: number) => string; onPress: () => void }) {
  const [sec, setSec] = useState<number | null>(null);
  useEffect(() => {
    const look = () => {
      const at = read();
      setSec(at === null ? null : Math.floor(at));
    };
    look();
    const timer = window.setInterval(look, 500);
    return () => window.clearInterval(timer);
  }, [read]);
  return (
    <button type="button" className="btn tabular-nums" onClick={onPress}>
      <Scissors size={16} aria-hidden /> {sec === null ? "時刻を入れてクリップ" : `${format(sec)} でクリップ`}
    </button>
  );
}
