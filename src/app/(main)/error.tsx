"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

/** 画面を組み立てる途中で失敗したとき。上のメニューは残り、ほかの画面へ移れる */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // サーバーで失敗した画面は、取り直してから組み立て直す
  const retry = () =>
    start(() => {
      router.refresh();
      reset();
    });
  useEffect(() => console.error(error), [error]);
  return (
    <div role="alert" className="empty">
      <h1 className="text-lg font-bold text-slate-900">画面を表示できませんでした</h1>
      <p className="mt-2">混み合っているか、一時的な不具合です。もう一度読み込むと直ることがあります</p>
      <button type="button" onClick={retry} disabled={pending} className="btn mt-6">
        {pending ? "読み込んでいます…" : "もう一度読み込む"}
      </button>
      {error.digest && <p className="mt-6 text-xs">番号 {error.digest}</p>}
    </div>
  );
}
