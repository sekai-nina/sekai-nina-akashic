"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Check, Loader2, RotateCcw, Sparkles, X } from "lucide-react";
import { addAssetToArticleAction, addWebSourceToArticleAction } from "@/app/(main)/articles/actions";
import { applyArticleNumbers } from "@/lib/article-workflow/assist";
import { formatFootnoteTime } from "@/lib/articles/footnotes";
import type { AssistResult } from "@/lib/domain/article-assist";
import { TalkCopyAlert, TalkCopyText } from "@/components/talk-copy";
import { useFitanStudio } from "@/components/fitan/use-fitan-studio";
import type { EditorMark } from "@/app/(main)/articles/[shortId]/edit/markdown-editor";
import type { ArticleTemplate } from "@prisma/client";
import { useStudio } from "../studio-context";
import { AskEntry } from "./ask-entry";
import { KeptDraft } from "./kept-draft";
import type { ProposalMeta } from "@/lib/fitan/proposal";
import { studioAssistAction } from "./actions";
import { pickMaterialSource, pickWebSource, type MaterialSourceRef } from "./material-source";

/**
 * 「AI に頼む」の対象のエディタ。記事のエディタ (作業台) と、記事を作る前の下書きのエディタで中身が違う
 */
export interface AssistAdapter {
  /** 今の選択範囲 (空なら本文全体を頼む) */
  getSelection(): { from: number; to: number; text: string };
  getBody(): string;
  /** from〜to を置き換える。できなければ false */
  /** `quiet` = 入れた所を見せるだけで、選んだり入力欄に移ったりしない (ふぃたんのペーンから。スマホでキーボードを出さない) */
  replace(from: number, to: number, text: string, opts?: { quiet?: boolean }): boolean;
  /** ふぃたんの案の場所をエディタに出す */
  mark?(marks: EditorMark[]): void;
  /** 本文の番号が指すアセット (AI に渡すと、同じ素材の番号に直して読ませる) */
  citations(): { no: number; assetId: string | null }[];
  /** 案で使った素材 → 本文の番号 (出典が無ければ作る)。できなかったものは入れない */
  /** 値が文字列 (`"5@27:39"`) なら時刻つきの脚注にする (見返しメモ) */
  resolve(sources: AssistSourceUse[]): Promise<Map<number, number | string>>;
  /** 記事を作るときに付けるタグ・時期 (記事がまだ無いときだけ)。null で外す */
  applyMeta?(meta: ProposalMeta | null): void;
}

type Ok = Extract<AssistResult, { ok: true }>;
/** 案で使った素材。見返しメモなら時刻の抜粋 (`[12:34] 字幕の文`) と時刻つきの URL が付く */
type AssistSourceUse = Pick<Ok["sources"][number], "no" | "assetId" | "label" | "at" | "url">;

interface Session {
  /** 頼んだときの範囲と中身 (入れるときに本文が変わっていないかを見る) */
  from: number;
  to: number;
  original: string;
  whole: boolean;
  rounds: { instruction: string; result: string }[];
  /** 「メモ」タブから渡された見返しメモ (直させるときも同じものを渡す) */
  watchNoteIds: string[];
  proposal: Ok | null;
  lastInstruction: string;
}

const EXAMPLES = ["箇条書きにして", "時系列に並べて", "もっと短く", "素材にある細部も足して"];

/**
 * 人が雑に書いたメモを、素材と脚注を使って記事の文に整える (`docs/article-studio-design.md` の「AI に頼む」)。
 * 1. 本文に書きたいことを雑に書き、整えたい部分を選ぶ (選ばなければ本文全体)
 * 2. 指示 (任意) を書いて「整える」→ 案が出る (費用がかかる)
 * 3. 「入れる」で選んだ部分を置き換える / 指示を書いて「この指示で直す」で何度でも直させる
 * 入れたものは保存するまで記事にならない (いつもの保存)
 */
export function AiAssistPanel({
  dossierId,
  articleTitle,
  adapter,
  disabled = false,
  action = studioAssistAction,
}: {
  dossierId: string;
  articleTitle: string;
  adapter: AssistAdapter;
  disabled?: boolean;
  /** 差し替え口 (画面の確認で架空の案を返すときだけ) */
  action?: typeof studioAssistAction;
}) {
  const [instruction, setInstruction] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [openState, setOpen] = useState<boolean | null>(null);
  const studio = useStudio();
  const picked = studio?.assistNotes ?? [];
  // 「メモ」タブでメモを選んだら開く (閉じていても)
  const pickedCount = picked.length;
  useEffect(() => {
    if (pickedCount > 0) setOpen(true);
  }, [pickedCount]);

  function ask(next: Session) {
    setError(null);
    setNote(null);
    const instr = instruction;
    startTransition(async () => {
      const res = await action(dossierId, {
        target: next.original,
        body: adapter.getBody(),
        whole: next.whole,
        articleTitle,
        instruction: instr,
        rounds: next.rounds,
        citations: adapter.citations(),
        watchNoteIds: next.watchNoteIds,
      }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "通信に失敗しました" }));
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setSession({ ...next, proposal: res, lastInstruction: instr });
      setInstruction("");
    });
  }

  /** 最初の依頼: 今の選択 (無ければ本文全体) を整える。本文が空なら指示から書く */
  function start() {
    const sel = adapter.getSelection();
    const body = adapter.getBody();
    const whole = sel.from === sel.to || !sel.text.trim();
    const original = whole ? (body.trim() ? body : "") : sel.text;
    if (!original.trim() && !instruction.trim() && !picked.length) {
      setError("どんな記事にしたいか (何を中心に書くか) を下の欄に書いてから押してください");
      return;
    }
    ask({
      from: whole ? 0 : sel.from,
      to: whole ? body.length : sel.to,
      original,
      whole,
      rounds: [],
      watchNoteIds: picked.map((n) => n.id),
      proposal: null,
      lastInstruction: "",
    });
  }

  /** 前の案に指示を足して直させる */
  function refine() {
    if (!session?.proposal) return;
    ask({ ...session, rounds: [...session.rounds, { instruction: session.lastInstruction, result: session.proposal.text }] });
  }

  function apply() {
    const s = session;
    // トークの文の写しが残った案は入れない (人が自分で書いた本文は止めない)
    if (!s?.proposal || s.proposal.talkCopies.length > 0) return;
    const proposal = s.proposal;
    setError(null);
    startTransition(async () => {
      const body = adapter.getBody();
      // 頼んだあとで本文を触っていたら、元の中身を探し直す (見つからなければ入れない)
      let { from, to } = s;
      if (body.slice(from, to) !== s.original) {
        const at = body.indexOf(s.original);
        if (at < 0) {
          setError("頼んだあとで本文のその部分が変わったので入れられません。もう一度選んで頼んでください");
          return;
        }
        from = at;
        to = at + s.original.length;
      }
      let map: Map<number, number | string>;
      try {
        map = await adapter.resolve(proposal.sources);
      } catch (e) {
        setError(e instanceof Error ? e.message : "出典にできませんでした");
        return;
      }
      const dropped = proposal.sources.filter((x) => !map.has(x.no)).length;
      const text = applyArticleNumbers(proposal.text, map);
      if (!adapter.replace(from, to, text)) {
        setError("いまは入れられません (AI の組み込みの最中など)");
        return;
      }
      setSession(null);
      if (s.watchNoteIds.length) studio?.setAssistNotes([]);
      setNote(
        `本文に入れました。素材と見比べて確かめてから保存してください${dropped ? `（出典にできなかった素材 ${dropped} 件の ^[n] は外しました）` : ""}`
      );
    });
  }

  const proposal = session?.proposal ?? null;
  /** 本文が空 (指示から書く) */
  const empty = !adapter.getBody().trim();
  const writing = session ? !session.original.trim() : empty;
  // 開き閉じ: 触るまでは、本文が空なら開いておく (エディタを開いてすぐ指示を書ける)
  const open = openState ?? (empty || !!session || picked.length > 0);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mb-2 flex w-full items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-left text-xs text-indigo-800 hover:bg-indigo-50"
      >
        <Sparkles className="h-3.5 w-3.5 shrink-0" />
        <span className="font-semibold">AI に頼む</span>
        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[0.72rem] text-slate-500">指示から書く・選んだ部分を整える</span>
      </button>
    );
  }

  return (
    <section className="mb-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 text-sm" aria-label="AI に頼む">
      <div className="flex items-center gap-1.5">
        <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
        <h2 className="text-xs font-semibold text-slate-700">AI に頼む</h2>
        <button type="button" onClick={() => setOpen(false)} className="ml-auto text-[0.72rem] text-slate-400 hover:text-slate-600">
          閉じる
        </button>
      </div>
      <p className="mt-1 text-[0.72rem] text-slate-500">
        {empty
          ? "本文はまだ空です。どんな記事にしたいか・何を中心に書くかを書いて「指示で書く」。AI が素材を読み、^[n] 付きの下書きを書きます。"
          : "指示だけで頼むと本文全体を書き直します。雑に書いたメモや直したい部分を選んでから押すと、その部分だけ整えます。AI が素材で確かめ、^[n] を付けます。"}
        1 回数円〜数十円（素材が多いほど高い）
      </p>

      {proposal && session && (
        <div className="mt-2 rounded-md border border-slate-200 bg-white p-2">
          <div className="mb-1 flex items-center justify-between text-[0.72rem] text-slate-500">
            <span>
              案{session.rounds.length ? ` (${session.rounds.length + 1} 回目)` : ""} ·{" "}
              {writing ? "指示から書いた下書き" : session.whole ? "本文全体" : `選んだ ${session.original.length} 字`}
              {proposal.costUsd != null ? ` · 約 $${proposal.costUsd.toFixed(3)}` : ""}
            </span>
          </div>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-slate-800">
            <TalkCopyText text={proposal.text} copies={proposal.talkCopies} />
          </pre>
          {proposal.talkCopies.length > 0 && (
            <div className="mt-1.5">
              <TalkCopyAlert count={proposal.talkCopies.length} next="下の欄に指示を書いて「この指示で直す」で直させてください" />
            </div>
          )}
          {proposal.sources.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 border-t border-slate-100 pt-1.5 text-[0.72rem] text-slate-500">
              {proposal.sources.map((s) => (
                <li key={s.no}>
                  <span className="font-mono text-indigo-700">^[{s.no}]</span> {s.label}
                </li>
              ))}
              <li className="text-slate-400">番号は入れるときに記事の出典の番号に直します（無い出典は足します）</li>
            </ul>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={apply}
              disabled={pending || disabled || proposal.talkCopies.length > 0}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full bg-slate-900 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Check className="h-3 w-3" />
              {writing ? "本文に入れる" : session.whole ? "本文を置き換える" : "選んだ部分を置き換える"}
            </button>
            <button
              type="button"
              onClick={() => setSession(null)}
              disabled={pending}
              className="inline-flex items-center gap-1 h-7 px-2 rounded-full text-xs text-slate-500 hover:bg-slate-100 disabled:opacity-50"
            >
              <X className="h-3 w-3" />
              やめる
            </button>
          </div>
        </div>
      )}

      {picked.length > 0 && !proposal && (
        <div className="mt-2 rounded-md border border-indigo-200 bg-white p-2">
          <div className="text-[0.72rem] font-medium text-slate-600">渡す見返しメモ {picked.length}（前後 15 秒の字幕もあわせて渡します）</div>
          <ul className="mt-1 flex flex-wrap gap-1">
            {picked.map((n) => (
              <li key={n.id} className="inline-flex max-w-[18rem] items-center gap-0.5 rounded-full bg-indigo-50 py-0.5 pl-2 pr-0.5 text-[0.72rem] text-indigo-800">
                <span className="truncate">{n.label}</span>
                <button
                  type="button"
                  aria-label={`${n.label} を外す`}
                  onClick={() => studio?.setAssistNotes(picked.filter((x) => x.id !== n.id))}
                  className="rounded-full p-0.5 text-indigo-400 hover:bg-indigo-100 hover:text-indigo-700"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <textarea
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        rows={2}
        maxLength={1000}
        placeholder={
          proposal
            ? "直してほしいこと（例: 2 文目を削って / もっと短く）"
            : picked.length
              ? "指示（任意）空なら「メモの場面を、メモの順に記事の文にする」"
              : empty
              ? "どんな記事にしたいか（例: 焼肉屋での会話を中心に、時系列で）"
              : "指示（任意）例: 時系列に並べて"
        }
        className="mt-2 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-400"
      />
      <div className="mt-1 flex flex-wrap gap-1">
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => setInstruction((v) => (v.trim() ? `${v.trim()}。${ex}` : ex))}
            className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[0.72rem] text-slate-600 hover:bg-slate-50"
          >
            {ex}
          </button>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {proposal ? (
          <button
            type="button"
            onClick={refine}
            disabled={pending || disabled || !instruction.trim()}
            className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-indigo-600 text-xs text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
            この指示で直す
          </button>
        ) : (
          <button
            type="button"
            onClick={start}
            disabled={pending || disabled}
            className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-indigo-600 text-xs text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
            {picked.length ? (empty ? "メモから書く" : "メモを使って整える") : empty ? "指示で書く" : "整える"}
          </button>
        )}
        {pending && <span className="text-[0.72rem] text-slate-500">AI が書いています…（数十秒）</span>}
      </div>
      {error && (
        <p role="alert" className="mt-1.5 text-[0.72rem] text-red-700">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="mt-1.5 text-[0.72rem] text-emerald-700">
          {note}
        </p>
      )}
    </section>
  );
}

/** 作業台の記事のエディタ向けの、本文の上の入口 (「ふぃたんに頼む」。使えなければ「AI に頼む」)。出典は記事の出典 (無ければ未反映の出典を作り、番号を付ける) */
export function StudioAiAssist({
  dossierId,
  articleId,
  articleTitle,
  sources,
  savedBody,
  template,
  materials,
  action,
}: {
  dossierId: string;
  articleId: string;
  articleTitle: string;
  sources: MaterialSourceRef[];
  /** 保存済みの本文 */
  savedBody: string;
  template: ArticleTemplate | null;
  /** 企画の素材の数 */
  materials: number;
  /** 差し替え口 (画面の確認で架空の案を返すときだけ) */
  action?: typeof studioAssistAction;
}) {
  const studio = useStudio();
  const editor = studio?.editor ?? null;
  const api = () => studio?.apiRef.current ?? null;
  /** ここで作った出典。続けて入れても、一覧が描き直される前に同じ素材の出典を 2 つ作らない */
  const made = useRef(new Map<string, string>());
  useEffect(() => made.current.clear(), [sources]);
  const adapter: AssistAdapter = {
    getSelection: () => api()?.getSelection() ?? { from: 0, to: 0, text: "" },
    getBody: () => api()?.getBody() ?? editor?.body ?? "",
    replace: (from, to, text, opts) => {
      const ok = api()?.replaceRange(from, to, text, opts) ?? false;
      if (ok) studio?.showPane("body");
      return ok;
    },
    mark: (marks) => api()?.setMarks(marks),
    citations: () => sources.flatMap((s) => (s.sourceNo != null ? [{ no: s.sourceNo, assetId: s.assetId }] : [])),
    async resolve(used) {
      const map = new Map<number, number | string>();
      for (const u of used) {
        if (!u.assetId) {
          // ネットのページ (ふぃたん)
          if (!u.url) continue;
          const page = pickWebSource(u.url, sources);
          const key = `url:${u.url}`;
          const id = page?.id ?? made.current.get(key) ?? (await addWebSourceToArticleAction(articleId, { url: u.url, label: u.label })).id;
          if (!page) made.current.set(key, id);
          const no = page?.sourceNo ?? api()?.sourceNoFor(id);
          if (no != null) map.set(u.no, no);
          continue;
        }
        if (u.at != null) {
          // 見返しメモ: 動画の出典 (1 本につき 1 つ) の番号に、メモの時刻を付ける (`^[5@27:39]`)
          const source = pickMaterialSource({ asset: { id: u.assetId }, excerpt: "" }, sources);
          let no = source?.sourceNo ?? null;
          if (no == null) {
            const id =
              source?.id ??
              made.current.get(u.assetId) ??
              (await addAssetToArticleAction(articleId, u.assetId, { label: u.label, url: u.url ?? undefined })).id;
            made.current.set(u.assetId, id);
            no = api()?.sourceNoFor(id) ?? null;
          }
          if (no != null) map.set(u.no, `${no}@${formatFootnoteTime(u.at)}`);
          continue;
        }
        const source = pickMaterialSource({ asset: { id: u.assetId }, excerpt: "" }, sources);
        if (source?.sourceNo != null) {
          map.set(u.no, source.sourceNo);
          continue;
        }
        const id = source?.id ?? made.current.get(u.assetId) ?? (await addAssetToArticleAction(articleId, u.assetId, { label: u.label })).id;
        made.current.set(u.assetId, id);
        const no = api()?.sourceNoFor(id);
        if (no != null) map.set(u.no, no);
      }
      return map;
    },
  };
  const latest = useRef(adapter);
  latest.current = adapter;
  const busy = !editor || editor.saving || editor.merging;
  useFitanStudio({ dossierId, articleId, adapter, body: editor?.body ?? "", busy });
  return (
    <>
      <KeptDraft dossierId={dossierId} savedBody={savedBody} adapter={() => latest.current} disabled={busy} />
      <AskEntry template={template} materials={materials} panel={{ dossierId, articleTitle, adapter, disabled: busy, ...(action ? { action } : {}) }} />
    </>
  );
}
