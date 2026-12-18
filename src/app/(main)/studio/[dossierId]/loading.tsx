export default function Loading() {
  return (
    <div className="animate-pulse">
      <div className="mb-3 h-5 w-48 rounded bg-slate-200" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[260px_minmax(0,1fr)]">
        <div className="hidden space-y-2 md:block">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded-lg border border-slate-200 bg-white" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_320px]">
          <div className="h-[60vh] rounded-lg border border-slate-200 bg-white" />
          <div className="hidden h-64 rounded-lg border border-slate-200 bg-white xl:block" />
        </div>
      </div>
    </div>
  );
}
