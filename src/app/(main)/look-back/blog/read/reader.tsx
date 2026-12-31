"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fitanActions } from "@/components/fitan/store";
import { PageBackLink } from "@/components/page-back-link";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { replaceUrl } from "@/components/use-page-back";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointMark } from "@/components/viewpoint/viewpoint-mark";
import type { BlogBody } from "@/lib/domain/look-back-blogs";
import { textAssetKey } from "@/lib/clip-progress/material-items";
import { arrange, DEFAULT_FILTER, filterLabel, filterQuery, listHref, MENTION_BLOGS, readHref, type BlogFilter, type BlogRow, type Viewpoint } from "@/lib/look-back/blogs";
import { write } from "@/lib/look-back/write";
import { locateSelection } from "@/lib/text-selection";
import { cn, formatJpDate } from "@/lib/utils";
import styles from "../../look-back.module.css";
import { noteMark, noteRead, settleMarks, useReads, withReads } from "../../read-store";
import { BlogRowBody } from "../blog-row";
import { BlogText, type Pick, type TextLine } from "./blog-text";
import { ClipForm } from "./clip-form";

/** 終わりが見えてから、読んだことにするまで */
const END_MS = 2000;
/** 途中の所から開いたとき、写真の高さで動くのを直し続ける時間 */
const SETTLE_MS = 3000;
/** 指で範囲を選び終わったとみなすまで */
const SELECT_MS = 600;
const TOAST_MS = 6000;

const scroller = () => document.querySelector("main");
/** 上の余白。この線より下にある最初の行を「読んでいた所」にする */
const TOP_GAP = 24;

interface Toast { text: string; action?: { label: string; run: () => void } }

function sequence(rows: BlogRow[], filter: BlogFilter, id: string): string[] {
  for (const f of [filter, { ...DEFAULT_FILTER, who: filter.who }]) {
    const ids = arrange(rows, f).map((r) => r.id);
    if (ids.includes(id)) return ids;
  }
  return [id];
}

export function Reader({
  blog,
  rows: saved,
  filter,
  who,
  viewpoints,
  current,
  canClip,
  canEditViewpoints,
}: {
  blog: BlogBody;
  rows: BlogRow[];
  filter: BlogFilter;
  who: string;
  viewpoints: Viewpoint[];
  current: string | null;
  canClip: boolean;
  canEditViewpoints: boolean;
}) {
  const { reads, marks } = useReads();
  // 読みながらの保存では描き直しを返さない。離れるときに 1 回だけ、手元に残っているほかの画面ごと新しくする
  const router = useRouter();
  const wrote = useRef(false);
  useEffect(
    () => () => {
      if (!wrote.current) return;
      wrote.current = false;
      settleMarks();
      router.refresh();
    },
    [router]
  );
  // 並びは開いたときに決めて動かさない (読んだ印・クリップが付いても、前に戻れて数も変わらない)
  const [ids] = useState(() => sequence(saved, filter, blog.id));
  const via = filterQuery(filter);
  const [id, setId] = useState(blog.id);
  const [bodies, setBodies] = useState<Record<string, BlogBody>>({ [blog.id]: blog });
  const [failed, setFailed] = useState<string | null>(null);
  const rows = useMemo(() => new Map(withReads(saved, { reads, marks }).map((r) => [r.id, bodies[r.id] ? { ...r, clips: bodies[r.id].clips.length } : r])), [saved, reads, marks, bodies]);
  // 観点の名前を直したときなどに返る描き直しの分を入れる
  useEffect(() => setBodies((b) => ({ ...b, [blog.id]: blog })), [blog]);

  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;
  // ふぃたんのペーンに、いま読んでいるブログを知らせる (前後に動いても path は替わらない)
  useEffect(() => {
    fitanActions.setOpenBlog(id);
    return () => fitanActions.setOpenBlog(null);
  }, [id]);
  const body = bodies[id];
  const row = rows.get(id);
  const index = ids.indexOf(id);
  const prev = ids[index - 1] ?? null;
  const next = ids[index + 1] ?? null;
  const titleOf = (x: string) => rows.get(x)?.title ?? "";

  const idRef = useRef(id);
  idRef.current = id;

  const [pick, setPick] = useState<Pick | null>(null);
  /** 指の選択がまだ生きている。色を付けると本文の要素が作り直され、選択の端がずれるので、消えるまで付けない */
  const [selecting, setSelecting] = useState(false);
  const [memos, setMemos] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const [panel, setPanel] = useState<"list" | "clips">("list");
  const [sheet, setSheet] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);

  // ---------- 本文を引く ----------
  const loading = useRef(new Set<string>());
  const load = useCallback(async (x: string) => {
    if (loading.current.has(x)) return;
    loading.current.add(x);
    try {
      const res = await fetch(`/api/look-back/blog?id=${encodeURIComponent(x)}`);
      if (!res.ok) throw new Error(String(res.status));
      const got = (await res.json()) as BlogBody;
      setBodies((b) => (b[x] ? b : { ...b, [x]: got }));
    } catch {
      // 先読みの途中で「次へ」を押されていることもあるので、いつも控える (出すのは今の 1 本の分だけ)
      setFailed(x);
    } finally {
      loading.current.delete(x);
    }
  }, []);
  useEffect(() => {
    if (!body) {
      void load(id);
      return;
    }
    // 次の 1 本だけ先に引いておく
    if (!next || bodies[next]) return;
    const t = window.setTimeout(() => void load(next), 700);
    return () => window.clearTimeout(t);
  }, [body, bodies, id, next, load]);

  // ---------- 読んだ所を残す ----------
  /** 今いる行の位置。画面から外れるときには、もう本文が無いので、送るたびに控える */
  const at = useRef(0);
  const opened = useRef(0);
  const finished = useRef(new Set<string>());
  const record = useCallback(
    (read: boolean) => {
      if (!body || finished.current.has(id)) return;
      const position = read ? 0 : at.current;
      // 先頭に戻して離れたときは、前の位置のまま (0 は読み終えたものと同じになる)
      if (!read && (position === 0 || position === opened.current)) return;
      if (read) finished.current.add(id);
      opened.current = position;
      noteRead({ id, title: body.title, position, via, at: new Date().toISOString(), next: next ? { id: next, title: titleOf(next) } : null }, read);
      void fetch("/api/look-back/read", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shelf: "blog", itemKey: id, read, position, via }),
      })
        .then((r) => r.ok)
        .catch(() => false)
        .then((ok) => {
          if (ok || document.visibilityState === "hidden") return;
          finished.current.delete(id);
          if (idRef.current === id) opened.current = -1; // 離れるときにもう一度送る
          setToast({ text: "読んだ印を保存できませんでした" });
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [body, id, next, via]
  );
  const recordRef = useRef(record);
  recordRef.current = record;
  useEffect(() => {
    const leave = () => document.visibilityState === "hidden" && recordRef.current(false);
    const hide = () => recordRef.current(false);
    document.addEventListener("visibilitychange", leave);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      window.removeEventListener("pagehide", hide);
      recordRef.current(false);
    };
  }, []);

  const shown = !!body;
  // 開いた 1 本の先頭へ。途中で離れたものは、その行へ
  useLayoutEffect(() => {
    const main = scroller();
    if (!shown || !main) return;
    const from = rows.get(id)?.position ?? 0;
    opened.current = from;
    at.current = from;
    document.title = `${bodies[id].title} | Akashic`;
    const line = from > 0 ? lineAt(textRef.current, from) : null;
    if (!line) {
      main.scrollTop = 0;
      return;
    }
    const align = () => {
      main.scrollTop += line.getBoundingClientRect().top - main.getBoundingClientRect().top - TOP_GAP;
    };
    align();
    setToast({ text: "前に読んだ所から出しています", action: { label: "はじめから", run: () => { stop(); main.scrollTop = 0; } } });
    const watch = new ResizeObserver(align);
    watch.observe(textRef.current!);
    const stop = () => {
      watch.disconnect();
      window.clearTimeout(timer);
      for (const e of ["wheel", "touchstart", "pointerdown", "keydown"]) main.removeEventListener(e, stop);
    };
    const timer = window.setTimeout(stop, SETTLE_MS);
    for (const e of ["wheel", "touchstart", "pointerdown", "keydown"]) main.addEventListener(e, stop, { passive: true });
    return stop;
    // 開いた 1 本が替わったときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, shown]);

  // 送るたびに今の行を控え、終わりが見えたら読んだことにする
  useEffect(() => {
    const main = scroller();
    const end = endRef.current;
    if (!shown || !main || !end) return;
    let wait = 0;
    const onScroll = () => {
      window.clearTimeout(wait);
      wait = window.setTimeout(() => {
        at.current = offsetAt(textRef.current, main.getBoundingClientRect().top + TOP_GAP);
      }, 150);
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    let timer = 0;
    const watch = new IntersectionObserver(([e]) => {
      window.clearTimeout(timer);
      if (e.isIntersecting) timer = window.setTimeout(() => recordRef.current(true), END_MS);
    });
    watch.observe(end);
    return () => {
      main.removeEventListener("scroll", onScroll);
      watch.disconnect();
      window.clearTimeout(timer);
      window.clearTimeout(wait);
    };
  }, [id, shown]);

  // ---------- 動く ----------
  const go = (to: string, read: boolean) => {
    record(read);
    setPick(null);
    setSheet(false);
    setFailed(null);
    setToast(null);
    setId(to);
    replaceUrl(readHref(to, via));
  };
  const forward = () => {
    if (next) return go(next, true);
    record(true);
    setToast({ text: "この並びは、ここまでです" });
  };
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(t);
  }, [toast]);
  // PC の右の並びは、今の 1 本が見える所に
  useLayoutEffect(() => {
    const box = sideRef.current;
    const now = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (box && now) box.scrollTop += now.getBoundingClientRect().top - box.getBoundingClientRect().top - 120;
  }, [id, panel]);

  // ---------- 言葉を選ぶ ----------
  const pointer = useRef("mouse");
  const contentOf = body?.content;
  useEffect(() => {
    if (!canClip || contentOf === undefined) return;
    const take = () => {
      const sel = window.getSelection();
      const el = textRef.current?.querySelector<HTMLElement>("[data-text-content]");
      if (!sel || sel.isCollapsed || !sel.rangeCount || !el) return;
      const got = locateSelection(sel.getRangeAt(0), el, contentOf);
      if (!got) return;
      setPick({ start: got.start, end: got.end });
      // マウスは、選んだ色をこちらで付け直す。指の選択は、つまみで直せるように残す
      if (pointer.current === "mouse") sel.removeAllRanges();
      else setSelecting(true);
    };
    let timer = 0;
    const onDown = (e: PointerEvent) => {
      pointer.current = e.pointerType;
    };
    const onUp = () => pointer.current === "mouse" && window.setTimeout(take, 0);
    const onSelect = () => {
      window.clearTimeout(timer);
      if (window.getSelection()?.isCollapsed ?? true) setSelecting(false);
      else if (pointer.current !== "mouse") timer = window.setTimeout(take, SELECT_MS);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("selectionchange", onSelect);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("selectionchange", onSelect);
    };
  }, [canClip, contentOf]);

  /** 指で行を押すと、その行を選ぶ。ほかの行を押すと、そこまで広がる */
  const tapLine = useCallback((line: TextLine) => {
    if (pointer.current === "mouse" || !(window.getSelection()?.isCollapsed ?? true)) return;
    setPick((p) => {
      if (!p) return line;
      if (p.start === line.start && p.end === line.end) return null;
      if (line.start >= p.start && line.end <= p.end) return line;
      return { start: Math.min(p.start, line.start), end: Math.max(p.end, line.end) };
    });
  }, []);

  const keepClip = (blogId: string, from: Pick, clip: { id: string; start: number; end: number; note: string; text: string }) => {
    wrote.current = true;
    // 保存を待つ間に、次のブログへ移った・選び直した・書き足した分は消さない
    setMemos((m) => ((m[blogId] ?? "").trim() === clip.note ? { ...m, [blogId]: "" } : m));
    if (idRef.current === blogId) setPick((p) => (p === from ? null : p));
    setBodies((b) => {
      const now = b[blogId];
      return !now || now.clips.some((c) => c.id === clip.id) ? b : { ...b, [blogId]: { ...now, clips: [...now.clips, clip] } };
    });
    setToast({
      text: "クリップを残しました",
      action: {
        label: "元に戻す",
        run: async () => {
          const r = await write({ kind: "unclip", ids: [clip.id] });
          if (!r.ok) return setToast({ text: "元に戻せませんでした" });
          setBodies((b) => (b[blogId] ? { ...b, [blogId]: { ...b[blogId], clips: b[blogId].clips.filter((c) => c.id !== clip.id) } } : b));
          setToast({ text: "クリップを取り消しました" });
        },
      },
    });
  };

  const jumpTo = (el: Element | null | undefined) => {
    setSheet(false);
    // 並びの窓を閉じたあとで動かす (開いている間は後ろが動かない)
    requestAnimationFrame(() => el?.scrollIntoView({ block: "center" }));
  };
  const hit = useRef(-1);
  const nextHit = () => {
    const marks = [...(textRef.current?.querySelectorAll('mark[data-hl="nina"]') ?? [])];
    if (!marks.length) return;
    hit.current = (hit.current + 1) % marks.length;
    jumpTo(marks[hit.current]);
  };
  useEffect(() => {
    hit.current = -1;
  }, [id]);

  const side = (
    <>
      <div className={cn("tab-row", styles.sideTabs)}>
        <button type="button" className="tab" aria-pressed={panel === "list"} aria-current={panel === "list" ? "page" : undefined} onClick={() => setPanel("list")}>
          並び
        </button>
        <button type="button" className="tab" aria-pressed={panel === "clips"} aria-current={panel === "clips" ? "page" : undefined} onClick={() => setPanel("clips")}>
          クリップ {body?.clips.length ?? 0}
        </button>
      </div>
      {panel === "list" ? (
        <ul>
          {ids.map((x) => {
            const r = rows.get(x);
            return (
              r && (
                <li key={x}>
                  <button type="button" className={styles.row} aria-current={x === id ? "true" : undefined} onClick={() => (x === id ? setSheet(false) : go(x, false))}>
                    <BlogRowBody row={r} viewpoint={picked} withName={filter.who === MENTION_BLOGS} />
                  </button>
                </li>
              )
            );
          })}
        </ul>
      ) : body?.clips.length ? (
        <ul>
          {body.clips.map((c) => (
            <li key={c.id}>
              <button type="button" className={styles.clip} onClick={() => jumpTo(c.start >= 0 ? lineAt(textRef.current, c.start) : null)}>
                <span className={styles.clipNote}>{c.note || "（メモなし）"}</span>
                {c.text && <span className={styles.clipText}>{c.text}</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="meta px-1.5 py-4">{canClip ? "本文の言葉を選ぶと、その場でメモを付けて残せます。" : "クリップはまだありません。"}</p>
      )}
    </>
  );

  return (
    <div className={cn("tap-scope", styles.reader)}>
      <div className={styles.columns}>
        <article className={styles.article}>
          <PageBackLink href={listHref(filter)} className="section-link">
            ← ブログの一覧へ
          </PageBackLink>
          <p className="meta">
            {body?.by ?? row?.by}　{(body?.date ?? row?.date) && formatJpDate((body?.date ?? row?.date)!)}
          </p>
          <h1 className={styles.heading}>{body?.title ?? row?.title}</h1>
          <p className={cn("meta", styles.where)}>
            {filterLabel(filter, who, viewpoints.find((v) => v.id === filter.viewpoint)?.name ?? null)}　{index + 1} / {ids.length}
          </p>
          {body && !body.own && body.terms.length > 0 && (
            <button type="button" className="section-link" onClick={nextHit}>
              新奈の話が出る所へ
            </button>
          )}

          <div ref={textRef} className={styles.textBox}>
            {body ? (
              <>
                <BlogText key={id} body={body} pick={selecting ? null : pick} onTapLine={canClip ? tapLine : undefined} />
                {pick && (
                  <ClipForm
                    key={`clip ${id}`}
                    body={body}
                    pick={pick}
                    box={textRef}
                    note={memos[id] ?? ""}
                    onNote={(v) => setMemos((m) => ({ ...m, [id]: v }))}
                    byTouch={pointer.current !== "mouse"}
                    onClose={() => setPick(null)}
                    onSaved={(clip) => keepClip(id, pick, clip)}
                    onFailed={() => idRef.current !== id && setToast({ text: `「${body.title}」のクリップを残せませんでした` })}
                  />
                )}
              </>
            ) : failed === id ? (
              <div className="empty">
                <p>本文を読み込めませんでした。</p>
                <button type="button" className="btn-secondary mt-3" onClick={() => { setFailed(null); void load(id); }}>
                  もう一度読み込む
                </button>
              </div>
            ) : (
              <div className="animate-pulse space-y-4 py-2" aria-label="読み込み中">
                {[90, 75, 85, 60, 80, 70].map((w, i) => (
                  <div key={i} className="h-4 rounded bg-slate-200" style={{ width: `${w}%` }} />
                ))}
              </div>
            )}
          </div>

          {body && (
            <div ref={endRef} className={styles.endCard}>
              <ViewpointMark
                key={id}
                sourceKey="blog"
                itemKey={textAssetKey(id)}
                viewpoints={viewpoints}
                current={viewpoint.id}
                onChoose={viewpoint.choose}
                done={row?.done ?? NO_DONE}
                canMark={canClip}
                canEdit={canEditViewpoints}
                save={(sourceKey, itemKey, _, done, viewpointId) => write({ kind: "mark", sourceKey, itemKey, done, viewpointId })}
                onMark={(viewpointId, done) => {
                  wrote.current = true;
                  noteMark(id, viewpointId, done);
                }}
                onFailed={() => idRef.current !== id && setToast({ text: `「${body.title}」の印を保存できませんでした` })}
              />
              <button type="button" className={cn("btn", styles.nextButton)} onClick={forward}>
                {next ? (
                  <>
                    <span className="min-w-0">
                      読んだ。次へ
                      <span className={styles.nextTitle}>{titleOf(next)}</span>
                    </span>
                    <span aria-hidden>→</span>
                  </>
                ) : (
                  "読んだ。この並びはここまで"
                )}
              </button>
              <div className="flex flex-wrap gap-x-6">
                {prev && (
                  <button type="button" className="section-link max-md:!hidden" onClick={() => go(prev, false)}>
                    ← 前のブログ
                  </button>
                )}
                <Link href={`/assets/${id}`} prefetch={false} className="section-link tap">
                  素材を開く
                </Link>
                {body.url && (
                  <a href={body.url} target="_blank" rel="noopener noreferrer" className="section-link tap">
                    公式で読む
                  </a>
                )}
              </div>
            </div>
          )}
        </article>
        <aside ref={sideRef} className={styles.side}>
          {side}
        </aside>
      </div>

      <div className={styles.bar}>
        <button type="button" className="btn-secondary" disabled={!prev} onClick={() => prev && go(prev, false)}>
          前へ
        </button>
        <button type="button" className={cn("btn-secondary", styles.barMiddle)} onClick={() => setSheet(true)}>
          {index + 1} / {ids.length}　並び
        </button>
        <button type="button" className="btn" onClick={forward}>
          {next ? "次へ" : "読んだ"}
        </button>
      </div>
      <Dialog open={sheet} onOpenChange={setSheet}>
        <DialogContent className="tap-scope mx-3 flex max-h-[80dvh] max-w-lg flex-col overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">このブログの並びとクリップ</DialogTitle>
          </DialogHeader>
          {side}
        </DialogContent>
      </Dialog>
      {toast && (
        <div className={styles.toast} role="status">
          <span>{toast.text}</span>
          {toast.action && (
            <button type="button" onClick={() => { setToast(null); toast.action!.run(); }}>
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const NO_DONE: Record<string, string> = {};

/** その位置を含む行 */
function lineAt(box: HTMLElement | null, offset: number): HTMLElement | null {
  let found: HTMLElement | null = null;
  for (const el of box?.querySelectorAll<HTMLElement>("[data-o]") ?? []) {
    if (Number(el.dataset.o) > offset) break;
    found = el;
  }
  return found;
}

/** 画面の上の線より下にある、最初の行の位置 */
function offsetAt(box: HTMLElement | null, y: number): number {
  for (const el of box?.querySelectorAll<HTMLElement>("[data-o]") ?? []) if (el.getBoundingClientRect().bottom > y) return Number(el.dataset.o);
  return 0;
}
