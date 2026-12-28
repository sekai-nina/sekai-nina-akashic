"use client";

import { senseMark, type Sense } from "@/lib/dictionary/senses";

/**
 * 語釈を書く欄。①は「意味」(`meaning`) そのもの。ふだんは欄 1 つだけで、②からは「語釈を足す」を押したときだけ出る
 */
export function SenseFields({
  meaning,
  more,
  savedIds,
  onMeaning,
  onMore,
  disabled,
}: {
  meaning: string;
  more: Sense[];
  /** 保存してある②以降の id (使用例を付けられるもの) */
  savedIds: string[];
  onMeaning: (v: string) => void;
  onMore: (v: Sense[]) => void;
  disabled: boolean;
}) {
  const many = more.length > 0;
  return (
    <div className="space-y-2">
      <span className="block text-xs text-slate-500">意味 (サイトに出す説明)</span>
      <Numbered mark={many ? senseMark(1) : null}>
        <textarea aria-label={many ? "①の語釈" : "意味"} className={`${areaCls} ${many ? "min-h-20" : "min-h-32"}`} value={meaning} onChange={(e) => onMeaning(e.target.value)} disabled={disabled} />
      </Numbered>
      {more.map((s, i) => (
        <Numbered key={s.id} mark={senseMark(i + 2)}>
          <textarea aria-label={`${senseMark(i + 2)}の語釈`} className={`${areaCls} min-h-20`} value={s.text} onChange={(e) => onMore(more.map((x) => (x.id === s.id ? { ...x, text: e.target.value } : x)))} disabled={disabled} />
          {!disabled && (
            <div className="flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
              {!savedIds.includes(s.id) && <span>保存すると、使用例を付けられます</span>}
              <button type="button" onClick={() => onMore(more.filter((x) => x.id !== s.id))} className="ml-auto py-1 text-rose-600 hover:underline">
                {senseMark(i + 2)}を消す{savedIds.includes(s.id) && " (使用例は①に移ります)"}
              </button>
            </div>
          )}
        </Numbered>
      ))}
      {!disabled && more.length < 19 && (
        <button type="button" onClick={() => onMore([...more, { id: crypto.randomUUID().slice(0, 8), text: "" }])} className="py-1 text-xs text-teal-700 underline">
          ＋ 語釈を足す ({senseMark(more.length + 2)})
        </button>
      )}
    </div>
  );
}

const areaCls = "w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-teal-500 focus:outline-none disabled:bg-slate-50";

function Numbered({ mark, children }: { mark: string | null; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      {mark && <span className="pt-1.5 text-base font-semibold text-slate-700">{mark}</span>}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
