"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { Check } from "lucide-react";
import { Lightbox } from "@/components/lightbox";
import { PageBackLink } from "@/components/page-back-link";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { replaceUrl } from "@/components/use-page-back";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import { ymLabel, type Viewpoint } from "@/lib/look-back/blogs";
import {
  hasDayMarks, matchesTalkDay, mdLabel, mdwLabel, openingDay, talkListHref, talkMarkKey, talkQuery, talkReadHref,
  type TalkClipView, type TalkDayRow, type TalkFilter, type TalkMessageView,
} from "@/lib/look-back/talks";
import { write } from "@/lib/look-back/write";
import { rangeText } from "@/lib/look-back/media-time";
import { cn } from "@/lib/utils";
import { ClipSheet } from "../../clip-sheet";
import styles from "../../look-back.module.css";
import { draftOf, PLAIN, readDraft, TimeFields, type TimeDraft } from "../../media/times";
import { noteMark, noteTalkRead, settleMarks, useReads, withTalkReads } from "../../read-store";
import { useToast } from "../../toast";
import own from "../talk.module.css";
import { TalkCalendar } from "./talk-calendar";
import { TalkMessage } from "./talk-message";

/** 上に残る日付の帯の高さ。この線より下にある最初の 1 件を「読んでいた所」にする */
const HEAD = 56;
/** 通り過ぎた日を読んだことにするのに、画面に出ていた長さ。勢いよく送って飛ばした日には付けない */
const DWELL_MS = 1000;
/** 月の終わりが見えてから、残りの日を読んだことにするまで */
const END_MS = 2000;
const KIND = { text: "文", image: "写真", video: "動画", audio: "声" } as const;
const NO_NOTES: TalkClipView[] = [];

const scroller = () => document.querySelector("main");
/** クリップか印を保存したか。月を移っても覚えておき、読む画面を離れるときに 1 回だけ、手元に残ったほかの画面を新しくする */
let wrote = false;
/** この画面を開いてから選んだ「ほかのメンバーのトークも並べる」。前に開いた画面が手元から出ても、選んだまま */
let mentionsChosen: boolean | null = null;

export function TalkReader({
  ym,
  name,
  rows: saved,
  messages,
  filter,
  wanted,
  withMentions,
  viewpoints,
  current,
  canClip,
  canEditViewpoints,
}: {
  ym: string;
  /** だれのトークか。坂井新奈なら空 */
  name: string;
  rows: TalkDayRow[];
  messages: TalkMessageView[];
  filter: TalkFilter;
  /** この日から開く (URL の day) */
  wanted: string;
  withMentions: boolean;
  viewpoints: Viewpoint[];
  current: string | null;
  canClip: boolean;
  canEditViewpoints: boolean;
}) {
  const router = useRouter();
  const { talks, marks } = useReads();
  const { who } = filter;
  const via = talkQuery(filter);
  const rows = useMemo(() => new Map(withTalkReads(saved, who, { talks, marks }).map((r) => [r.day, r])), [saved, who, talks, marks]);

  // 日の並びと、開く所は、開いたときに決めて動かさない (読んだ印・クリップが付いても、前に戻れる)
  const [plan] = useState(() => {
    const all = withTalkReads(saved, who, { talks, marks });
    const loaded = new Set(messages.filter((m) => !m.mention).map((m) => m.day));
    const listed = all.filter((r) => matchesTalkDay(r, filter));
    const inMonth = listed.filter((r) => loaded.has(r.day)).map((r) => r.day);
    // 絞り込みに当たる日がこの月に無い (URL を直接開いたとき) なら、月の全部を出す
    const days = inMonth.length ? inMonth : [...loaded];
    const start = openingDay(all.filter((r) => days.includes(r.day)), listed, wanted) ?? days[0];
    const position = start === wanted ? 0 : (all.find((r) => r.day === start)?.position ?? 0);
    const resumed = start !== wanted && (position > 0 || start !== days[0]) && all.some((r) => r.seenAt);
    return { days, start, position, resumed, next: listed.find((r) => r.day.slice(0, 7) > ym)?.day.slice(0, 7) ?? null };
  });
  const daySet = useMemo(() => new Set(plan.days), [plan]);

  const [mentions, setMentions] = useState(mentionsChosen ?? withMentions);
  const hasMentions = useMemo(() => messages.some((m) => m.mention && daySet.has(m.day)), [messages, daySet]);
  const shown = useMemo(() => messages.filter((m) => daySet.has(m.day) && (mentions || !m.mention)), [messages, daySet, mentions]);
  const byDay = useMemo(() => Map.groupBy(shown, (m) => m.day), [shown]);

  const viewpoint = useViewpoint(current);
  const marked = hasDayMarks(who);
  const picked = (marked && viewpoints.find((v) => v.id === viewpoint.id && !v.archived)) || null;

  const [today, setToday] = useState(plan.start);
  const [sheet, setSheet] = useState(false);
  const [photo, setPhoto] = useState<TalkMessageView | null>(null);
  const [toastBar, setToast] = useToast();
  const [moving, startMove] = useTransition();
  const listRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // ---------- 読んだ所を残す ----------
  /** 今いる所。画面から外れるときには、もう中身が無いので、送るたびに控える */
  const at = useRef({ day: plan.start, position: plan.position });
  /** 最後に残した (か、開いたときの) 所 */
  const kept = useRef("");
  const finished = useRef(new Set<string>());
  /** 画面に出始めた時刻。通り過ぎたときに、読んだかを決める */
  const seen = useRef(new Map<string, number>());

  const save = useCallback(
    (day: string, position: number) => {
      const read = position === 0;
      const key = talkMarkKey(who, day);
      noteTalkRead(key, position, read, via);
      void fetch("/api/look-back/read", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shelf: "talk", itemKey: key, read, position, via }),
      })
        .then((r) => r.ok)
        .catch(() => false)
        .then((ok) => {
          if (ok || document.visibilityState === "hidden") return;
          finished.current.delete(day);
          kept.current = "";
          setToast({ text: "読んだ印を保存できませんでした" });
        });
    },
    [who, via]
  );
  const finish = useCallback(
    (day: string) => {
      if (finished.current.has(day)) return;
      finished.current.add(day);
      save(day, 0);
    },
    [save]
  );
  const leave = useCallback(() => {
    const { day, position } = at.current;
    const here = `${day} ${position}`;
    if (position === 0 || finished.current.has(day) || here === kept.current) return;
    kept.current = here;
    save(day, position);
  }, [save]);

  /** 飛んだ先。月の終わりの方の日は上まで届かないので、動くまではその日とみなす */
  const forced = useRef<{ el: HTMLElement; top: number } | null>(null);
  const sections = () => [...(listRef.current?.querySelectorAll<HTMLElement>("[data-day]") ?? [])];
  /** いまの日・今いる所を控え、通り過ぎた日を読んだことにする */
  const look = useCallback(() => {
    const main = scroller();
    if (!main) return;
    const box = main.getBoundingClientRect();
    const line = box.top + HEAD;
    const now = Date.now();
    let here: HTMLElement | null = null;
    for (const el of sections()) {
      const r = el.getBoundingClientRect();
      const day = el.dataset.day!;
      if (!here || r.top <= line) here = el;
      if (r.bottom <= line) {
        const from = seen.current.get(day);
        if (from !== undefined && now - from >= DWELL_MS) finish(day);
        seen.current.delete(day);
      } else if (r.top < box.bottom - HEAD && !seen.current.has(day)) seen.current.set(day, now);
      if (r.top > box.bottom) break;
    }
    const to = forced.current;
    if (to && Math.abs(main.scrollTop - to.top) < 2) here = to.el;
    else forced.current = null;
    if (!here) return;
    const top = [...here.querySelectorAll<HTMLElement>("[data-at]")].find((el) => el.getBoundingClientRect().bottom > line);
    if (top) at.current = { day: here.dataset.day!, position: Number(top.dataset.at) };
    setToday(here.dataset.day!);
  }, [finish]);

  const jump = useCallback(
    (day: string) => {
      const main = scroller();
      const el = sections().find((s) => s.dataset.day === day);
      if (!main || !el) return;
      // 飛び越した日は、読んだことにしない
      seen.current.clear();
      main.scrollTop += el.getBoundingClientRect().top - main.getBoundingClientRect().top;
      forced.current = { el, top: main.scrollTop };
      look();
    },
    [look]
  );

  // 開いた所へ。続きがあればその 1 件、無ければ月の頭
  useLayoutEffect(() => {
    const main = scroller();
    if (!main) return;
    document.title = `${ymLabel(ym)}のトーク | Akashic`;
    const mark = listRef.current?.querySelector<HTMLElement>("[data-resume]");
    if (mark) main.scrollTop += mark.getBoundingClientRect().top - main.getBoundingClientRect().top - (plan.position > 0 ? HEAD : 0);
    else if (plan.start === plan.days[0]) main.scrollTop = 0;
    else jump(plan.start);
    look();
    kept.current = `${at.current.day} ${at.current.position}`;
    // 読み直したときは、残した所から開く
    if (wanted) replaceUrl(talkReadHref(ym, via));
    // 開いたときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const main = scroller();
    const end = endRef.current;
    if (!main || !end) return;
    let wait = 0;
    const onScroll = () => {
      wait ||= window.setTimeout(() => {
        wait = 0;
        look();
      }, 100);
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    let timer = 0;
    const watch = new IntersectionObserver(([e]) => {
      window.clearTimeout(timer);
      if (e.isIntersecting) timer = window.setTimeout(() => finishSeen.current(), END_MS);
    });
    watch.observe(end);
    return () => {
      main.removeEventListener("scroll", onScroll);
      watch.disconnect();
      window.clearTimeout(timer);
      window.clearTimeout(wait);
    };
  }, [look]);
  /** 月の終わりまで来たとき、いま画面に出ている日を読んだことにする */
  const finishSeen = useRef(() => {});
  finishSeen.current = () => {
    look();
    for (const day of seen.current.keys()) finish(day);
  };

  /** 次の月へ移るときは、まだ描き直さない */
  const turning = useRef(false);
  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && leave();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
      leave();
      if (!wrote || turning.current) return;
      wrote = false;
      settleMarks();
      router.refresh();
    };
  }, [leave, router]);


  const step = (by: 1 | -1) => {
    const i = plan.days.indexOf(today);
    if (by > 0) finish(today);
    const to = plan.days[i + by];
    if (to) jump(to);
  };
  const turn = () => {
    finishSeen.current();
    turning.current = true;
    startMove(() => router.replace(talkReadHref(plan.next!, via)));
  };

  // ---------- 新奈の話が出るトークを挟む ----------
  /** 挟む・外すときに、見ていた 1 件を同じ高さに残す */
  const anchor = useRef<{ el: HTMLElement; top: number } | null>(null);
  const toggleMentions = () => {
    const main = scroller();
    const line = main ? main.getBoundingClientRect().top + HEAD : 0;
    const el = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-own]") ?? [])].find((x) => x.getBoundingClientRect().bottom > line);
    anchor.current = el ? { el, top: el.getBoundingClientRect().top } : null;
    setPick([]);
    mentionsChosen = !mentions;
    setMentions(!mentions);
    void write({ kind: "mentions", on: !mentions });
  };
  useLayoutEffect(() => {
    const main = scroller();
    if (anchor.current && main) main.scrollTop += anchor.current.el.getBoundingClientRect().top - anchor.current.top;
    anchor.current = null;
  }, [mentions]);

  // ---------- クリップ ----------
  const [pick, setPick] = useState<string[]>([]);
  const [memo, setMemo] = useState("");
  const [changed, setChanged] = useState<Record<string, TalkClipView[]>>({});
  // 観点を足したときなどに返る描き直しには、保存した分が入っている
  useEffect(() => setChanged({}), [messages]);
  const pointer = useRef("mouse");
  /** いま足した 1 件。外したときは空にして、欄も画面も動かさない */
  const [added, setAdded] = useState<string | null>(null);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  /** 動画か声を 1 件だけ選んだときの時刻。再生していたら、選んだときの所を入れておく */
  const [times, setTimes] = useState<Record<string, TimeDraft>>({});
  const playedTo = useCallback((id: string) => {
    const el = listRef.current?.querySelector<HTMLMediaElement>(`[data-id="${CSS.escape(id)}"] :is(audio, video)`);
    return el && el.currentTime > 0 ? Math.floor(el.currentTime) : null;
  }, []);
  const onPick = useCallback((id: string) => {
    const on = pickRef.current.includes(id);
    setPick((p) => (on ? p.filter((x) => x !== id) : [...p, id]));
    if (!on) setTimes((t) => ({ ...t, [id]: draftOf({ start: playedTo(id), end: null }, PLAIN) }));
    setAdded(on ? null : id);
  }, [playedTo]);
  const closePick = useCallback(() => setPick([]), []);
  const chosen = useMemo(() => shown.filter((m) => pick.includes(m.id)), [shown, pick]);
  const single = chosen.length === 1 && (chosen[0].kind === "video" || chosen[0].kind === "audio") ? chosen[0] : null;
  const draft = single && (times[single.id] ?? draftOf({ start: null, end: null }, PLAIN));
  const clips = useMemo(() => {
    const of = (m: TalkMessageView) => changed[m.id] ?? m.clips;
    const last = new Map(shown.flatMap((m) => of(m).map((c) => [c.id, m.id] as const)));
    return new Map(shown.filter((m) => of(m).length > 0).map((m) => [m.id, of(m).filter((c) => last.get(c.id) === m.id)]));
  }, [shown, changed]);

  const keep = async (): Promise<string | null> => {
    const ids = chosen.map((m) => m.id);
    const note = memo.trim();
    const range = draft ? readDraft(draft, PLAIN) : { start: null, end: null };
    if (typeof range === "string") return range;
    const r = await write({ kind: "messages", assetIds: ids, note, startSec: range.start, endSec: range.end });
    if (!r.ok) return r.error;
    wrote = true;
    const clip: TalkClipView = { id: r.clipGroupId ?? r.ids![0], size: ids.length, note, ...range };
    const change = (by: (now: TalkClipView[]) => TalkClipView[]) =>
      setChanged((c) => ({ ...c, ...Object.fromEntries(messages.filter((m) => ids.includes(m.id)).map((m) => [m.id, by(c[m.id] ?? m.clips)])) }));
    change((now) => [...now, clip]);
    // 保存を待つ間に、選び直した・書き足した分は消さない
    setPick((p) => p.filter((id) => !ids.includes(id)));
    setMemo((v) => (v.trim() === note ? "" : v));
    setToast({
      text: ids.length > 1 ? `${ids.length}件を1つのクリップに残しました` : range.start !== null ? `${rangeText(range)} をクリップしました` : "クリップを残しました",
      action: {
        label: "元に戻す",
        run: async () => {
          const undone = await write({ kind: "unclip", ids: r.ids! });
          if (!undone.ok) return setToast({ text: "元に戻せませんでした" });
          change((now) => now.filter((c) => c.id !== clip.id));
          setToast({ text: "クリップを取り消しました" });
        },
      },
    });
    return null;
  };

  // ---------- クリップし切った ----------
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const toggleDone = async (day: string) => {
    if (!picked || saving.has(day)) return;
    const done = !rows.get(day)?.done[picked.id];
    setSaving((s) => new Set(s).add(day));
    noteMark(day, picked.id, done);
    const r = await write({ kind: "mark", sourceKey: "talk", itemKey: day, done, viewpointId: picked.id });
    setSaving((s) => new Set([...s].filter((d) => d !== day)));
    if (r.ok) {
      wrote = true;
      return;
    }
    noteMark(day, picked.id, !done);
    setToast({ text: `${mdLabel(day)}の印を保存できませんでした` });
  };

  const index = plan.days.indexOf(today);
  const calendar = (
    <>
      <TalkCalendar
        ym={ym}
        rows={rows}
        days={daySet}
        today={today}
        onPick={(day) => {
          setSheet(false);
          setPick([]);
          // 窓を閉じたあとで動かす (開いている間は後ろが動かない)
          requestAnimationFrame(() => jump(day));
        }}
      />
      <Link href={`/progress/materials/talk/${today}`} prefetch={false} className="section-link tap">
        {mdLabel(today)}を全メンバーの画面で開く
      </Link>
    </>
  );

  return (
    <div className={cn("tap-scope", styles.reader, own.reader)} onPointerDownCapture={(e) => (pointer.current = e.pointerType)}>
      <div className={styles.columns}>
        <article className={styles.article}>
          <PageBackLink href={talkListHref(filter)} className="section-link max-md:!hidden">
            ← トークの月の一覧へ
          </PageBackLink>
          {name && <p className="meta">{name}</p>}
          <h1 className={styles.heading}>{ymLabel(ym)}のトーク</h1>
          <div className={own.tools}>
            {marked && <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />}
            {hasMentions && (
              <button type="button" className={own.toggle} aria-pressed={mentions} onClick={toggleMentions}>
                <i aria-hidden>
                  <Check size={14} strokeWidth={3} />
                </i>
                <span>新奈の話が出る、ほかのメンバーのトークも並べる</span>
              </button>
            )}
          </div>

          <div ref={listRef} className="relative">
            {plan.days.map((day) => {
              const list = byDay.get(day) ?? [];
              const from = day === plan.start && plan.resumed ? (plan.position > 0 ? list.find((m) => m.at >= plan.position)?.id : list[0]?.id) : undefined;
              const done = !!picked && !!rows.get(day)?.done[picked.id];
              return (
                <section key={day} data-day={day} data-resume={from && plan.position === 0 ? "" : undefined} aria-label={mdwLabel(day)}>
                  <div className={own.day}>
                    <h2>{mdwLabel(day)}</h2>
                    {picked && (
                      <button type="button" className={own.toggle} aria-pressed={done} disabled={!canClip || saving.has(day)} onClick={() => void toggleDone(day)}>
                        <i aria-hidden>
                          <Check size={14} strokeWidth={3} />
                        </i>
                        <span className={own.markName}>「{picked.name}」</span>
                        <span className="flex-none">クリップし切った</span>
                      </button>
                    )}
                  </div>
                  <ol className={own.messages}>
                    {list.map((m) => (
                      <Fragment key={m.id}>
                        {m.id === from && (
                          <li className={own.here} data-resume={plan.position > 0 ? "" : undefined}>
                            ここから続き
                          </li>
                        )}
                        <TalkMessage
                          m={m}
                          picked={pick.includes(m.id)}
                          anchor={m.id === added}
                          clipped={clips.has(m.id)}
                          notes={clips.get(m.id) ?? NO_NOTES}
                          onPick={canClip ? onPick : undefined}
                          onOpenPhoto={setPhoto}
                        />
                      </Fragment>
                    ))}
                  </ol>
                </section>
              );
            })}
            {chosen.length > 0 && (
              <ClipSheet
                quote={chosen.map((m) => m.body || m.transcript || KIND[m.kind]).join(" / ")}
                box={listRef}
                picked={pick}
                note={memo}
                onNote={setMemo}
                byTouch={pointer.current !== "mouse"}
                button="残す"
                hint={chosen.length > 1 ? `${chosen.length}件を1つのクリップにします` : "続けてはさみを押すと、まとめて1つになります"}
                onClose={closePick}
                onSave={keep}
              >
                {single && (
                  <div className="mt-3">
                    <TimeFields draft={draft!} onChange={(d) => setTimes((t) => ({ ...t, [single.id]: d }))} clock={PLAIN} now={single.src ? () => playedTo(single.id) : undefined} />
                  </div>
                )}
              </ClipSheet>
            )}
          </div>

          <div ref={endRef} className={own.end}>
            {plan.next ? (
              <button type="button" className="btn" disabled={moving} onClick={turn}>
                {moving ? "読み込み中…" : `読んだ。${ymLabel(plan.next)}へ →`}
              </button>
            ) : (
              <p className="meta">{filter.state === "all" ? "いちばん新しい所まで読みました。" : "この絞り込みは、ここまでです。"}</p>
            )}
          </div>
        </article>
        <aside className={styles.side}>
          <h2 className={own.sideHead}>{ymLabel(ym)}</h2>
          {calendar}
        </aside>
      </div>

      <div className={styles.bar}>
        <button type="button" className="btn-secondary" disabled={index <= 0} onClick={() => step(-1)}>
          前の日
        </button>
        <button type="button" className={cn("btn-secondary", styles.barMiddle)} aria-label={`${mdwLabel(today)}　カレンダーを開く`} onClick={() => setSheet(true)}>
          {mdwLabel(today)}
        </button>
        <button type="button" className="btn" disabled={index >= plan.days.length - 1} onClick={() => step(1)}>
          次の日
        </button>
      </div>
      <Dialog open={sheet} onOpenChange={setSheet}>
        <DialogContent className="tap-scope mx-3 flex max-h-[80dvh] max-w-lg flex-col overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">{ymLabel(ym)}</DialogTitle>
          </DialogHeader>
          {calendar}
        </DialogContent>
      </Dialog>
      <Lightbox src={photo?.thumb ?? null} alt={photo ? `${mdLabel(photo.day)} ${photo.time} の写真` : ""} onClose={() => setPhoto(null)} />
      {toastBar}
    </div>
  );
}
