"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { FilePlus2, PenLine, Sparkles, Trash2 } from "lucide-react";
import type { ArticlePreview } from "@/lib/meetgreet/types";
import type { AiDraft } from "@/lib/article-workflow/templates/types";
import { MAX_ARTICLE_CLEARANCE } from "@/lib/meetgreet/config";
import { MarkdownEditor, type MarkdownEditorHandle } from "@/app/(main)/articles/[shortId]/edit/markdown-editor";
import { previewDossierDraftAction, saveDossierArticleAction } from "@/app/(main)/dossiers/[id]/article/actions";
import { applyArticleNumbers } from "@/lib/article-workflow/assist";
import { AiAssistPanel, type AssistAdapter } from "./ai-assist";
import { studioAssistAction } from "./actions";

/**
 * 作業台の下書き (段階 3)。本文を AI が書くテンプレート (スナップ・状況つき・おでかけ・物) の新規作成で、
 * **記事を作る前に**下書きをエディタで直す。
 *
 * 1. 「指示で書く」(どんな記事にしたいかを書く・費用がかかる)、「AI に下書きを書かせる」(テンプレートどおり・費用がかかる)
 *    か「手で書く」(骨組み・費用なし) で下書きを受け取る
 * 2. エディタで直す。出典の番号は確定しているので、出典の一覧から ^[n] を差し込める
 * 3. 「この本文で記事を作る」。直した本文を下書きとして保存に渡す (指紋は出典だけを見る)。
 *    「素材と見比べて確かめた」を付けると「AI 書きたて（未確認）」にしない
 *
 * 下書きは端末 (localStorage) に控え、開き直しても消えない (AI の費用を払い直さない)。作ったら消す。
 * エディタの上の「AI に頼む」で、手で書いたメモを素材と脚注で整えさせられる (番号はこの下書きの出典の番号)
 */

type Saved = {
  v: 1;
  preview: ArticlePreview;
  body: string;
  /** 骨組み (AI を使っていない) */
  skeleton: boolean;
};

const storageKey = (dossierId: string) => `studio-draft:${dossierId}`;

function readSaved(dossierId: string): Saved | null {
  try {
    const raw = localStorage.getItem(storageKey(dossierId));
    if (!raw) return null;
    const saved = JSON.parse(raw) as Saved;
    return saved?.v === 1 && saved.preview && typeof saved.body === "string" ? saved : null;
  } catch {
    return null;
  }
}

export function StudioDraft({
  dossierId,
  actions = { preview: previewDossierDraftAction, save: saveDossierArticleAction },
}: {
  dossierId: string;
  /** 差し替え口 (画面の確認で架空データを流すときだけ渡す) */
  actions?: {
    preview: typeof previewDossierDraftAction;
    save: (...args: Parameters<typeof saveDossierArticleAction>) => ReturnType<typeof saveDossierArticleAction>;
    assist?: typeof studioAssistAction;
  };
}) {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [reviewed, setReviewed] = useState(false);
  /** 下書きのあとで素材が増減して、作るのが止まった */
  const [stale, setStale] = useState(false);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  /** 記事を作る前の「指示で書く」の指示 */
  const [instruction, setInstruction] = useState("");

  // 前回の下書きを戻す (描画のあとで読む。サーバーの HTML と食い違わないように)
  useEffect(() => {
    const prev = readSaved(dossierId);
    if (prev) {
      setSaved(prev);
      setMsg("前回の下書きを戻しました");
    }
  }, [dossierId]);

  // 直すたびに控える
  useEffect(() => {
    if (!saved) return;
    try {
      localStorage.setItem(storageKey(dossierId), JSON.stringify(saved));
    } catch {
      // 容量超えなどは控えないだけ (作業は続けられる)
    }
  }, [dossierId, saved]);

  function draft(skeleton: boolean) {
    if (saved && saved.body.trim() && !window.confirm("いまの下書きを捨てて作り直しますか？")) return;
    setMsg(skeleton ? "骨組みを組み立てています…" : "AI が下書きを書いています…（1〜2 分かかります）");
    startTransition(async () => {
      const res = await actions.preview(dossierId, skeleton).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      const p = res.preview;
      const fromAi = !skeleton && p.ai?.status === "generated" && !!p.aiDraft;
      setSaved({ v: 1, preview: p, body: p.aiDraft?.body ?? "", skeleton: !fromAi });
      setReviewed(false);
      setMsg(
        fromAi
          ? "AI の下書きをエディタに入れました。素材と見比べて直してから「この本文で記事を作る」を押してください"
          : skeleton
            ? "出典の番号を振りました。本文を書いて ^[n] で出典を付けてください"
            : `AI が使えなかったので、本文は手で書いてください（${p.ai?.reason ?? "理由不明"}）`
      );
    });
  }

  /**
   * 指示から書く: 出典の番号を振り (骨組み・AI なし)、その素材で「AI に頼む」に本文を書かせる。
   * AI が失敗しても骨組みは残す (手で書くか、エディタの上の「AI に頼む」で頼み直せる)
   */
  function writeFromInstruction() {
    const instr = instruction.trim();
    if (!instr) {
      setMsg("どんな記事にしたいか (何を中心に書くか) を書いてから押してください");
      return;
    }
    setMsg("AI が指示どおりに下書きを書いています…（数十秒〜1 分）");
    startTransition(async () => {
      const fail = (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "通信に失敗しました" });
      const res = await actions.preview(dossierId, true).catch(fail);
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      const p = res.preview;
      const ai = await (actions.assist ?? studioAssistAction)(dossierId, {
        target: "",
        body: "",
        whole: true,
        articleTitle: p.title,
        instruction: instr,
        rounds: [],
        citations: p.newSources.map((x) => ({ no: x.sourceNo, assetId: x.assetId })),
      }).catch(fail);
      if (!ai.ok) {
        setSaved({ v: 1, preview: p, body: "", skeleton: true });
        setMsg(`AI が書けませんでした（${ai.error}）。出典の番号は振ったので、手で書くか、エディタの上の「AI に頼む」で頼み直してください`);
        return;
      }
      const map = new Map(
        ai.sources.flatMap((u) => {
          const hit = u.assetId ? p.newSources.find((x) => x.assetId === u.assetId) : undefined;
          return hit ? [[u.no, hit.sourceNo] as const] : [];
        })
      );
      setSaved({ v: 1, preview: p, body: applyArticleNumbers(ai.text, map), skeleton: false });
      setReviewed(false);
      setInstruction("");
      setMsg("指示どおりの下書きをエディタに入れました。直したい部分を選んで、エディタの上の「AI に頼む」で指示を足して直せます");
    });
  }

  /** 下書きのあとで素材が増減したとき: 出典だけ取り直す (AI は呼ばない。直した本文は残す) */
  function refreshSources() {
    if (!saved) return;
    setMsg("出典を取り直しています…");
    startTransition(async () => {
      const res = await actions.preview(dossierId, true).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      const p = res.preview;
      setSaved((s) =>
        s ? { ...s, preview: { ...p, ai: s.preview.ai, aiDraft: s.preview.aiDraft } } : s
      );
      setStale(false);
      setMsg("出典を取り直しました。番号がずれていないか、出典の一覧と本文の ^[n] を見比べてください");
    });
  }

  function discard() {
    if (!window.confirm("下書きを捨てますか？")) return;
    localStorage.removeItem(storageKey(dossierId));
    setSaved(null);
    setMsg(null);
  }

  function create() {
    if (!saved) return;
    const body = saved.body.trim();
    if (!body) {
      setMsg("本文が空です");
      return;
    }
    const base = saved.preview.aiDraft;
    const aiDraft: AiDraft = {
      body,
      tags: base?.tags ?? [],
      title: base?.title ?? null,
      date: base?.date ?? null,
      dateDisplay: base?.dateDisplay ?? null,
    };
    setMsg("記事を作っています…");
    startTransition(async () => {
      const res = await actions.save(dossierId, null, saved.preview.digest, [], aiDraft, reviewed || saved.skeleton).catch(
        (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "通信に失敗しました" })
      );
      if (!res.ok) {
        setStale(res.error.startsWith("内容が変わりました"));
        setMsg(`エラー: ${res.error}`);
        return;
      }
      localStorage.removeItem(storageKey(dossierId));
      // 作業台はサーバー側で描き直され、記事のエディタに切り替わる
      setMsg(`記事を作りました（出典 ${res.sources} 件）`);
    });
  }

  const preview = saved?.preview ?? null;
  const sources = preview?.newSources ?? [];
  const draftMeta = preview?.aiDraft;
  // 「AI に頼む」の対象: この下書きのエディタ。出典は下書きの出典 (同じアセットの番号に直す。無ければ ^[n] を外す)
  const assistAdapter: AssistAdapter = {
    getSelection: () => editorRef.current?.getSelection() ?? { from: 0, to: 0, text: "" },
    getBody: () => saved?.body ?? "",
    replace: (from, to, text) => {
      if (!editorRef.current) return false;
      editorRef.current.replaceRange(from, to, text);
      return true;
    },
    citations: () => sources.map((s) => ({ no: s.sourceNo, assetId: s.assetId })),
    resolve: async (used) =>
      new Map(
        used.flatMap((u) => {
          const hit = u.assetId ? sources.find((s) => s.assetId === u.assetId) : undefined;
          return hit ? [[u.no, hit.sourceNo] as const] : [];
        })
      ),
  };

  return (
    <div className="space-y-3">
      {!saved && (
        <section className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3" aria-label="指示で書く">
          <div className="flex items-center gap-1.5">
            <Sparkles size={14} className="text-indigo-600" />
            <h2 className="text-xs font-semibold text-slate-700">AI に頼む（指示から書く）</h2>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            どんな記事にしたいか・何を中心に書くかを書いて「指示で書く」。AI が企画の素材を読み、^[n] 付きの下書きをエディタに入れます（1 回数円〜数十円）。そのあと、選んだ部分を指示で直せます
          </p>
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            disabled={pending}
            rows={3}
            placeholder="例: 焼肉屋での会話を中心に、時系列で"
            className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm"
          />
          <button
            type="button"
            onClick={writeFromInstruction}
            disabled={pending || !instruction.trim()}
            className="mt-1.5 inline-flex items-center gap-1 h-8 px-3 rounded-md bg-indigo-600 text-white text-xs hover:bg-indigo-700 disabled:opacity-50"
          >
            <Sparkles size={12} /> 指示で書く
          </button>
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => draft(false)}
          disabled={pending}
          className="inline-flex items-center gap-1 h-8 px-3 rounded-md bg-indigo-600 text-white text-xs hover:bg-indigo-700 disabled:opacity-50"
        >
          <Sparkles size={12} /> {saved && !saved.skeleton ? "AI にもう一度書かせる" : "指示なしで AI に書かせる"}
        </button>
        <button
          type="button"
          onClick={() => draft(true)}
          disabled={pending}
          className="inline-flex items-center gap-1 h-8 px-3 rounded-md border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <PenLine size={12} /> 手で書く
        </button>
        {saved && (
          <button
            type="button"
            onClick={discard}
            disabled={pending}
            className="ml-auto inline-flex items-center gap-1 h-8 px-2 rounded-md text-xs text-slate-500 hover:bg-slate-50 disabled:opacity-50"
          >
            <Trash2 size={12} /> 下書きを捨てる
          </button>
        )}
      </div>
      {!saved && (
        <p className="text-[11px] text-slate-500">
          「指示なしで AI に書かせる」はテンプレートどおりに下書きを書きます（1 回数十円）。下書きはここで直してから記事にします。「手で書く」は AI を使わず、出典の番号だけ振ります
        </p>
      )}
      {msg && (
        <p role="status" className="text-xs text-slate-600">
          {msg}
        </p>
      )}
      {stale && saved && (
        <button
          type="button"
          onClick={refreshSources}
          disabled={pending}
          className="h-8 px-3 rounded-md border border-amber-300 bg-amber-50 text-xs text-amber-900 hover:bg-amber-100 disabled:opacity-50"
        >
          出典を取り直す（直した本文はそのまま・AI は使いません）
        </button>
      )}

      {preview && saved && (
        <div className="space-y-3">
          {preview.ai?.status === "generated" && !saved.skeleton && (
            <p className="text-[11px] rounded-md px-3 py-2 border text-slate-600 bg-slate-50 border-slate-200">
              AI ({preview.ai.model}) の下書き。素材 {preview.ai.included} 件
              {preview.ai.costUsd != null ? ` · 約 $${preview.ai.costUsd.toFixed(3)}` : ""}
              。事実の取り違え・他メンバーの感想・推測が無いか確かめてください
            </p>
          )}
          {preview.droppedByClearance > 0 && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
              機密レベルが {MAX_ARTICLE_CLEARANCE} を超えるアセット {preview.droppedByClearance} 件は出典に入れていません
            </p>
          )}

          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <div>
              <dt className="inline text-slate-500">タイトル </dt>
              <dd className="inline font-medium text-slate-800">{preview.title}</dd>
            </div>
            {draftMeta?.dateDisplay && (
              <div>
                <dt className="inline text-slate-500">時期 </dt>
                <dd className="inline">{draftMeta.dateDisplay}</dd>
              </div>
            )}
            {draftMeta && draftMeta.tags.length > 0 && (
              <div>
                <dt className="inline text-slate-500">タグ </dt>
                <dd className="inline">{draftMeta.tags.join("、")}</dd>
              </div>
            )}
          </dl>
          <p className="text-[11px] text-slate-400">タイトル・時期・タグは、記事を作ったあとエディタの欄で直せます</p>

          <AiAssistPanel
            dossierId={dossierId}
            articleTitle={preview.title}
            adapter={assistAdapter}
            disabled={pending}
            {...(actions.assist ? { action: actions.assist } : {})}
          />

          <MarkdownEditor
            ref={editorRef}
            value={saved.body}
            onChange={(body) => setSaved((s) => (s ? { ...s, body } : s))}
            disabled={pending}
            candidates={[]}
            knownSourceNos={sources.map((s) => s.sourceNo)}
            className="min-h-[24rem]"
          />

          {saved.body.includes("{{場所:") && (
            <p className="text-[11px] text-slate-500">
              {"{{場所:K}}"} の行は、作るときに Google マップのカードになります（その場所の章の末尾に置きます）
            </p>
          )}

          {sources.length > 0 && (
            <div>
              <div className="mb-1 text-[11px] font-medium text-slate-600">出典（押すとカーソルの位置に ^[n] を入れます）</div>
              <ul className="flex flex-col gap-1">
                {sources.map((s) => (
                  <li key={s.sourceNo}>
                    <button
                      type="button"
                      onClick={() => editorRef.current?.insertAtCursor(`^[${s.sourceNo}]`)}
                      disabled={pending}
                      className="w-full text-left rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <span className="mr-1.5 font-mono text-indigo-700">^[{s.sourceNo}]</span>
                      {s.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <details className="rounded-md border border-slate-200 p-2">
            <summary className="cursor-pointer text-[11px] text-slate-600">
              作るときに機械が足す部分も含めた見本（関連メディア・購入リンク・場所のカードなど）
            </summary>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all text-[11px] leading-relaxed text-slate-600">
              {preview.body}
            </pre>
          </details>

          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
            {!saved.skeleton && (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} disabled={pending} />
                素材と見比べて確かめた
              </label>
            )}
            <button
              type="button"
              onClick={create}
              disabled={pending || !saved.body.trim()}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-md bg-slate-900 text-white text-xs hover:bg-slate-800 disabled:opacity-50"
            >
              <FilePlus2 size={12} /> この本文で記事を作る
            </button>
            {!reviewed && !saved.skeleton && <span className="text-[11px] text-slate-500">確かめていなければ「AI 書きたて（未確認）」として作ります</span>}
          </div>
        </div>
      )}
    </div>
  );
}
