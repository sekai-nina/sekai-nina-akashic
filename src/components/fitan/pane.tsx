"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Check, ExternalLink, Globe, MapPin, Play, Undo2, X } from "lucide-react";
import { MAX_USER_TEXT } from "@/lib/fitan/limits";
import { shortUrl } from "@/lib/fitan/refs";
import { circled, isForEditor, latestProposals, type Proposal } from "@/lib/fitan/proposal";
import type { BudgetView, FoundCard, MessageView, OperationCard } from "@/lib/fitan/types";
import { materialRef, type MaterialCard } from "@/lib/material/preview";
import { pageTitleFor } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { FoldingMaterial, ZoomImage } from "../material-preview";
import { useMaterialCards } from "../use-material-cards";
import { fitanActions, useFitan } from "./store";
import { useElapsed, useFitanChat, type ActiveRun } from "./use-chat";
import { ConfirmCard, isConfirmCard, type ActOnCard } from "./confirm-card";
import { FitanFace } from "./fitan-face";
import { Proposals } from "./proposals";
import { DISCOVERY_BLOG, freshStudio, viewingOf } from "./viewing";

/**
 * ふぃたんのペーン (docs/fitan-pane-design.md)。
 *
 * PC は <main> の右に並び (画面の上には重ならない)、閉じると細い帯になる。スマホは下から出る。
 * 会話の文は文字として出すだけで、リンクはサーバーが ID から作ったものしか押せない。
 */
const OPEN_KEY = "akashic.fitan.open";
const WIDTH_KEY = "akashic.fitan.width";
const MIN_WIDTH = 320;
const MAX_WIDTH = 640;
const DEFAULT_WIDTH = 400;
const isPhone = () => window.matchMedia("(max-width: 767px)").matches;

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // プライベートブラウズなどで書けなくても使える
  }
}

export function FitanPane({ role }: { role: string }) {
  const pathname = usePathname();
  const { open, selected, clips, compose } = useFitan();
  const chat = useFitanChat();
  const { load, budget } = chat;
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [tall, setTall] = useState(false);
  const [records, setRecords] = useState(false);
  const elapsed = useElapsed(chat.run?.startedAt ?? null);
  /** 確認カードは長いので、スマホではペーンを広げて全部を見せる (PC では高さは変わらない) */
  const widen = useCallback(() => setTall(true), []);

  useEffect(() => {
    try {
      const w = Number(localStorage.getItem(WIDTH_KEY));
      if (w) setWidth(clampWidth(w));
      // 開いたままだったら続きから。スマホは画面を覆うので、開き直したときは閉じておく
      // Discord の「作業台で開く」から来たときは、用意した案を見せるために開く
      const asked = new URLSearchParams(location.search).has("fitan");
      if (asked || (localStorage.getItem(OPEN_KEY) === "1" && !isPhone())) fitanActions.setOpen(true);
    } catch {
      // 読めなければ閉じた状態から
    }
  }, []);

  useEffect(() => {
    // Discord の「作業台で開く」は、案のある会話を指す
    if (open) load(new URLSearchParams(location.search).get("fitan"));
    // スマホで、一覧の最後の行までペーンの上に出せるようにする (globals.css)
    document.documentElement.toggleAttribute("data-fitan-open", open);
    return () => document.documentElement.removeAttribute("data-fitan-open");
  }, [open, load]);

  // 選んだものは、検索を離れたら外す (見えないものを「これ」にしない)
  const onSearch = pathname === "/search";
  useEffect(() => {
    if (!onSearch) fitanActions.select([]);
  }, [onSearch]);

  const setOpen = useCallback((next: boolean) => {
    fitanActions.setOpen(next);
    remember(OPEN_KEY, next ? "1" : "0");
    if (!next) setTall(false);
  }, []);

  // 画面のボタンから頼みが来たら開く (入力欄に入れるのは Conversation)
  useEffect(() => {
    if (compose === null) return;
    setRecords(false);
    setOpen(true);
  }, [compose, setOpen]);
  useEffect(() => fitanActions.setBudget(budget), [budget]);

  const saveWidth = useCallback((w: number) => {
    setWidth(w);
    remember(WIDTH_KEY, String(w));
  }, []);

  const working = chat.run ? `調べています ${elapsed} 秒` : null;

  if (!open) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          // pr-px は左の線 1px との釣り合い。無いと中が 47px になり、36px の顔が 0.5px ずれた位置に描かれる
          className="hidden h-full w-12 shrink-0 flex-col items-center gap-3 border-l border-slate-200 bg-white pr-px pt-4 text-xs font-semibold text-indigo-800 hover:bg-indigo-50 md:flex"
        >
          <FitanFace />
          <span className="[writing-mode:vertical-rl]">ふぃたんに頼む</span>
          {working && <span className="font-normal tabular-nums text-slate-500 [writing-mode:vertical-rl]">{working}</span>}
        </button>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed right-[max(0.5rem,env(safe-area-inset-right))] top-[env(safe-area-inset-top)] z-40 flex h-12 items-center gap-1.5 px-2 text-xs font-semibold text-indigo-800 md:hidden"
        >
          {chat.run ? <span className="font-normal tabular-nums text-slate-500">{elapsed} 秒</span> : "頼む"}
          <FitanFace />
          <span className="sr-only">ふぃたんに頼む</span>
        </button>
      </>
    );
  }

  return (
    <aside
      aria-label="ふぃたん"
      style={{ "--fitan-w": `${width}px` } as React.CSSProperties}
      className={cn(
        "fixed inset-x-0 bottom-0 z-[45] flex flex-col rounded-t-2xl border-slate-200 bg-white shadow-[0_-8px_30px_rgba(15,23,42,0.18)]",
        tall ? "h-[calc(100dvh-1rem-env(safe-area-inset-top))]" : "h-[62dvh]",
        "md:relative md:inset-auto md:z-auto md:h-full md:w-[var(--fitan-w)] md:max-w-[50vw] md:shrink-0 md:rounded-none md:border-l md:shadow-none",
      )}
    >
      <WidthHandle width={width} onChange={setWidth} onDone={saveWidth} />
      <button
        type="button"
        onClick={() => setTall((t) => !t)}
        aria-label={tall ? "ペーンを低くする" : "ペーンを全体に広げる"}
        className="flex h-6 shrink-0 items-center justify-center md:hidden"
      >
        <span className="h-1.5 w-10 rounded-full bg-slate-300" />
      </button>
      <header className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-3 pb-2 md:py-2">
        <FitanFace />
        <h2 className="text-sm font-bold">ふぃたん</h2>
        <div className="ml-auto flex text-xs text-slate-600">
          <HeadButton pressed={records} onClick={() => setRecords((r) => !r)}>
            {records ? "会話に戻る" : "記録"}
          </HeadButton>
          <HeadButton
            disabled={!!chat.run || !chat.loaded}
            onClick={() => {
              chat.startNew();
              setRecords(false);
            }}
          >
            新しい会話
          </HeadButton>
          <HeadButton onClick={() => setOpen(false)}>閉じる</HeadButton>
        </div>
      </header>
      {records ? <Records undo={chat.undo} /> : <Conversation onCard={widen} chat={chat} pathname={pathname} selected={selected} clips={clips} role={role} elapsed={elapsed} />}
    </aside>
  );
}

const clampWidth = (w: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));

function HeadButton({ children, onClick, disabled, pressed }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={pressed} className="min-h-9 rounded px-2 hover:bg-slate-100 disabled:text-slate-300">
      {children}
    </button>
  );
}

/** PC の左の縁。つかんで動かすか、矢印キーで 20px ずつ */
function WidthHandle({ width, onChange, onDone }: { width: number; onChange: (w: number) => void; onDone: (w: number) => void }) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const at = (e: ReactPointerEvent) => clampWidth(drag.current!.width + drag.current!.x - e.clientX);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="ペーンの幅"
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      tabIndex={0}
      onPointerDown={(e) => {
        drag.current = { x: e.clientX, width };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => drag.current && onChange(at(e))}
      onPointerUp={(e) => {
        if (!drag.current) return;
        onDone(at(e));
        drag.current = null;
      }}
      onPointerCancel={() => (drag.current = null)}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? 20 : e.key === "ArrowRight" ? -20 : 0;
        if (!step) return;
        e.preventDefault();
        onDone(clampWidth(width + step));
      }}
      className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none hover:bg-indigo-200 focus-visible:bg-indigo-300 focus-visible:outline-none md:block"
    />
  );
}

type Chat = ReturnType<typeof useFitanChat>;

function Conversation({ chat, pathname, selected, clips, role, elapsed, onCard }: { onCard: () => void; chat: Chat; pathname: string; selected: readonly string[]; clips: readonly string[]; role: string; elapsed: number }) {
  const [text, setText] = useState("");
  const [detached, setDetached] = useState<string | null>(null);
  /** カードの「企画に入れる」で選んだ 1 件。画面で見ているものより先に使う */
  const [picked, setPicked] = useState<{ id: string; title: string } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const { studio, compose, discoveryBlog } = useFitan();
  /** 本文で選んだ所を渡さない (選び直したら、また渡す) */
  const [ignored, setIgnored] = useState<string | null>(null);
  const selectionKey = studio?.selection ? `${studio.selection.from}-${studio.selection.to}` : null;
  const noSelection = selectionKey !== null && ignored === selectionKey;
  const log = useRef<HTMLDivElement>(null);
  const { messages, operations, run, budget } = chat;

  const now = picked ? { viewing: { kind: "asset" as const, id: picked.id }, label: `「${picked.title}」` } : viewingOf(pathname, selected, studio && noSelection ? { ...studio, selection: null } : studio, clips, discoveryBlog);
  const key = `${pathname}|${selected.join()}|${clips.join()}|${discoveryBlog ?? ""}|${picked?.id ?? ""}`;
  const attached = detached !== key;
  const writing = attached && now.viewing.kind === "studio";
  const screen = pageTitleFor(pathname, role).title;

  // 素材のカードの中身。会話には残さず、出すたびに今の権限で引く
  const cards = useMaterialCards(useMemo(() => messages.flatMap((m) => (m.found ?? []).flatMap((f) => (f.type === "asset" ? [cardRef(f)] : []))).slice(-MAX_CARDS_READ), [messages]));

  // 新しい文が来たら下へ。上を読み返している間は動かさない
  const nearBottom = useRef(true);
  /** 確認カード・提案を頭から見せている */
  const pinned = useRef(false);
  const shownCards = useRef(new Set<string>());
  useEffect(() => {
    const el = log.current;
    if (!el || !nearBottom.current) return;
    // 確認カードが出たら、題 (何をするか) から読めるようにする。押すボタンだけが見えている形にしない
    const fresh = [...el.querySelectorAll<HTMLElement>("[data-confirm-card]")].filter((c) => !shownCards.current.has(c.dataset.confirmCard!));
    if (fresh.length) {
      pinned.current = true;
      fresh.forEach((c) => shownCards.current.add(c.dataset.confirmCard!));
      el.scrollTop += fresh[0].getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
      onCard();
      return;
    }
    // 提案が出たら、返事の頭から読めるようにする
    const reply = !run && el.querySelector("[data-new-proposals]");
    pinned.current = !!reply;
    if (reply) el.scrollTop += reply.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
    else el.scrollTo({ top: el.scrollHeight });
  }, [messages.length, operations, run, onCard]);

  // カードの中身は返事のあとに届いて背が伸びる。下にいたら、下のまま。頭から見せている返事は動かさない
  useEffect(() => {
    const down = () => {
      if (nearBottom.current && !pinned.current) log.current?.scrollTo({ top: log.current.scrollHeight });
    };
    down();
    // 「続きを読む」の行は、高さを測ったあとに足される
    const frame = requestAnimationFrame(down);
    return () => cancelAnimationFrame(frame);
  }, [cards]);

  // この会話の案。同じ番号は、いちばん新しいものだけが生きている
  const { all, newestRun, metaRun } = useMemo(() => {
    const sets = messages.flatMap((m) => (m.proposals ? [{ runId: m.runId, set: m.proposals }] : []));
    return { metaRun: sets.findLast((s) => s.set.meta)?.runId, all: latestProposals(sets.map((s) => s.set)), newestRun: new Map(sets.flatMap((s) => s.set.items.map((p) => [p.n, s.runId] as const))) };
  }, [messages]);
  const dossierId = studio?.dossierId;
  const articleId = studio?.articleId ?? null;
  const forEditor = useMemo((): Proposal[] => {
    if (!dossierId) return [];
    const ns = new Set(messages.flatMap((m) => (m.proposals && isForEditor(m.proposals, { dossierId, articleId }) ? m.proposals.items.map((p) => p.n) : [])));
    return all.filter((p) => ns.has(p.n));
  }, [messages, all, dossierId, articleId]);
  useEffect(() => fitanActions.setProposals(forEditor), [forEditor]);
  useEffect(() => () => fitanActions.setProposals([]), []);
  const openProposal = writing ? forEditor.findLast((p) => p.state === "open") : undefined;

  async function send(value: string, resumeRunId?: string) {
    const t = value.trim();
    if (!t || run || !chat.loaded) return;
    nearBottom.current = true;
    setText("");
    setPicked(null);
    const ok = await chat.ask({ text: t, viewing: attached ? freshStudio(now.viewing, studio) : null, viewingLabel: attached ? now.label : "", screen, path: pathname, resumeRunId });
    if (!ok) setText((cur) => cur || t);
  }

  /** 文を入れて、「」の中にカーソルを置く */
  function fill(value: string) {
    setText(value);
    requestAnimationFrame(() => {
      const at = value.indexOf("「」");
      const caret = at >= 0 ? at + 1 : value.length;
      input.current?.focus();
      input.current?.setSelectionRange(caret, caret);
    });
  }

  // 画面のボタンの頼みを入れる。人が書きかけた文は消さない
  const filled = useRef("");
  useEffect(() => {
    if (compose === null) return;
    fitanActions.compose(null);
    setPicked(null);
    setDetached(null);
    setIgnored(null);
    if (compose && (!text.trim() || text === filled.current)) {
      filled.current = compose;
      fill(compose);
    } else requestAnimationFrame(() => input.current?.focus());
  }, [compose, text]);

  const exhausted = !!budget?.exhausted;
  const notes = writing && studio ? studio.notes : [];
  return (
    <>
      <div
        ref={log}
        role="log"
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 py-3 text-sm leading-relaxed"
      >
        {messages.length === 0 && !run && chat.loaded && !exhausted && <Ideas now={now} attached={attached} onSend={send} onFill={fill} />}
        {messages.map((m, i) => (
          <Fragment key={m.id}>
            {m.role === "user" && m.screen && i > 0 && screenBefore(messages, i) !== m.screen && (
              <p className="flex items-center gap-2 text-xs text-slate-500 before:h-px before:flex-1 before:bg-slate-200 after:h-px after:flex-1 after:bg-slate-200">
                ここから「{m.screen}」の画面
              </p>
            )}
            {m.role === "user" ? (
              <UserMessage message={m} />
            ) : (
              <div className="space-y-3" data-new-proposals={m.proposals && i === messages.length - 1 ? "" : undefined}>
                <Operations operations={operations.filter((o) => o.runId === m.runId)} undo={chat.undo} act={chat.actOnCard} />
                <Reply
                  message={m}
                  cards={cards}
                  error={m.runId ? chat.failed[m.runId] : undefined}
                  last={i === messages.length - 1 && !run}
                  onChoice={send}
                  onAdd={(card) => {
                    setPicked({ id: card.id, title: card.title });
                    setDetached(null);
                    // 作業台を開いていれば、その企画に入れることが多い (違えば名前を直す)
                    fill(`これを「${studio?.title ?? ""}」の企画に入れて`);
                  }}
                  onResume={m.runId && writing ? () => void send("続きから頼む", m.runId!) : undefined}
                />
                {m.proposals && m.runId && (
                  <Proposals
                    set={m.proposals}
                    all={all}
                    newest={(n) => newestRun.get(n) === m.runId}
                    newestMeta={metaRun === m.runId}
                    onMark={(n, state, applied) => {
                      chat.markProposal(m.runId!, n, state, applied);
                      // 使い終わった見返しメモは外す
                      if (state === "inserted" && studio?.notes.length) studio.setNotes([]);
                    }}
                    onFix={(n) => fill(`${circled(n)} は`)}
                  />
                )}
              </div>
            )}
          </Fragment>
        ))}
        {/* 返事を残せずに落ちた回: 済んだ変更だけ出す */}
        {!run && <Orphans messages={messages} operations={operations} failed={chat.failed} undo={chat.undo} act={chat.actOnCard} />}
        {run && <Working run={run} elapsed={elapsed} operations={operations.filter((o) => o.runId === run.runId)} undo={chat.undo} act={chat.actOnCard} onStop={chat.stop} />}
        {chat.notice && (
          <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
            {chat.notice}
          </p>
        )}
        {exhausted && <Exhausted budget={budget!} studio={writing} />}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
        className="shrink-0 space-y-2 border-t border-slate-200 px-3 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
      >
        {budget && !exhausted && budget.percent >= 80 && <p className="text-xs text-amber-800">今月の分の {budget.percent}% を使いました</p>}
        <div className="flex min-h-7 items-center gap-2 text-xs text-slate-600">
          <span className="shrink-0">見ているもの</span>
          {attached && now.label ? (
            <span className="flex min-w-0 items-center rounded-md bg-indigo-50 pl-2 font-semibold text-indigo-900">
              <span className="truncate">{now.label}</span>
              <button
                type="button"
                aria-label="見ているものを渡さない"
                onClick={() => (picked ? setPicked(null) : now.viewing.kind === "studio" && now.viewing.selection ? setIgnored(selectionKey) : setDetached(key))}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md hover:bg-indigo-100"
              >
                <X size={12} />
              </button>
            </span>
          ) : attached ? (
            <span className="truncate">「{screen}」の画面{onSearchHint(pathname)}</span>
          ) : (
            <button type="button" onClick={() => setDetached(null)} className="text-indigo-700 underline">
              渡していません。渡す
            </button>
          )}
        </div>
        {notes.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-xs text-slate-600" aria-label="渡す見返しメモ">
            <span className="shrink-0">見返しメモ</span>
            {notes.map((n) => (
              <span key={n.id} className="flex max-w-full items-center rounded-md bg-indigo-50 pl-2 text-indigo-900">
                <span className="truncate">{n.label}</span>
                <button
                  type="button"
                  aria-label={`${n.label} を外す`}
                  onClick={() => studio?.setNotes(notes.filter((x) => x.id !== n.id))}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md hover:bg-indigo-100"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        {writing && !exhausted && !!studio?.body.trim() && (
          <div className="flex gap-1.5 overflow-x-auto" aria-label="よくある直し方">
            {QUICK.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => fill(text.trim() ? `${text.trim()}。${q}` : q)}
                className="min-h-8 shrink-0 rounded-full border border-slate-200 px-2.5 text-xs text-slate-600 hover:bg-slate-50"
              >
                {q}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // 変換中の Enter では送らない。スマホの Enter は改行のまま
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229 || isPhone()) return;
              e.preventDefault();
              void send(text);
            }}
            rows={2}
            maxLength={MAX_USER_TEXT}
            disabled={exhausted}
            aria-label="ふぃたんへの頼み"
            placeholder={exhausted ? "来月まで頼めません" : openProposal ? `例: ${circled(openProposal.n)} はもっと短く` : writing ? "例: ほかにも言ってた？ 足して書いて" : attached && now.label ? "「これ」で通じます" : "頼みたいことを書く"}
            className="max-h-40 min-h-14 flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-base leading-snug focus:border-indigo-500 focus:outline-none disabled:bg-slate-50 md:text-sm"
          />
          <button
            type="submit"
            disabled={!text.trim() || !!run || !chat.loaded || exhausted}
            className="min-h-11 shrink-0 rounded-lg bg-indigo-600 px-4 text-sm font-bold text-white hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-500"
          >
            頼む
          </button>
        </div>
      </form>
    </>
  );
}

/** 本文を直すときに、よくある頼み (押すと入力欄に入る) */
const QUICK = ["箇条書きにして", "時系列に並べて", "もっと短く", "素材にある細部も足して"];

const onSearchHint = (pathname: string) => (pathname === "/search" ? "（結果の印を押すと選べます）" : "");

function screenBefore(messages: MessageView[], i: number): string | undefined {
  return messages.slice(0, i).findLast((m) => m.role === "user")?.screen;
}

function Ideas({ now, attached, onSend, onFill }: { now: { viewing: { kind: string }; label: string }; attached: boolean; onSend: (t: string) => void; onFill: (t: string) => void }) {
  const kind = !attached ? "page" : now.label === DISCOVERY_BLOG ? "discovery" : now.viewing.kind;
  const ideas: { label: string; text: string; fill?: boolean }[] =
    kind === "assets"
      ? [
          { label: "選んだものを企画に入れる", text: "選んだものを「」の企画に入れて", fill: true },
          { label: "選んだものをクリップする", text: "選んだものをクリップして" },
        ]
      : kind === "asset"
        ? [
            { label: "これいつの何？", text: "これいつの何？" },
            { label: "これをクリップする", text: "これをクリップして" },
            { label: "これを企画に入れる", text: "これを「」の企画に入れて", fill: true },
            { label: "これにタグを付ける", text: "これに「」のタグを付けて", fill: true },
            { label: "出てくる場所を聖地に登録する", text: "これに出てくる場所を聖地に登録して" },
          ]
        : kind === "article"
          ? [
              { label: "この記事を公開して push する", text: "この記事を公開して push して" },
              { label: "この記事の直した分を push する", text: "この記事の直した分を push して" },
              { label: "出てくる場所を聖地に登録する", text: "この記事に出てくる場所を聖地に登録して、この記事につないで" },
            ]
        : kind === "clips"
          ? [
              { label: "選んだものを企画に移す", text: "選んだクリップを「」の企画に移して", fill: true },
              { label: "選んだもので新しい企画を作る", text: "選んだクリップで「」という企画を作って", fill: true },
              { label: "メモを直す", text: "選んだクリップのメモを「」にして", fill: true },
            ]
        : kind === "place"
          ? [
              { label: "説明を書く", text: "この聖地の説明を「」にして", fill: true },
              { label: "住所と位置を直す", text: "この聖地の位置を、このURLに直して: ", fill: true },
              { label: "素材を探してつなぐ", text: "この場所が出てくる素材を探して、つないで" },
            ]
        : kind === "discovery"
          ? [
              { label: "この下書きを確定する", text: "このブログの発見を確定して" },
              { label: "材料を直して確定する", text: "このブログの発見の材料を「」に直して確定して", fill: true },
              { label: "発見なしで棄却する", text: "このブログの発見を棄却して" },
            ]
        : kind === "announcement"
          ? [
              { label: "文を直す", text: "このお知らせの本文を「」に直して", fill: true },
              { label: "サイトに公開する", text: "このお知らせを公開して" },
            ]
        : kind === "anniversary"
          ? [
              { label: "説明を直す", text: "この記念日の説明を「」にして", fill: true },
              { label: "日付を直す", text: "この記念日の日付を「」に直して", fill: true },
            ]
        : kind === "word"
          ? [
              { label: "意味を書く", text: "この言葉の意味を「」にして", fill: true },
              { label: "サイトの辞典に出す", text: "この言葉をサイトに出して" },
            ]
        : kind === "studio"
          ? [
              { label: "この企画の素材で書く", text: "この企画の素材で本文を書いて" },
              { label: "ほかにも言っていないか探して足す", text: "この話、ほかにも言ってた？ 足して書いて" },
              { label: "走り書きを整える", text: "本文のメモを整えて。足りない所は調べて" },
              { label: "選んだ所を短くする", text: "選んだ所を短くして" },
            ]
        : kind === "dossier"
          ? [
              { label: "この企画に合う素材を探す", text: "この企画に合いそうで、まだ入っていない素材を探して" },
              { label: "入っている素材をまとめる", text: "この企画に入っている素材を短くまとめて" },
            ]
          : [
              { label: "動画で話していた場面を探す", text: "動画で「」の話をしている場面を探して", fill: true },
              { label: "ネットで調べる", text: "「」をネットで調べて", fill: true },
              { label: "企画を探す", text: "「」の企画を探して", fill: true },
              { label: "辞典に言葉を足す", text: "「」を辞典に入れて", fill: true },
              { label: "聖地を登録する", text: "「」を聖地に登録して", fill: true },
              { label: "送っていない記事を push する", text: "まだ送っていない記事を push して" },
            ];
  return (
    <div className="space-y-2 pt-2">
      <p className="text-slate-600">
        {kind === "studio"
          ? "素材を調べて、本文への提案を出します。足りないことはネットでも調べます。入れるかは 1 つずつ選べます。保存はしません。"
          : "探す・企画に入れる・クリップ・タグ・辞典・聖地・記事の公開・push・告知を頼めます。Akashic に無いことは、ネットでも調べます。変えたことは「元に戻す」で戻せます。サイトに出ることは、先に確認が出ます。"}
      </p>
      <div className="flex flex-col items-start gap-2">
        {ideas.map((i) => (
          <button
            key={i.label}
            type="button"
            onClick={() => (i.fill ? onFill(i.text) : onSend(i.text))}
            className="min-h-10 rounded-lg border border-indigo-200 px-3 py-1.5 text-left text-indigo-900 hover:bg-indigo-50"
          >
            {i.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function UserMessage({ message }: { message: MessageView }) {
  return (
    <div className="flex flex-col items-end">
      <p className="max-w-[88%] whitespace-pre-wrap break-words rounded-xl rounded-br-sm bg-indigo-50 px-3 py-2">{message.text}</p>
      {message.viewing && <p className="mt-0.5 max-w-[88%] truncate text-xs text-slate-500">見ていたもの: {message.viewing}</p>}
    </div>
  );
}

/** 会話の終わりから、中身を引くカードの数 */
const MAX_CARDS_READ = 120;
const cardRef = (f: FoundCard) => materialRef(f.id, f.play?.sec);

function Reply({ message, cards, error, last, onChoice, onAdd, onResume }: { message: MessageView; cards: Record<string, MaterialCard>; error?: string; last: boolean; onChoice: (t: string) => void; onAdd: (c: FoundCard) => void; onResume?: () => void }) {
  const items = message.found?.filter((f) => f.type !== "web" && f.type !== "spot") ?? [];
  const spots = message.found?.filter((f) => f.type === "spot") ?? [];
  const pages = message.found?.filter((f) => f.type === "web") ?? [];
  return (
    <div className="space-y-2">
      {message.text && <p className="whitespace-pre-wrap break-words">{message.text}</p>}
      {items.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {items.map((f, i) => (
            <li key={`${f.type}-${f.id}-${i}`} className="px-3 py-2">
              <p className="line-clamp-2 break-words font-medium">{f.title}</p>
              <p className="text-xs text-slate-500">{f.meta}</p>
              {f.type === "asset" && <FoundMaterial found={f} card={cards[cardRef(f)]} />}
              <div className="mt-1 flex flex-wrap gap-x-4 text-xs font-semibold text-indigo-700">
                {f.play && (
                  <a href={f.play.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center gap-1 hover:underline">
                    <Play size={12} fill="currentColor" />
                    {f.play.label}
                  </a>
                )}
                <Link href={f.href} className="inline-flex min-h-8 items-center hover:underline">
                  開く
                </Link>
                {f.type === "asset" && (
                  <button type="button" onClick={() => onAdd(f)} className="inline-flex min-h-8 items-center hover:underline">
                    企画に入れる
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {spots.length > 0 && <Spots spots={spots} onPick={last ? onChoice : undefined} />}
      {pages.length > 0 && <WebPages pages={pages} />}
      {error && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">{error}</p>}
      {last && message.resumable && onResume && (
        <button type="button" onClick={onResume} className="min-h-10 rounded-lg bg-indigo-600 px-4 text-xs font-bold text-white hover:bg-indigo-700">
          続きから頼む
        </button>
      )}
      {last && !!message.choices?.length && (
        <div className="flex flex-col items-start gap-2">
          {message.choices.map((c) => (
            <button key={c} type="button" onClick={() => onChoice(c)} className="min-h-10 rounded-lg border border-indigo-200 px-3 py-1.5 text-left text-indigo-900 hover:bg-indigo-50">
              {c}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 見つけた素材の中身 (画像・トークの文・本文の書き出し・その時刻の字幕) */
function FoundMaterial({ found, card }: { found: FoundCard; card?: MaterialCard }) {
  const sec = found.play?.sec;
  const line = card?.line;
  const scenes = useMemo(() => (line && sec !== undefined ? [{ id: "line", sec, line, note: "" }] : []), [line, sec]);
  if (!card) return null;
  return (
    // 返事のあとから足すので、読み上げの割り込みにはしない
    <div aria-live="off">
      {card.thumbnailUrl && (
        <div className="mt-1">
          <ZoomImage src={card.thumbnailUrl} fullSrc={card.fullImageUrl} alt={found.title} className="h-24" />
        </div>
      )}
      <FoldingMaterial assetId={found.id} preview={card.preview} scenes={scenes} bare dense />
    </div>
  );
}

/** 地図で見つけた、まだ登録していない場所。選ぶと、その場所の名前と住所で頼み直す */
function Spots({ spots, onPick }: { spots: FoundCard[]; onPick?: (t: string) => void }) {
  return (
    <section aria-label="地図の候補" className="rounded-lg border border-emerald-200 bg-emerald-50">
      <h3 className="flex items-center gap-1 px-3 pt-2 text-xs font-semibold text-emerald-900">
        <MapPin size={12} /> 地図の候補（まだ登録していません）
      </h3>
      <ul className="divide-y divide-emerald-100">
        {spots.map((s) => (
          <li key={s.id} className="px-3 py-2">
            <p className="break-words font-medium">{s.title}</p>
            <p className="break-words text-xs text-slate-600">{s.meta || "住所は取れませんでした"}</p>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold">
              {s.ask && onPick && (
                <button type="button" onClick={() => onPick(s.ask!.text)} className="min-h-10 rounded-lg bg-emerald-700 px-3 text-white hover:bg-emerald-800">
                  {s.ask.label}
                </button>
              )}
              <a href={s.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-1 text-emerald-900 hover:underline">
                地図で見る <ExternalLink size={11} />
              </a>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** ネットのページ。Akashic の素材のカードと見分けがつくよう、色と見出しを分け、企画に入れるボタンは出さない */
function WebPages({ pages }: { pages: FoundCard[] }) {
  return (
    <section aria-label="ネットのページ" className="rounded-lg border border-sky-200 bg-sky-50">
      <h3 className="flex items-center gap-1 px-3 pt-2 text-xs font-semibold text-sky-900">
        <Globe size={12} /> ネットのページ（Akashic の素材ではありません）
      </h3>
      <ul className="divide-y divide-sky-100">
        {pages.map((p) => (
          <li key={p.id}>
            <a href={p.href} target="_blank" rel="noopener noreferrer" className="block min-h-10 px-3 py-2 hover:bg-sky-100">
              <span className="line-clamp-2 break-words font-medium">{p.title}</span>
              <span className="flex items-center gap-1 text-xs text-sky-800">
                <span className="min-w-0 truncate">{shortUrl(p.href)}</span>
                <ExternalLink size={11} className="shrink-0" />
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Operations({ operations, undo, act }: { operations: OperationCard[]; undo: Chat["undo"]; act: ActOnCard }) {
  return operations.map((o) => (isConfirmCard(o) ? <ConfirmCard key={o.id} operation={o} act={act} /> : <OperationRow key={o.id} operation={o} undo={undo} />));
}

function OperationRow({ operation: o, undo }: { operation: OperationCard; undo: Chat["undo"] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undone = o.status === "undone";
  const [summary, ...lines] = o.summary.split("\n");
  // 確認カードから実行したものは、どの記事・言葉かまで出す (「公開しました」だけにしない)
  const detail = [...lines, ...(o.result?.rows ?? []).map((r) => `${r.label ? `${r.label}: ` : ""}${r.lines.join(" ")}`)];
  return (
    <div className={cn("rounded-lg border px-3 py-2", o.status === "done" ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-slate-50")}>
      <div className="flex items-center gap-2">
        {undone ? <Undo2 size={14} className="shrink-0 text-slate-500" /> : <Check size={14} className={cn("shrink-0", o.status === "done" ? "text-emerald-700" : "text-slate-400")} />}
        <div className="min-w-0 flex-1 break-words">
          <p className={cn(undone && "text-slate-500 line-through")}>{summary}</p>
          {!undone && [...detail, ...(o.message ? [o.message] : [])].map((d) => (
            <p key={d} className="text-xs text-slate-600">
              {d}
            </p>
          ))}
          {undone ? (
            <p className="text-xs text-slate-600">元に戻しました</p>
          ) : (
            o.href && (
              <Link href={o.href} className="text-xs font-semibold text-indigo-700 hover:underline">
                開く
              </Link>
            )
          )}
        </div>
        {o.undoable && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(await undo(o.id));
              setBusy(false);
            }}
            className="min-h-10 shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium hover:bg-slate-50 disabled:text-slate-400"
          >
            {busy ? "戻しています" : "元に戻す"}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

function Orphans({ messages, operations, failed, undo, act }: { messages: MessageView[]; operations: (OperationCard & { runId: string })[]; failed: Record<string, string>; undo: Chat["undo"]; act: ActOnCard }) {
  const answered = new Set(messages.filter((m) => m.role === "assistant").map((m) => m.runId));
  const asked = messages.findLast((m) => m.role === "user");
  if (!asked?.runId || answered.has(asked.runId) || !failed[asked.runId]) return null;
  return (
    <>
      <Operations operations={operations.filter((o) => o.runId === asked.runId)} undo={undo} act={act} />
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">{failed[asked.runId]}</p>
    </>
  );
}

function Working({ run, elapsed, operations, undo, act, onStop }: { run: ActiveRun; elapsed: number; operations: OperationCard[]; undo: Chat["undo"]; act: ActOnCard; onStop: () => void }) {
  return (
    <div className="space-y-2">
      <Operations operations={operations} undo={undo} act={act} />
      {run.text && <p className="whitespace-pre-wrap break-words">{run.text}</p>}
      <div className="flex items-center gap-2 text-xs text-slate-600">
        <FitanFace className="animate-pulse motion-reduce:animate-none" />
        <span className="line-clamp-2 min-w-0 flex-1 break-words">{run.stopping ? "止めています" : (run.steps.at(-1) ?? "考えています")}</span>
        <span aria-hidden className="tabular-nums">{elapsed} 秒</span>
        <button type="button" onClick={onStop} disabled={run.stopping || !run.runId} className="min-h-9 rounded-lg border border-slate-300 px-3 font-medium text-slate-700 hover:bg-slate-50 disabled:text-slate-400">
          やめる
        </button>
      </div>
    </div>
  );
}

function Exhausted({ budget, studio }: { budget: BudgetView; studio: boolean }) {
  const [, month, day] = budget.resetsOn.split("-").map(Number);
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
      <p className="font-bold">今月の分を使い切りました</p>
      <p>
        {month} 月 {day} 日から、また頼めます。画面のボタンや検索は、今までどおり使えます。済んだ変更は「記録」から戻せます。{studio && "本文は、作業台の「AI に頼む」で書けます。"}
      </p>
    </div>
  );
}

function Records({ undo }: { undo: Chat["undo"] }) {
  const [rows, setRows] = useState<OperationCard[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/fitan/thread?records=1")
      .then((r) => (r.ok ? (r.json() as Promise<{ operations: OperationCard[] }>) : Promise.reject(new Error(String(r.status)))))
      .then(
        (b) => alive && setRows(b.operations),
        () => alive && setError(true),
      );
    return () => {
      alive = false;
    };
  }, []);
  const undoHere = async (id: string) => {
    const failure = await undo(id);
    if (!failure) setRows((r) => r && r.map((o) => (o.id === id ? { ...o, status: "undone", undoable: false } : o)));
    return failure;
  };
  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 py-3 text-sm">
      <p className="text-xs text-slate-600">ふぃたんに頼んでした変更です。「元に戻す」があるものは、7 日以内なら戻せます。</p>
      {error && <p className="text-red-700">記録を読めませんでした</p>}
      {rows === null && !error && <p className="text-slate-500">読んでいます</p>}
      {rows?.length === 0 && <p className="text-slate-500">まだありません</p>}
      {rows?.map((o) => (
        <div key={o.id}>
          <p className="mb-0.5 text-xs text-slate-500">
            {new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(o.createdAt))}
          </p>
          <OperationRow operation={o} undo={undoHere} />
        </div>
      ))}
    </div>
  );
}
