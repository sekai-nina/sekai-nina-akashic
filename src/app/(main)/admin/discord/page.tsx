import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { readRemote } from "@/lib/fitan/remote-store";
import { findOp } from "@/lib/ops";
import { SubmitButton } from "@/components/submit-button";
import { FITAN_PRESS_OUTCOME_LABELS, formatDate } from "@/lib/utils";
import { resumeAction, stopAction } from "./actions";
import { OtpForm } from "./otp-form";

/** Discord のふぃたんから公開・削除を押すための設定 (docs/discord-fitan-design.md の 6)。自分の分だけ */
export const dynamic = "force-dynamic";


export default async function AdminDiscordPage() {
  const session = await auth();
  if (session?.user.role !== "admin") notFound();
  const r = await readRemote(session.user);
  const on = r.holder && !r.stoppedAt;

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold text-slate-900">Discord からの公開・削除</h1>
      <p className="mt-1 text-sm text-slate-500">Discord のふぃたんに頼んで、記事の公開・push・隠すと、削除をするための設定です。止めても、Akashic の画面ではいつもどおり押せます。</p>

      <section className="mt-6 rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex items-center gap-3">
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${on ? "bg-green-500" : "bg-slate-400"}`} aria-hidden />
          <h2 className="font-medium text-slate-900">{!r.holder ? "まだ使えません" : r.stoppedAt ? "止めています" : "使えます"}</h2>
        </div>
        <p className="mt-2 text-sm text-slate-600">
          {!r.holder
            ? "公開・削除用の鍵が、あなたに発行されていません。"
            : r.stoppedAt
              ? `${formatDate(r.stoppedAt, true)} に止めました。再開するまで、Discord からは公開も削除もできません。`
              : `今日は 公開 ${r.used.publish} / ${r.limit.publish} 件、削除 ${r.used.delete} / ${r.limit.delete} 件 を使いました。`}
        </p>
        {(r.holder || r.stoppedAt) && (
          <form action={r.stoppedAt ? resumeAction : stopAction} className="mt-4">
            <SubmitButton className={`rounded-full px-4 py-2 text-sm font-medium text-white ${r.stoppedAt ? "bg-slate-900 hover:bg-slate-800" : "bg-red-600 hover:bg-red-700"}`} pendingText="切り替え中…">
              {r.stoppedAt ? "再開する" : "全部止める"}
            </SubmitButton>
          </form>
        )}
      </section>

      <section className="mt-4 rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="font-medium text-slate-900">削除に使う 6 桁</h2>
        <p className="mt-2 text-sm text-slate-600">
          {r.otpSetAt ? `${formatDate(r.otpSetAt, true)} に登録しました。` : "まだ登録していません。登録するまで、Discord で削除を頼むと、Akashic の画面へのリンクが返ります。"}
          Discord で消すたびに、認証アプリの 6 桁を入れます。ログインの 6 桁とは別のものです。
        </p>
        <OtpForm registered={!!r.otpSetAt} />
      </section>

      <section className="mt-4 rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="font-medium text-slate-900">Discord から押した記録</h2>
        {r.presses.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">まだありません。</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {r.presses.map((p) => (
              <li key={p.id} className="flex flex-wrap items-baseline gap-x-3 py-2">
                <span className="text-xs text-slate-500">{formatDate(p.at, true)}</span>
                <span className="text-slate-900">{p.summary || findOp(p.op)?.label}</span>
                <span className={`text-xs ${p.outcome === "done" ? "text-green-700" : "text-slate-500"}`}>{FITAN_PRESS_OUTCOME_LABELS[p.outcome ?? ""] ?? ""}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
