"use client";

import { useStudio } from "../studio-context";

/** 直したセトリ・衣装を記事に入れるまでの、押す順。保存した所からすぐ見えるよう、画面の下に留める (スマホは下のタブの上) */
export function LiveStaleNotice() {
  const studio = useStudio();
  return (
    <div role="status" className="sticky bottom-18 z-20 mt-4 flex flex-wrap items-center gap-x-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-1 text-sm text-amber-800 shadow-sm md:bottom-4 md:mr-20">
      <p>
        直したセトリ・衣装が、まだ記事に入っていません（差分を見る → 追記する）
      </p>
      <button type="button" className="section-link min-h-11" onClick={() => studio?.apiRef.current?.showGeneration()}>
        直しを記事に入れる
      </button>
    </div>
  );
}
