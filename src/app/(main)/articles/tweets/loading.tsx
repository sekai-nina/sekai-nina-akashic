export default function Loading() {
  return (
    <div className="max-w-3xl mx-auto animate-pulse">
      <div className="mb-6 space-y-2">
        <div className="max-md:hidden h-4 w-20 bg-slate-100 rounded" />
        <div className="h-7 w-40 bg-slate-200 rounded" />
        <div className="h-4 w-96 max-w-full bg-slate-100 rounded" />
      </div>
      <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="px-4 py-3 space-y-2">
            <div className="h-4 w-1/2 bg-slate-100 rounded" />
            <div className="h-14 w-full bg-slate-50 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
}
