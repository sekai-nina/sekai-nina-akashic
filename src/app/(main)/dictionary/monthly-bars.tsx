/** 月ごとの回数の棒 (最初の月から今月まで、空の月も 0 で並べる) */
export function MonthlyBars({ monthly, height = 48 }: { monthly: Record<string, number>; height?: number }) {
  const keys = Object.keys(monthly).sort();
  if (keys.length === 0) return <p className="text-xs text-slate-400">まだ数えていません</p>;
  const months: string[] = [];
  const now = new Date(Date.now() + 9 * 3600_000);
  const end = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  let [y, m] = keys[0].split("-").map(Number);
  for (let i = 0; i < 240; i++) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    months.push(k);
    if (k >= end) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  const max = Math.max(1, ...months.map((k) => monthly[k] ?? 0));
  return (
    <div>
      <div className="flex items-end gap-px" style={{ height }}>
        {months.map((k) => {
          const v = monthly[k] ?? 0;
          return (
            <div
              key={k}
              title={`${k}: ${v} 回`}
              className={`flex-1 min-w-[2px] rounded-t-sm ${v ? "bg-teal-500" : "bg-slate-100"}`}
              style={{ height: v ? `${Math.max(8, (v / max) * 100)}%` : "2px" }}
            />
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-[0.72rem] text-slate-400 tabular-nums">
        <span>{months[0]}</span>
        <span>{months[months.length - 1]}</span>
      </div>
    </div>
  );
}
