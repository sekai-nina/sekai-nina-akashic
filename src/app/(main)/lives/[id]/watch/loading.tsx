export default function Loading() {
  return (
    <div className="mx-auto max-w-[680px] animate-pulse">
      <div className="mb-2 h-4 w-48 rounded bg-slate-100" />
      <div className="mb-8 h-9 w-2/3 rounded bg-slate-200" />
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="border-b border-slate-200 py-4">
          <div className="h-4 w-1/2 rounded bg-slate-100" />
        </div>
      ))}
    </div>
  );
}
