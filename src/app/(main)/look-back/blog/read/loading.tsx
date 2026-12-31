export default function Loading() {
  return (
    <div className="mx-auto max-w-[680px] animate-pulse">
      <div className="mb-2 h-3 w-40 rounded bg-slate-100" />
      <div className="mb-8 h-7 w-3/4 rounded bg-slate-200" />
      {[90, 75, 85, 60, 80, 70, 88, 50].map((w, i) => (
        <div key={i} className="mb-4 h-4 rounded bg-slate-200" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}
