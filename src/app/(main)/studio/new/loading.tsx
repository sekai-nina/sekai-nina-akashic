export default function Loading() {
  return (
    <div className="mx-auto max-w-3xl animate-pulse space-y-3">
      <div className="h-11 w-32 rounded-lg bg-slate-100" />
      <div className="h-9 w-48 rounded bg-slate-200" />
      <div className="h-11 w-56 rounded-full bg-slate-100" />
      <div className="h-[60vh] w-full rounded-lg bg-slate-100" />
    </div>
  );
}
