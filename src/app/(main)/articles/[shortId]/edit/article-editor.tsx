"use client";

import { Fragment, useActionState, useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import type { ArticleSourceStatus, ArticleTemplate } from "@prisma/client";
import { flushSync } from "react-dom";
import { moveTab } from "@/lib/tab-keys";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ArticleEditFormValues } from "@/lib/articles/edit";
import {
  ARTICLE_DATE_MODE_LABELS,
  ARTICLE_FLAG_LABELS,
  ARTICLE_REVIEW_LABELS,
  ARTICLE_SOURCE_STATUS_LABELS,
  ARTICLE_TYPE_LABELS,
  cn,
  todayJst,
} from "@/lib/utils";
import { hasHitokotoField, hitokotoFingerprint, hitokotoState, type StoredHitokoto } from "@/lib/articles/hitokoto";
import { cleanAuthor, hasAuthorField, type ArticleAuthor } from "@/lib/articles/author";
import { ArticleHtml } from "@/components/article-html";
import { AuthorField } from "@/components/author-field";
import { HitokotoField } from "@/components/hitokoto-field";
import { previewArticleAction, suggestHitokotoAction, updateArticleAction, type ArticlePreview, type UpdateArticleState } from "./actions";
import { FootnoteAuditWarnings } from "../footnote-audit-warnings";
import { TagInput } from "./tag-input";
import { PlacePicker, type PlaceOption, type PlaceVisit } from "./place-picker";
import { SourceViewer } from "./source-viewer";
import { NumberControl } from "./number-control";
import { ImageButton } from "./image-button";
import { MarkdownEditor, type MarkdownEditorHandle } from "./markdown-editor";
import { FormatBar, WritingKind, WritingTitle, WRITING_PLACEHOLDER } from "./writing-fields";
import { ArticlePanel } from "./article-panel";
import type { ArticleBacklink } from "@/lib/articles/related";
import { footnoteRefsInBody, footnoteTimesInBody, nextSourceNo, unreferencedSourceIds } from "@/lib/articles/footnotes";
import { FootnotePopover, SourceTimes } from "@/components/footnote-popover";
import { nextFreeSourceNo, type NumberedSource } from "@/lib/articles/source-numbering";
import type { WikiLinkCandidate } from "@/lib/articles/wiki-link-complete";
import { isListArticle } from "@/lib/articles/list-article";
import { saveMergeAction } from "@/app/(main)/dossiers/[id]/article/actions";
import { useStudio, type StudioMergeInput } from "@/app/(main)/studio/studio-context";
import { ResizeHandle } from "@/app/(main)/studio/[dossierId]/resize-handle";
import { EmptyPartsBar } from "@/app/(main)/studio/[dossierId]/empty-parts-bar";
import { ShapeGuide } from "@/app/(main)/studio/[dossierId]/shape-guide";
import { ArticleSetlist, ArticleSetlistRow } from "@/components/live/article-setlist";
import { splitAtFirstH2, type LiveInfo } from "@/lib/live/site-setlist";
import { dropEmptyParts, emptyParts, type EmptyPart } from "@/lib/article-workflow/shape-guide";
import { insertIntoSection } from "@/lib/articles/section-insert";
import { articleDraftKey, articlePatch, isArticlePatchSaved, moveOldArticleDraft, type ArticlePatch } from "@/lib/articles/edit-draft";
import { isNextSignal } from "@/lib/kept-draft";
import { DraftOffer, unsavedLabel } from "@/components/kept-draft/draft-offer";
import { useKeptDraft } from "@/components/kept-draft/use-kept-draft";

interface SourceRef {
  id: string;
  sourceNo: number | null;
  status: ArticleSourceStatus;
  label: string;
  url: string | null;
}

const INPUT =
  "input disabled:bg-slate-50";
const ARTICLE_TYPE_OPTIONS = Object.entries(ARTICLE_TYPE_LABELS).map(([key, label]) => ({ key, label }));
/** 他のフォーム (assets/[id]/edit 等) と同じラベルの見た目 */
const LABEL = "block text-sm font-semibold mb-1";

/**
 * 記事の編集フォーム。本文 (Markdown) が主役で、frontmatter は右の欄。
 *
 * - 入力はすべて制御コンポーネント。`<form action>` は完了時に非制御の欄を reset するので、
 *   保存に失敗 (楽観ロックの衝突など) したとき入力を残すため
 * - プレビューはタブ切替時に Server Action で 1 回だけ描画する (詳細と同じパイプライン)。
 *   本文のエディタはタブに依らずマウントしたままにする (編集中のカーソル・取り消し履歴を保つ)
 * - 保存は Server Action。成功すると詳細へ redirect されるのでここには戻らない
 * - 未保存の変更は端末 (localStorage) に控え、開き直したときに戻せる (`useKeptDraft`)
 *
 * 作業台 (`studio` を渡したとき) では次を足す:
 * - 保存しても redirect しない (`stay=1`)。作業台が描き直され、新しい updatedAt で組み直される
 * - AI の組み込みの案を差し込める (`StudioEditorApi.startMerge`)。差し込み中の保存は `saveMergeAction`
 *   (本文と出典だけを書く) になるので、ほかの欄はロックする
 * - 右の欄に「AI・準備」のタブ (`studio.side`) を出す
 */
export function ArticleEditor({
  shortId,
  tagOptions,
  extraKeys,
  sources,
  placeOptions,
  linkCandidates,
  backlinks,
  needsReview,
  studio,
  live,
  authorOptions = [],
  ...loaded
}: {
  shortId: string;
  /** 楽観ロック用。読み込んだ時点の Article.updatedAt (ISO) */
  updatedAt: string;
  initial: ArticleEditFormValues;
  tagOptions: string[];
  /** モデル外の frontmatter (触らせない。表示だけ) */
  extraKeys: string[];
  sources: SourceRef[];
  /** 紐づく聖地 (操作者に見える分、記事内の並び順) */
  initialPlaces: PlaceVisit[];
  /** 追加できる聖地 (操作者に見える全件) */
  placeOptions: PlaceOption[];
  /** 本文の `[[` で補完する記事 (この記事を除く全件) */
  linkCandidates: WikiLinkCandidate[];
  /** 関連記事 (frontmatter の related)。記事タイトルの並び */
  initialRelated: string[];
  /** この記事を参照している記事 (保存済みのタイトルで引いたもの) */
  backlinks: ArticleBacklink[];
  /** 「AI 書きたて (未確認)」か (#327) */
  needsReview: boolean;
  /** スナップのひとこと (スナップ以外では出さない) */
  initialHitokoto: StoredHitokoto;
  /** コラムの著者 (コラム以外では欄を出さず、保存でも触らない) */
  initialAuthor?: ArticleAuthor | null;
  /** これまでのコラムの著者 */
  authorOptions?: ArticleAuthor[];
  /** ライブの記事のセットリストと衣装 (設定欄。本文には無い)。ほかの記事は null */
  live?: LiveInfo | null;
  /** 作業台から開いたとき */
  studio?: {
    dossierId: string;
    articleId: string;
    /** 右の欄の「AI・準備」タブの中身 */
    side: ReactNode;
    /** 本文のエディタのすぐ上 (編集タブのとき)。「AI に頼む」 */
    aboveBody?: ReactNode;
    /** 記事の種類。非公開の間だけ渡す (書き終えていない行を、本文の下に案内として出す) */
    shape?: ArticleTemplate | null;
    /** 白紙から書く記事 (コラム)。題と種別を本文の上に出し、素材と設定の欄は開くまで隠す */
    writing?: boolean;
  };
}) {
  // 開いたときの保存済みの中身。画面の裏で読み直されても (ふぃたんの操作など) 動かさない。
  // updatedAt だけ新しくなると、そのあいだに入った別の保存を、古い本文で黙って上書きしてしまう
  const [{ updatedAt: openedAt, initial, initialPlaces, initialRelated, initialHitokoto, initialAuthor }] = useState(loaded);
  const studioCtx = useStudio();
  const writing = !!studio?.writing;
  const activeNo = studio ? (studioCtx?.activeNo ?? null) : null;
  const [values, setValues] = useState(initial);
  const set = <K extends keyof ArticleEditFormValues>(key: K, v: ArticleEditFormValues[K]) =>
    setValues((prev) => ({ ...prev, [key]: v }));

  /** 保存済みの欄の値。途中まで保存できたら、そのとき送った値 */
  const [savedValues, setSavedValues] = useState(initial);
  const [state, formAction, isSaving] = useActionState<UpdateArticleState, FormData>(
    (prev, formData) => {
      const sent = latest.current.values;
      return draft.save(() => updateArticleAction(shortId, prev, formData).then((r) => {
        if (r && !r.saved && r.updatedAt) setSavedValues(sent);
        return r;
      }), (r) => !!r?.saved).catch((e: unknown) => {
        if (isNextSignal(e)) throw e;
        console.error("[article-editor]", e);
        return { error: "通信に失敗しました。少し待って、もう一度お試しください" };
      });
    },
    null,
  );

  /** 途中まで保存できたら、その版から続ける (2 回目の保存が、自分の保存とぶつからない) */
  const [savedAt, setSavedAt] = useState(openedAt);
  const partAt = state && !state.saved ? state.updatedAt : undefined;
  if (partAt && partAt > savedAt) setSavedAt(partAt);
  const updatedAt = savedAt;
  /** 途中まで保存できた。DB の中身は、開いたときとは違う */
  const partlySaved = savedAt !== openedAt;

  /** AI の組み込みを差し込み中 (作業台)。保存は saveMergeAction になる */
  const [merge, setMerge] = useState<(StudioMergeInput & { before: string }) | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [isMergeSaving, startMergeSave] = useTransition();
  const saving = isSaving || isMergeSaving;
  /** 上げている途中の画像の数。本文に入るまで保存を待つ */
  const [sending, setSending] = useState(0);
  /** 本文以外の欄を触れない (保存中か、AI の差し込み中) */
  const locked = saving || !!merge;

  const [places, setPlaces] = useState(initialPlaces);
  const [related, setRelated] = useState(initialRelated);
  /** 「確認済みにする」を押したか (#327)。保存で印が外れる */
  const [reviewed, setReviewed] = useState(false);
  /** スナップのひとこと。`by` は最後に書いたのがだれか (AI の案のままなら、確認を待つ) */
  const [hitokoto, setHitokoto] = useState<{ value: string | null; by: "hand" | "ai" | null }>({ value: initialHitokoto.hitokoto, by: null });
  const isSnap = hasHitokotoField(values.type);
  // 途中まで保存できたあとは、元の言葉に戻したときも送る (前の回の言葉が入っているかもしれない)
  const hitokotoChanged = isSnap && (hitokoto.value !== initialHitokoto.hitokoto || (partlySaved && hitokoto.by !== null));
  const hitokotoNow = useMemo(
    () =>
      hitokotoState({
        title: values.title,
        body: values.body,
        hitokoto: hitokoto.value,
        hitokotoBodyHash: !hitokotoChanged
          ? initialHitokoto.hitokotoBodyHash
          : hitokoto.by === "hand" && !needsReview
            ? hitokotoFingerprint(values.title, values.body)
            : null,
      }),
    [values.title, values.body, hitokoto, hitokotoChanged, initialHitokoto.hitokotoBodyHash, needsReview],
  );
  /** 確認を待っているひとことがある。「確認済みにする」で一緒に確認する */
  const hitokotoWaits = isSnap && (hitokotoNow === "unconfirmed" || hitokotoNow === "stale");
  /** コラムの著者。null は、開いてから触っていない */
  const [author, setAuthor] = useState<string | null>(null);
  const savedAuthor = initialAuthor?.name ?? "";
  const isColumn = hasAuthorField(values.type);
  // 途中まで保存できたあとは、元の著者に戻したときも送る (ひとことと同じ)
  const authorChanged = isColumn && author !== null && (cleanAuthor(author) !== savedAuthor || partlySaved);
  const authors = initialAuthor && !authorOptions.some((a) => a.name === initialAuthor.name) ? [initialAuthor, ...authorOptions] : authorOptions;
  /** 記事パネルで予約した記事出典 (#320)。保存で確定する */
  const [reservedSources, setReservedSourcesState] = useState<{ shortId: string; title: string; sourceNo: number }[]>([]);
  const reservedRef = useRef(reservedSources);
  const setReservedSources = (next: typeof reservedSources | ((prev: typeof reservedSources) => typeof reservedSources)) => {
    reservedRef.current = typeof next === "function" ? next(reservedRef.current) : next;
    setReservedSourcesState(reservedRef.current);
  };
  /** 未反映の出典に付けた番号。保存で本文の後に反映済みにする */
  const [numberedSources, setNumberedSourcesState] = useState<NumberedSource[]>([]);
  const numberedRef = useRef(numberedSources);
  const setNumberedSources = (next: NumberedSource[]) => {
    numberedRef.current = next;
    setNumberedSourcesState(next);
  };
  // 途中まで保存できたとき、もう入った出典を予約から外す。残すと、次の保存が「番号が重なった」と断られ続ける
  const savedNos = state && !state.saved ? state.savedSourceNos : undefined;
  useEffect(() => {
    if (!savedNos?.length) return;
    setReservedSources((prev) => prev.filter((r) => !savedNos.includes(r.sourceNo)));
    setNumberedSources(numberedRef.current.filter((n) => !savedNos.includes(n.sourceNo)));
  }, [savedNos]);
  const numberOf = (id: string) => numberedSources.find((n) => n.id === id)?.sourceNo ?? null;
  /** 本文の時刻つきの脚注 (^[n@27:39])。出典の行の下に並べる */
  const bodyTimes = useMemo(() => footnoteTimesInBody(values.body), [values.body]);
  /**
   * 未反映の出典に次の空き番号を付ける。既存の番号は変えない。本文にまだ ^[n] が無ければカーソル位置に入れる
   * (先に ^[n] を書いてから押したときは入れない)。続けて押されても重ならないよう ref の最新で数える
   */
  const numberSource = (id: string, insert = true): number => {
    const already = numberedRef.current.find((n) => n.id === id);
    if (already) return already.sourceNo;
    const sourceNo = nextFreeSourceNo([
      ...sources.map((x) => x.sourceNo),
      ...reservedRef.current.map((x) => x.sourceNo),
      ...numberedRef.current.map((x) => x.sourceNo),
    ]);
    setNumberedSources([...numberedRef.current, { id, sourceNo }]);
    if (insert && !footnoteRefsInBody(values.body).includes(sourceNo)) {
      setTab("edit");
      editorRef.current?.insertAtCursor(`^[${sourceNo}]`);
    }
    return sourceNo;
  };
  const unnumberSource = (id: string) => setNumberedSources(numberedRef.current.filter((n) => n.id !== id));
  /** 右の欄に出しているもの。出典 (id) か記事パネル。どちらでもなければ frontmatter の欄 */
  const [side, setSide] = useState<{ kind: "source"; id: string } | { kind: "articles" } | null>(null);
  const openSourceId = side?.kind === "source" ? side.id : null;
  const setOpenSourceId = (id: string | null) => setSide(id ? { kind: "source", id } : null);
  const editorRef = useRef<MarkdownEditorHandle>(null);

  // 編集中の本文から参照されていない出典 (反映済み・未解決)。外すのは保存後に詳細ページで
  const unreferencedNow = new Set(
    unreferencedSourceIds(
      values.body,
      sources.filter((x) => x.status !== "pending"),
    ),
  );

  // 直したか。初期値との比較は雑でよい (JSON で足りる)
  const changed =
    JSON.stringify(values) !== JSON.stringify(initial) ||
    JSON.stringify(places) !== JSON.stringify(initialPlaces) ||
    JSON.stringify(related) !== JSON.stringify(initialRelated) ||
    reservedSources.length > 0 ||
    numberedSources.length > 0 ||
    hitokotoChanged ||
    authorChanged ||
    (reviewed && (needsReview || hitokotoWaits)) ||
    // 途中まで保存できた。元の中身に戻しても、保存済みの中身とは違う
    partlySaved;
  // --- 端末への控え ---
  // 直した欄だけを記事ごとに控える。開いたときに残っていれば「戻す」を出す
  useState(() => moveOldArticleDraft(shortId));
  const draft = useKeptDraft<ArticlePatch>({
    storageKey: articleDraftKey(shortId),
    base: updatedAt,
    patch: changed
      ? articlePatch(
          { values, places, related, author: authorChanged ? author : null, hitokoto: hitokotoChanged ? hitokoto : null, reserved: reservedSources, numbered: numberedSources, reviewed },
          // 関連記事は、途中まで保存できたときに入ったか分からないので、いつも控える
          { values: savedValues, places: initialPlaces, related: partlySaved ? null : initialRelated },
        )
      : null,
    isSaved: (p) => isArticlePatchSaved(p, { values: initial, places: initialPlaces, related: initialRelated, author: savedAuthor, hitokoto: initialHitokoto.hitokoto, sources, needsReview }),
  });
  function applyDraft(p: ArticlePatch, stale: boolean) {
    const taken = new Set(sources.map((x) => x.sourceNo));
    setValues({ ...initial, ...p.values });
    setPlaces(p.places ?? initialPlaces);
    setRelated(p.related ?? initialRelated);
    setAuthor(p.author ?? (partlySaved ? savedAuthor : null));
    // 別の保存が入った中身は、まだ見比べていないので、ひとことも確認を待つ
    setHitokoto(p.hitokoto ? { ...p.hitokoto, by: stale ? null : p.hitokoto.by } : { value: initialHitokoto.hitokoto, by: null });
    // 本文の ^[n] が宛先を失わないよう、付けた番号と予約も戻す (その間に番号が埋まったものは戻さない)
    setReservedSources((p.reserved ?? []).filter((r) => !taken.has(r.sourceNo)));
    setNumberedSources((p.numbered ?? []).filter((n) => !taken.has(n.sourceNo) && sources.some((x) => x.id === n.id && x.sourceNo == null)));
    // 別の保存が入った中身は、まだ確かめていない
    setReviewed(!stale && !!p.reviewed);
  }

  // --- 作業台: 素材・AI の欄へ状態と操作を渡す ---
  const latest = useRef({ changed, numberSource, values, merge });
  latest.current = { changed, numberSource, values, merge };
  const setStudioEditor = studioCtx?.setEditor;
  useEffect(() => {
    if (!studio || !setStudioEditor) return;
    setStudioEditor({
      body: values.body,
      changed: changed || sending > 0,
      sending: sending > 0,
      saving,
      merging: !!merge,
      numbered: Object.fromEntries(numberedSources.map((n) => [n.id, n.sourceNo])),
    });
  }, [studio, setStudioEditor, values.body, changed, sending, saving, merge, numberedSources]);
  useEffect(() => {
    if (!studio || !studioCtx) return;
    const ctx = studioCtx;
    ctx.apiRef.current = {
      insertAtCursor(text) {
        setTab("edit");
        editorRef.current?.insertAtCursor(text);
      },
      getBody() {
        return editorRef.current?.getBody() ?? latest.current.values.body;
      },
      getSelection() {
        return editorRef.current?.getSelection() ?? { from: 0, to: 0, text: "" };
      },
      replaceRange(from, to, text, opts) {
        if (latest.current.merge || !editorRef.current) return false;
        setTab("edit");
        editorRef.current.replaceRange(from, to, text, opts);
        return true;
      },
      setMarks(marks) {
        editorRef.current?.setMarks(marks);
      },
      focusTags: () => focusTags(),
      showGeneration: () => showGeneration(),
      numberSource(id) {
        latest.current.numberSource(id);
      },
      sourceNoFor(id) {
        return latest.current.numberSource(id, false);
      },
      insertInSection(spec, block) {
        const { pos, text } = insertIntoSection(latest.current.values.body, spec, block);
        setTab("edit");
        editorRef.current?.insertAt(pos, text);
      },
      transformBody(fn) {
        if (latest.current.merge) return false;
        const next = fn(latest.current.values.body);
        if (next === null || next === latest.current.values.body) return false;
        set("body", next);
        return true;
      },
      startMerge(input) {
        if (latest.current.changed) return false;
        setMergeError(null);
        setMerge({ ...input, before: latest.current.values.body });
        set("body", input.body);
        setTab("edit");
        return true;
      },
      cancelMerge() {
        const m = latest.current.merge;
        if (m) set("body", m.before);
        setMerge(null);
        setMergeError(null);
      },
    };
    return () => {
      ctx.apiRef.current = null;
      ctx.setEditor(null);
    };
    // apiRef / setEditor は作業台の間変わらない。中身は latest 越しに最新を読む
  }, []);

  // --- 作業台: 保存の前に、中身の無い見出し・記号を知らせる (前からあるものは言わない) ---
  const formRef = useRef<HTMLFormElement>(null);
  const [askingEmpty, setAskingEmpty] = useState(false);
  const emptyChecked = useRef(false);
  const isNewEmpty = (p: EmptyPart) => !emptyParts(initial.body).some((o) => o.label === p.label && o.heading === p.heading);
  const empties = askingEmpty ? emptyParts(values.body).filter(isNewEmpty) : [];
  function submitChecked(drop: boolean) {
    flushSync(() => {
      if (drop) set("body", dropEmptyParts(values.body, isNewEmpty));
      setAskingEmpty(false);
    });
    emptyChecked.current = true;
    formRef.current?.requestSubmit();
    // 入力欄の検査で送信が止まったときに、次の保存へ持ち越さない
    emptyChecked.current = false;
  }

  /** 差し込み中の保存は saveMergeAction (本文と出典だけを書く)。成功すると作業台が描き直される */
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    if (sending > 0) return e.preventDefault();
    if (!studio) return;
    const ask = !emptyChecked.current && emptyParts(values.body).some(isNewEmpty);
    setAskingEmpty(ask);
    if (ask) {
      e.preventDefault();
      return;
    }
    if (!merge) return;
    e.preventDefault();
    const body = values.body;
    setMergeError(null);
    startMergeSave(async () => {
      const res = await draft.save(() => saveMergeAction(studio.dossierId, studio.articleId, merge.digest, body), (r) => r.ok).catch((err: unknown) => ({
        ok: false as const,
        error: err instanceof Error ? err.message : "通信に失敗しました",
      }));
      if (!res.ok) {
        setMergeError(res.error);
        return;
      }
      // 本文が変わらなかった保存では作業台が組み直されないので、ここで差し込みを終える
      setMerge(null);
    });
  }

  // --- プレビュー ---
  const [tab, setTab] = useState<"edit" | "preview" | "side">("edit");
  const [preview, setPreview] = useState<ArticlePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isPreviewing, startPreview] = useTransition();
  const previewedBody = useRef<string | null>(null);

  /** 直近に投げたプレビューの本文。古い応答が後から来ても採用しない */
  const requestedBody = useRef<string | null>(null);

  function showPreview() {
    setTab("preview");
    // 本文と予約中の記事出典が変わっていなければ使い回す
    const reservedNos = [...reservedSources.map((r) => r.sourceNo), ...numberedSources.map((n) => n.sourceNo)];
    const key = `${values.body}\u0000${reservedNos.join(",")}\u0000${JSON.stringify(places)}`;
    if (previewedBody.current === key) return;
    const body = values.body;
    requestedBody.current = body;
    startPreview(async () => {
      try {
        const r = await previewArticleAction(shortId, body, reservedNos, places);
        if (requestedBody.current !== body) return; // その後に別の本文で投げ直している
        previewedBody.current = key;
        setPreview(r);
        setPreviewError(null);
      } catch (e) {
        if (requestedBody.current !== body) return;
        // 古い本文の描画を出したままにしない
        previewedBody.current = null;
        setPreview(null);
        setPreviewError(e instanceof Error ? e.message : String(e));
      }
    });
  }

  // コラムの設定の欄は、上の「設定」で出し入れする。ペーンを開いて狭いときは欄がタブの裏にあるので、タブも合わせる
  const asideRef = useRef<HTMLElement>(null);
  const sideOpen = !!studioCtx?.open.side;
  const showSide = studioCtx?.showPane;
  useEffect(() => {
    if (!writing) return;
    if (!sideOpen) setTab((t) => (t === "side" ? "edit" : t));
    else if (window.matchMedia("(min-width: 768px)").matches && !asideRef.current?.getClientRects().length) setTab("side");
  }, [writing, sideOpen]);
  function openSideTab() {
    setTab("side");
    if (writing && !sideOpen) showSide?.("side");
  }

  /** この画面で触れない frontmatter。著者は、欄があるときは除く */
  const otherKeys = extraKeys.filter((k) => !isColumn || !(k === "author" || k === "author_icon"));
  const fieldError = (key: keyof ArticleEditFormValues) => state?.fieldErrors?.[key];
  /** 作業台の右の欄のタブ */
  const [studioTab, setStudioTab] = useState<"article" | "ai">("article");
  /** タグの欄を出して、すぐ打てるようにする (スマホは右の欄に切り替える) */
  function focusTags() {
    flushSync(() => {
      setSide(null);
      setStudioTab("article");
      studioCtx?.showPane("side");
    });
    const input = formRef.current?.querySelector<HTMLInputElement>("#tags");
    // ふぃたんのペーンで狭いとき、右の欄はタブの裏にある (`studio.css`)
    if (input && !input.getClientRects().length) flushSync(() => setTab("side"));
    input?.scrollIntoView({ block: "center" });
    input?.focus({ preventScroll: true });
  }
  /** 「AI・準備」(追記する差分を見る) を開く */
  function showGeneration() {
    flushSync(() => {
      setSide(null);
      setStudioTab("ai");
      studioCtx?.showPane("side");
    });
    const box = formRef.current?.querySelector<HTMLElement>("[data-generation]");
    if (box && !box.getClientRects().length) flushSync(() => setTab("side"));
    box?.scrollIntoView({ block: "center" });
    box?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }
  const setlistRef = useRef<HTMLDivElement>(null);
  const [toSetlist, setToSetlist] = useState(false);
  // プレビューが描けたら、セットリストまで送る
  useEffect(() => {
    if (!toSetlist || tab !== "preview" || isPreviewing || !preview) return;
    setToSetlist(false);
    setlistRef.current?.scrollIntoView({ block: "start" });
  }, [toSetlist, tab, isPreviewing, preview]);
  // 「タグを付ける」のリンク (`?focus=tags`) で開いたとき・開いたまま押したとき。保存で組み直されたときに繰り返さないよう、
  // 移ったら URL から消す (state に null を渡すと Next のルーターにも伝わる。history.state のままだと保存で戻る)
  const wantsTags = useSearchParams()?.get("focus") === "tags";
  useEffect(() => {
    if (!wantsTags) return;
    const t = window.setTimeout(() => {
      focusTags();
      const url = new URL(window.location.href);
      url.searchParams.delete("focus");
      window.history.replaceState(null, "", url);
    });
    return () => window.clearTimeout(t);
  }, [wantsTags]);

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={onSubmit}
      data-side-tab={tab === "side" ? "" : undefined}
      className={cn(
        "grid grid-cols-1 gap-6 items-start",
        studio
          ? cn(
              "studio-editor gap-4 @[48rem]:gap-x-0",
              side?.kind === "source"
                ? "@[48rem]:grid-cols-[minmax(0,1fr)_16px_var(--studio-side,400px)]"
                : "@[48rem]:grid-cols-[minmax(0,1fr)_16px_var(--studio-side,320px)]"
            )
          : side?.kind === "source" ? "lg:grid-cols-[1fr_440px]" : side?.kind === "articles" ? "lg:grid-cols-[1fr_380px]" : "lg:grid-cols-[1fr_320px]"
      )}
    >
      <input type="hidden" name="updatedAt" value={updatedAt} />
      {studio && <input type="hidden" name="stay" value="1" />}
      {reviewed && (needsReview || hitokotoWaits) && <input type="hidden" name="reviewed" value="1" />}
      {/* 関連記事 (#319)。パネルの開閉に依らず送る */}
      <input type="hidden" name="relatedField" value="1" />
      {related.map((t) => (
        <input key={t} type="hidden" name="related" value={t} />
      ))}
      {/* 記事出典の予約 (#320) */}
      <input
        type="hidden"
        name="articleSources"
        value={JSON.stringify(reservedSources.map(({ shortId: s, sourceNo }) => ({ shortId: s, sourceNo })))}
      />
      <input type="hidden" name="numberedSources" value={JSON.stringify(numberedSources)} />

      {/* 本文 */}
      <div className="studio-body min-w-0">
        {writing && (
          <div className="mb-2">
            <WritingKind name="type" value={values.type} onChange={(v) => set("type", v)} options={ARTICLE_TYPE_OPTIONS} disabled={locked} />
            {fieldError("type") && <p className="mt-1 text-xs text-red-600">{fieldError("type")}</p>}
            <WritingTitle name="title" value={values.title} onChange={(v) => set("title", v)} onEnter={() => editorRef.current?.focus()} disabled={locked} />
            {fieldError("title") && <p className="text-xs text-red-600">{fieldError("title")}</p>}
            {backlinks.length > 0 && values.title !== initial.title && (
              <p className="text-xs text-amber-700">題名を変えると、この記事を参照している {backlinks.length} 件の記事の [[{initial.title}]] は宛先を失います</p>
            )}
          </div>
        )}
        {studio && (
          <StudioSaveBar
            changed={changed}
            kept={draft.kept}
            saving={saving}
            sending={sending > 0}
            merging={!!merge}
            error={mergeError ?? state?.error ?? null}
            saved={!!state?.saved && !changed}
            onCancelMerge={() => studioCtx?.apiRef.current?.cancelMerge()}
          />
        )}
        {empties.length > 0 && (
          <div className="mb-2">
            <EmptyPartsBar parts={empties} onDrop={() => submitChecked(true)} onKeep={() => submitChecked(false)} onCancel={() => setAskingEmpty(false)} />
          </div>
        )}
        {studio && activeNo != null && (
          <ActiveFootnoteBar
            no={activeNo}
            label={
              sources.find((x) => (x.sourceNo ?? numberOf(x.id)) === activeNo)?.label ??
              reservedSources.find((x) => x.sourceNo === activeNo)?.title ??
              null
            }
            onShowMaterials={() => studioCtx?.showPane("materials")}
            onClear={() => studioCtx?.setActiveNo(null)}
          />
        )}
        <DraftOffer
          offer={draft.offer}
          what={draft.offer?.patch.values?.body === undefined ? "変更" : "本文"}
          text={draft.offer?.patch.values?.body}
          disabled={locked}
          onTake={() => draft.take((p) => applyDraft(p, !!draft.offer?.stale))}
          onDiscard={draft.discard}
        />
        <div className="mb-3 flex items-center justify-between gap-2 border-b border-slate-200 [&_.tab-row]:border-b-0">
          <Tabs value={tab} onValueChange={(v) => (v === "preview" ? showPreview() : v === "side" ? openSideTab() : setTab("edit"))}>
            <TabsList>
              {/* form の中なので type="button" を明示する (既定の submit だと保存が走る) */}
              <TabsTrigger type="button" value="edit">
                編集
              </TabsTrigger>
              <TabsTrigger type="button" value="preview">
                {isPreviewing ? <Loader2 size={12} className="animate-spin mr-1" /> : null}
                プレビュー
              </TabsTrigger>
              {/* ペーンを開いて狭くなった作業台だけに出る (studio.css) */}
              {studio && (
                <TabsTrigger type="button" value="side" className="studio-side-tab">
                  出典・設定
                </TabsTrigger>
              )}
            </TabsList>
          </Tabs>
          <span className="text-xs text-slate-400 whitespace-nowrap">
            {values.body.length.toLocaleString("ja-JP")} 文字
          </span>
        </div>
        {fieldError("body") && <p className="text-xs text-red-600 mb-1">{fieldError("body")}</p>}

        {/* 送信はこの hidden input が持つ (エディタはタブに依らずマウントしたまま) */}
        <input type="hidden" name="body" value={values.body} />
        {!writing && studio?.aboveBody && <div className={cn("studio-text", tab === "preview" && "hidden")}>{studio.aboveBody}</div>}
        {writing ? (
          <FormatBar editor={editorRef} disabled={saving} className={cn("studio-text", tab === "preview" && "hidden")}>
            <ImageButton editor={editorRef} dossierId={studio?.dossierId} disabled={saving} />
          </FormatBar>
        ) : (
          <div className={cn("studio-text mb-2", tab === "preview" && "hidden")}>
            <ImageButton editor={editorRef} dossierId={studio?.dossierId} disabled={saving} />
          </div>
        )}
        <MarkdownEditor
          value={values.body}
          onChange={(v) => set("body", v)}
          disabled={saving}
          candidates={linkCandidates}
          knownSourceNos={[
            ...sources.flatMap((x) => (x.sourceNo != null && x.status !== "pending" ? [x.sourceNo] : [])),
            ...reservedSources.map((x) => x.sourceNo),
            ...numberedSources.map((x) => x.sourceNo),
            ...(merge?.newSourceNos ?? []),
          ]}
          className={cn("studio-text", tab === "preview" && "hidden")}
          ref={editorRef}
          placeholder={writing ? WRITING_PLACEHOLDER : undefined}
          onSendingImages={setSending}
          onCursorFootnote={studio ? (no) => studioCtx?.setActiveNo(no) : undefined}
          beforeFirstH2={
            live && (
              <ArticleSetlistRow
                live={live}
                dossierId={studio?.dossierId}
                onShow={() => {
                  setToSetlist(true);
                  showPreview();
                }}
              />
            )
          }
          footer={
            studio?.shape && !writing && (
              <ShapeGuide
                dossierId={studio.dossierId}
                template={studio.shape}
                body={values.body}
                facts={null}
                disabled={locked}
                onPress={(e) => editorRef.current?.insertAt(e.at, e.text, e.cursor)}
              />
            )
          }
        />

        {tab === "preview" && (
          <div>
            {previewError && (
              <div className="mb-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                プレビューに失敗しました: {previewError}
              </div>
            )}
            {preview && <FootnoteAuditWarnings audit={preview.audit} className="mb-2" />}
            {studio && activeNo != null && (
              // 作業台: 押した [n] を光らせる (本文の HTML は描画済みなので CSS で当てる)
              <style>{`.studio-preview a[data-source-no="${activeNo}"]{background:rgba(230,166,93,.35);border-radius:4px}`}</style>
            )}
            <div className={cn("pt-4 min-h-[60vh]", studio && "studio-preview")}>
              {/* [n] を押すと公開サイトと同じ吹き出し (時刻つきなら「▶ 27:39 から見る」)。
                  作業台では素材と出典も光らせる。編集画面に記事の下の出典は無いので「出典へ」は出さない */}
              <FootnotePopover
                sources={sources.flatMap((x) => {
                  const no = x.sourceNo ?? numberOf(x.id);
                  return no == null ? [] : [{ no, label: x.label, url: x.url }];
                })}
                onPick={studio ? (no) => studioCtx?.setActiveNo(no) : undefined}
                sourceAnchor={false}
              >
              {preview && !isPreviewing ? (
                <>
                  {/* 詳細ページと同じ。自リポジトリの記事 Markdown なので入力は信頼できる */}
                  {(live ? splitAtFirstH2(preview.html) : [preview.html]).map((html, i) => (
                    <Fragment key={i}>
                      {i === 1 && live && (
                        <div ref={setlistRef} className="my-6 scroll-mt-4">
                          <ArticleSetlist live={live} dossierId={studio?.dossierId} />
                        </div>
                      )}
                      <ArticleHtml html={html} className="article-content" data-list-article={isListArticle(values.title) ? "" : undefined} />
                    </Fragment>
                  ))}
                </>
              ) : (
                <p className="text-sm text-slate-400">描画中…</p>
              )}
              </FootnotePopover>
            </div>
          </div>
        )}
      </div>

      {/* 作業台: 本文と右の欄の境目 (ドラッグで右の欄の幅を変える) */}
      {studio && (
        <ResizeHandle cssVar="--studio-side" storageKey="studio-layout:side" from="right" min={260} keep={420} label="右の欄の幅" className="hidden @[48rem]:block" />
      )}

      {/* frontmatter */}
      <aside ref={asideRef} className={cn("studio-side space-y-4", studio ? "min-w-0" : "lg:sticky lg:top-4")}>
        {studio && <StudioSideTabs value={studioTab} onChange={setStudioTab} />}
        {studio && <div className={cn(studioTab !== "ai" && "hidden")}>{writing && studio.aboveBody}{studio.side}</div>}
        <div className={cn("space-y-4", studio && studioTab !== "article" && "hidden")}>
        {openSourceId && (
          <SourceViewer
            shortId={shortId}
            sources={sources.map((x) => ({
              id: x.id,
              label: x.label,
              sourceNo: x.sourceNo ?? numberOf(x.id),
              pending: x.status === "pending" && x.sourceNo == null,
              numbered: numberOf(x.id) != null,
            }))}
            onNumber={numberSource}
            onUnnumber={unnumberSource}
            inBody={(n) => footnoteRefsInBody(values.body).includes(n)}
            disabled={locked}
            openId={openSourceId}
            onOpen={setOpenSourceId}
            onClose={() => setOpenSourceId(null)}
          />
        )}
        {side?.kind === "articles" && (
          <ArticlePanel
            candidates={linkCandidates}
            related={related}
            onRelatedChange={setRelated}
            backlinks={backlinks}
            onInsert={(title) => {
              setTab("edit");
              editorRef.current?.insertAtCursor(`[[${title}]]`);
            }}
            onAddSource={(c) => {
              // 既存の出典・予約済み・本文の ^[n] の続きの番号を取る (保存時にも重なりを確かめる)
              // 続けて押されても同じ番号にならないよう、state ではなく ref の最新の予約で数える
              const sourceNo = nextSourceNo(
                [...sources.map((x) => x.sourceNo), ...reservedRef.current.map((x) => x.sourceNo)],
                values.body,
              );
              setReservedSources((prev) => [...prev, { shortId: c.shortId, title: c.title, sourceNo }]);
              setTab("edit");
              editorRef.current?.insertAtCursor(`^[${sourceNo}]`);
              return sourceNo;
            }}
            onClose={() => setSide(null)}
            disabled={locked}
          />
        )}
        {/* 出典・記事パネルを出している間は隠すだけ (外すと送信に入力が乗らない) */}
        <div className={cn(studio ? "flex flex-col gap-5" : "space-y-5", side && "hidden")}>
        {/* 記事のつながり (#319) */}
        <div className={cn("side-sec", studio && "border-t border-slate-200 pt-5")}>
          <div className="flex items-center justify-between gap-2 mb-2">
            <h2 className="label !mb-0">記事のつながり</h2>
            <button
              type="button"
              onClick={() => setSide({ kind: "articles" })}
              className="chip shrink-0"
            >
              記事パネルを開く
            </button>
          </div>
          <p className="text-xs text-slate-500">
            関連記事 {related.length} 件 ・ この記事を参照している記事 {backlinks.length} 件
          </p>
          {related.length > 0 && (
            <ol className="mt-1 text-xs text-slate-700 list-decimal list-inside">
              {related.map((t) => (
                <li key={t} className="truncate">
                  {t}
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="side-sec space-y-4">
          {!writing && (
            <>
          <div>
            <label htmlFor="title" className={LABEL}>
              タイトル
            </label>
            <input
              id="title"
              name="title"
              type="text"
              value={values.title}
              onChange={(e) => set("title", e.target.value)}
              disabled={locked}
              className={INPUT}
            />
            {fieldError("title") && <p className="text-xs text-red-600 mt-1">{fieldError("title")}</p>}
            {values.title !== initial.title && (
              <p className="text-xs text-amber-700 mt-1">
                タイトルを変えると、他の記事の [[{initial.title}]] は宛先を失います
              </p>
            )}
          </div>

          <div>
            <label htmlFor="type" className={LABEL}>
              種別
            </label>
            <select
              id="type"
              name="type"
              value={values.type}
              onChange={(e) => set("type", e.target.value)}
              disabled={locked}
              className={INPUT}
            >
              <option value="">(未設定)</option>
              {Object.entries(ARTICLE_TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            {fieldError("type") && <p className="text-xs text-red-600 mt-1">{fieldError("type")}</p>}
          </div>
            </>
          )}

          <div>
            <label htmlFor="tags" className={LABEL}>
              タグ
            </label>
            <TagInput
              id="tags"
              name="tags"
              value={values.tags}
              onChange={(tags) => set("tags", tags)}
              options={tagOptions}
              disabled={locked}
            />
          </div>

          {isSnap && (
            <>
              {hitokotoChanged && <input type="hidden" name="hitokotoField" value="1" />}
              {hitokotoChanged && hitokoto.value !== null && <input type="hidden" name="hitokoto" value={hitokoto.value} />}
              {hitokotoChanged && hitokoto.by === "hand" && <input type="hidden" name="hitokotoByHand" value="1" />}
              <HitokotoField
                value={hitokoto.value}
                state={hitokotoNow}
                onChange={(value, by) => {
                  // 前の言葉に付けた「確認済みにする」を、新しい案に使わない
                  if (by === "ai") setReviewed(false);
                  setHitokoto({ value, by });
                }}
                suggest={() => suggestHitokotoAction({ shortId }, { type: values.type, title: values.title, body: values.body })}
                disabled={locked}
                labelClassName="text-sm font-medium text-slate-700"
              />
            </>
          )}

          {isColumn && (
            <>
              {authorChanged && <input type="hidden" name="author" value={author ?? ""} />}
              <AuthorField value={author ?? savedAuthor} onChange={setAuthor} options={authors} disabled={locked} labelClassName={LABEL} inputClassName={INPUT} />
            </>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="date" className={LABEL}>
                日付 (date)
              </label>
              <input
                id="date"
                name="date"
                type="date"
                value={values.date}
                onChange={(e) => set("date", e.target.value)}
                disabled={locked}
                className={INPUT}
              />
              {fieldError("date") && <p className="text-xs text-red-600 mt-1">{fieldError("date")}</p>}
            </div>
            <div>
              <label htmlFor="dateMode" className={LABEL}>
                日付の扱い
              </label>
              <select
                id="dateMode"
                name="dateMode"
                value={values.dateMode}
                onChange={(e) => set("dateMode", e.target.value)}
                disabled={locked}
                className={INPUT}
              >
                <option value="">(未設定)</option>
                {Object.entries(ARTICLE_DATE_MODE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
                {/* DB に enum 外の値が入っていたら、選択肢に無くて黙って消えないよう元の値も出す
                    (保存時の検証で弾かれるので、直すまで保存できない) */}
                {initial.dateMode && !(initial.dateMode in ARTICLE_DATE_MODE_LABELS) && (
                  <option value={initial.dateMode}>{initial.dateMode} (不明な値)</option>
                )}
              </select>
              {fieldError("dateMode") && <p className="text-xs text-red-600 mt-1">{fieldError("dateMode")}</p>}
            </div>
          </div>

          <div>
            <label htmlFor="dateDisplay" className={LABEL}>
              日付の表示 (date_display)
            </label>
            <input
              id="dateDisplay"
              name="dateDisplay"
              type="text"
              value={values.dateDisplay}
              onChange={(e) => set("dateDisplay", e.target.value)}
              disabled={locked}
              placeholder="例: 2025年7月頃"
              className={INPUT}
            />
          </div>

          <div>
            <label htmlFor="publishedAt" className={LABEL}>
              公開日 (published_at)
            </label>
            <input
              id="publishedAt"
              name="publishedAt"
              type="date"
              value={values.publishedAt}
              onChange={(e) => set("publishedAt", e.target.value)}
              disabled={locked}
              className={INPUT}
            />
            {fieldError("publishedAt") && (
              <p className="text-xs text-red-600 mt-1">{fieldError("publishedAt")}</p>
            )}
          </div>

          <div>
            <label htmlFor="articleUpdatedAt" className={LABEL}>
              更新日 (updated_at)
            </label>
            <div className="flex gap-2">
              <input
                id="articleUpdatedAt"
                name="articleUpdatedAt"
                type="date"
                value={values.articleUpdatedAt}
                onChange={(e) => set("articleUpdatedAt", e.target.value)}
                disabled={locked}
                className={INPUT}
              />
              <button
                type="button"
                disabled={locked}
                onClick={() => set("articleUpdatedAt", todayJst())}
                className="chip shrink-0 disabled:opacity-50"
              >
                今日にする
              </button>
            </div>
            {fieldError("articleUpdatedAt") && (
              <p className="text-xs text-red-600 mt-1">{fieldError("articleUpdatedAt")}</p>
            )}
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
            {/* 下書き (サイトで非表示) は詳細ページのボタンで切り替える (#327)。値は保存で消えないよう送るだけ */}
            {values.draft && <input type="hidden" name="draft" value="on" />}
            {(Object.entries(ARTICLE_FLAG_LABELS) as [keyof typeof ARTICLE_FLAG_LABELS, string][])
              .filter(([key]) => key !== "draft")
              .map(([key, label]) => (
              <label key={key} className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  name={key}
                  checked={values[key]}
                  onChange={(e) => set(key, e.target.checked)}
                  disabled={locked}
                />
                {label}
              </label>
              ))}
          </div>

          {otherKeys.length > 0 && (
            <p className="text-xs text-slate-400">
              モデル外の frontmatter: {otherKeys.join(", ")}（ここでは触れません。push 時に復元されます）
            </p>
          )}
        </div>

        {/* 聖地 (#283) */}
        <div className="side-sec">
          <h2 className="label">聖地 {places.length} 件（訪問順。push で locations になる）</h2>
          <PlacePicker value={places} onChange={setPlaces} options={placeOptions} disabled={locked} />
        </div>

        {/* 出典 (参照用)。作業台では先頭に出す (本文と見比べるのはまずこれ) */}
        <div className={cn("side-sec", studio && "order-first !border-t-0 !pt-0")}>
          <h2 className="label">出典 {sources.length} 件（本文の ^[n] と対応）</h2>
          {reservedSources.length > 0 && (
            <ul className="mb-2 space-y-1 text-xs text-slate-700">
              {reservedSources.map((r) => (
                <li key={r.sourceNo} className="flex items-baseline gap-1.5">
                  <span className="font-mono text-slate-400 shrink-0 w-7">[{r.sourceNo}]</span>
                  <span className="truncate">{r.title}</span>
                  <span className="shrink-0 text-amber-700">
                    {footnoteRefsInBody(values.body).includes(r.sourceNo)
                      ? "（保存で確定）"
                      : `（本文に ^[${r.sourceNo}] がありません）`}
                  </span>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => setReservedSources((prev) => prev.filter((x) => x.sourceNo !== r.sourceNo))}
                    aria-label="予約を取り消す"
                    title={`予約を取り消す (本文の ^[${r.sourceNo}] は自分で消す)`}
                    className="ml-auto shrink-0 px-1 text-slate-400 hover:text-slate-700"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
          {unreferencedNow.size > 0 && (
            <p className="mb-2 text-xs text-orange-800 bg-orange-50 border border-orange-200 rounded px-2 py-1.5">
              本文で使われていない出典が {unreferencedNow.size} 件あります（編集中の本文で判定）。保存してから詳細ページの「記事から外す」で外せます
            </p>
          )}
          {sources.length === 0 ? (
            <p className="text-xs text-slate-400">出典なし</p>
          ) : (
            <ul className="space-y-1 text-xs text-slate-700">
              {sources.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenSourceId(s.id);
                      const no = s.sourceNo ?? numberOf(s.id);
                      if (studio && no != null) studioCtx?.setActiveNo(no);
                    }}
                    title="中身を横に出す"
                    className={cn(
                      "w-full flex items-baseline gap-1.5 text-left rounded px-1 -mx-1 hover:bg-slate-50",
                      studio && activeNo != null && (s.sourceNo ?? numberOf(s.id)) === activeNo && "bg-indigo-50 ring-1 ring-indigo-300"
                    )}
                  >
                    <span className="font-mono text-slate-400 shrink-0 w-7">
                      {s.sourceNo != null ? `[${s.sourceNo}]` : numberOf(s.id) != null ? `[${numberOf(s.id)}]` : "—"}
                    </span>
                    <span className="truncate hover:text-blue-700">{s.label || "(ラベルなし)"}</span>
                    {s.status !== "applied" && (
                      <span className="shrink-0 text-slate-400">({ARTICLE_SOURCE_STATUS_LABELS[s.status]})</span>
                    )}
                    {unreferencedNow.has(s.id) && (
                      <span className="shrink-0 ml-auto px-1 rounded bg-orange-100 text-orange-800">本文で使われていません</span>
                    )}
                  </button>
                  {(s.sourceNo ?? numberOf(s.id)) != null && (
                    <div className="pl-7">
                      <SourceTimes no={(s.sourceNo ?? numberOf(s.id))!} url={s.url} times={bodyTimes.get((s.sourceNo ?? numberOf(s.id))!) ?? []} />
                    </div>
                  )}
                  {s.status === "pending" && s.sourceNo == null && (
                    <NumberControl
                      sourceNo={numberOf(s.id)}
                      inBody={(n) => footnoteRefsInBody(values.body).includes(n)}
                      onNumber={() => numberSource(s.id)}
                      onUnnumber={() => unnumberSource(s.id)}
                      disabled={locked}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-slate-400 mt-2">
            押すと中身を横に出します。未反映の出典は「番号を付ける」で本文の ^[n] とつなげます（保存で反映済みになります）。出典の追加・解除と、本文で使われていない出典を外すのは詳細ページから行います
          </p>
        </div>
        </div>

        {/* 保存 */}
        <div className="space-y-2">
          {(needsReview || hitokotoWaits) && (
            <div className="text-sm rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 space-y-1.5">
              <p className="text-violet-800">
                {needsReview ? (
                  <>
                    {ARTICLE_REVIEW_LABELS.needsReview}の記事です。手直しが済んだら「{ARTICLE_REVIEW_LABELS.markReviewed}」を付けてから保存してください（push 画面で選べるようになります）
                  </>
                ) : (
                  <>
                    ひとことが{hitokotoNow === "stale" ? "古いかもしれません" : "未確認です"}。本文と見比べて、よければ「{ARTICLE_REVIEW_LABELS.markReviewed}」を付けてから保存してください（サイトに出せるようになります）
                  </>
                )}
              </p>
              <label className="inline-flex items-center gap-1.5 text-violet-900">
                <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} disabled={locked} />
                {ARTICLE_REVIEW_LABELS.markReviewed}
              </label>
            </div>
          )}
          {state?.error && (
            <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{state.error}</div>
          )}
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving || (!changed && !merge) || sending > 0}
              className="btn"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {saving ? "保存中…" : merge ? "この内容で保存" : "保存"}
            </button>
            {!studio && (
              <Link href={`/articles/${shortId}`} className="shrink-0 text-sm text-slate-500 hover:underline">
                キャンセル
              </Link>
            )}
            {!studio && changed && (
              <span className="text-xs text-slate-500" role="status">
                {unsavedLabel(draft.kept)}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400">保存しても GitHub にはまだ書き出されません（/articles/push から）</p>
        </div>
        </div>
      </aside>
    </form>
  );
}


/** 作業台の本文の上の帯。スマホでも本文のタブから保存できるように、保存ボタンをここにも置く */
function StudioSaveBar({
  changed,
  kept,
  saving,
  sending,
  merging,
  error,
  saved,
  onCancelMerge,
}: {
  changed: boolean;
  kept: "none" | "kept" | "failed";
  saving: boolean;
  /** 画像を上げている途中。本文に入るまで保存を待つ */
  sending: boolean;
  merging: boolean;
  error: string | null;
  saved: boolean;
  onCancelMerge: () => void;
}) {
  return (
    <div className="mb-2 space-y-1.5">
      {merging && (
        <div className="text-xs rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-indigo-900 flex flex-wrap items-center gap-2">
          <span>
            素材を本文に入れる途中です。直して保存すると、^[n] を使った新しい出典だけが記事に入ります（ほかの欄は保存してから直せます）
          </span>
          <button
            type="button"
            onClick={onCancelMerge}
            disabled={saving}
            className="px-2 py-0.5 rounded-full border border-indigo-300 bg-white hover:bg-indigo-100 disabled:opacity-50"
          >
            取り消す
          </button>
        </div>
      )}
      {error && <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={saving || (!changed && !merging) || sending}
          className="btn shrink-0"
        >
          {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
          {saving ? "保存中…" : merging ? "この内容で保存" : "保存"}
        </button>
        <span className="text-xs text-slate-500" role="status">
          {sending ? "画像を入れ終わると保存できます" : changed ? unsavedLabel(kept) : merging ? "" : saved ? "保存しました" : "保存済み"}
        </span>
      </div>
    </div>
  );
}

function StudioSideTabs({ value, onChange }: { value: "article" | "ai"; onChange: (v: "article" | "ai") => void }) {
  const tabs = [
    { key: "article" as const, label: "記事（出典・設定）" },
    { key: "ai" as const, label: "AI・準備" },
  ];
  return (
    <div className="tab-row" role="tablist" aria-label="右の欄" onKeyDown={moveTab}>
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          className="tab"
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** 作業台: いま注目している ^[n] の出典。スマホでは素材の枚へ移るボタンを出す */
function ActiveFootnoteBar({
  no,
  label,
  onShowMaterials,
  onClear,
}: {
  no: number;
  label: string | null;
  onShowMaterials: () => void;
  onClear: () => void;
}) {
  return (
    <div className="mb-2 flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs text-indigo-900">
      <span className="font-mono shrink-0">^[{no}]</span>
      <span className="truncate">{label ?? "この番号の出典はまだありません"}</span>
      <button
        type="button"
        onClick={onShowMaterials}
        className="md:hidden ml-auto shrink-0 rounded-full border border-indigo-300 bg-white px-2 py-0.5"
      >
        素材で見る
      </button>
      <button type="button" onClick={onClear} aria-label="ハイライトを消す" className="shrink-0 px-1 text-indigo-400 hover:text-indigo-700 md:ml-auto">
        ✕
      </button>
    </div>
  );
}
