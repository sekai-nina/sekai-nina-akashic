"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PageBackLink } from "@/components/page-back-link";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { replaceUrl } from "@/components/use-page-back";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointMark } from "@/components/viewpoint/viewpoint-mark";
import type { Viewpoint } from "@/lib/look-back/blogs";
import { moreListHref, moreReadHref, moreSequence, type MoreItem, type MoreKind, type MoreRow } from "@/lib/look-back/more";
import { write } from "@/lib/look-back/write";
import { cn, formatJpDate } from "@/lib/utils";
import styles from "../../look-back.module.css";
import { NextButton } from "../../next-button";
import { noteMark, oweRefresh, payRefresh } from "../../read-store";
import { useToast } from "../../toast";
import { MoreRowBody, useMoreRows } from "../more-rows";
import { ItemBody } from "./item-body";

const NO_DONE: Record<string, string> = {};

/** 1 件ずつ見て、済みにして次へ進む。読んだ記録は残さない (数が少なく、印だけで足りる) */
export function MoreReader({ kind, item, rows: saved, viewpoints, current, canClip, canEditViewpoints }: {
  kind: MoreKind;
  item: MoreItem;
  rows: MoreRow[];
  viewpoints: Viewpoint[];
  current: string | null;
  canClip: boolean;
  canEditViewpoints: boolean;
}) {
  const router = useRouter();
  useEffect(() => () => payRefresh(() => router.refresh()), [router]);
  const all = useMoreRows(saved);
  /** 開いてから増えたクリップの数。描き直しが返れば、そちらに入っている */
  const [added, setAdded] = useState<Record<string, number>>({});
  useEffect(() => setAdded({}), [saved]);
  const rows = new Map(all.map((r) => [r.key, { ...r, clips: r.clips + (added[r.key] ?? 0) }]));
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;
  // 並びは開いたときに決めて動かさない (印を付けても、前に戻れて数も変わらない)
  const [{ keys, undone }] = useState(() => moreSequence(all, item.key, picked?.id ?? null));
  const [key, setKey] = useState(item.key);
  const [items, setItems] = useState<Record<string, MoreItem>>({ [item.key]: item });
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => setItems((m) => ({ ...m, [item.key]: item })), [item]);
  const [toastBar, setToast] = useToast();
  const [sheet, setSheet] = useState(false);
  const body = items[key];
  const row = rows.get(key);
  const index = keys.indexOf(key);
  const prev = keys[index - 1] ?? null;
  const next = keys[index + 1] ?? null;
  const titleOf = (k: string) => rows.get(k)?.title ?? "";
  const keyRef = useRef(key);
  keyRef.current = key;

  const loading = useRef(new Set<string>());
  const load = useCallback(async (k: string) => {
    if (loading.current.has(k)) return;
    loading.current.add(k);
    try {
      const res = await fetch(`/api/look-back/more?${new URLSearchParams({ kind: kind.key, key: k })}`);
      if (!res.ok) throw new Error(String(res.status));
      const got = (await res.json()) as MoreItem;
      setItems((m) => (m[k] ? m : { ...m, [k]: got }));
    } catch {
      setFailed(k);
    } finally {
      loading.current.delete(k);
    }
  }, [kind.key]);
  useEffect(() => {
    if (!body) {
      void load(key);
      return;
    }
    // 次の 1 件だけ先に引いておく
    if (!next || items[next]) return;
    const t = window.setTimeout(() => void load(next), 700);
    return () => window.clearTimeout(t);
  }, [body, items, key, next, load]);

  /** クリップを足した・消したもの。離れたら手元の中身を捨てて、戻ったときに引き直す */
  const stale = useRef(new Set<string>());
  const onChanged = (k: string, by: number) => {
    setAdded((m) => ({ ...m, [k]: (m[k] ?? 0) + by }));
    // 保存を待つ間に次へ進んでいたら、いま捨てる
    if (keyRef.current === k) stale.current.add(k);
    else setItems(({ [k]: _, ...m }) => m);
  };

  const title = body?.title ?? row?.title ?? "";
  useEffect(() => {
    document.title = `${title} | Akashic`;
  }, [title]);
  const moved = useRef(false);
  useLayoutEffect(() => {
    // 開いたときの位置は、戻ってきたときの仕組みに任せる (docs/scroll-return.md)
    if (moved.current) document.querySelector("main")?.scrollTo({ top: 0 });
  }, [key]);

  const go = (to: string) => {
    moved.current = true;
    setSheet(false);
    setFailed(null);
    setToast(null);
    if (stale.current.delete(key)) setItems(({ [key]: _, ...m }) => m);
    setKey(to);
    replaceUrl(moreReadHref(kind.key, to));
  };
  const forward = () => (next ? go(next) : setToast({ text: "この並びは、ここまでです" }));
  const finishAndForward = async (viewpointId: string) => {
    oweRefresh();
    noteMark(key, viewpointId, true);
    forward();
    const r = await write({ kind: "mark", sourceKey: kind.key, itemKey: key, done: true, viewpointId });
    if (r.ok) return;
    noteMark(key, viewpointId, false);
    setToast({ text: `「${title}」の印を保存できませんでした` });
  };

  const count = `${keys.length}${kind.unit}`;
  const date = body?.date ?? row?.date;
  const side = (
    <ul>
      {keys.map((k) => {
        const r = rows.get(k);
        return (
          r && (
            <li key={k}>
              <button type="button" className={styles.row} aria-current={k === key ? "true" : undefined} onClick={() => (k === key ? setSheet(false) : go(k))}>
                <MoreRowBody row={r} />
              </button>
            </li>
          )
        );
      })}
    </ul>
  );
  const sideTitle = undone ? `${kind.name}（まだの ${count}）` : `${kind.name}（${count}）`;

  return (
    <div className={cn("tap-scope", styles.reader)}>
      <div className={styles.columns}>
        <article className={styles.article}>
          <PageBackLink href={moreListHref(kind.key)} className="section-link">
            ← {kind.name}へ
          </PageBackLink>
          <h1 className={styles.heading}>{title}</h1>
          <p className={cn("meta", styles.where)}>
            {date && `${formatJpDate(date)}　`}
            {index + 1}
            {kind.unit}目 / {undone ? `残り ${count}` : count}
          </p>

          {body ? (
            <ItemBody key={key} item={body} canClip={canClip} say={setToast} onChanged={(by) => onChanged(key, by)} />
          ) : failed === key ? (
            <div className="empty">
              <p>読み込めませんでした。</p>
              <button type="button" className="btn-secondary mt-3" onClick={() => { setFailed(null); void load(key); }}>
                もう一度読み込む
              </button>
            </div>
          ) : (
            <div className="min-h-[40dvh] animate-pulse py-6" aria-label="読み込み中">
              <div className="h-64 rounded-xl bg-slate-200" />
            </div>
          )}

          <div className={styles.endCard}>
            <ViewpointMark
              key={key}
              sourceKey={kind.key}
              itemKey={key}
              viewpoints={viewpoints}
              current={viewpoint.id}
              onChoose={viewpoint.choose}
              done={row?.done ?? NO_DONE}
              canMark={canClip}
              canEdit={canEditViewpoints}
              save={(sourceKey, itemKey, _, done, viewpointId) => write({ kind: "mark", sourceKey, itemKey, done, viewpointId })}
              onMark={(viewpointId, done) => {
                oweRefresh();
                noteMark(key, viewpointId, done);
              }}
              onFailed={() => keyRef.current !== key && setToast({ text: `「${title}」の印を保存できませんでした` })}
            />
            {picked && canClip && !row?.done[picked.id] ? (
              <>
                <NextButton label={next ? "済みにして次へ" : "済みにする。この並びはここまで"} title={next && titleOf(next)} onClick={() => finishAndForward(picked.id)} />
                {next && (
                  <button type="button" className="btn-secondary w-full" onClick={forward}>
                    印を付けずに次へ
                  </button>
                )}
              </>
            ) : (
              next && <NextButton label="次へ" title={titleOf(next)} onClick={forward} />
            )}
            <div className="flex flex-wrap gap-x-6">
              {prev && (
                <button type="button" className="section-link max-md:!hidden" onClick={() => go(prev)}>
                  ← 前へ
                </button>
              )}
              {body?.assetId && (
                <Link href={`/assets/${body.assetId}`} prefetch={false} className="section-link tap">
                  素材を開く
                </Link>
              )}
              {body?.url && (
                <a href={body.url} target="_blank" rel="noopener noreferrer" className="section-link tap">
                  元のページを開く
                </a>
              )}
            </div>
          </div>
        </article>
        <aside className={styles.side}>
          <h2 className="mb-2 font-bold">{sideTitle}</h2>
          {side}
        </aside>
      </div>

      <div className={styles.bar}>
        <button type="button" className="btn-secondary" disabled={!prev} onClick={() => prev && go(prev)}>
          前へ
        </button>
        <button type="button" className={cn("btn-secondary", styles.barMiddle)} onClick={() => setSheet(true)}>
          {index + 1} / {keys.length}　並び
        </button>
        <button type="button" className="btn" disabled={!next} onClick={forward}>
          次へ
        </button>
      </div>
      <Dialog open={sheet} onOpenChange={setSheet}>
        <DialogContent className="tap-scope mx-3 flex max-h-[80dvh] max-w-lg flex-col overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">{sideTitle}</DialogTitle>
          </DialogHeader>
          {side}
        </DialogContent>
      </Dialog>
      {toastBar}
    </div>
  );
}
