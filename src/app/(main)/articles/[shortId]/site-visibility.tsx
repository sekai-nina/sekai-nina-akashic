"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { reviewArticleImagesAction, setSiteVisibilityAction, type SiteVisibilityState } from "../actions";
import { TalkStopChoices } from "@/components/talk-stop";
import { ImageCheckList, imagesReady } from "@/components/image-check";
import type { CheckedImage, ImageAnswers } from "@/lib/domain/article-image-stop";
import { useStudio } from "@/app/(main)/studio/studio-context";
import { ARTICLE_AUTHOR_LABELS, ARTICLE_REVIEW_LABELS, ARTICLE_TAG_STOP_LABELS, ARTICLE_VISIBILITY_LABELS, articleTagsHref } from "@/lib/utils";

/**
 * 記事がサイトに出ているかと、その切り替え (#327)。押すと確認を挟んで、その 1 本だけをすぐ push する。
 * 状態の文言は「push 済みか」と `draft` から決める。未 push の間は「未公開」
 */
export function SiteVisibility({
  shortId,
  draft,
  pushed,
  dirty,
  needsReview,
  untaggedSnap,
  noAuthor = false,
  canPush,
  ask = false,
  update = false,
  primary = false,
}: {
  shortId: string;
  draft: boolean;
  /** 一度でも GitHub に載ったか (githubSha がある) */
  pushed: boolean;
  /** 未 push の編集があるか */
  dirty: boolean;
  needsReview: boolean;
  /** タグが空のスナップか (`isUntaggedSnap`)。公開できない */
  untaggedSnap: boolean;
  /** 著者が空のコラムか。公開の確認で知らせる (止めない) */
  noAuthor?: boolean;
  /** admin だけが切り替えられる (push と同じ) */
  canPush: boolean;
  /** 開いたときに確認を出す (白紙の画面で「公開する」を押したとき) */
  ask?: boolean;
  /** 公開中の記事の、まだサイトに出ていない直しを出す帯 (作業台の本文の上)。直しが無ければ何も出さない */
  update?: boolean;
  /** 「公開する」をその画面の主なボタンとして大きく出す (名言を選ぶ画面) */
  primary?: boolean;
}) {
  const [confirming, setConfirming] = useState(ask && canPush);
  const [state, setState] = useState<SiteVisibilityState>(null);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [isPending, startTransition] = useTransition();

  const L = ARTICLE_VISIBILITY_LABELS;
  const status = !pushed && !draft ? L.unpushed : draft ? L.hidden : L.published;
  const hide = pushed && !draft && !update;
  const action = update ? L.sendUpdate : hide ? L.hide : pushed ? L.publish : L.publishNow;
  const unreviewed = !hide && needsReview;
  const untagged = !hide && untaggedSnap;
  const blocked = unreviewed || untagged;
  const studio = useStudio();

  /** 本文の画像。null は読み込み中 */
  const [images, setImages] = useState<CheckedImage[] | "failed" | null>(null);
  const [answers, setAnswers] = useState<ImageAnswers>({});
  /** 確認を開き直した回数 (画像を読み直す) */
  const [round, setRound] = useState(0);
  const asking = confirming && !hide && !blocked;
  useEffect(() => {
    if (!asking) return;
    let alive = true;
    setImages(null);
    reviewArticleImagesAction(shortId).then(
      (r) => alive && setImages(r),
      (e: unknown) => {
        console.error("[site-visibility]", e);
        if (alive) setImages("failed");
      },
    );
    return () => {
      alive = false;
    };
  }, [asking, round, shortId]);
  const ready = hide || !studio?.editor?.sending && (Array.isArray(images) && imagesReady(images, answers));

  // トークと同じ文があって止まっている。「それでも出す」を選ぶまで送れない
  const stops = (state && !state.ok && state.stops) || [];

  const run = () =>
    startTransition(async () => {
      const r = await setSiteVisibilityAction(shortId, hide, Object.fromEntries(stops.filter((s) => allowed.includes(s.shortId)).map((s) => [s.shortId, s.mark])), answers, update);
      // 見せたあとで画像が変わった。確認を開き直して、もう一度選んでもらう
      if (r && !r.ok && r.imageStops) {
        setState({ ok: false, error: "画像を確かめてから、もう一度押してください" });
        setConfirming(true);
        setRound((n) => n + 1);
        return;
      }
      setState(r);
      setAllowed([]);
      setConfirming(false);
    });

  if (update && !dirty && !state && !isPending) return null;
  return (
    <div className={update ? "studio-body mb-3 space-y-1.5 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm" : "text-sm space-y-1.5"}>
      {update ? dirty && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 basis-52 text-slate-900">
            {L.updateWaiting}
            {studio?.editor?.changed && " 保存していない変更は出ません。"}
            {!canPush && " サイトに出せるのは管理者です。"}
          </p>
          {canPush && !confirming && stops.length === 0 && (
            <button type="button" className="btn" disabled={isPending || blocked} onClick={() => { setState(null); setAllowed([]); setConfirming(true); }}>
              {L.sendUpdate}
            </button>
          )}
        </div>
      ) : <div className="flex items-center gap-2.5 flex-wrap">
        {draft ? <EyeOff size={14} className="text-slate-400" /> : <Eye size={14} className="text-slate-400" />}
        <span className="text-slate-700">{status}</span>
        {canPush && !confirming && stops.length === 0 && (
          <button
            type="button"
            disabled={isPending || blocked}
            onClick={() => {
              setState(null);
              setAllowed([]);
              setConfirming(true);
            }}
            title={unreviewed ? `${ARTICLE_REVIEW_LABELS.needsReview}の記事は公開できません。編集画面で${ARTICLE_REVIEW_LABELS.markReviewed}を付けてください` : untagged ? ARTICLE_TAG_STOP_LABELS.message : undefined}
            className={primary ? "btn" : "chip disabled:opacity-50"}
          >
            {action}
          </button>
        )}
      </div>}
      {unreviewed && canPush && (
        <p className="text-xs text-violet-700">
          {ARTICLE_REVIEW_LABELS.needsReview}なので公開できません。編集画面で「{ARTICLE_REVIEW_LABELS.markReviewed}」を付けて保存してください
        </p>
      )}
      {untagged && canPush && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-amber-800">
          {ARTICLE_TAG_STOP_LABELS.onPage}
          <Link
            href={articleTagsHref(shortId)}
            onClick={(e) => {
              // 作業台では、開いたままタグの欄へ移る (書きかけを残す)
              if (!studio?.apiRef.current) return;
              e.preventDefault();
              studio.apiRef.current.focusTags();
            }}
            className="inline-flex min-h-11 items-center font-semibold underline sm:min-h-0"
          >
            {ARTICLE_TAG_STOP_LABELS.add}
          </Link>
        </p>
      )}
      {confirming && !blocked && (
        <div className="rounded bg-slate-50 border border-slate-200 px-3 py-2 space-y-2">
          <p className="text-xs text-slate-700">
            {update
              ? "保存した直しを GitHub に push し、公開サイトに出します。"
              : hide
              ? "公開サイトの記事ページに出なくなります。本文は公開リポジトリ (GitHub) に残ります。"
              : "この記事を GitHub に push し、公開サイトに出します。"}
            {dirty && !update && " 未 push の編集も一緒に push されます。"}
            この記事 1 本だけをすぐ push します。
          </p>
          {!hide && !update && noAuthor && <p className="text-xs text-amber-800">{ARTICLE_AUTHOR_LABELS.emptyOnPublish}</p>}
          {!hide && studio?.editor?.sending && <p className="text-xs text-amber-800">画像を送っています。終わるまで待ってください</p>}
          {!hide && images === null && <p className="text-xs text-slate-600">本文の画像を確かめています…</p>}
          {images === "failed" && (
            <p role="alert" className="text-xs text-red-700">
              本文の画像を確かめられませんでした。「やめる」を押して、もう一度開いてください
            </p>
          )}
          {Array.isArray(images) && images.length > 0 && (
            <div>
              <p className="text-sm font-semibold">画像 {images.length} 枚</p>
              <ImageCheckList shortId={shortId} images={images} answers={answers} onChange={setAnswers} disabled={isPending} />
            </div>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={run}
              disabled={isPending || !ready}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-slate-900 text-white text-xs hover:bg-slate-800 disabled:opacity-50"
            >
              {isPending && <Loader2 size={12} className="animate-spin" />}
              {isPending ? "push 中…" : `${action}（push する）`}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={isPending}
              className="px-3 py-1 rounded-full border border-slate-300 text-xs text-slate-600 hover:bg-white"
            >
              やめる
            </button>
          </div>
        </div>
      )}
      {stops.length > 0 && (
        <div role="alert" className="space-y-2">
          <p className="text-xs font-semibold text-amber-900">まだ公開していません。直すか、それでも出すかを選んでください</p>
          <TalkStopChoices stops={stops} allowed={allowed} onChange={setAllowed} disabled={isPending} />
          <div className="flex gap-2">
            {allowed.length > 0 && (
              <button
                type="button"
                onClick={run}
                disabled={isPending}
                className="inline-flex items-center gap-1 px-3 py-1 min-h-11 rounded-full bg-slate-900 text-white text-xs hover:bg-slate-800 disabled:opacity-50"
              >
                {isPending && <Loader2 size={12} className="animate-spin" />}
                {isPending ? "push 中…" : `それでも${action}（push する）`}
              </button>
            )}
            <button
              type="button"
              onClick={() => setState(null)}
              disabled={isPending}
              className="px-3 py-1 min-h-11 rounded-full border border-slate-300 text-xs text-slate-600 hover:bg-white"
            >
              やめる
            </button>
          </div>
        </div>
      )}
      {state && stops.length === 0 && !(update && dirty && state.ok) && <p className={`text-xs ${state.ok ? "text-emerald-700" : "text-red-700"}`}>{state.ok ? (update ? L.updateSent : state.message) : state.error}</p>}
    </div>
  );
}
