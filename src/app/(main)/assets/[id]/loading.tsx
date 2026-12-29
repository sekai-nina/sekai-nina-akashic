/** 素材の詳細と同じ並び (題・操作・本体と脇の情報) */
export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl animate-pulse" aria-busy="true">
      <div className="h-4 w-40 rounded bg-slate-100" />
      <div className="mt-3 h-9 w-2/3 rounded bg-slate-200" />
      <div className="mt-4 flex gap-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-9 w-24 rounded-full bg-slate-100" />
        ))}
      </div>
      <div className="mt-9 grid grid-cols-1 gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="h-[50vh] rounded-lg bg-slate-100" />
        <div className="space-y-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-12 rounded bg-slate-100" />
          ))}
        </div>
      </div>
    </div>
  );
}
