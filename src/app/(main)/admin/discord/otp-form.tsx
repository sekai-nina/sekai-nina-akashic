"use client";

import { useState, useTransition } from "react";
import { finishOtpAction, startOtpAction } from "./actions";

/** 6 桁の登録。QR と秘密は、この画面を開いている間だけ持つ */
export function OtpForm({ registered }: { registered: boolean }) {
  const [setup, setSetup] = useState<{ qr: string; secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const begin = () =>
    start(async () => {
      const r = await startOtpAction().catch(() => ({ error: "うまくいきませんでした。もう一度押してください" }));
      setError("error" in r ? r.error : null);
      setSetup("error" in r ? null : r);
      setCode("");
    });
  const finish = () =>
    start(async () => {
      const r = await finishOtpAction(code).catch(() => ({ error: "うまくいきませんでした。もう一度押してください" }));
      setError(r.error);
      setCode("");
      if (!r.error) setSetup(null);
    });

  return (
    <div className="mt-3">
      {!setup && (
        <button type="button" onClick={begin} disabled={pending} className="rounded-full bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
          {pending ? "用意しています…" : registered ? "登録し直す" : "登録を始める"}
        </button>
      )}
      {setup && (
        <ol className="space-y-4 text-sm text-slate-700">
          <li>
            <p className="font-medium text-slate-900">1. 認証アプリで読み取る</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={setup.qr} alt="登録用の QR コード" width={200} height={200} className="mt-2 rounded border border-slate-200" />
            <p className="mt-2 text-xs text-slate-500">
              スマホだけで登録するときは、
              <a href={setup.uri} className="text-blue-600 underline">
                認証アプリで開く
              </a>
              か、次の文字をアプリに入れてください
            </p>
            <code className="mt-1 block break-all rounded bg-slate-100 px-2 py-1 text-xs">{setup.secret}</code>
          </li>
          <li>
            <label htmlFor="otp-code" className="font-medium text-slate-900">
              2. アプリに出た 6 桁を入れる
            </label>
            <form
              className="mt-2 flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                finish();
              }}
            >
              <input
                id="otp-code"
                value={code}
                onChange={(e) => setCode(e.target.value.normalize("NFKC").replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                className="w-32 rounded border border-slate-300 px-3 py-2 text-base tracking-widest"
              />
              <button type="submit" disabled={pending || code.length !== 6} className="rounded-full bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
                {pending ? "確かめています…" : "登録する"}
              </button>
              <button type="button" onClick={() => setSetup(null)} disabled={pending} className="rounded-full border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">
                やめる
              </button>
            </form>
          </li>
        </ol>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
