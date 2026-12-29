"use client";

import { useEffect } from "react";

/** 画面を組み立てる途中で失敗したとき。上のメニューは残り、ほかの画面へ移れる */
export default function ErrorPage({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => console.error(error), [error]);
  return (
    <div role="alert" className="empty">
      <h1 className="text-lg font-bold text-slate-900">画面を表示できませんでした</h1>
      <p className="mt-2">混み合っているか、一時的な不具合です。もう一度読み込むと直ることがあります</p>
      {/* サーバーで失敗した画面は reset() だけでは直らないので、開き直す */}
      <button type="button" onClick={() => window.location.reload()} className="btn mt-6">
        もう一度読み込む
      </button>
      {error.digest && <p className="mt-6 text-xs">番号 {error.digest}</p>}
    </div>
  );
}
