export default function Loading() {
  return (
    <div className="max-w-6xl mx-auto animate-pulse">
      <div className="max-md:hidden h-4 w-24 bg-slate-100 rounded mb-4" />
      <div className="h-10 w-64 bg-slate-200 rounded mb-6" />
      <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        <div className="h-96 bg-slate-100 rounded-lg" />
        <div className="h-96 bg-slate-100 rounded-lg" />
      </div>
    </div>
  );
}
