export default function Loading() {
  return (
    <div className="measure-page animate-pulse">
      <div className="mb-3 h-9 w-28 rounded bg-slate-200" />
      <div className="mb-6 h-11 border-b border-slate-200" />
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="space-y-2 border-b border-slate-200 py-3.5">
          <div className="h-4 w-2/3 rounded bg-slate-200" />
          <div className="h-3 w-1/4 rounded bg-slate-100" />
        </div>
      ))}
    </div>
  );
}
