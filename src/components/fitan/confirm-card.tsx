"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import type { ConfirmView, OperationCard } from "@/lib/fitan/types";
import { TalkStopChoices } from "@/components/talk-stop";
import { cn } from "@/lib/utils";

export type CardAction = "run" | "cancel" | "renew" | "follow";
/** うまくいけば null、だめなら理由 */
export type ActOnCard = (operationId: string, action: CardAction, allowed?: string[]) => Promise<string | null>;

/** すぐ実行した変更 (緑の「✓ 入れました」) ではなく、確認カードとして出すものか */
export const isConfirmCard = (o: OperationCard) => !!o.confirm || !!o.result;

/**
 * 確認カード (docs/fitan-pane-design.md の 4)。文はすべてサーバーが今の DB から作ったもので、ふぃたんの文は入らない。
 * **実行の口を呼ぶのは、このボタンだけ。**
 */
export function ConfirmCard({ operation: o, act }: { operation: OperationCard; act: ActOnCard }) {
  const [busy, setBusy] = useState<CardAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** トークと同じ文があっても「それでも出す」を選んだ記事 */
  const [allowed, setAllowed] = useState<string[]>([]);
  const expired = useExpired(o.status === "confirm" ? o.confirm?.expiresAt : undefined);
  const status = o.status === "confirm" && expired ? "expired" : o.status;

  async function press(action: CardAction) {
    if (busy) return;
    setBusy(action);
    setError(null);
    setError(await act(o.id, action, allowed));
    // 出し直した中身は、もう一度見て選んでもらう
    if (action === "renew") setAllowed([]);
    setBusy(null);
  }
  const failure = error && (
    <p role="alert" className="mt-2 text-xs text-red-700">
      {error}
    </p>
  );

  if (o.result) {
    const { title, rows, note, links = [], follow } = o.result;
    return (
      <section aria-label={title} className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3">
        <h3 className="flex items-center gap-1 font-bold">
          <Check size={14} aria-hidden className="shrink-0 text-emerald-700" />
          {title}
        </h3>
        <Rows rows={rows} />
        {(links.length > 0 || follow) && (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Links links={links} />
            {follow && (
              <button type="button" disabled={!!busy} onClick={() => void press("follow")} className="min-h-10 text-xs font-medium text-slate-600 hover:underline disabled:text-slate-400">
                {busy ? "確かめています" : follow}
              </button>
            )}
          </div>
        )}
        {note && <p className="mt-2 text-xs text-slate-600">{note}</p>}
        {failure}
      </section>
    );
  }

  const card = o.confirm;
  if (!card) return null;

  if (status === "canceled") {
    return (
      <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
        「{card.title}」 {o.message ?? "やめました。何も変えていません"}
      </p>
    );
  }

  if (status === "stale" || status === "expired" || status === "error") {
    return (
      <section aria-label="使えなくなった確認" className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-3 text-slate-700">
        <h3 className="font-bold">{status === "error" ? "実行できませんでした" : "この確認は使えなくなりました"}</h3>
        <p className="mt-1 text-xs text-slate-500">{card.title}</p>
        <p className="mt-1 break-words">{status === "expired" ? "10 分たちました。実行していません。" : o.message}</p>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void press("renew")}
          className="mt-2 min-h-11 w-full rounded-full border border-slate-300 bg-white px-3 text-xs font-bold hover:bg-slate-50 disabled:text-slate-400"
        >
          {busy ? "確かめています" : "今の内容で確認を出し直す"}
        </button>
        {failure}
      </section>
    );
  }

  const running = status === "running" || busy === "run";
  // 「直す」のままの記事は外して送る。全部が「直す」なら押せない
  const stops = card.stops ?? [];
  const left = stops.filter((s) => !allowed.includes(s.shortId)).length;
  const total = card.sending ?? 0;
  const nothing = stops.length > 0 && total === left;
  const button = nothing ? "「直す」が選ばれています" : left > 0 ? `${left} 本を外して、${total - left} 本を push する` : card.button;
  return (
    <section data-confirm-card={o.id} aria-label={card.title} className="rounded-xl border-2 border-slate-900 bg-white px-3 py-3">
      <h3 className="font-bold">{card.title}</h3>
      <Rows rows={card.rows} />
      {card.links && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Links links={card.links} />
        </div>
      )}
      {stops.length > 0 && (
        <div className="mt-2">
          <TalkStopChoices stops={stops} allowed={allowed} onChange={setAllowed} disabled={running || !!busy} />
        </div>
      )}
      {card.caution && <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">{card.caution}</p>}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={running || !!busy || nothing}
          onClick={() => void press("run")}
          className="min-h-11 min-w-0 flex-1 rounded-full bg-slate-900 px-3 text-xs font-bold text-white hover:bg-slate-700 disabled:bg-slate-400"
        >
          {running ? "実行しています" : busy === "cancel" ? "やめています" : button}
        </button>
        <button
          type="button"
          disabled={running || !!busy}
          onClick={() => void press("cancel")}
          className="min-h-11 shrink-0 rounded-full border border-slate-300 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:text-slate-400"
        >
          やめる
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-600">
        このボタンを押すまで何も変わりません。「はい」と書いても実行しません。10 分たつと使えなくなります。{card.note}
      </p>
      {failure}
    </section>
  );
}

function Links({ links }: { links: { label: string; href: string }[] }) {
  return links.map((l) => (
    <Link key={l.href} href={l.href} className="inline-flex min-h-11 items-center rounded-full border border-slate-300 bg-white px-3 text-xs font-medium hover:bg-slate-50">
      {l.label}
    </Link>
  ));
}

function Rows({ rows }: { rows: ConfirmView["rows"] }) {
  return (
    <dl className="mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1">
      {rows.map((r, i) => (
        <div key={`${r.label}-${i}`} className="contents">
          <dt className="max-w-28 text-xs leading-5 text-slate-500">{r.label}</dt>
          <dd className={cn("break-words text-[13px] leading-5", r.strong && "font-bold", r.warn && "text-amber-800")}>
            {r.lines.map((l, n) => (
              <span key={n} className="block whitespace-pre-wrap">
                {l}
              </span>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 時間が来たら、開いたままの画面でも押せなくする (サーバーでも確かめている) */
function useExpired(expiresAt: string | undefined): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const wait = Date.parse(expiresAt) - Date.now();
    if (wait <= 0) return;
    const t = setTimeout(() => setNow(Date.now()), wait + 100);
    return () => clearTimeout(t);
  }, [expiresAt]);
  return !!expiresAt && Date.parse(expiresAt) <= now;
}
