"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { setSiteVisibilityAction, type SiteVisibilityState } from "../actions";
import { TalkStopChoices } from "@/components/talk-stop";
import { useStudio } from "@/app/(main)/studio/studio-context";
import { ARTICLE_REVIEW_LABELS, ARTICLE_TAG_STOP_LABELS, ARTICLE_VISIBILITY_LABELS, articleTagsHref } from "@/lib/utils";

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
  canPush,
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
  /** admin だけが切り替えられる (push と同じ) */
  canPush: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<SiteVisibilityState>(null);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [isPending, startTransition] = useTransition();

  const L = ARTICLE_VISIBILITY_LABELS;
  const status = !pushed && !draft ? L.unpushed : draft ? L.hidden : L.published;
  const hide = pushed && !draft;
  const action = hide ? L.hide : pushed ? L.publish : L.publishNow;
  const unreviewed = !hide && needsReview;
  const untagged = !hide && untaggedSnap;
  const blocked = unreviewed || untagged;
  const studio = useStudio();

  // トークと同じ文があって止まっている。「それでも出す」を選ぶまで送れない
  const stops = (state && !state.ok && state.stops) || [];

  const run = () =>
    startTransition(async () => {
      const r = await setSiteVisibilityAction(shortId, hide, Object.fromEntries(stops.filter((s) => allowed.includes(s.shortId)).map((s) => [s.shortId, s.mark])));
      setState(r);
      setAllowed([]);
      setConfirming(false);
    });

  return (
    <div className="mt-3 text-sm rounded-lg border border-slate-200 bg-white px-3 py-2 space-y-1.5">
      <div className="flex items-center gap-2 flex-wrap">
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
            className="ml-auto px-2.5 py-1 rounded border border-slate-300 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {action}
          </button>
        )}
      </div>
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
            {hide
              ? "公開サイトの記事ページに出なくなります。本文は公開リポジトリ (GitHub) に残ります。"
              : "この記事を GitHub に push し、公開サイトに出します。"}
            {dirty && " 未 push の編集も一緒に push されます。"}
            この記事 1 本だけをすぐ push します。
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={run}
              disabled={isPending}
              className="inline-flex items-center gap-1 px-3 py-1 rounded bg-slate-900 text-white text-xs hover:bg-slate-800 disabled:opacity-50"
            >
              {isPending && <Loader2 size={12} className="animate-spin" />}
              {isPending ? "push 中…" : `${action}（push する）`}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={isPending}
              className="px-3 py-1 rounded border border-slate-300 text-xs text-slate-600 hover:bg-white"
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
                className="inline-flex items-center gap-1 px-3 py-1 min-h-11 rounded bg-slate-900 text-white text-xs hover:bg-slate-800 disabled:opacity-50"
              >
                {isPending && <Loader2 size={12} className="animate-spin" />}
                {isPending ? "push 中…" : `それでも${action}（push する）`}
              </button>
            )}
            <button
              type="button"
              onClick={() => setState(null)}
              disabled={isPending}
              className="px-3 py-1 min-h-11 rounded border border-slate-300 text-xs text-slate-600 hover:bg-white"
            >
              やめる
            </button>
          </div>
        </div>
      )}
      {state && stops.length === 0 && <p className={`text-xs ${state.ok ? "text-emerald-700" : "text-red-700"}`}>{state.ok ? state.message : state.error}</p>}
    </div>
  );
}
