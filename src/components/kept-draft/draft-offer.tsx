"use client";

/** 開いたときに見つかった控え。「戻す」か「捨てる」を選ぶまで、保存済みの中身には触らない */
export function DraftOffer({
  offer,
  what = "変更",
  text,
  disabled,
  onTake,
  onDiscard,
}: {
  offer: { at: number; stale: boolean } | null;
  what?: string;
  /** 控えの本文。別の保存が入っているときに、選ぶ前に読めるようにする */
  text?: string;
  disabled?: boolean;
  onTake: () => void;
  onDiscard: () => void;
}) {
  if (!offer) return null;
  return (
    <div role="status" className="mb-2 text-xs rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 flex flex-wrap items-center gap-2">
      <span>
        この端末に保存していない{what}が残っています
        {offer.at ? `（${new Date(offer.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}）` : ""}
        {offer.stale && "。そのあとに別の保存が入っています。「戻す」で控えの内容に、「捨てる」で保存済みの内容になります"}
      </span>
      {offer.stale && text && (
        <details className="order-last w-full">
          <summary className="min-h-6 cursor-pointer">中身を見る</summary>
          <pre className="mt-1 max-h-60 select-text overflow-auto whitespace-pre-wrap break-words font-sans leading-relaxed text-slate-800">{text}</pre>
        </details>
      )}
      <button type="button" disabled={disabled} onClick={onTake} className="px-2 py-0.5 rounded-full border border-amber-300 bg-white hover:bg-amber-100 disabled:opacity-50">
        戻す
      </button>
      <button type="button" disabled={disabled} onClick={onDiscard} className="px-2 py-0.5 rounded-full border border-amber-200 hover:bg-amber-100 disabled:opacity-50">
        捨てる
      </button>
    </div>
  );
}

/** 保存ボタンの横の文。「控えています」は、実際に控えられたときだけ */
export const unsavedLabel = (kept: "none" | "kept" | "failed") =>
  kept === "kept" ? "未保存の変更があります（この端末に控えています）" : kept === "failed" ? "未保存の変更があります（この端末に控えられませんでした）" : "未保存の変更があります";
