export default function Loading() {
  return (
    <div className="mx-auto max-w-[1180px] animate-pulse">
      <div className="aspect-video bg-slate-200 max-md:-mx-4 max-md:-mt-6 md:max-w-[66%] md:rounded-lg" />
      <div className="mt-4 h-5 w-2/3 rounded bg-slate-200" />
      <div className="mt-2 h-3 w-1/3 rounded bg-slate-100" />
    </div>
  );
}
