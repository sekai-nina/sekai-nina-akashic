"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Pencil } from "lucide-react";
import type { MeetGreetEdition } from "@prisma/client";
import { MEETGREET_EDITION_LABELS } from "@/lib/utils";
import { deleteMeetGreetAction, updateMeetGreetAction } from "../actions";

const inputCls =
  "px-2 py-1 rounded-md border border-slate-200 bg-white text-sm text-slate-900 outline-none focus:border-slate-400";

export interface MetaFormProps {
  id: string;
  single: string;
  label: string;
  venue: string | null;
  /** 盤とペアはオンラインだけ (公開サイトのカードに出る) */
  edition: MeetGreetEdition | null;
  pairMember: string;
  /** リアルミーグリのときだけ会場名を出す (記事タイトルに使うのはリアルだけ) */
  isReal: boolean;
  /** 公開サイトに出ている回か (`SiteFields`)。過ぎた回はシングル名を直してもサイトは変わらない */
  onSite: "upcoming" | "past" | null;
  /** サイトに出る欄を直して保存したとき */
  onSaved: () => void;
}

/** シングル名・呼び分け・会場 / 盤・ペアの編集と、行の削除 (ドシエ / 収集は残る) */
export function MetaForm({
  id,
  single,
  label,
  venue,
  edition,
  pairMember,
  isReal,
  onSite,
  onSaved,
}: MetaFormProps) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [pending, startTransition] = useTransition();
  const [s, setS] = useState(single);
  const [l, setL] = useState(label);
  const [v, setV] = useState(venue ?? "");
  const [ed, setEd] = useState<MeetGreetEdition | "">(edition ?? "");
  const [pm, setPm] = useState(pairMember);
  const [msg, setMsg] = useState<string | null>(null);

  if (!editing) {
    return (
      <div className="mt-1 flex items-center gap-2 text-sm text-slate-600">
        <span>
          {single || <span className="text-slate-400">シングル未設定</span>}
          {isReal && venue && <span className="text-slate-500"> · {venue}</span>}
          {!isReal && edition && <span className="text-slate-500"> · {MEETGREET_EDITION_LABELS[edition]}</span>}
          {!isReal && pairMember && <span className="text-slate-500"> · ペア: {pairMember}</span>}
        </span>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-700"
        >
          <Pencil size={12} /> 編集
        </button>
      </div>
    );
  }

  function save() {
    startTransition(async () => {
      const res = await updateMeetGreetAction(id, {
        single: s,
        label: l,
        ...(isReal ? { venue: v } : { edition: ed || null, pairMember: pm }),
      });
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      // サイトに出る欄だけを見る。シングルは出ず、呼び分けはリアルで会場が空のときだけ会場の代わりに出る
      const changed = isReal ? v !== (venue ?? "") || (!v && l !== label) : (ed || null) !== edition || pm !== pairMember;
      if (onSite && changed) onSaved();
      setEditing(false);
    });
  }

  function remove() {
    if (!confirm("このミーグリを削除します。企画と X レポ収集は残ります。よろしいですか？")) return;
    startTransition(async () => {
      const res = await deleteMeetGreetAction(id);
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      router.push(onSite ? "/meetgreets?site=hide" : "/meetgreets");
    });
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <input
        className={inputCls + " w-72"}
        value={s}
        onChange={(e) => setS(e.target.value)}
        placeholder="シングル"
        aria-label="シングル"
      />
      <input
        className={inputCls + " w-32"}
        value={l}
        onChange={(e) => setL(e.target.value)}
        placeholder="呼び分け"
        aria-label="呼び分け"
      />
      {isReal && (
        <input
          className={inputCls + " w-40"}
          value={v}
          onChange={(e) => setV(e.target.value)}
          placeholder="会場 (例: 幕張メッセ)"
          aria-label="会場の正式名称"
        />
      )}
      {!isReal && (
        <>
          <select
            className={inputCls}
            value={ed}
            onChange={(e) => setEd(e.target.value as MeetGreetEdition | "")}
            aria-label="盤"
          >
            <option value="">盤: 未設定</option>
            {(Object.keys(MEETGREET_EDITION_LABELS) as MeetGreetEdition[]).map((k) => (
              <option key={k} value={k}>
                {MEETGREET_EDITION_LABELS[k]}
              </option>
            ))}
          </select>
          <input
            className={inputCls + " w-36"}
            value={pm}
            onChange={(e) => setPm(e.target.value)}
            placeholder="ペアの相手 (例: 上村ひなの)"
            aria-label="ペアレーンの相手"
          />
        </>
      )}
      <button
        type="button"
        onClick={save}
        disabled={pending}
        className="h-8 px-3 rounded-full bg-slate-900 text-white text-xs hover:bg-slate-800 disabled:opacity-50"
      >
        保存
      </button>
      <button
        type="button"
        onClick={() => setEditing(false)}
        className="h-8 px-3 rounded-full border border-slate-200 text-xs text-slate-600 hover:bg-slate-50"
      >
        取消
      </button>
      <button
        type="button"
        onClick={remove}
        disabled={pending}
        className="h-8 px-3 rounded-full text-xs text-red-600 hover:bg-red-50 ml-auto"
      >
        削除
      </button>
      <p className="text-xs text-slate-400 w-full">
        作成済みの企画・X レポ収集の名前は変わりません (それぞれの画面で変更してください)。
        {isReal && " 会場は記事タイトルに出ます (未入力なら呼び分けを使います)。"}
        {!isReal && " 盤とペアの相手は公開サイトのミーグリページに出ます。ペアでない回は空にしてください。"}
      </p>
      {msg && <span className="text-xs text-red-600 w-full">{msg}</span>}
    </div>
  );
}
