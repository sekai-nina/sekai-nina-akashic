/** 検索の画面と同じ並び (題・検索の欄・種別の札・結果) */
export default function Loading() {
  return (
    <div className="measure-page animate-pulse" aria-busy="true">
      <div className="mb-6 h-9 w-24 rounded bg-slate-200" />
      <div className="h-[54px] w-full rounded-full border border-slate-200 bg-white" />
      <div className="mt-3 flex flex-wrap gap-1.5">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-9 w-20 rounded-full bg-slate-100" />
        ))}
      </div>
      <div className="mt-10 space-y-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="card space-y-2 p-5">
            <div className="h-4 w-3/4 rounded bg-slate-200" />
            <div className="h-3 w-full rounded bg-slate-100" />
            <div className="h-3 w-1/2 rounded bg-slate-100" />
          </div>
        ))}
      </div>
    </div>
  );
}
