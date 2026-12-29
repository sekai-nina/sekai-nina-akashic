"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Check, ExternalLink, Heart, Loader2, Plus, RefreshCw, Star, X } from "lucide-react";
import type { RepoTweetStatus } from "@prisma/client";
import { setTweetStatusAction } from "@/app/(main)/repo/actions";
import { refetchReportsAction as refetchMeetGreetReports } from "@/app/(main)/meetgreets/actions";
import { refetchReportsAction as refetchLiveReports } from "@/app/(main)/lives/actions";
import { MEETGREET_REPORTS_LAYOUT } from "@/lib/meetgreet/article";
import { LIVE_REPORTS_LAYOUT } from "@/lib/article-workflow/templates/live";
import { listReportEmbeds, setReportFeatured, SITE_FEATURED_REPORTS_LIMIT } from "@/lib/meetgreet/featured-reports";
import { hasTweetEmbed, type SectionSpec } from "@/lib/articles/section-insert";
import { FoldingMaterial, ImageStrip } from "@/components/material-preview";
import { PickFrame, PickMark } from "@/components/pick-image";
import { cn, formatDate } from "@/lib/utils";
import { useStudio } from "../studio-context";
import { studioReportsAction, type StudioReports, type StudioReportTweet } from "./actions";
import type { StudioContainer } from "./quotes-tab";

type Filter = RepoTweetStatus | "all";
const FILTER_LABELS: Record<Filter, string> = { undecided: "未判定", keep: "採用", reject: "不採用", all: "すべて" };

/** 「ファンのレポ」の章。無ければ「関連メディア」の前に見出し・導入文ごと作る */
export function reportsSection(kind: StudioContainer["kind"]): SectionSpec {
  const layout = kind === "meetgreet" ? MEETGREET_REPORTS_LAYOUT : LIVE_REPORTS_LAYOUT;
  return { heading: layout.heading, lead: layout.lead, before: ["## 関連メディア"] };
}

/**
 * ミーグリ・ライブの「レポ」タブ。X で集めたファンのレポを採用 / 不採用に分け (/repo と同じ判定)、
 * 採用したものを本文の「ファンのレポ」の章に入れる。★ はサイトのミーグリのページに出す印 (`![rep]`、最大 9 件)
 */
export function ReportsTab({
  dossierId,
  container,
  hasArticle,
  load: fetchReports = studioReportsAction,
}: {
  dossierId: string;
  container: StudioContainer;
  hasArticle: boolean;
  /** 読み込みの差し替え (画面の確認用。既定は Server Action) */
  load?: typeof studioReportsAction;
}) {
  const studio = useStudio();
  const editor = studio?.editor ?? null;
  const body = editor?.body ?? "";
  const [data, setData] = useState<StudioReports | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("undecided");
  const firstLoad = useRef(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [refetching, startRefetch] = useTransition();

  const load = useCallback(
    () =>
      fetchReports(dossierId)
        .then((d) => {
          // 最初の読み込みで未判定が無ければ、採用したものを見せる (空の一覧から始めない)
          if (firstLoad.current && d.kind && !d.tweets.some((t) => t.status === "undecided")) setFilter("keep");
          firstLoad.current = false;
          setData(d);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "レポを読めませんでした")),
    [dossierId, fetchReports]
  );
  useEffect(() => {
    void load();
  }, [load]);

  const tweets = useMemo(() => (data?.kind ? data.tweets : []), [data]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { undecided: 0, keep: 0, reject: 0, all: tweets.length };
    for (const t of tweets) c[t.status]++;
    return c;
  }, [tweets]);
  const embeds = useMemo(() => listReportEmbeds(body), [body]);
  const featuredCount = embeds.filter((e) => e.featured).length;
  const section = reportsSection(container.kind);
  const canEdit = hasArticle && !!editor && !editor.saving && !editor.merging;

  function setStatus(t: StudioReportTweet, status: RepoTweetStatus) {
    const prev = t.status;
    const next = prev === status ? "undecided" : status;
    setData((d) => (d?.kind ? { ...d, tweets: d.tweets.map((x) => (x.id === t.id ? { ...x, status: next } : x)) } : d));
    setTweetStatusAction(t.id, next).catch(() => {
      setData((d) => (d?.kind ? { ...d, tweets: d.tweets.map((x) => (x.id === t.id ? { ...x, status: prev } : x)) } : d));
      setMsg("判定を保存できませんでした");
    });
  }

  function insert(list: StudioReportTweet[]) {
    if (list.length === 0) return;
    studio?.apiRef.current?.insertInSection(section, list.map((t) => `![](${t.url})`).join("\n"));
    studio?.showPane("body");
  }

  function toggleFeatured(t: StudioReportTweet, on: boolean) {
    if (on && featuredCount >= SITE_FEATURED_REPORTS_LIMIT) {
      setMsg(`サイトに出せるのは ${SITE_FEATURED_REPORTS_LIMIT} 件までです。先にほかの ★ を外してください`);
      return;
    }
    setMsg(null);
    studio?.apiRef.current?.transformBody((b) => setReportFeatured(b, t.tweetId, on));
  }

  function refetch() {
    if (!data?.kind) return;
    setMsg("収集中… 1 分ほどかかることがあります");
    const id = data.containerId;
    startRefetch(async () => {
      const res = await (container.kind === "meetgreet" ? refetchMeetGreetReports(id) : refetchLiveReports(id)).catch(
        (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "通信に失敗しました" })
      );
      setMsg(res.ok ? `${res.fetched} 件取得、${res.added} 件追加` : `エラー: ${res.error}`);
      await load();
    });
  }

  if (error) return <p className="text-[0.72rem] text-red-700">{error}</p>;
  if (!data) {
    return (
      <p className="flex items-center gap-1 text-xs text-slate-400">
        <Loader2 size={12} className="animate-spin" /> レポを読み込み中…
      </p>
    );
  }
  if (!data.kind) return <p className="text-xs text-slate-400">レポの収集はありません</p>;

  const shown = tweets.filter((t) => filter === "all" || t.status === filter);
  const keptMissing = tweets.filter((t) => t.status === "keep" && !hasTweetEmbed(body, t.tweetId));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={refetch}
          disabled={refetching || !data.collectionId}
          className="inline-flex h-7 items-center gap-1 rounded-full border border-slate-200 bg-white px-2 text-[0.72rem] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw size={11} className={refetching ? "animate-spin" : ""} />
          {tweets.length > 0 ? "再収集" : "X を収集する"}
        </button>
        {data.collectionId && (
          <a href={`/repo/${data.collectionId}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[0.72rem] text-slate-500 hover:underline">
            収集の条件 <ExternalLink size={10} />
          </a>
        )}
        {hasArticle && container.kind === "meetgreet" && (
          <span className="ml-auto text-[0.72rem] text-slate-500">
            ★ サイトに出す {featuredCount} / {SITE_FEATURED_REPORTS_LIMIT}
          </span>
        )}
      </div>
      {msg && <p role="status" className="text-[0.72rem] text-slate-600">{msg}</p>}

      {/* 一覧を送っても、採用した数が見えるように上に残す */}
      <div className="sticky top-0 z-10 flex flex-wrap gap-1 rounded-md bg-white py-1" role="group" aria-label="判定で絞り込む">
        {(Object.keys(FILTER_LABELS) as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={cn(
              "rounded-full px-2 py-0.5 text-[0.72rem]",
              filter === f ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:text-teal-600 hover:ring-teal-500"
            )}
          >
            {FILTER_LABELS[f]} {counts[f]}
          </button>
        ))}
      </div>

      {hasArticle && keptMissing.length > 0 && (
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => insert(keptMissing)}
          className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-1 text-[0.72rem] text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
        >
          <Plus size={11} /> 採用のうち本文に無い {keptMissing.length} 件を「ファンのレポ」に入れる
        </button>
      )}

      {shown.length === 0 ? (
        <p className="text-xs text-slate-400">{FILTER_LABELS[filter]}のレポはありません</p>
      ) : (
        <ul className="space-y-2">
          {shown.map((t) => {
            const embedded = embeds.find((e) => e.tweetId === t.tweetId);
            return (
              <li
                key={t.id}
                className={cn(
                  "relative rounded-md border border-slate-200 bg-white p-2.5",
                  t.status === "keep" ? "bg-blue-50" : t.status === "reject" && "opacity-60"
                )}
              >
                <div className="flex items-baseline justify-between gap-2 text-[0.72rem] text-slate-400">
                  <span className="truncate">{t.author}</span>
                  <span className="shrink-0 inline-flex items-center gap-1">
                    {t.tweetedAt && formatDate(t.tweetedAt, true)}
                    <Heart size={9} /> {t.likeCount}
                    <a href={t.url} target="_blank" rel="noreferrer" aria-label="X で開く" className="hover:text-slate-600">
                      <ExternalLink size={10} />
                    </a>
                  </span>
                </div>
                <FoldingMaterial text={t.text} />
                <ImageStrip images={t.media.flatMap((m) => m.imageUrl ?? [])} alt={`${t.author} の写真`} />
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={t.status === "keep"}
                    onClick={() => setStatus(t, "keep")}
                    className={cn(
                      "inline-flex min-h-7 items-center gap-1 rounded-full border bg-white py-0.5 pl-1.5 pr-2.5 text-[0.72rem]",
                      t.status === "keep" ? "border-blue-600 font-semibold text-blue-700" : "border-slate-200 text-slate-700 hover:bg-blue-50"
                    )}
                  >
                    <PickMark on={t.status === "keep"} size="small" /> 採用
                  </button>
                  <button
                    type="button"
                    aria-pressed={t.status === "reject"}
                    onClick={() => setStatus(t, "reject")}
                    className={cn(
                      "inline-flex min-h-7 items-center gap-0.5 rounded-full px-2.5 py-0.5 text-[0.72rem]",
                      t.status === "reject" ? "bg-slate-600 text-white" : "border border-slate-200 text-slate-700 hover:bg-slate-50"
                    )}
                  >
                    <X size={10} /> 不採用
                  </button>
                  {hasArticle && t.status === "keep" && !embedded && (
                    <button
                      type="button"
                      disabled={!canEdit}
                      onClick={() => insert([t])}
                      className="ml-auto inline-flex items-center gap-0.5 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[0.72rem] text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                    >
                      <Plus size={10} /> レポの章に入れる
                    </button>
                  )}
                  {embedded && container.kind === "live" && (
                    <span className="ml-auto inline-flex items-center gap-0.5 text-[0.72rem] text-emerald-700">
                      <Check size={10} /> 本文にあり
                    </span>
                  )}
                  {embedded && container.kind === "meetgreet" && (
                    <button
                      type="button"
                      disabled={!canEdit}
                      aria-pressed={embedded.featured}
                      onClick={() => toggleFeatured(t, !embedded.featured)}
                      title="サイトのミーグリのページに出す (最大 9 件)"
                      className={cn(
                        "ml-auto inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[0.72rem] disabled:opacity-50",
                        embedded.featured ? "bg-amber-400 text-amber-950" : "border border-amber-200 text-amber-800 hover:bg-amber-50"
                      )}
                    >
                      <Star size={10} /> {embedded.featured ? "サイトに出す" : "本文にあり"}
                    </button>
                  )}
                </div>
                {t.status === "keep" && <PickFrame />}
              </li>
            );
          })}
        </ul>
      )}
      {!hasArticle && <p className="text-[0.72rem] text-slate-500">記事を作ると、採用したレポを本文に入れられます (記事を作るときは採用したレポが自動で入ります)</p>}
    </div>
  );
}
