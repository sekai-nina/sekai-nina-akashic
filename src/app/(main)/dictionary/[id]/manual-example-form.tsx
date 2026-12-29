"use client";

import { useState, useTransition } from "react";
import { addManualExampleAction } from "../actions";

/**
 * 使用例を手で足す (Akashic の文に無いもの)。動画は URL と時刻、その他は出典の名前・日付・URL (任意)・ひとこと。
 * `senseId` は付ける語釈・補説 (null = ①)。`placeName` は、分ける先があるときだけ渡す。
 * 手で足した使用例は回数には入らない。日付が数えた最初より前なら「はじめて」になる
 */
export function ManualExampleForm({ entryId, senseId, placeName, onAdded }: { entryId: string; senseId: string | null; placeName: string | null; onAdded?: () => void }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"video" | "other">("video");
  const [form, setForm] = useState({ url: "", time: "", date: "", source: "", text: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submit = () =>
    startTransition(async () => {
      const res = await addManualExampleAction(entryId, {
        type,
        url: form.url.trim() || null,
        time: type === "video" ? form.time.trim() || null : null,
        date: form.date || null,
        source: form.source,
        text: form.text,
        senseId,
      });
      if (res.ok) {
        setForm({ url: "", time: "", date: "", source: "", text: "" });
        setMsg({ ok: true, text: "使用例を足しました (回数には入りません)" });
        onAdded?.();
      } else {
        setMsg({ ok: false, text: `エラー: ${res.error}` });
      }
    });

  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs text-teal-700 underline">
        ＋ 使用例を手で足す (動画・その他)
      </button>
    );

  return (
    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/50 p-3">
      <div className="flex items-center gap-1 text-xs">
        <span className="mr-1 font-medium text-slate-700">使用例を手で足す</span>
        {(
          [
            ["video", "動画"],
            ["other", "その他"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setType(k)}
            className={`rounded-full px-2.5 py-1 ${type === k ? "bg-slate-800 text-white" : "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:text-teal-600 hover:ring-teal-500"}`}
          >
            {label}
          </button>
        ))}
        <button type="button" onClick={() => setOpen(false)} className="ml-auto text-slate-500">
          閉じる
        </button>
      </div>
      <p className="text-xs text-slate-500">
        Akashic の文に無いもの (文字になっていない動画・ラジオ・雑誌など) を足します。回数には入りません。日付が今の「はじめて」より前なら、はじめてになります
      </p>
      {type === "video" ? (
        <>
          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <Labeled label="動画の URL">
              <input className={inputCls} placeholder="https://www.youtube.com/watch?v=…" value={form.url} onChange={(e) => set("url", e.target.value)} />
            </Labeled>
            <Labeled label="時刻 (m:ss)">
              <input className={inputCls} placeholder="12:34" value={form.time} onChange={(e) => set("time", e.target.value)} />
            </Labeled>
          </div>
          <div className="grid grid-cols-[9rem_1fr] gap-2">
            <Labeled label="日付 (任意)">
              <input type="date" className={inputCls} value={form.date} onChange={(e) => set("date", e.target.value)} />
            </Labeled>
            <Labeled label="題 (任意。サイトに出る)">
              <input className={inputCls} placeholder="例: 日向坂で会いましょう #123" value={form.source} onChange={(e) => set("source", e.target.value)} />
            </Labeled>
          </div>
          <Labeled label="そこで言ったこと">
            <textarea className={`${inputCls} min-h-14`} value={form.text} onChange={(e) => set("text", e.target.value)} />
          </Labeled>
        </>
      ) : (
        <>
          <div className="grid grid-cols-[1fr_9rem] gap-2">
            <Labeled label="出典の名前">
              <input className={inputCls} placeholder="例: ラジオ「〇〇」/ 雑誌「〇〇」2026年1月号" value={form.source} onChange={(e) => set("source", e.target.value)} />
            </Labeled>
            <Labeled label="日付">
              <input type="date" className={inputCls} value={form.date} onChange={(e) => set("date", e.target.value)} />
            </Labeled>
          </div>
          <Labeled label="URL (任意)">
            <input className={inputCls} placeholder="https://…" value={form.url} onChange={(e) => set("url", e.target.value)} />
          </Labeled>
          <Labeled label="ひとこと">
            <textarea className={`${inputCls} min-h-14`} value={form.text} onChange={(e) => set("text", e.target.value)} />
          </Labeled>
        </>
      )}
      <div className="flex items-center gap-2">
        <button type="button" onClick={submit} disabled={pending} className="rounded-full bg-teal-600 px-3 py-1.5 text-sm text-white hover:bg-teal-700 disabled:opacity-50">
          {placeName ? `${placeName}に足す` : "足す"}
        </button>
        {msg && <span className={`text-xs ${msg.ok ? "text-teal-700" : "text-rose-700"}`}>{msg.text}</span>}
      </div>
    </div>
  );
}

const inputCls = "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm focus:border-teal-500 focus:outline-none";

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-xs text-slate-500">{label}</span>
      {children}
    </label>
  );
}
