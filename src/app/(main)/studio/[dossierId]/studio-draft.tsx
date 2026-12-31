"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { FilePlus2, Loader2, RotateCw, Sparkles, Trash2 } from "lucide-react";
import type { ArticleTemplate } from "@prisma/client";
import type { ArticlePreview } from "@/lib/meetgreet/types";
import { dropEmptyParts, emptyParts, type GuideFacts } from "@/lib/article-workflow/shape-guide";
import { autoPlaceCards } from "@/lib/article-workflow/place-cards";
import type { AiDraft } from "@/lib/article-workflow/templates/types";
import { MAX_ARTICLE_CLEARANCE } from "@/lib/meetgreet/config";
import { ImageButton } from "@/app/(main)/articles/[shortId]/edit/image-button";
import { MarkdownEditor, type MarkdownEditorHandle } from "@/app/(main)/articles/[shortId]/edit/markdown-editor";
import { previewDossierDraftAction, saveDossierArticleAction } from "@/app/(main)/dossiers/[id]/article/actions";
import {
  citeUnsavedSource,
  reconcileUnsaved,
  type ExtraSourceInput,
} from "@/lib/article-workflow/extra-sources";
import { formatFootnoteTime, footnoteTimesInBody } from "@/lib/articles/footnotes";
import { spaceFigures } from "@/lib/articles/body-images";
import { cn } from "@/lib/utils";
import { TalkBlockedDraft } from "@/components/talk-copy";
import type { TalkCopy } from "@/lib/article-workflow/talk-copy";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFitanStudio } from "@/components/fitan/use-fitan-studio";
import { useStudio } from "../studio-context";
import type { AssistAdapter } from "./ai-assist";
import { AskEntry, useCanAskFitan } from "./ask-entry";
import { hitokotoError, cleanHitokoto, type HitokotoState } from "@/lib/articles/hitokoto";
import { HitokotoField } from "@/components/hitokoto-field";
import { suggestHitokotoAction } from "@/app/(main)/articles/[shortId]/edit/actions";
import { creatingArticles, draftKey, readDraft, removeDraft, templateSources, type SavedDraft } from "./draft-storage";
import { EmptyPartsBar } from "./empty-parts-bar";
import { ShapeGuide } from "./shape-guide";
import { studioAssistAction } from "./actions";

/**
 * 作業台の本文 (記事がまだ無いとき)。**記事を作る前の段階は無く、最初から本文のエディタが 1 つある**
 * (`docs/article-studio-design.md` の「最初の保存で記事を作る」)。
 *
 * - 開くと出典の番号を振る (テンプレートの出典。AI は呼ばない)。素材・メモ・「動画を見る」から脚注を入れられる
 * - テンプレートが拾わない素材 (見返した動画など) を脚注にしたら、続きの番号で出典に足す (`extra-sources.ts`)
 * - 種類を選ぶ前から書ける。選ぶと、その記事の形が本文の下に案内として出る (`ShapeGuide`。本文の文字ではない)。
 *   種類を変えても本文はそのままで、出典の番号だけ付け替える
 * - 「ふぃたんに頼む」は記事があるときと同じ。ペーンが使えないときは「AI に頼む」とテンプレートどおりの下書きを出す
 * - 「保存」で記事 (非公開) を作る。公開リポジトリには「公開する」まで送らない。保存すると記事のエディタに替わる
 *
 * 保存までの本文は端末 (localStorage) に控え、開き直しても消えない。前の「下書き」もここに戻る
 */

/** 出典を読み込めなかったときの仮のプレビュー (出典なし)。保存には使わない */
const NO_SOURCES_PREVIEW: ArticlePreview = {
  mode: "create",
  title: "",
  body: "",
  digest: "",
  addedLines: [],
  newSources: [],
  droppedByClearance: 0,
  additions: [],
  excluded: [],
  empty: false,
  shortId: null,
  ai: null,
  aiDraft: null,
};

/** 人が確かめるまで「AI 書きたて（未確認）」で作るか。本文か、ひとことが AI の案のまま */
const needsCheck = (s: SavedDraft) => s.fromAi || (!!s.hitokotoFromAi && (s.template ?? "attribute") === "attribute" && s.preview.aiDraft?.hitokoto != null);

const EMPTY_AI_DRAFT: AiDraft = { body: "", tags: [], title: null, date: null, dateDisplay: null };

/**
 * 画面に出すエラー文。サーバーの日本語の文はそのまま、英語の内部エラー (DB のトランザクション切れなど) は出さない
 */
function readableError(message: string): string {
  return /[\u3040-\u30ff\u4e00-\u9fff]/.test(message) ? message : "読み込みに失敗しました。少し待って、もう一度お試しください";
}

export function StudioDraft({
  dossierId,
  title,
  template,
  facts,
  side,
  actions = { preview: previewDossierDraftAction, save: saveDossierArticleAction },
}: {
  dossierId: string;
  /** 企画の名前 (種類を選ぶ前は、記事の題もこれを出す) */
  title: string;
  /** 記事の種類。まだ選んでいなければ null (出典は読まず、保存もできない) */
  template: ArticleTemplate | null;
  facts: GuideFacts;
  /** 右の欄 (テンプレート・反映待ちなど) */
  side?: ReactNode;
  /** 差し替え口 (画面の確認で架空データを流すときだけ渡す) */
  actions?: {
    preview: typeof previewDossierDraftAction;
    save: (...args: Parameters<typeof saveDossierArticleAction>) => ReturnType<typeof saveDossierArticleAction>;
    assist?: typeof studioAssistAction;
  };
}) {
  const studio = useStudio();
  const canAsk = useCanAskFitan();
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [saved, setSavedState] = useState<SavedDraft | null>(null);
  const savedRef = useRef<SavedDraft | null>(null);
  const setSaved = useCallback((next: SavedDraft | null | ((s: SavedDraft | null) => SavedDraft | null)) => {
    const value = typeof next === "function" ? next(savedRef.current) : next;
    savedRef.current = value;
    setSavedState(value);
  }, []);
  const [reviewed, setReviewed] = useState(false);
  /** ペーンを開いて狭くなったとき、本文の列に右の欄を出しているか */
  const [sideTab, setSideTab] = useState(false);
  /** トークの文の写しが残って使わなかった AI の下書き (端末には控えない) */
  const [blocked, setBlocked] = useState<{ body: string; copies: TalkCopy[] } | null>(null);
  /** 保存の前に、中身の無い見出し・記号をどうするか聞いている */
  const [asking, setAsking] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  /** 上げている途中の画像の数。本文に入るまで保存を待つ */
  const [sending, setSending] = useState(0);
  /** 端末の本文を戻した / 出典を読んだ (控えるのはこの後だけ) */
  const [ready, setReady] = useState(false);

  const fail = (e: unknown) => {
    console.error("[studio-draft]", e);
    return { ok: false as const, error: "通信に失敗しました。少し待って、もう一度お試しください" };
  };

  // 開いたら: 端末に控えた本文を戻す。無ければ出典の番号だけ振る (AI は呼ばない・費用なし)
  useEffect(() => {
    const prev = readDraft(dossierId);
    if (prev) {
      setSaved(prev);
      setReady(true);
      if (prev.body.trim()) setMsg("この端末で前に書いていた本文を戻しました。「保存」すると記事（非公開）になります");
      // 前に出典を読み込めなかったまま閉じた: もう一度読み込む (本文はそのまま)
      // エディタの無い種類 (言葉（ブログ）) を挟んで種類が変わった: いまの種類の出典にする
      if (template && (prev.sourcesLoaded === false || (prev.template && prev.template !== template))) refreshSources();
      return;
    }
    if (!template) {
      setSaved({ v: 2, preview: NO_SOURCES_PREVIEW, body: "", fromAi: false, extras: [], sourcesLoaded: false });
      setReady(true);
      return;
    }
    let alive = true;
    actions
      .preview(dossierId, true)
      .catch(fail)
      .then((res) => {
        if (!alive) return;
        if (!res.ok) {
          // 読み込めなくても本文は書けるようにする (出典は「もう一度読み込む」で後から)
          console.error("[studio-draft] 出典を読み込めませんでした", res.error);
          setLoadError(readableError(res.error));
          setSaved({ v: 2, preview: NO_SOURCES_PREVIEW, body: "", fromAi: false, extras: [], sourcesLoaded: false });
          setReady(true);
          return;
        }
        setSaved({ v: 2, preview: res.preview, body: "", fromAi: false, extras: [], template });
        setReady(true);
      });
    return () => {
      alive = false;
    };
    // actions は描画ごとに作り直されるので見ない (開いたときに 1 回)
  }, [dossierId, setSaved]);

  // 種類を選んだ・変えた: 本文はそのまま、出典だけ読み直して番号を付け替える
  const templateRef = useRef(template);
  useEffect(() => {
    if (templateRef.current === template) return;
    templateRef.current = template;
    if (template) refreshSources();
  }, [template]);

  // 直すたびに控える
  useEffect(() => {
    if (!ready || !saved) return;
    try {
      localStorage.setItem(draftKey(dossierId), JSON.stringify(saved));
    } catch {
      // 容量超えなどは控えないだけ (作業は続けられる)
    }
  }, [dossierId, saved, ready]);

  // 作業台に「本文のエディタ (記事はまだ無い)」として知らせる。素材・メモ・「動画を見る」の脚注はここに来る
  const body = saved?.body ?? "";
  const setEditor = studio?.setEditor;
  useEffect(() => {
    if (!setEditor) return;
    setEditor(saved ? { body, changed: !!body.trim(), saving: pending, merging: false, numbered: {}, unsaved: true } : null);
  }, [setEditor, saved, body, pending]);
  useEffect(() => () => setEditor?.(null), [setEditor]);

  const unsavedRef = studio?.unsavedRef;
  useEffect(() => {
    if (!unsavedRef) return;
    unsavedRef.current = {
      cite(source, make) {
        const s = savedRef.current;
        const editor = editorRef.current;
        if (!s || !editor) return null;
        const r = citeUnsavedSource(templateSources(s.preview), s.extras, {
          assetId: source.assetId,
          label: source.label,
          url: source.url ?? null,
        });
        if (r.extras.length !== s.extras.length) setSaved({ ...s, extras: r.extras });
        editor.insertAtCursor(make(r.no));
        return r.no;
      },
    };
    return () => {
      unsavedRef.current = null;
    };
  }, [unsavedRef, setSaved]);

  /** 本文から消した場所のカード (`{{場所:K}}` の行など) は、保存で自動で戻さない */
  function removedCards(s: SavedDraft, next: string): Pick<SavedDraft, "skipCards"> {
    if (template !== "outing" || !facts.places.length) return {};
    const inBody = (text: string) => autoPlaceCards(text, facts.places).plan.flatMap((p) => (p.where === "body" ? [p.name] : []));
    const now = new Set(inBody(next));
    const gone = inBody(s.body).filter((n) => !now.has(n));
    return gone.length ? { skipCards: [...new Set([...(s.skipCards ?? []), ...gone])] } : {};
  }

  /** テンプレートどおりに AI に書かせる (費用がかかる)。出典も取り直す */
  function draftWithAi() {
    const s = savedRef.current;
    if (s && s.body.trim() && !window.confirm("いまの本文を AI の下書きに置き換えますか？")) return;
    setBlocked(null);
    setMsg("AI が下書きを書いています…（1〜2 分かかります）");
    startTransition(async () => {
      const res = await actions.preview(dossierId, false).catch(fail);
      if (!res.ok) {
        setMsg(`エラー: ${readableError(res.error)}`);
        return;
      }
      const p = res.preview;
      const fromAi = p.ai?.status === "generated" && !!p.aiDraft;
      if (!fromAi) {
        const talkBlocked = p.ai?.talkBlocked ?? null;
        const ai = p.ai && { ...p.ai, talkBlocked: null };
        setBlocked(talkBlocked);
        setSaved((cur) => (cur ? { ...cur, preview: { ...p, ai, aiDraft: cur.preview.aiDraft } } : cur));
        if (talkBlocked) setMsg("AI の下書きは本文に入れていません");
        else setMsg(`AI が使えませんでした（${p.ai?.reason ?? "理由不明"}）。本文は手で書くか「AI に頼む」で頼んでください`);
        return;
      }
      setSaved({ v: 2, preview: p, body: p.aiDraft?.body ?? "", fromAi: true, extras: [], skipCards: s?.skipCards, ...(template ? { template } : {}) });
      setReviewed(false);
      setMsg("AI の下書きを本文に入れました。素材と見比べて直してから「保存」を押してください");
    });
  }

  /** 素材が増減したとき: 出典を取り直し、本文の番号をアセットで付け替える (AI は呼ばない) */
  function refreshSources(after?: string) {
    const s = savedRef.current;
    const forTemplate = templateRef.current;
    if (!s || !forTemplate) return;
    const loading = s.sourcesLoaded === false;
    setMsg(loading ? "出典を読み込んでいます…" : "出典を取り直しています…");
    startTransition(async () => {
      const res = await actions.preview(dossierId, true).catch(fail);
      if (!res.ok) {
        if (loading) {
          console.error("[studio-draft] 出典を読み込めませんでした", res.error);
          setLoadError(readableError(res.error));
          setMsg(null);
        } else setMsg(`エラー: ${readableError(res.error)}`);
        return;
      }
      const cur = savedRef.current ?? s;
      // 読み込めていなかったときは出典 0 件から付け替える (足した出典はテンプレートの出典の後ろの番号になる)
      const r = reconcileUnsaved(cur.body, templateSources(cur.preview), cur.extras, templateSources(res.preview));
      const { sourcesLoaded: _wasMissing, ...rest } = cur;
      setSaved({
        ...rest,
        template: forTemplate,
        body: r.body,
        extras: r.extras,
        preview: { ...res.preview, ai: cur.preview.ai, aiDraft: cur.preview.aiDraft },
      });
      setLoadError(null);
      setMsg(after ?? (loading ? (cur.body.trim() ? "出典を読み込み、本文の番号を付け替えました" : "出典を読み込みました") : "出典を取り直し、本文の番号を付け替えました"));
    });
  }

  function discard() {
    if (!window.confirm("書いた本文を消しますか？（記事はまだ作っていません）")) return;
    // 消した本文から書いたひとことも残さない
    setSaved((s) => {
      if (!s) return s;
      const { hitokoto: _gone, ...meta } = s.preview.aiDraft ?? EMPTY_AI_DRAFT;
      return { ...s, body: "", extras: [], fromAi: false, hitokotoFromAi: false, skipCards: [], preview: { ...s.preview, aiDraft: s.preview.aiDraft && meta } };
    });
    setReviewed(false);
    setMsg(null);
  }

  /** 最初の保存: この本文で記事 (非公開) を作る */
  function create(checkEmpty = true) {
    const s = savedRef.current;
    if (!s || sending) return;
    if (!template) {
      setMsg("上で記事の種類を選んでから保存してください");
      return;
    }
    if (s.sourcesLoaded === false) {
      setMsg("出典を読み込んでから保存してください（「もう一度読み込む」）");
      return;
    }
    const text = spaceFigures(s.body.trim());
    if (!text) {
      setMsg("本文が空です");
      return;
    }
    const hitokoto = template === "attribute" && s.preview.aiDraft?.hitokoto != null ? cleanHitokoto(s.preview.aiDraft.hitokoto) : null;
    const hitokotoProblem = hitokoto === null ? null : hitokotoError(hitokoto);
    if (hitokotoProblem) {
      setMsg(hitokotoProblem);
      return;
    }
    const ask = checkEmpty && emptyParts(s.body).length > 0;
    setAsking(ask);
    if (ask) return;
    const base = s.preview.aiDraft;
    const aiDraft: AiDraft = {
      body: text,
      tags: base?.tags ?? [],
      title: base?.title ?? null,
      date: base?.date ?? null,
      dateDisplay: base?.dateDisplay ?? null,
      ...(hitokoto === null ? {} : { hitokoto }),
    };
    // 本文で使っている足した出典だけを渡す (消した脚注の出典は作らない)
    const usedNos = new Set([...text.matchAll(/\^\[(\d+)/g)].map((m) => Number(m[1])));
    const extras = s.extras.filter((e) => usedNos.has(e.no));
    setMsg("保存して記事を作っています…");
    creatingArticles.add(dossierId);
    startTransition(async () => {
      const placeCards = template === "outing" ? { shown: facts.places.map((p) => p.name), skip: s.skipCards ?? [] } : undefined;
      const res = await actions.save(dossierId, null, s.preview.digest, [], aiDraft, reviewed || !needsCheck(s), extras, placeCards).catch(fail);
      if (!res.ok) {
        creatingArticles.delete(dossierId);
        if (res.error.startsWith("内容が変わりました")) {
          // 保存の間に素材が増減した: 出典を取り直して番号を付け替え、もう一度押してもらう
          refreshSources("素材が変わったので、出典を取り直して本文の番号を付け替えました。本文を確かめて、もう一度「保存」を押してください");
          return;
        }
        setMsg(`エラー: ${readableError(res.error)}`);
        return;
      }
      removeDraft(dossierId);
      creatingArticles.delete(dossierId);
      studio?.setTypeChanged(false);
      // 作業台はサーバー側で描き直され、記事のエディタに切り替わる
      setMsg(`記事（非公開）を作りました（出典 ${res.sources} 件）`);
    });
  }

  const empties = asking ? emptyParts(body) : [];
  const preview = saved?.preview ?? null;
  const sources = preview ? templateSources(preview) : [];
  const extras = saved?.extras ?? [];
  const times = footnoteTimesInBody(body);
  const draftMeta = preview?.aiDraft;
  const hitokotoNow: HitokotoState = draftMeta?.hitokoto == null ? "unset" : saved && needsCheck(saved) && !reviewed ? "unconfirmed" : "ok";
  // 「AI に頼む」の対象: このエディタ。出典は同じアセットの番号に直す (無ければ足す。メモは時刻つき)
  const assistAdapter: AssistAdapter = {
    getSelection: () => editorRef.current?.getSelection() ?? { from: 0, to: 0, text: "" },
    getBody: () => savedRef.current?.body ?? "",
    replace: (from, to, text, opts) => {
      if (!editorRef.current) return false;
      setSideTab(false);
      studio?.setTypeChanged(false);
      editorRef.current.replaceRange(from, to, text, opts);
      if (opts?.quiet) studio?.showPane("body");
      return true;
    },
    mark: (marks) => editorRef.current?.setMarks(marks),
    citations: () => [
      ...sources.map((s) => ({ no: s.sourceNo, assetId: s.assetId })),
      ...(savedRef.current?.extras ?? []).map((e) => ({ no: e.no, assetId: e.assetId })),
    ],
    resolve: async (used) => {
      const map = new Map<number, number | string>();
      let s = savedRef.current;
      if (!s) return map;
      for (const u of used) {
        if (!u.assetId && !u.url) continue;
        const r = citeUnsavedSource(templateSources(s.preview), s.extras, { assetId: u.assetId, label: u.label, url: u.url ?? null });
        if (r.extras.length !== s.extras.length) s = { ...s, extras: r.extras };
        map.set(u.no, u.at != null ? `${r.no}@${formatFootnoteTime(u.at)}` : r.no);
      }
      if (s !== savedRef.current) setSaved(s);
      return map;
    },
    applyMeta: (meta) => {
      // ふぃたんが考えたひとことは、人が本文と見比べるまで未確認
      if (meta?.hitokoto != null) setReviewed(false);
      setSaved((s) => {
        if (!s) return s;
        // もう書いてあるひとことは消さない。案を外すときに一緒に外すのは、AI の案のままのものだけ
        const kept = !meta && s.hitokotoFromAi ? null : s.preview.aiDraft?.hitokoto;
        const hitokoto = meta?.hitokoto ?? kept;
        const base = meta ? { ...EMPTY_AI_DRAFT, ...meta } : hitokoto == null ? null : EMPTY_AI_DRAFT;
        return {
          ...s,
          ...(meta?.hitokoto != null ? { hitokotoFromAi: true } : hitokoto == null ? { hitokotoFromAi: false } : {}),
          preview: { ...s.preview, aiDraft: base && { ...base, ...(hitokoto == null ? {} : { hitokoto }) } },
        };
      });
    },
  };

  useFitanStudio({ dossierId, articleId: null, adapter: assistAdapter, body, busy: pending || !saved, meta: draftMeta });

  const saveButton = (
    <button
      type="button"
      onClick={() => create()}
      disabled={pending || !template || !saved || saved.sourcesLoaded === false || !body.trim() || sending > 0}
      className="btn"
    >
      {pending ? <Loader2 size={13} className="animate-spin" /> : <FilePlus2 size={13} />} 保存（記事を作る）
    </button>
  );

  return (
    <div
      data-side-tab={sideTab ? "" : undefined}
      className={cn(
        "studio-editor grid grid-cols-1 items-start gap-6",
        side && "@[48rem]:grid-cols-[minmax(0,1fr)_var(--studio-side,320px)]"
      )}
    >
      <div className="studio-body min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
          <p className="min-w-0 flex-1 basis-60 text-xs text-amber-900">
            <span className="font-semibold">まだ保存していません。</span>
            「保存」すると、この本文で記事（非公開）ができます。サイトに出すのは保存のあと「公開する」で
            {!template && <span className="block font-semibold">保存は、上で種類を選ぶとできます</span>}
          </p>
          {saveButton}
        </div>
        {empties.length > 0 && (
          <EmptyPartsBar
            parts={empties}
            onDrop={() => {
              setSaved((s) => s && { ...s, body: dropEmptyParts(s.body) });
              create(false);
            }}
            onKeep={() => create(false)}
            onCancel={() => setAsking(false)}
          />
        )}
        {side && (
          // ペーンを開いて狭くなった作業台だけに出る (studio.css)
          <div className="studio-side-tab">
            <Tabs value={sideTab ? "side" : "edit"} onValueChange={(v) => setSideTab(v === "side")}>
              <TabsList>
                <TabsTrigger type="button" value="edit" className="py-1 text-xs">
                  編集
                </TabsTrigger>
                <TabsTrigger type="button" value="side" className="py-1 text-xs">
                  出典・設定
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        )}
        <div className="studio-text space-y-3">
        {msg && (
          <p role="status" className="text-xs text-slate-600">
            {msg}
          </p>
        )}
        {blocked && <TalkBlockedDraft blocked={blocked} />}
        {!template && <p className="text-xs text-slate-600">種類を選ぶと、ここにその記事の形が出ます。先に書き始めても構いません。</p>}
        {template && loadError && saved?.sourcesLoaded === false && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            <p className="min-w-0 flex-1">
              <span className="font-semibold">出典を読み込めませんでした。</span>
              本文はこのまま書けます（書いた本文はこの端末に残ります）。保存は出典を読み込んでからできます
              {loadError && loadError !== "読み込みに失敗しました。少し待って、もう一度お試しください" && <>（{loadError}）</>}
            </p>
            <button
              type="button"
              onClick={() => refreshSources()}
              disabled={pending}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-red-300 bg-white px-3 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
            >
              {pending ? <Loader2 size={12} className="animate-spin" /> : <RotateCw size={12} />} もう一度読み込む
            </button>
          </div>
        )}
        {!saved ? (
          <p className="flex items-center gap-1 text-xs text-slate-500">
            <Loader2 size={12} className="animate-spin" /> 出典の番号を振っています…
          </p>
        ) : (
          <>
            {preview && preview.droppedByClearance > 0 && (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[0.72rem] text-amber-800">
                機密レベルが {MAX_ARTICLE_CLEARANCE} を超えるアセット {preview.droppedByClearance} 件は出典に入れていません
              </p>
            )}
            <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <div>
                <dt className="inline text-slate-500">タイトル </dt>
                <dd className="inline font-medium text-slate-800">{preview?.title || title}</dd>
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
              <div className="text-[0.72rem] text-slate-400">タイトル・時期・タグは保存のあと直せます</div>
            </dl>
            {template === "attribute" && (
              <div className="max-w-md">
                <HitokotoField
                  value={draftMeta?.hitokoto ?? null}
                  state={hitokotoNow}
                  onChange={(value, by) => {
                    if (by === "ai") setReviewed(false);
                    setSaved((s) => s && { ...s, hitokotoFromAi: by === "ai", preview: { ...s.preview, aiDraft: { ...(s.preview.aiDraft ?? EMPTY_AI_DRAFT), hitokoto: value } } });
                  }}
                  suggest={() => suggestHitokotoAction({ dossierId }, { type: "attribute", title: preview?.title || title, body })}
                  disabled={pending}
                  labelClassName="text-xs font-medium text-slate-700"
                />
              </div>
            )}

            <AskEntry
              template={template}
              materials={facts.materials}
              panel={{
                dossierId,
                articleTitle: preview?.title || title,
                adapter: assistAdapter,
                disabled: pending,
                ...(actions.assist ? { action: actions.assist } : {}),
              }}
            />
            {!canAsk && template && !body.trim() && (
              <button
                type="button"
                onClick={draftWithAi}
                disabled={pending}
                className="inline-flex h-8 items-center gap-1 rounded-full border border-indigo-200 bg-white px-3 text-xs text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
              >
                <Sparkles size={12} /> 指示なしで、テンプレートどおりに AI に書かせる（1 回数十円）
              </button>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <ImageButton editor={editorRef} dossierId={dossierId} disabled={pending} />
              {sending > 0 && (
                <span role="status" className="text-xs text-slate-600">
                  画像を入れ終わると保存できます
                </span>
              )}
            </div>
            <MarkdownEditor
              ref={editorRef}
              onSendingImages={setSending}
              value={body}
              onChange={(next) => setSaved((s) => (s ? { ...s, body: next, ...removedCards(s, next) } : s))}
              disabled={pending}
              candidates={[]}
              knownSourceNos={[...sources.map((s) => s.sourceNo), ...extras.map((e) => e.no)]}
              className="min-h-[24rem]"
              footer={
                template && (
                  <ShapeGuide
                    dossierId={dossierId}
                    template={template}
                    body={body}
                    facts={facts}
                    disabled={pending}
                    skipCards={saved.skipCards}
                    onSkipCards={(skipCards) => setSaved((s) => s && { ...s, skipCards })}
                    onPress={(e) => editorRef.current?.insertAt(e.at, e.text, e.cursor)}
                  />
                )
              }
            />

            {(sources.length > 0 || extras.length > 0) && (
              <div>
                <div className="mb-1 text-[0.72rem] font-medium text-slate-600">出典（押すとカーソルの位置に ^[n] を入れます）</div>
                <ul className="flex flex-col gap-1">
                  {[
                    ...sources.map((s) => ({ no: s.sourceNo, label: s.label, from: null })),
                    ...extras.map((e) => ({ no: e.no, label: e.label, from: e.assetId ? "見返し・メモから" : "ネットのページ" })),
                  ].map((s) => (
                    <li key={s.no}>
                      <button
                        type="button"
                        onClick={() => editorRef.current?.insertAtCursor(`^[${s.no}]`)}
                        disabled={pending}
                        className="w-full rounded border border-slate-200 px-2 py-1 text-left text-[0.72rem] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <span className="mr-1.5 font-mono text-indigo-700">^[{s.no}]</span>
                        {s.label}
                        {s.from && <span className="ml-1 text-slate-500">（{s.from}）</span>}
                        {(times.get(s.no) ?? []).map((sec) => (
                          <span key={sec} className="ml-1.5 font-semibold text-orange-700">
                            ▶ {formatFootnoteTime(sec)}
                          </span>
                        ))}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {preview && saved.sourcesLoaded !== false && (
              <details className="rounded-md border border-slate-200 p-2">
                <summary className="cursor-pointer text-[0.72rem] text-slate-600">
                  保存するときに機械が足す部分（関連メディア・購入リンクなど）の見本
                </summary>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all text-[0.72rem] leading-relaxed text-slate-600">
                  {preview.body}
                </pre>
              </details>
            )}

            <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
              {needsCheck(saved) && (
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                  <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} disabled={pending} />
                  {saved.fromAi ? "素材と見比べて確かめた" : "ひとことを本文と見比べて確かめた"}
                </label>
              )}
              {saveButton}
              {needsCheck(saved) && !reviewed && (
                <span className="text-[0.72rem] text-slate-500">確かめていなければ「AI 書きたて（未確認）」として作ります（公開できません）</span>
              )}
              {body.trim() && (
                <button
                  type="button"
                  onClick={discard}
                  disabled={pending}
                  className="ml-auto inline-flex h-8 items-center gap-1 rounded-full px-2 text-xs text-slate-500 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Trash2 size={12} /> 本文を消す
                </button>
              )}
              <button
                type="button"
                onClick={() => refreshSources()}
                disabled={pending || !template}
                className="h-8 rounded-full px-2 text-[0.72rem] text-slate-500 hover:bg-slate-50 disabled:opacity-50"
              >
                素材を変えたら: 出典を取り直す
              </button>
            </div>
          </>
        )}
        </div>
      </div>
      {side && <aside className="studio-side min-w-0 space-y-4">{side}</aside>}
    </div>
  );
}
