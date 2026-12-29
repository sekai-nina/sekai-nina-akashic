"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertTriangle, Check, Globe, Play } from "lucide-react";
import { TalkCopyAlert, TalkCopyText } from "@/components/talk-copy";
import { formatFootnoteTime } from "@/lib/articles/footnotes";
import {
  bodyLines, circled, isForEditor, isInsertable, placeProposal, sameMeta, unplaceProposal, whereLabel,
  type Proposal, type ProposalMeta, type ProposalSet, type ProposalState,
} from "@/lib/fitan/proposal";
import { shortUrl } from "@/lib/fitan/refs";
import { cn } from "@/lib/utils";
import { insertAll, insertProposal } from "./insert-proposal";
import { fitanActions, useFitan } from "./store";

/** 案の印を残す。画面はすぐ変わり、残せなかったら知らせる */
export type MarkProposal = (n: number, state: ProposalState, applied?: string) => void;

/** a, b, c … 案に付いた出典の印。記事の番号は入れるときに決まる */
const letter = (no: number) => String.fromCharCode(96 + Math.min(no, 26));

/** 脚注の印を読める形にする。元からの番号は [3]、足す出典は [a] */
const readable = (text: string) => text.replace(/^```cardlink\n[\s\S]*?^title: "?(.+?)"?$[\s\S]*?^```$/gm, "［地図のカード］ $1").replace(/\^\[E(\d+)(?:@[\d:]+)?\]/g, "[$1]").replace(/\^\[(\d+)\]/g, (_, n: string) => `[${letter(Number(n))}]`);

/**
 * 本文への提案。入れるのは人が押したとき (1 つずつか、残り全部) だけで、保存はしない。
 * 頼んだ後で行が変わっていたら入れず、カーソルの位置に入れるかを人が選ぶ
 */
export function Proposals({ set, all, newest, newestMeta, onMark, onFix }: {
  set: ProposalSet;
  /** この会話の案の、いちばん新しいもの全部 (並べる順を決めるのに使う) */
  all: readonly Proposal[];
  /** この返事より後に、同じ番号の案が出ていれば false */
  newest(n: number): boolean;
  /** タグ・時期の案が、この会話でいちばん新しいか */
  newestMeta: boolean;
  onMark: MarkProposal;
  onFix(n: number): void;
}) {
  const { studio } = useFitan();
  const here = !!studio && isForEditor(set, studio);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const waiting = set.items.filter((p) => p.state === "open" && newest(p.n));
  const left = waiting.length;
  const meta = here && studio.articleId === null && newestMeta ? set.meta : undefined;
  const metaLeft = !!meta && !sameMeta(meta, studio?.meta);

  async function takeAll() {
    if (!studio) return;
    setBusy(true);
    setErrors(await insertAll(studio.adapter, all, waiting.map((p) => p.n), (n, applied) => onMark(n, "inserted", applied)));
    if (meta) studio.adapter().applyMeta?.(meta);
    setBusy(false);
  }
  return (
    <section aria-label="本文への提案" className="space-y-2">
      <h3 className="flex items-baseline justify-between text-xs font-semibold text-slate-600">
        <span>本文への提案 {set.items.length} つ</span>
        <span>{left ? `残り ${left}` : "全部決めました"}</span>
      </h3>
      {!here && left > 0 && (
        <p className="text-xs text-slate-600">
          <Link href={`/studio/${set.dossierId}`} className="font-semibold text-indigo-700 underline">
            この企画の作業台
          </Link>
          を開くと、本文に入れられます。
        </p>
      )}
      {set.items.map((p) => (newest(p.n) ? <Card key={p.n} p={p} all={all} here={here} onMark={onMark} onFix={onFix} locked={busy} /> : <p key={p.n} className="px-1 text-xs text-slate-500">{circled(p.n)} は、下で直しました</p>))}
      {meta && <MetaCard meta={meta} used={!metaLeft} onUse={(m) => studio?.adapter().applyMeta?.(m)} />}
      {here && left > 1 && (
        <button type="button" onClick={takeAll} disabled={busy || studio.busy} className={cn(BUTTON, "w-full border border-slate-900 bg-white text-slate-900 hover:bg-slate-50")}>
          {busy ? "入れています" : `残り ${left} つ${metaLeft ? `と${metaName(meta)}` : ""}を全部入れる`}
        </button>
      )}
      {errors.length > 0 && (
        <ul role="alert" className="space-y-0.5 text-xs text-red-700">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

const BUTTON = "min-h-10 rounded-full px-3 text-xs font-semibold disabled:opacity-40";

const metaName = (meta: ProposalMeta) => (meta.hitokoto === undefined ? "タグ・時期" : "タグ・時期・ひとこと");

/** 記事のタグ・時期の案。本文には入らず、最初の保存で記事に付く */
function MetaCard({ meta, used, onUse }: { meta: ProposalMeta; used: boolean; onUse(meta: ProposalMeta | null): void }) {
  const rows = [["題", meta.title], ["時期", meta.dateDisplay ?? meta.date], ["タグ", meta.tags.join("、")], ["ひとこと", meta.hitokoto === "" ? "なし" : meta.hitokoto]].filter(([, v]) => v);
  return (
    <div className={cn("space-y-1.5 rounded-lg border px-3 py-2", used ? "border-emerald-200 bg-emerald-50" : "border-slate-300")}>
      <p className="text-xs text-slate-600">{used ? "記事を作るときに付けます（あとで直せます）" : `記事に付ける${metaName(meta)}の案`}</p>
      <dl className="space-y-0.5">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-2">
            <dt className="shrink-0 text-slate-500">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <button type="button" onClick={() => onUse(used ? null : meta)} className={cn(BUTTON, "border border-slate-300 bg-white hover:bg-slate-50")}>
        {used ? "付けない" : "これを付ける"}
      </button>
    </div>
  );
}

function Card({ p, all, here, locked, onMark, onFix }: { p: Proposal; all: readonly Proposal[]; here: boolean; locked: boolean; onMark: MarkProposal; onFix(n: number): void }) {
  const { studio } = useFitan();
  const [inserting, setBusy] = useState(false);
  const busy = inserting || locked;
  const [error, setError] = useState<string | null>(null);
  const editor = here ? studio : null;
  const body = editor?.body ?? "";
  const stale = !!editor && p.state === "open" && placeProposal(body, p, p.text, all) === null;
  /** 入れた文が、本文に残っているか */
  const gone = !!editor && p.state === "inserted" && unplaceProposal(body, p) === null;

  async function insert(atCursor: boolean) {
    if (!editor) return;
    setBusy(true);
    setError(null);
    const r = await insertProposal(editor.adapter, p, all, atCursor);
    setBusy(false);
    if (r.ok) onMark(p.n, "inserted", r.applied);
    else setError(r.error);
  }

  function takeBack() {
    const adapter = editor?.adapter();
    const spot = adapter && unplaceProposal(adapter.getBody(), p);
    if (!adapter || !spot) return setError("入れた文がその後で変わったので、ここからは戻せません。本文で直してください");
    if (!adapter.replace(spot.from, spot.to, spot.text, { quiet: true })) return setError("いまは戻せません。保存が終わってから押してください");
    setError(null);
    onMark(p.n, "open");
  }

  const alert = error && (
    <p role="alert" className="text-xs text-red-700">
      {error}
    </p>
  );
  const text = readable(p.text);

  if (p.state === "inserted") {
    return (
      <div className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
        <div className="flex items-center gap-2">
          <Check size={14} className="shrink-0 text-emerald-700" />
          <p className="min-w-0 flex-1">
            <span className="font-bold">{circled(p.n)}</span> {gone ? "入れた文は、本文で変わっています" : "本文に入れました"}
          </p>
          {gone ? (
            <button type="button" onClick={() => onMark(p.n, "open")} className={cn(BUTTON, "border border-slate-300 bg-white font-medium")}>
              案に戻す
            </button>
          ) : (
            <button type="button" onClick={takeBack} disabled={!editor || editor.busy} className={cn(BUTTON, "border border-slate-300 bg-white font-medium")}>
              元に戻す
            </button>
          )}
        </div>
        <p className="line-clamp-2 whitespace-pre-wrap break-words text-xs text-slate-600">{text}</p>
        {p.check && <p className="text-xs text-amber-900">要確認: {p.check}</p>}
        <button type="button" onClick={() => fitanActions.setOpen(false)} className="min-h-9 text-xs font-semibold text-indigo-700 underline md:hidden">
          ペーンを閉じて本文を見る
        </button>
        {alert}
      </div>
    );
  }
  if (p.state === "skipped") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-slate-600">
        <p className="min-w-0 flex-1 truncate">
          {circled(p.n)} 入れません: {text}
        </p>
        <button type="button" onClick={() => onMark(p.n, "open")} className="min-h-9 shrink-0 text-xs font-semibold text-indigo-700 underline">
          やっぱり見直す
        </button>
      </div>
    );
  }

  const blocked = !isInsertable(p);
  return (
    <div className="space-y-2 rounded-lg border border-slate-300 px-3 py-2">
      <p className="text-xs text-slate-600">
        <span className="mr-1 text-base font-bold text-indigo-800">{circled(p.n)}</span>
        {whereLabel(p, bodyLines(body).length || p.line)}
      </p>
      {p.kind === "replace" && (
        <details className="text-xs text-slate-600">
          <summary className="min-h-6 cursor-pointer">いまの文</summary>
          <p className="mt-1 whitespace-pre-wrap break-words border-l-2 border-slate-200 pl-2">{p.original}</p>
        </details>
      )}
      <p className="whitespace-pre-wrap break-words">{p.copies?.length ? <TalkCopyText text={text} copies={p.copies.map((c) => ({ ...c, text: readable(c.text) }))} /> : text}</p>
      {p.sources.length > 0 && (
        <ul className="space-y-0.5 text-xs text-slate-600">
          {p.sources.map((s) => s.assetId === null ? (
            <li key={s.no} className="flex items-baseline gap-1">
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-sky-100 px-1 font-semibold text-sky-900">
                <Globe size={10} /> ネット [{letter(s.no)}]
              </span>
              <a href={s.url ?? undefined} target="_blank" rel="noopener noreferrer" className="min-w-0 text-sky-800 hover:underline" title={`${s.label}\n${s.url}`}>
                <span className="block truncate">{s.label}</span>
                <span className="block truncate text-slate-500">{shortUrl(s.url ?? "")}</span>
              </a>
            </li>
          ) : (
            <li key={s.no} className="flex items-baseline gap-1">
              <span className="shrink-0">もと [{letter(s.no)}]</span>
              <Link href={`/assets/${s.assetId}`} target="_blank" className="min-w-0 truncate text-indigo-700 hover:underline" title={s.label}>
                {s.label}
              </Link>
              {s.at !== undefined && s.url && (
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-indigo-700 hover:underline">
                  <Play size={10} fill="currentColor" />
                  {formatFootnoteTime(s.at)}
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
      {p.check && (
        <p className="flex gap-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>要確認: {p.check}</span>
        </p>
      )}
      {!!p.copies?.length && <TalkCopyAlert count={p.copies.length} next="「ここを直して」で頼んでください" />}
      {p.copies === null && (
        <p role="alert" className="text-xs text-red-700">
          トークの文の写しが無いかを確かめられませんでした。この案は入れられません。もう一度頼んでください
        </p>
      )}
      {stale && !blocked && <p className="text-xs text-amber-900">頼んだ後に、この行が変わりました。入れるなら、本文で入れたい行を押してから、下のボタンを押してください。</p>}
      <div className="flex flex-wrap gap-2">
        {stale && !blocked ? (
          <button type="button" onClick={() => insert(true)} disabled={busy || !editor || editor.busy} className={cn(BUTTON, "bg-slate-900 text-white hover:bg-slate-800")}>
            カーソルの行の後に入れる
          </button>
        ) : (
          <button type="button" onClick={() => insert(false)} disabled={busy || blocked || !editor || editor.busy} className={cn(BUTTON, "bg-slate-900 text-white hover:bg-slate-800")}>
            {busy ? "入れています" : "本文に入れる"}
          </button>
        )}
        <button type="button" onClick={() => onFix(p.n)} disabled={busy} className={cn(BUTTON, "border border-slate-300 hover:bg-slate-50")}>
          ここを直して
        </button>
        <button type="button" onClick={() => onMark(p.n, "skipped")} disabled={busy} className={cn(BUTTON, "font-medium text-slate-600 hover:bg-slate-50")}>
          入れない
        </button>
      </div>
      {alert}
    </div>
  );
}
