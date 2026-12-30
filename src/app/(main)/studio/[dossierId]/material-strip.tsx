"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { previewDossierArticleAction, proposeMergeAction, saveDossierArticleAction } from "@/app/(main)/dossiers/[id]/article/actions";
import { NinaAppearanceToggle } from "@/app/(main)/dossiers/[id]/article/nina-appearance-toggle";
import type { AiUse } from "@/lib/domain/dossier-sync-queue";
import { footnoteRe, TRAILING_FOOTNOTE } from "@/lib/articles/footnotes";
import type { NinaAppearance } from "@/lib/nina";
import { ASSET_KIND_LABELS, STUDIO_MATERIAL_LABELS as L, cn } from "@/lib/utils";
import { useStudio } from "../studio-context";
import { studioSkipMaterialAction } from "./actions";

/** 記事に入れていない素材 1 件 (サーバーの `PendingClip` を画面に渡す形) */
export interface StripClip {
  itemId: string;
  assetId: string;
  title: string;
  kind: string;
  date: string | null;
  /** 企画に入れた日時 (並び順) */
  at: string;
  excerpt: string;
  note: string;
  planKeys: string[];
  ai: AiUse;
  media: { thumbnailUrl: string | null; appearance: NinaAppearance; author: boolean } | null;
}

/**
 * 記事に入れる道。`append` = 機械で行を足して保存 (ミーグリ・ライブ・言葉)、`merge` = 案を本文に差し込み、人が直して保存。
 * `choose` = 先に種類か記事を選ぶ (入れるボタンは出さない)
 */
export type StripMode = "append" | "merge" | "choose";

/** 折りたたまずに見せる数 */
const OPEN_ROWS = 3;

const failed = (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "通信に失敗しました" });

const lineCore = (line: string) => line.replace(TRAILING_FOOTNOTE, "").trim();

/** 本文で使っていない素材の名前 */
export function unusedLabels(body: string, cites: { sourceNo: number; label: string; base: number }[], lines: string[]): string[] {
  const counts = new Map<number, number>();
  for (const m of body.matchAll(footnoteRe())) counts.set(Number(m[1]), (counts.get(Number(m[1])) ?? 0) + 1);
  const now = new Set(body.split("\n").map(lineCore));
  const out = cites.filter((c) => (counts.get(c.sourceNo) ?? 0) <= c.base);
  // 行ごと消した素材は、出典の側で名前が出ていれば重ねない
  const gone = lines.filter((l) => !now.has(lineCore(l)) && !out.some((c) => l.includes(`^[${c.sourceNo}]`)));
  return [...new Set([...out.map((c) => c.label), ...gone.map((l) => lineCore(l).slice(2))])];
}

/**
 * 本文の上の「記事に入れていない素材」。素材ごとの「入れない」と、まとめて「記事に入れる」。
 * 「入れない」はすぐ保存し、この場では行を残して「元に戻す」を出す (開き直したあとは「AI・準備」の `SkippedMaterials`)
 */
export function MaterialStrip({
  dossierId,
  articleId,
  mode,
  live = false,
  nina = false,
  chooser,
  clips,
  skipped,
}: {
  dossierId: string;
  articleId: string | null;
  mode: StripMode;
  /** ライブは、直したセトリ・衣装も一緒に入るので、足すものを見せてから保存する */
  live?: boolean;
  /** 坂井新奈が出ているかを付けられるようにする (関連メディアをそれで分けるおでかけ・物) */
  nina?: boolean;
  /** 種類がまだのとき、ここで選ぶ */
  chooser?: ReactNode;
  clips: StripClip[];
  skipped: StripClip[];
}) {
  const studio = useStudio();
  const editor = studio?.editor ?? null;
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  /** 知らせの素材のほかにも足すものがある (または、ライブ)。見せて、もう一度押してもらう */
  const [confirm, setConfirm] = useState<{ digest: string; others: string[] } | null>(null);
  /** この画面で「入れない」にしたもの */
  const [justSkipped, setJustSkipped] = useState<string[]>([]);
  /** 差し込んだ案の出典。本文に `^[n]` を入れるボタンにする */
  const [cites, setCites] = useState<{ sourceNo: number; label: string; base: number }[]>([]);
  /** 機械で足した素材の行 (消して保存すると、その素材は「入れない」になる) */
  const [lines, setLines] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);

  // 帯は後から届くので、サーバーが描いた「押せない」がエディタの状態と食い違う。食い違うと React は直さないので、出てから決める
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const merging = !!editor?.merging;
  const wasMerging = useRef(false);
  useEffect(() => {
    // 保存したか、差し込みを取り消した
    if (wasMerging.current && !merging) {
      setMsg(null);
      setCites([]);
      setLines([]);
    }
    wasMerging.current = merging;
  }, [merging]);

  const undoable = skipped.filter((s) => justSkipped.includes(s.itemId));
  // 「入れない」を押しても行を動かさない (末尾に回すと「ほか N 件」に隠れて、戻す所が見えない)
  const rows = [...clips, ...undoable].sort((a, b) => b.at.localeCompare(a.at) || a.itemId.localeCompare(b.itemId));
  if (rows.length === 0 && !msg) return null;
  const busy = pending || merging || !!editor?.saving;
  const usesAi = mode === "merge" ? (clips.some((c) => c.ai === "yes") ? "yes" : clips.some((c) => c.ai === "maybe") ? "maybe" : "no") : "no";
  /** 行だけ足して終わる素材に付いた抜粋・メモ (本文には入らない) */
  const unusedText = clips.some((c) => c.ai === "no" && (c.excerpt.trim() || c.note.trim()));

  function unsaved(): boolean {
    if (!editor?.changed) return false;
    setMsg("本文に保存していない変更があります。先に保存してから、もう一度押してください");
    return true;
  }

  function skip(itemId: string, on: boolean) {
    setConfirm(null);
    startTransition(async () => {
      const res = await studioSkipMaterialAction(dossierId, itemId, on).catch(failed);
      if (!res.ok) return setMsg(res.error);
      setMsg(null);
      setJustSkipped((ids) => (on ? [...ids, itemId] : ids.filter((id) => id !== itemId)));
    });
  }

  async function save(digest: string) {
    setMsg("記事に入れています…");
    const res = await saveDossierArticleAction(dossierId, articleId, digest, []).catch(failed);
    setConfirm(null);
    if (!res.ok) return setMsg(res.error);
    setMsg(res.added > 0 ? `${res.added} 行を記事に入れて保存しました` : "記事に保存しました");
  }

  function append() {
    if (unsaved()) return;
    setMsg("足す行を組み立てています…");
    startTransition(async () => {
      const res = await previewDossierArticleAction(dossierId, articleId, []).catch(failed);
      if (!res.ok) return setMsg(res.error);
      if (res.preview.empty) return setMsg("記事に足せる行がありませんでした。使わない素材なら「入れない」を押してください");
      const known = new Set(clips.flatMap((c) => c.planKeys));
      const others = res.preview.additions.filter((a) => !known.has(a.key)).map((a) => a.label);
      if (others.length > 0 || live) {
        setMsg(null);
        return setConfirm({ digest: res.preview.digest, others });
      }
      await save(res.preview.digest);
    });
  }

  function merge(manual: boolean) {
    if (unsaved()) return;
    setMsg(manual || usesAi === "no" ? "読み込んでいます…" : "AI が案を書いています…（1〜2 分かかります）");
    startTransition(async () => {
      const res = await proposeMergeAction(dossierId, articleId, manual).catch(failed);
      if (!res.ok) return setMsg(res.error);
      const p = res.proposal;
      if (p.talkCopies.length > 0) return setMsg("AI の案にトークと同じ文があったので、入れませんでした。「自分で書く」を押して書いてください");
      const ok = studio?.apiRef.current?.startMerge({
        body: p.body,
        digest: p.digest,
        newSourceNos: p.newSources.filter((s) => !s.existing).map((s) => s.sourceNo),
      });
      if (!ok) return setMsg("本文に保存していない変更があります。先に保存してから、もう一度押してください");
      setCites(p.newSources.map((s) => ({ sourceNo: s.sourceNo, label: s.label, base: s.base })));
      setLines(p.mechanicalLines.filter((l) => l.startsWith("- 【")));
      studio?.showPane("body");
      setMsg(
        manual
          ? "抜粋とメモを見ながら本文に書き、使った素材の番号を下のボタンで入れてください。書けたら「この内容で保存」"
          : p.mechanicalOnly
            ? unusedText
              ? "素材の行を本文に足しました。抜粋とメモは入っていないので、文にするなら見ながら書き足してください。よければ「この内容で保存」"
              : "素材の行を本文に足しました（AI は使っていません）。よければ「この内容で保存」"
            : p.changedLines.length === 0
              ? "AI は、足す文が無いと判断しました。書き足すなら本文に書いてください。書かずに終えるなら、そのまま保存します"
              : `AI が ${p.changedLines.length} 行を足しました。素材と見比べて直してから「この内容で保存」`
      );
    });
  }

  /** このまま保存すると「入れない」になる素材 (`saveMerge` と同じ見方: `^[n]` が増えていない・足した行を消した) */
  const unused = merging && editor ? unusedLabels(editor.body, cites, lines) : [];

  const shown = showAll ? rows : rows.slice(0, OPEN_ROWS);
  return (
    <section aria-label={L.title} className={cn("studio-body mb-3 rounded-lg border p-3", clips.length > 0 ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white")}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 basis-52 text-sm font-semibold text-slate-900">
          {clips.length > 0 ? L.count(clips.length) : L.none}
        </h2>
        {clips.length > 0 && mode !== "choose" && !merging && !confirm && (
          <button type="button" className="btn" disabled={busy || !ready || !editor} onClick={() => (mode === "append" ? append() : merge(false))}>
            {pending && <Loader2 size={14} className="animate-spin" />}
            {L.put}
          </button>
        )}
        {clips.length > 0 && mode === "merge" && !merging && (
          <button type="button" className="btn-secondary" disabled={busy || !ready || !editor} onClick={() => merge(true)}>
            {L.write}
          </button>
        )}
      </div>
      {clips.length > 0 && !merging && !msg && !confirm && (
        <p className="mt-1 text-xs text-slate-700">
          {mode === "append"
            ? L.appendHelp
            : mode === "choose"
              ? chooser ? L.typeHelp : L.articleHelp
              : usesAi === "yes"
                ? L.aiHelp
                : usesAi === "maybe"
                  ? L.aiMaybeHelp
                  : unusedText
                    ? L.lineOnlyHelp
                    : L.noAiHelp}
        </p>
      )}
      {chooser && clips.length > 0 && <div className="mt-2">{chooser}</div>}
      {msg && (
        <p role="status" className="mt-2 text-sm text-slate-900">
          {msg}
        </p>
      )}
      {merging && cites.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {cites.map((c) => (
            <button key={c.sourceNo} type="button" className="btn-secondary max-w-full !px-3 !text-xs" onClick={() => studio?.apiRef.current?.insertAtCursor(`^[${c.sourceNo}]`)}>
              <span className="truncate">
                ^[{c.sourceNo}] を入れる: {c.label}
              </span>
            </button>
          ))}
        </div>
      )}
      {unused.length > 0 && (
        <div className="mt-2 text-xs text-slate-700">
          <p className="font-semibold">{L.unusedOnSave}</p>
          <ul className="list-disc pl-5">
            {unused.map((u) => (
              <li key={u} className="break-words">
                {u}
              </li>
            ))}
          </ul>
        </div>
      )}
      {confirm && (
        <div role="group" aria-label="一緒に入るもの" className="mt-2 space-y-2 rounded-md border border-amber-200 bg-white p-3 text-sm">
          {live && <p>直したセトリ・衣装があれば、一緒に記事に入ります。</p>}
          {confirm.others.length > 0 && (
            <>
              <p>ほかに、次の {confirm.others.length} 件も一緒に入ります。</p>
              <ul className="max-h-40 list-disc overflow-auto pl-5 text-xs text-slate-700">
                {confirm.others.map((o, i) => (
                  <li key={i} className="break-all">
                    {o}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" disabled={busy} onClick={() => startTransition(() => save(confirm.digest))}>
              {pending && <Loader2 size={14} className="animate-spin" />}
              一緒に入れる
            </button>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => studio?.apiRef.current?.showGeneration()}>
              1 件ずつ選ぶ
            </button>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setConfirm(null)}>
              やめる
            </button>
          </div>
        </div>
      )}
      {rows.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-200 rounded-md border border-slate-200 bg-white">
          {shown.map((c) => (
            <ClipRow key={c.itemId} clip={c} off={undoable.includes(c)} nina={nina} busy={busy} onSkip={(on) => skip(c.itemId, on)} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-4">
        {rows.length > OPEN_ROWS && (
          <button type="button" className="section-link min-h-11" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
            {showAll ? "たたむ" : `ほか ${rows.length - OPEN_ROWS} 件を見る`}
          </button>
        )}
        {(clips.length === 0 || mode === "choose") && (
          <Link href="/studio?filter=pending" className="section-link min-h-11">
            {L.backToList}
          </Link>
        )}
        {undoable.length > 0 && <p className="py-2 text-xs text-slate-600">{L.undoPlace}</p>}
      </div>
    </section>
  );
}

function ClipRow({ clip: c, off, nina = false, busy, onSkip }: { clip: StripClip; off: boolean; nina?: boolean; busy: boolean; onSkip: (skip: boolean) => void }) {
  return (
    <li className="flex gap-3 p-2.5">
      {c.media?.thumbnailUrl && (
        <Link href={`/assets/${c.assetId}`} className="shrink-0">
          <img src={c.media.thumbnailUrl} alt="" loading="lazy" className={cn("h-14 w-14 rounded border border-slate-200 object-cover", off && "opacity-50")} />
        </Link>
      )}
      <div className="min-w-0 flex-1">
        <Link href={`/assets/${c.assetId}`} className={cn("line-clamp-2 break-words text-sm hover:underline", off ? "text-slate-500 line-through" : "text-slate-900")}>
          {c.title || "(無題)"}
        </Link>
        <p className="text-[0.72rem] text-slate-500">
          {ASSET_KIND_LABELS[c.kind] ?? c.kind}
          {c.date ? ` · ${c.date}` : ""}
        </p>
        {!off && c.excerpt && <blockquote className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap border-l-2 border-slate-300 pl-2 text-xs text-slate-700">{c.excerpt}</blockquote>}
        {!off && c.note && (
          <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-50 px-2 py-1.5 text-xs text-slate-700">
            <span className="mr-1 text-[0.72rem] text-slate-500">メモ</span>
            {c.note}
          </p>
        )}
        {!off && nina && c.media && (
          <div className="mt-1">
            <NinaAppearanceToggle assetId={c.assetId} initial={c.media.appearance} author={c.media.author} />
          </div>
        )}
      </div>
      <button type="button" className="btn-secondary self-start !px-3 !text-xs" disabled={busy} onClick={() => onSkip(!off)} aria-label={`${c.title || "無題の素材"}を${off ? L.restore : L.skip}`}>
        {off ? L.restore : L.skip}
      </button>
    </li>
  );
}

/** 「AI・準備」に置く、「入れない」にした素材。いつでも戻せる */
export function SkippedMaterials({ dossierId, clips }: { dossierId: string; clips: StripClip[] }) {
  const merging = !!useStudio()?.editor?.merging;
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  function restore(itemId: string) {
    startTransition(async () => {
      const res = await studioSkipMaterialAction(dossierId, itemId, false).catch(failed);
      setError(res.ok ? null : res.error);
    });
  }
  return (
    <details className="side-sec">
      <summary className="flex min-h-11 cursor-pointer items-center text-xs font-semibold text-slate-600">{L.skippedTitle(clips.length)}</summary>
      <p className="text-xs text-slate-500">{L.skippedHelp}</p>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-700">
          {error}
        </p>
      )}
      <ul className="mt-2 divide-y divide-slate-200 rounded-md border border-slate-200 bg-white">
        {clips.map((c) => (
          <ClipRow key={c.itemId} clip={c} off busy={pending || merging} onSkip={() => restore(c.itemId)} />
        ))}
      </ul>
    </details>
  );
}
