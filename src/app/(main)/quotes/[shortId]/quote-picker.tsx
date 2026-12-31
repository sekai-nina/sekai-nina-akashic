"use client";

import { useEffect, useLayoutEffect, useOptimistic, useRef, useState, useTransition, type CSSProperties } from "react";
import Link from "next/link";
import { ArrowRight, Check, X } from "lucide-react";
import { SiteVisibility } from "@/app/(main)/articles/[shortId]/site-visibility";
import type { QuoteArticlePassages, QuoteDraft } from "@/lib/domain/blog-quotes";
import {
  addSelection,
  cardText,
  moveEdge,
  normalizeRange,
  removeSelection,
  sameRange,
  sentenceRanges,
  type QuotePassage,
  type TextRange,
} from "@/lib/quotes/featured-passages";
import { cn, QUOTE_PICK_LABELS as L } from "@/lib/utils";
import { setQuoteSelectionsAction } from "../actions";

/** 選びかけ。「載せる」を押すまで保存しない */
interface Picking {
  index: number;
  /** 選んだときの本文。保存の失敗で本文が入れ替わったら、選びかけは捨てる */
  text: string;
  range: TextRange;
  /** 直しているもとの選択。新しく選んでいるときは null */
  from: TextRange | null;
}

export function QuotePicker({
  article,
  editable,
  canPush,
  next,
  rest,
}: {
  article: QuoteArticlePassages;
  editable: boolean;
  canPush: boolean;
  next: Pick<QuoteDraft, "shortId" | "title"> | null;
  /** ほかに残っている下書きの数 */
  rest: number;
}) {
  const [passages, applyLocal] = useOptimistic(article.passages, (all, c: { index: number; selections: TextRange[] }) =>
    all.map((p) => (p.index === c.index ? { ...p, selections: c.selections } : p))
  );
  const [saving, startTransition] = useTransition();
  const [picking, setPick] = useState<Picking | null>(null);
  /** 保存した回数。公開の確認を開いたまま選び直したら、確認を閉じる */
  const [saves, setSaves] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const now = picking && passages[picking.index];
  // 保存に失敗して本文や選択が元に戻ったら、選びかけは捨てる
  const pick =
    picking && now?.text === picking.text && (!picking.from || now.selections.some((s) => sameRange(s, picking.from!))) ? picking : null;

  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPick(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [picking]);

  function save(p: QuotePassage, selections: TextRange[]) {
    setError(null);
    setPick(null);
    setSaves((n) => n + 1);
    startTransition(async () => {
      applyLocal({ index: p.index, selections });
      try {
        const res = await setQuoteSelectionsAction(article.shortId, p.index, selections, p.selections, p.text);
        if (!res.ok) setError(res.error);
      } catch (e) {
        console.error("[quote-picker]", e);
        setError("保存できませんでした。通信を確かめて、もう一度選んでください");
      }
    });
  }

  const cards = passages.flatMap((p) => p.selections.map((s) => ({ key: `${p.index}-${s.start}`, text: cardText(p, s) })));

  if (passages.length === 0) {
    return <p className="mt-6 text-sm text-slate-500">本文に引用がありません。</p>;
  }

  return (
    <div className="tap-scope">
      {editable && (
        <p className="mt-3 text-sm text-slate-600">
          <span className="pointer-coarse:hidden">載せたい所をなぞるか、文を押してください。</span>
          <span className="hidden pointer-coarse:inline">載せたい文を押してください。続けて別の文を押すと、そこまで広がります。</span>
          色の付いた所を押すと外せます。
        </p>
      )}
      <ul className="mt-4 space-y-3">
        {passages.map((p) => (
          <Passage
            key={p.index}
            passage={p}
            editable={editable && !p.unbalanced}
            pick={pick?.index === p.index ? pick : null}
            onPick={(range, from) => setPick({ index: p.index, text: p.text, range, from })}
            onMove={(edge, dir) => setPick((c) => c && { ...c, range: moveEdge(p, c.range, edge, dir) })}
            onCancel={() => setPick(null)}
            onSave={(selections) => save(p, selections)}
          />
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {error}
        </p>
      )}

      <section className="mt-8">
        <h2 className="flex items-baseline gap-2 text-sm font-semibold text-slate-900">
          {L.preview}
          <span className="text-xs font-normal text-slate-500">
            {cards.length} 枚{saving && " ・ 保存中…"}
          </span>
        </h2>
        {cards.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">まだ選んでいません。選んだ所がここに 1 枚ずつ出ます。</p>
        ) : (
          <ul className="mt-2 space-y-3">
            {cards.map((c) => (
              // 公開サイトの名言集 (`/quotes`) のカードの写し
              <li key={c.key} data-quote-card className="card relative px-5 pb-3 pt-5">
                <span aria-hidden className="absolute left-3 top-1 font-serif text-5xl leading-none text-teal-600/20">
                  “
                </span>
                <p className="relative whitespace-pre-line text-[1.05rem] leading-[1.75] text-slate-900">{c.text}</p>
                <p className="mt-2 text-right text-xs text-teal-700">{article.title}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Publish article={article} canPush={canPush} count={cards.length} broken={passages.some((p) => p.unbalanced)} picking={!!pick} saving={saving} saves={saves} />

      <nav className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 pt-4" aria-label={L.drafts}>
        {next ? (
          <Link href={`/quotes/${next.shortId}`} className="btn-secondary max-w-full">
            <span className="min-w-0 truncate">次の下書き: {next.title}</span>
            <ArrowRight size={16} className="shrink-0" />
          </Link>
        ) : (
          <span className="text-sm text-slate-500">ほかの下書きはありません。</span>
        )}
        <Link href="/quotes" className="tap text-sm text-teal-700 hover:underline">
          一覧へ{rest > 0 && ` (ほかに ${rest} 本)`}
        </Link>
      </nav>
      {/* スマホ: 下に出る「ここだけ載せる」の帯で、最後の行が隠れたままにならないように */}
      {pick && <div className="h-52 md:hidden" />}
    </div>
  );
}

/** 公開する・直しをサイトに出す。その 1 本だけを push する既存の仕組み (`SiteVisibility`) を使う */
function Publish({
  article,
  canPush,
  count,
  broken,
  picking,
  saving,
  saves,
}: {
  article: QuoteArticlePassages;
  canPush: boolean;
  count: number;
  /** 引用をまたぐ印がある (名言集には出るが、この画面では数えられない) */
  broken: boolean;
  picking: boolean;
  saving: boolean;
  saves: number;
}) {
  const live = article.pushed && !article.draft;
  return (
    <section className="mt-8">
      <h2 className="text-sm font-semibold text-slate-900">{live ? L.update : L.publish}</h2>
      <div className="mt-2 space-y-2">
        {picking && <p className="text-sm text-amber-800">選びかけの所があります。「{L.add}」を押すまでは載りません。</p>}
        {!live && count === 0 && !broken && (
          <p className="text-sm text-amber-800">まだ 1 つも選んでいません。このまま公開すると、記事だけが出て名言集には載りません。</p>
        )}
        {live && !article.dirty && <p className="text-sm text-slate-500">サイトは今の内容です。</p>}
        {!live && article.willTweet && <p className="text-sm text-slate-600">公開すると、X の告知の順番待ちに入ります (3 時間おきに 1 件)。</p>}
        {!live && !canPush && <p className="text-sm text-slate-600">公開できるのは管理者です。</p>}
        {/* 保存が終わるまで押せない (失敗したのに、選んだ所の無いまま公開しない) */}
        <div inert={saving} className={cn(saving && "opacity-50")}>
          <SiteVisibility
            key={saves}
            shortId={article.shortId}
            draft={article.draft}
            pushed={article.pushed}
            dirty={article.dirty}
            needsReview={article.needsReview}
            untaggedSnap={false}
            canPush={canPush}
            update={live}
            primary
          />
        </div>
      </div>
    </section>
  );
}

function Passage({
  passage,
  editable,
  pick,
  onPick,
  onMove,
  onCancel,
  onSave,
}: {
  passage: QuotePassage;
  editable: boolean;
  pick: Picking | null;
  onPick: (range: TextRange, from: TextRange | null) => void;
  onMove: (edge: "start" | "end", dir: -1 | 1) => void;
  onCancel: () => void;
  onSave: (selections: TextRange[]) => void;
}) {
  const { text, selections } = passage;
  const box = useRef<HTMLDivElement>(null);
  /** なぞったあとに続く click で、文を押したことにしない */
  const dragged = useRef(false);
  const sentences = sentenceRanges(passage);
  const whole = normalizeRange(passage, { start: 0, end: text.length });
  const isWhole = !!whole && selections.length === 1 && sameRange(normalizeRange(passage, selections[0]) ?? selections[0], whole);

  // なぞり終わりは枠の外のことがあるので document で拾う。標準の選択は消して、こちらの色で見せる
  const latest = useRef(onPick);
  latest.current = onPick;
  useEffect(() => {
    if (!editable) return;
    const onUp = (e: PointerEvent) => {
      const sel = window.getSelection();
      const el = box.current;
      if (e.pointerType !== "mouse" || !el || !sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      // なぞり始めた引用だけで受ける (次の引用まではみ出した分は切る)
      if (!sel.anchorNode || !el.contains(sel.anchorNode)) return;
      const picked = normalizeRange(passage, { start: offsetIn(el, range, "start"), end: offsetIn(el, range, "end") });
      if (!picked) return;
      dragged.current = true;
      sel.removeAllRanges();
      // 載せた所の中をなぞったら、そこに絞る
      latest.current(picked, selections.find((s) => s.start <= picked.start && picked.end <= s.end) ?? null);
    };
    document.addEventListener("pointerup", onUp);
    return () => document.removeEventListener("pointerup", onUp);
  }, [editable, passage, selections]);

  function press(target: EventTarget) {
    const at = Number((target as HTMLElement).closest<HTMLElement>("[data-at]")?.dataset.at ?? NaN);
    if (Number.isNaN(at)) return;
    const covers = (r: TextRange) => r.start <= at && at < r.end;
    const mark = selections.find(covers);
    if (mark && !(pick && covers(pick.range))) return onPick(mark, mark);
    const sentence = sentences.find(covers);
    if (!sentence) return;
    if (!pick) return onPick(sentence, null);
    if (covers(pick.range)) return sameRange(pick.range, sentence) || pick.from ? onCancel() : onPick(sentence, null);
    onPick({ start: Math.min(pick.range.start, sentence.start), end: Math.max(pick.range.end, sentence.end) }, pick.from);
  }

  const cuts = [...new Set([0, text.length, ...[...sentences, ...selections, ...(pick ? [pick.range] : [])].flatMap((r) => [r.start, r.end])])].sort((a, b) => a - b);

  return (
    <li className={cn("rounded-lg border bg-white p-4", selections.length > 0 ? "border-teal-300" : "border-slate-200")}>
      <div className="relative">
        <div
          ref={box}
          data-quote-text
          onPointerDown={() => (dragged.current = false)}
          onClick={editable ? (e) => !dragged.current && press(e.target) : undefined}
          onKeyDown={(e) => {
            if (!editable || (e.key !== "Enter" && e.key !== " ")) return;
            e.preventDefault();
            press(e.target);
          }}
          className={cn(
            "whitespace-pre-wrap border-l-2 border-slate-200 pl-3 text-base leading-loose text-slate-800",
            // 指ではなぞらず押して選ぶ。標準の選択を止めて、iOS のメニューと重ならないようにする
            editable && "cursor-pointer pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]"
          )}
        >
          {cuts.slice(0, -1).map((start, i) => {
            const end = cuts[i + 1];
            const inside = (r: TextRange) => r.start <= start && end <= r.end;
            const picked = !!pick && inside(pick.range);
            const marked = selections.some(inside);
            const first = picked ? pick.range.start === start : sentences.some((s) => s.start === start) || selections.some((s) => s.start === start);
            return (
              <span
                key={start}
                data-at={start}
                data-picked={picked || undefined}
                data-marked={marked || undefined}
                {...(editable && first && { role: "button", tabIndex: 0, "aria-pressed": marked })}
                className={cn(
                  "scroll-mb-60 box-decoration-clone rounded-sm md:scroll-mb-4",
                  // role="button" は全体の決まりで選べなくなるので、なぞれるように戻す
                  editable && "cursor-pointer select-text pointer-coarse:select-none",
                  picked ? "bg-amber-200 text-slate-900" : marked && "bg-teal-100 text-slate-900"
                )}
              >
                {text.slice(start, end)}
              </span>
            );
          })}
        </div>
        {pick && (
          <PickBar
            box={box}
            pick={pick}
            passage={passage}
            onMove={onMove}
            onCancel={onCancel}
            onAdd={() => onSave(addSelection(selections, pick.range, pick.from))}
            onRemove={() => pick.from && onSave(removeSelection(selections, pick.from))}
          />
        )}
      </div>
      {passage.unbalanced ? (
        <p className="mt-3 text-sm text-amber-800">載せる所が次の引用までまたがっているので、ここでは直せません。記事の編集画面で直してください。</p>
      ) : (
        editable && whole && (
          <div className="mt-3 flex justify-end">
            <button type="button" aria-pressed={isWhole} onClick={() => onSave(isWhole ? [] : [whole])} className="chip">
              {isWhole && <Check size={14} />}
              {L.whole}
            </button>
          </div>
        )
      )}
    </li>
  );
}

/** 選択範囲の端が、枠の中の何文字目か。枠の外なら端に寄せる */
function offsetIn(box: HTMLElement, range: Range, edge: "start" | "end"): number {
  const all = document.createRange();
  all.selectNodeContents(box);
  if (edge === "start") {
    if (range.compareBoundaryPoints(Range.START_TO_START, all) <= 0) return 0;
    all.setEnd(range.startContainer, range.startOffset);
  } else if (range.compareBoundaryPoints(Range.END_TO_END, all) < 0) {
    all.setEnd(range.endContainer, range.endOffset);
  }
  return all.toString().length;
}

/** 選びかけの範囲の操作。PC は選んだ所のすぐ下、スマホは画面の下 (タブの上) に出す */
function PickBar({
  box,
  pick,
  passage,
  onMove,
  onCancel,
  onAdd,
  onRemove,
}: {
  box: React.RefObject<HTMLDivElement | null>;
  pick: Picking;
  passage: QuotePassage;
  onMove: (edge: "start" | "end", dir: -1 | 1) => void;
  onCancel: () => void;
  onAdd: () => void;
  onRemove: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const { start, end } = pick.range;

  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const last = [...(el?.querySelectorAll<HTMLElement>("[data-picked]") ?? [])].at(-1);
      const rect = last && [...last.getClientRects()].at(-1);
      if (!el || !rect || !bar.current) return;
      const base = el.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.right - base.left - bar.current.offsetWidth / 2, base.width - bar.current.offsetWidth));
      setPos({ x, y: rect.bottom - base.top + 6 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [box, start, end]);

  // 選んだ所が下の帯に隠れるときだけ、見える所まで送る
  const lastEnd = useRef<number | null>(null);
  useEffect(() => {
    const picked = [...(box.current?.querySelectorAll<HTMLElement>("[data-picked]") ?? [])];
    // 始まりだけを動かしたときは、始まりの方を見せる
    picked.at(lastEnd.current === end ? 0 : -1)?.scrollIntoView({ block: "nearest" });
    lastEnd.current = end;
  }, [box, start, end]);

  const changed = !pick.from || !sameRange(pick.range, pick.from);
  const can = (edge: "start" | "end", dir: -1 | 1) => !sameRange(moveEdge(passage, pick.range, edge, dir), pick.range);

  return (
    <div
      ref={bar}
      role="group"
      aria-label={L.pickBar}
      style={{ "--x": `${pos?.x ?? 0}px`, "--y": `${pos?.y ?? 0}px` } as CSSProperties}
      className="fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-40 space-y-2 rounded-xl border border-slate-200 bg-white p-3 shadow-lg md:absolute md:inset-x-auto md:bottom-auto md:left-[var(--x)] md:top-[var(--y)] md:w-80"
    >
      <div className="flex flex-wrap items-center gap-2">
        {changed && (
          <button type="button" className="btn flex-1" onClick={onAdd}>
            {pick.from ? L.change : L.add}
          </button>
        )}
        {pick.from && (
          <button type="button" className="btn-secondary flex-1" onClick={onRemove}>
            {L.remove}
          </button>
        )}
        <button type="button" onClick={onCancel} aria-label={L.cancel} className="inline-flex h-11 w-11 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100">
          <X size={18} />
        </button>
      </div>
      {(["start", "end"] as const).map((edge) => {
        const grow = edge === "start" ? -1 : 1;
        const name = edge === "start" ? L.start : L.end;
        const steps = ([-1, 1] as const).map((dir) => ({ dir, label: dir === grow ? L.grow : L.shrink }));
        return (
          <div key={edge} className="flex items-center gap-2 text-sm text-slate-700">
            <span className="w-12 shrink-0">{name}</span>
            {steps.map(({ dir, label }) => (
              <HoldButton key={dir} label={`${name}を${label}`} disabled={!can(edge, dir)} onStep={() => onMove(edge, dir)}>
                {dir < 0 ? `← ${label}` : `${label} →`}
              </HoldButton>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** 押すと 1 回、押し続けると続けて動くボタン */
function HoldButton({ label, disabled, onStep, children }: { label: string; disabled: boolean; onStep: () => void; children: React.ReactNode }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const step = useRef(onStep);
  step.current = onStep;
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  useEffect(() => {
    if (disabled) stop();
  }, [disabled]);
  const repeat = () => {
    held.current = true;
    step.current();
    timer.current = setTimeout(repeat, 80);
  };
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onPointerDown={() => {
        stop();
        held.current = false;
        timer.current = setTimeout(repeat, 400);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={() => (held.current = false)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        // 押し続けたあとの click は数えない
        if (!held.current) onStep();
        held.current = false;
      }}
      className="min-h-9 flex-1 touch-manipulation select-none rounded-full border border-slate-200 px-2 text-slate-700 [-webkit-touch-callout:none] hover:border-teal-600 disabled:opacity-40"
    >
      {children}
    </button>
  );
}
