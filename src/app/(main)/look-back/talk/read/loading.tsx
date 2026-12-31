export default function Loading() {
  return (
    <div className="mx-auto max-w-[620px] animate-pulse md:mr-[25%]">
      <div className="mb-8 h-7 w-56 rounded bg-slate-200" />
      {[60, 40, 75, 50, 35, 65, 45].map((w, i) => (
        <div key={i} className="mb-6">
          <div className="mb-2 h-3 w-10 rounded bg-slate-100" />
          <div className="h-10 rounded-2xl bg-slate-200" style={{ width: `${w}%` }} />
        </div>
      ))}
    </div>
  );
}
