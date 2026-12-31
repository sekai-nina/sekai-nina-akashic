export default function Loading() {
  return (
    <div className="max-w-3xl mx-auto animate-pulse">
      <div className="h-6 w-40 bg-slate-200 rounded" />
      <div className="mt-2 h-4 w-72 max-w-full bg-slate-100 rounded" />
      <div className="mt-4 space-y-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-16 bg-white border border-slate-200 rounded-lg" />
        ))}
      </div>
    </div>
  );
}
