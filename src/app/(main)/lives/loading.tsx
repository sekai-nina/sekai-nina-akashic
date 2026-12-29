export default function Loading() {
  return (
    <div className="measure-page animate-pulse">
      <div className="mb-6 h-9 w-24 rounded bg-slate-200" />
      <div className="mb-8 h-[54px] max-w-[600px] rounded-full bg-slate-100" />
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="space-y-2 border-b border-slate-200 py-4">
          <div className="h-4 w-1/2 rounded bg-slate-200" />
          <div className="h-3 w-1/4 rounded bg-slate-100" />
        </div>
      ))}
    </div>
  );
}
