/** 作業台と同じ並び (題・素材 | 本文 | 右の欄) */
export default function Loading() {
  return (
    <div className="animate-pulse" aria-busy="true">
      <div className="h-4 w-48 rounded bg-slate-100" />
      <div className="mb-6 mt-3 h-9 w-2/3 max-w-xl rounded bg-slate-200" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[260px_minmax(0,1fr)]">
        <div className="hidden space-y-4 md:block">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-lg bg-slate-100" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_320px]">
          <div className="h-[60vh] rounded-lg border border-slate-200 bg-white" />
          <div className="hidden h-64 rounded-lg bg-slate-100 xl:block" />
        </div>
      </div>
    </div>
  );
}
