export default function Loading() {
  return (
    <div className="measure-page animate-pulse">
      <div className="mb-3 h-9 w-24 rounded bg-slate-200" />
      <div className="mb-6 h-11 border-b border-slate-200" />
      <div className="mb-8 h-[54px] max-w-[600px] rounded-full bg-slate-100" />
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 border-b border-slate-200 py-3">
          <div className="aspect-video w-28 shrink-0 rounded-lg bg-slate-200" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-3/4 rounded bg-slate-200" />
            <div className="h-3 w-1/4 rounded bg-slate-100" />
          </div>
        </div>
      ))}
    </div>
  );
}
