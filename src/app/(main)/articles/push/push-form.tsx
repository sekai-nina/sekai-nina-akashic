"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Loader2, UploadCloud } from "lucide-react";
import { pushArticlesAction } from "./actions";
import type { PushRunState } from "@/lib/domain/article-push-run";
import type { TalkStop } from "@/lib/domain/article-talk-stop";
import { TalkStopChoices } from "@/components/talk-stop";
import { ImageCheckList, imagesReady } from "@/components/image-check";
import type { ImageAnswers, ImageStop } from "@/lib/domain/article-image-stop";
import type { PushedArticleItem } from "@/lib/domain/articles";
import { ARTICLE_AUTHOR_LABELS, ARTICLE_REVIEW_LABELS, ARTICLE_TAG_STOP_LABELS, articleTagsHref } from "@/lib/utils";

export interface PushableArticle {
  shortId: string;
  title: string;
  path: string;
  /** GitHub 側にまだ無いファイル */
  isNew: boolean;
  /** 「AI 書きたて (未確認)」。選べない (#327) */
  needsReview: boolean;
  /** タグが空で、送ると新しくサイトに出るスナップ。選べない */
  needsTag: boolean;
  /** 著者が空のコラム (非公開の記事だけ)。知らせるだけで選べる */
  noAuthor?: boolean;
}

const canSelect = (a: PushableArticle) => !a.needsReview && !a.needsTag;

/** 選んだ記事に起きること (押す前の印と一覧に出す) */
type PlannedEffect = "publish" | "first" | "update";

const EFFECT_LABELS: Record<PlannedEffect, string> = {
  publish: "公開する（サイトに初めて出る）",
  first: "サイトに初めて出る",
  update: "更新を送る",
};

const EFFECT_BADGE: Record<PlannedEffect, string> = {
  publish: "bg-white text-slate-700 ring-1 ring-inset ring-slate-300",
  first: "bg-emerald-100 text-emerald-700 border border-emerald-300",
  update: "bg-slate-100 text-slate-700 border border-slate-300",
};

/** 押した後に 1 本ずつ出す「何が起きたか」 */
const OUTCOME_LABELS: Record<PushedArticleItem["outcome"], string> = {
  published: "公開した",
  new: "サイトに初めて出した",
  updated: "更新した",
  unchanged: "内容が同じだったので、未 push の印だけ外した",
};

const titleOf = (a: PushableArticle) => a.title || a.path;

/**
 * push の実行フォームと、選ぶ一覧 (#328)。
 *
 * 一覧の各行にチェックがあり、初めはすべて外れている。選んだ記事だけを 1 コミットで push する。
 * 「内容が同じ」記事はコミットに載らず未 push の印だけ外すものなので、選ばなくても毎回一緒に送る。
 * 件名は任意 (空なら既定の `:dog2: akashic から記事を更新 (N 本)`)。
 *
 * **何が起きるかを本数ではなくタイトルで見せる。** 押す前はボタンの上に「push する / サイトに初めて出る /
 * 更新を送る」を、押した後は 1 本ずつ「公開した / サイトに初めて出した / 更新した」を出す。
 * 公開中でも一度も送っていない記事 (GitHub にファイルが無い) は、送るとサイトに初めて出るので
 * 非公開から公開にする記事と同じく「サイトに初めて出る」に数える (「公開した」が 1 本なのに 2 本出た、を防ぐ)。
 *
 * チェックは**箱を押したときだけ**入る (行のどこを押しても入る作りは押し間違えやすかった)。
 *
 * Server Action が `revalidatePath` するので、実行後はページが作り直される
 * (push 済みの記事が一覧から消える)。結果は state に残して表示し続ける。
 * 件名と選択は成功したときだけ消す (422 で「もう一度」となったときに選び直させない)。
 *
 * 選んだ記事にトークと同じ文があると、サーバーは 1 本も送らずに `stops` を返す。同じ文を見せ、その記事だけを
 * 外して送るか (初め)、「それでも出す」を選んで一緒に送るかを決めてから、もう一度押してもらう。
 *
 * 本文に、まだ確かめていない端末の写真があるときも `imageStops` が返る。その記事だけを外して送るか (初め)、
 * 写真ごとに「自分で撮った」「引用」を選んで一緒に送る。入れられない素材の画像がある記事は、外すしかない
 *
 * 非公開の記事 (`drafts`) は別の欄に並べ、初めはチェックを外しておく。チェックを入れた記事は
 * 公開にしてから一緒に push する。「すべて選ぶ」は公開中の記事だけを選ぶ (非公開は 1 本ずつ選ばせる)
 */
export function PushForm({
  pushable,
  drafts,
  unchangedShortIds,
  defaultSubjectFor,
}: {
  pushable: PushableArticle[];
  /** 未 push の非公開の記事。チェックを入れると公開して一緒に送る */
  drafts: PushableArticle[];
  unchangedShortIds: string[];
  /** 本数 → 既定の件名 */
  defaultSubjectFor: Record<number, string>;
}) {
  const [subject, setSubject] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [state, setState] = useState<PushRunState | null>(null);
  const [stops, setStops] = useState<TalkStop[]>([]);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [imageStops, setImageStops] = useState<ImageStop[]>([]);
  const [answers, setAnswers] = useState<ImageAnswers>({});
  /** 前の push で「直す」にして外した記事の題 */
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [isPending, startTransition] = useTransition();

  // ページが作り直されて消えた記事は選択から外す
  const selectable = pushable.filter(canSelect);
  const chosen = selectable.filter((a) => selected.has(a.shortId));
  const chosenDrafts = drafts.filter((a) => canSelect(a) && selected.has(a.shortId));
  const count = chosen.length + chosenDrafts.length;
  const nothingToDo = count === 0 && unchangedShortIds.length === 0;
  const allChecked = selectable.length > 0 && chosen.length === selectable.length;

  // 止まった記事のうち「直す」のままのもの。外して送る
  const left = [
    ...stops.filter((s) => !allowed.includes(s.shortId)),
    ...imageStops.filter((s) => !imagesReady(s.images, answers) && !stops.some((t) => t.shortId === s.shortId && !allowed.includes(t.shortId))),
  ];
  const stopped = stops.length + imageStops.length > 0;
  const sendCount = count - left.length;

  const effectOf = (a: PushableArticle, draft: boolean): PlannedEffect => (draft ? "publish" : a.isNew ? "first" : "update");
  const planned = [
    ...chosenDrafts.map((a) => ({ a, effect: effectOf(a, true) })),
    ...chosen.map((a) => ({ a, effect: effectOf(a, false) })),
  ].filter((p) => !left.some((s) => s.shortId === p.a.shortId));
  const firstTime = planned.filter((p) => p.effect !== "update");
  const updates = planned.filter((p) => p.effect === "update");

  /** 選び直したら、止まった記事の選択も初めからにする */
  const select = (change: (next: Set<string>) => void) => {
    setSelected((prev) => {
      const next = new Set(prev);
      change(next);
      return next;
    });
    setStops([]);
    setAllowed([]);
    setImageStops([]);
    setAnswers({});
  };
  const toggle = (id: string) => select((next) => void (next.delete(id) || next.add(id)));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (nothingToDo || isPending || (stopped && sendCount === 0)) return;
    const send = (list: PushableArticle[]) => list.map((a) => a.shortId).filter((id) => !left.some((s) => s.shortId === id));
    startTransition(async () => {
      const r = await pushArticlesAction(
        subject,
        [...send(chosen), ...unchangedShortIds],
        send(chosenDrafts),
        Object.fromEntries(stops.filter((s) => allowed.includes(s.shortId)).map((s) => [s.shortId, s.mark])),
        answers,
      );
      if (!r.ok && r.imageStops) {
        const again = r.imageStops;
        setImageStops([...imageStops.filter((s) => !again.some((n) => n.shortId === s.shortId)), ...again]);
        setState(null);
        return;
      }
      if (!r.ok && r.stops) {
        // 外した記事はそのまま残し、新しく止まった記事 (見せたあとで本文が変わった記事も) を足して、もう一度選んでもらう
        const again = r.stops;
        setStops([...stops.filter((s) => !again.some((n) => n.shortId === s.shortId)), ...again]);
        setAllowed(allowed.filter((id) => !again.some((n) => n.shortId === id)));
        setState(null);
        return;
      }
      setState(r);
      if (r.ok) {
        setLeftOut(left.map((s) => s.title));
        setSubject("");
        select((next) => next.clear());
      }
    });
  }

  const row = (a: PushableArticle, draft: boolean) => {
    const on = canSelect(a) && selected.has(a.shortId);
    const effect = effectOf(a, draft);
    return (
      <div key={a.shortId} className="px-4 py-2.5 flex items-center gap-2 flex-wrap">
        {/* スマホは箱のまわりも押せる。題名を押しても選ばれない (送る記事は箱を押したものだけ) */}
        <label className="tap inline-flex max-md:-my-2 max-md:-ml-3.5 max-md:-mr-3 max-md:justify-center">
          <input
            type="checkbox"
            checked={on}
            disabled={isPending || !canSelect(a)}
            onChange={() => toggle(a.shortId)}
            aria-label={`${titleOf(a)} を push する`}
            className="h-4 w-4 cursor-pointer"
          />
        </label>
        <Link href={`/articles/${a.shortId}`} className="tap max-md:-my-2 max-md:max-w-[calc(100%-3rem)] font-medium text-slate-900 hover:underline">
          {titleOf(a)}
        </Link>
        <span className="text-xs text-slate-400">{a.path}</span>
        {a.noAuthor && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">{ARTICLE_AUTHOR_LABELS.empty}</span>}
        {a.needsTag && (
          <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
            {ARTICLE_TAG_STOP_LABELS.badge}・
            <Link href={articleTagsHref(a.shortId)} className="inline-flex min-h-11 items-center underline sm:min-h-0">
              {ARTICLE_TAG_STOP_LABELS.add}
            </Link>
          </span>
        )}
        {a.needsReview ? (
          <span className="text-xs px-1.5 py-0.5 rounded bg-violet-100 text-violet-700">
            {ARTICLE_REVIEW_LABELS.needsReview}・
            <Link href={`/articles/${a.shortId}/edit`} className="inline-flex min-h-11 items-center underline sm:min-h-0">
              確認する
            </Link>
          </span>
        ) : a.needsTag ? null : on ? (
          <span className={`text-xs px-1.5 py-0.5 rounded ${EFFECT_BADGE[effect]}`}>{EFFECT_LABELS[effect]}</span>
        ) : (
          <span className="text-xs px-1.5 py-0.5 rounded bg-slate-50 text-slate-500">
            {draft ? "非公開のまま送らない" : "送らない"}
          </span>
        )}
      </div>
    );
  };

  const titles = (list: { a: PushableArticle; effect: PlannedEffect }[], withReason: boolean) =>
    list
      .map(({ a, effect }) =>
        withReason
          ? `${titleOf(a)}（${effect === "publish" ? "非公開から公開にする" : "まだ一度も送っていない記事"}）`
          : titleOf(a),
      )
      .join("、");

  return (
    <>
      <form onSubmit={submit} className="bg-white border border-slate-200 rounded-lg p-4 mb-6">
        <label className="block text-xs font-semibold text-slate-600 mb-1" htmlFor="push-subject">
          コミットの件名 (空なら既定)
        </label>
        <input
          id="push-subject"
          type="text"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder={defaultSubjectFor[count] ?? ""}
          disabled={isPending}
          maxLength={100}
          className="w-full border border-slate-300 rounded px-3 py-1.5 text-sm mb-3 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
        />

        {sendCount > 0 && (
          <div className="mb-3 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-sm leading-relaxed text-slate-700">
            <p>
              <span className="font-semibold">push する（{sendCount} 本）:</span> {titles(planned, false)}
            </p>
            {firstTime.length > 0 && (
              <p>
                <span className="font-semibold">サイトに初めて出る:</span> {titles(firstTime, true)}
              </p>
            )}
            {updates.length > 0 && (
              <p>
                <span className="font-semibold">更新を送る:</span> {titles(updates, false)}
              </p>
            )}
          </div>
        )}

        {stops.length > 0 && (
          <div role="alert" className="mb-3 space-y-2">
            <p className="text-sm font-semibold text-amber-900">
              まだ送っていません。トークと同じ文がある記事が {stops.length} 本あります。「直す」の記事は外して送ります
            </p>
            <TalkStopChoices stops={stops} allowed={allowed} onChange={setAllowed} disabled={isPending} />
          </div>
        )}

        {imageStops.length > 0 && (
          <div role="alert" className="mb-3 space-y-2">
            <p className="text-sm font-semibold text-amber-900">まだ送っていません。画像を確かめると一緒に送れます。確かめない記事は外して送ります</p>
            {imageStops.map((s) => (
              <div key={s.shortId} className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2">
                <p className="break-words text-sm font-bold">{s.title}</p>
                <ImageCheckList shortId={s.shortId} images={s.images} answers={answers} onChange={setAnswers} disabled={isPending} />
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="submit"
            disabled={nothingToDo || isPending || (stopped && sendCount === 0)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-50"
          >
            {isPending ? <Loader2 size={14} className="animate-spin" /> : <UploadCloud size={14} />}
            {isPending
              ? "push 中…"
              : stopped
                ? sendCount === 0
                  ? "送る記事がありません"
                  : left.length > 0
                    ? `${left.length} 本を外して、${sendCount} 本を push`
                    : `${sendCount} 本を push`
              : count > 0
                ? `この ${count} 本を 1 コミットで push`
                : unchangedShortIds.length > 0
                  ? `未 push の印を外す (内容が同じ ${unchangedShortIds.length} 本)`
                  : "下の一覧から push する記事を選んでください"}
          </button>
          {count > 0 && (
            <span className="text-xs text-slate-500">push すると GitHub Actions が公開サイトを再ビルドします</span>
          )}
        </div>

        {state && (
          <div
            className={`mt-4 text-sm rounded px-3 py-2 ${
              !state.ok || state.result.dbError ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800"
            }`}
          >
            {state.ok ? (
              <>
                {state.result.commit ? (
                  <p>
                    <span className="font-semibold">push しました</span>（コミット{" "}
                    <a
                      href={state.result.commit.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline font-mono"
                    >
                      {state.result.commit.commitSha.slice(0, 7)}
                    </a>
                    ）
                  </p>
                ) : (
                  <p>push する記事はありませんでした</p>
                )}
                {state.result.items.length > 0 && (
                  <ul className="mt-1 space-y-0.5">
                    {state.result.items.map((i) => (
                      <li key={i.shortId}>
                        ・{i.title}（{OUTCOME_LABELS[i.outcome]}）
                      </li>
                    ))}
                  </ul>
                )}
                {leftOut.length > 0 && <p className="mt-1">直してから送る記事: {leftOut.join("、")}（まだ送っていません）</p>}
                {state.result.blocked > 0 && <p className="mt-1">公開以外の出典があり除外 {state.result.blocked} 本</p>}
                {state.result.conflicts > 0 && <p className="mt-1">衝突で除外 {state.result.conflicts} 本</p>}
                {state.result.dbError && (
                  <p className="mt-1">
                    <strong>コミットは GitHub に載りましたが、DB の更新に失敗しました:</strong> {state.result.dbError}
                    <br />
                    次回の push ではこれらの記事が衝突扱いになります。checkout を pull して再取り込みしてください
                  </p>
                )}
              </>
            ) : (
              <>push に失敗しました: {state.error}</>
            )}
          </div>
        )}
      </form>

      {pushable.length > 0 && (
        <section className="mb-6">
          <h2 className="text-sm font-semibold text-slate-700 mb-1 flex flex-wrap items-center gap-x-2">
            公開中の記事の未 push の編集（チェックしたものだけ送る）
            <span className="shrink-0 whitespace-nowrap text-xs px-1.5 py-0.5 rounded font-normal bg-emerald-100 text-emerald-700">
              {pushable.length} 本
            </span>
            <label className="tap ml-auto inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 text-xs font-normal text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={allChecked}
                disabled={isPending}
                onChange={() =>
                  select((next) => {
                    for (const a of selectable) {
                      if (allChecked) next.delete(a.shortId);
                      else next.add(a.shortId);
                    }
                  })
                }
              />
              すべて選ぶ
            </label>
          </h2>
          <p className="text-xs text-slate-500 mb-2">
            初めはどれも選ばれていません。チェックの箱を押した記事だけ送ります。選ばなかった記事は未 push のまま残ります。
            {ARTICLE_REVIEW_LABELS.needsReview}の記事は、編集画面で確認済みにするまで選べません
          </p>
          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
            {pushable.map((a) => row(a, false))}
          </div>
        </section>
      )}

      {drafts.length > 0 && (
        <section className="mb-6">
          <h2 className="text-sm font-semibold text-slate-700 mb-1 flex flex-wrap items-center gap-x-2">
            非公開（チェックを入れると公開して一緒に push）
            <span className="shrink-0 whitespace-nowrap text-xs px-1.5 py-0.5 rounded font-normal bg-white text-slate-700 ring-1 ring-inset ring-slate-300">{drafts.length} 本</span>
          </h2>
          <p className="text-xs text-slate-500 mb-2">
            まだサイトに出していない記事です。チェックを入れた記事は公開になり、上の記事と一緒に push します。入れなければ非公開のまま送りません
          </p>
          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
            {drafts.map((a) => row(a, true))}
          </div>
        </section>
      )}
    </>
  );
}
