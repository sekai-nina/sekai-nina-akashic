"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import type { ArticleTemplate } from "@prisma/client";
import { previewArticleAction } from "@/app/(main)/articles/[shortId]/edit/actions";
import { MarkdownEditor, type MarkdownEditorHandle } from "@/app/(main)/articles/[shortId]/edit/markdown-editor";
import { ImageButton } from "@/app/(main)/articles/[shortId]/edit/image-button";
import { FormatBar, WritingKind, WritingTitle, WRITING_PLACEHOLDER } from "@/app/(main)/articles/[shortId]/edit/writing-fields";
import { ArticleHtml } from "@/components/article-html";
import { DraftOffer, unsavedLabel } from "@/components/kept-draft/draft-offer";
import { useKeptDraft } from "@/components/kept-draft/use-kept-draft";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { articleDraftKey } from "@/lib/articles/edit-draft";
import { putDraft } from "@/lib/kept-draft";
import { ARTICLE_VISIBILITY_LABELS, cn } from "@/lib/utils";
import { startArticleAction } from "./actions";

/** 書きかけ。`id` は最初の保存で作る企画の ID。控えと一緒に持ち、同じ書きかけから企画を 2 つ作らない */
interface NewArticle {
  id: string;
  template: ArticleTemplate;
  title: string;
  body: string;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const newDossierId = () => `n${[...crypto.getRandomValues(new Uint8Array(24))].map((b) => LETTERS[b % 36]).join("")}`;

/** 保存のあとに開く所 */
type Next = "materials" | "side" | "publish";

export function WriteNew({ templates, canPublish }: { templates: { key: ArticleTemplate; label: string }[]; canPublish: boolean }) {
  const router = useRouter();
  const [doc, setDoc] = useState<NewArticle>(() => ({ id: newDossierId(), template: "column", title: "", body: "" }));
  const set = (patch: Partial<NewArticle>) => setDoc((d) => ({ ...d, ...patch }));
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  /** 保存できて、作業台へ移っている間 */
  const [leaving, setLeaving] = useState(false);
  const busy = pending || leaving;
  /** 上げている途中の画像の数。本文に入るまで保存を待つ */
  const [sending, setSending] = useState(0);

  const written = !!(doc.title.trim() || doc.body.trim());
  const draft = useKeptDraft<NewArticle>({ storageKey: "akashic:draft:article-new", base: "new", patch: written ? doc : null, isSaved: () => false });

  useEffect(() => editorRef.current?.focus(), []);

  function save(next?: Next) {
    setError(null);
    if (!doc.title.trim()) {
      setError("題名を入れると保存できます");
      titleRef.current?.focus();
      return;
    }
    if (!doc.body.trim()) {
      setError("本文を書くと保存できます");
      editorRef.current?.focus();
      return;
    }
    startTransition(async () => {
      const res = await draft
        .save(async () => {
          const r = await startArticleAction(doc);
          // 前の保存がもう届いていた。書き足した分は記事の控えに移し、作業台で「戻す」を選べるようにする。
          // そのあとに別の保存が入っているかもしれないので、版は「違う」にして、中身を見て選べるようにする
          if (r.ok && r.existing) {
            const kept = putDraft(articleDraftKey(r.shortId), { id: doc.id, at: Date.now(), base: "new", patch: { values: { title: doc.title.trim(), body: doc.body } } });
            if (!kept) return { ok: false as const, error: "この本文は前に保存した記事があります。書き足した分を写してから、作業台の一覧で開いてください" };
          }
          return r;
        }, (r) => r.ok)
        .catch((e: unknown) => {
          console.error("[write-new]", e);
          return { ok: false as const, error: "通信に失敗しました。本文はこの端末に残っています。もう一度「保存」を押してください" };
        });
      if (!res.ok) return setError(res.error);
      setLeaving(true);
      router.replace(`/studio/${res.dossierId}${next && !(res.existing && next === "publish") ? `?open=${next}` : ""}`);
    });
  }

  // --- プレビュー ---
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [html, setHtml] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const asked = useRef("");
  function showPreview() {
    setTab("preview");
    setHtml(null);
    setPreviewError(false);
    const body = doc.body;
    asked.current = body;
    previewArticleAction("", body).then(
      (r) => asked.current === body && setHtml(r.html),
      (e: unknown) => {
        console.error("[write-new] preview", e);
        if (asked.current === body) setPreviewError(true);
      },
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="sr-only">記事を書く</h1>
      <DraftOffer
        offer={draft.offer}
        what={draft.offer?.patch.title.trim() ? `記事「${draft.offer.patch.title.trim()}」` : "記事"}
        disabled={busy}
        onTake={() => draft.take((p) => setDoc(templates.some((t) => t.key === p.template) ? p : { ...p, template: "column" }))}
        onDiscard={draft.discard}
      />
      <div className="flex flex-wrap items-center gap-2">
        <WritingKind value={doc.template} onChange={(v) => set({ template: v as ArticleTemplate })} options={templates} disabled={busy} />
        <span className="text-xs text-slate-600">{ARTICLE_VISIBILITY_LABELS.hidden}</span>
      </div>
      <WritingTitle ref={titleRef} value={doc.title} onChange={(title) => set({ title })} onEnter={() => editorRef.current?.focus()} disabled={busy} />

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => save()} disabled={busy || !written || sending > 0} className="btn">
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} {busy ? "保存中…" : "保存"}
        </button>
        {canPublish && (
          <button type="button" onClick={() => save("publish")} disabled={busy || !written || sending > 0} className="btn-secondary">
            公開する
          </button>
        )}
        <div className="flex gap-2 sm:ml-auto">
          <button type="button" onClick={() => save("materials")} disabled={busy || !written || sending > 0} title="保存して素材を開く" className="chip disabled:opacity-50">
            素材
          </button>
          <button type="button" onClick={() => save("side")} disabled={busy || !written || sending > 0} title="保存して設定を開く" className="chip disabled:opacity-50">
            設定
          </button>
        </div>
      </div>
      <p role="status" className="mt-1.5 min-h-5 text-xs text-slate-600">
        {sending > 0 ? "画像を入れ終わると保存できます" : written && !leaving ? unsavedLabel(draft.kept) : ""}
      </p>
      {error && (
        <p role="alert" className="mt-1 text-sm text-red-700">
          {error}
        </p>
      )}

      <div className="mb-3 mt-2 border-b border-slate-200 [&_.tab-row]:border-b-0">
        <Tabs value={tab} onValueChange={(v) => (v === "preview" ? showPreview() : setTab("edit"))}>
          <TabsList>
            <TabsTrigger type="button" value="edit">
              編集
            </TabsTrigger>
            <TabsTrigger type="button" value="preview">
              プレビュー
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <FormatBar editor={editorRef} disabled={busy} className={cn(tab === "preview" && "hidden")}>
        <ImageButton editor={editorRef} disabled={busy} />
      </FormatBar>
      <MarkdownEditor
        ref={editorRef}
        value={doc.body}
        onChange={(body) => set({ body })}
        disabled={busy}
        candidates={[]}
        knownSourceNos={[]}
        placeholder={WRITING_PLACEHOLDER}
        onSendingImages={setSending}
        className={cn(tab === "preview" && "hidden")}
      />
      {tab === "preview" &&
        (previewError ? (
          <p className="text-sm text-red-700">プレビューに失敗しました。「編集」に戻って、もう一度押してください</p>
        ) : html === null ? (
          <p className="text-sm text-slate-500">描画中…</p>
        ) : (
          // 記事の詳細と同じ変換 (危ない HTML はサーバーで落としてある)
          <ArticleHtml html={html} className="article-content min-h-[60vh] pt-4" />
        ))}
    </div>
  );
}
