export default function Loading() {
  return (
    <div className="max-w-4xl mx-auto animate-pulse">
      <div className="max-md:hidden h-3 w-24 bg-slate-100 rounded mb-4" />
      <div className="h-7 w-56 bg-slate-200 rounded mb-2" />
      <div className="h-4 w-72 max-w-full bg-slate-100 rounded mb-6" />
      {Array.from({ length: 2 }).map((_, i) => (
        <div key={i} className="bg-white border border-slate-200 rounded-lg p-4 mb-4">
          <div className="h-4 w-32 bg-slate-200 rounded mb-3" />
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            {Array.from({ length: 5 }).map((_, j) => (
              <div key={j} className="aspect-[2/3] bg-slate-100 rounded" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
