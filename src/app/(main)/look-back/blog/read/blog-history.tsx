"use client";

import { useState } from "react";
import { Lightbox } from "@/components/lightbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { BlogBody } from "@/lib/domain/look-back-blogs";
import { changesLabel, versionTime, type BlogEvent, type TextHunk } from "@/lib/look-back/blog-versions";
import styles from "../../look-back.module.css";

/** 題の下の「公開後に変更：…　履歴」と、押して開く履歴 (docs/look-back-design.md の「公開後に変わったブログ」) */
export function BlogHistory({ blog }: { blog: Pick<BlogBody, "changes" | "goneAt" | "images" | "date"> }) {
  const [open, setOpen] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const { changes, goneAt, images, date } = blog;
  const gone = goneAt && `公式では ${versionTime(goneAt, date)} に見られなくなっていました`;
  if (!changes) return <p className={styles.changed}>{gone}</p>;

  const photos = (ids: string[]) =>
    ids.flatMap((id) => images[id] ?? []).map((src) => (
      <button key={src} type="button" aria-label="写真を大きく見る" onClick={() => setPhoto(src)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="" loading="lazy" />
      </button>
    ));

  return (
    <>
      <button type="button" className={styles.changed} onClick={() => setOpen(true)}>
        {changesLabel(changes)}
        {gone && "・公式から削除"}
        <u>履歴</u>
      </button>
      {/* 写真を大きく見ている間の Esc は、写真だけを閉じる */}
      <Dialog open={open} onOpenChange={(v) => (v || !photo) && setOpen(v)}>
        <DialogContent className="tap-scope mx-3 flex max-h-[85dvh] max-w-lg flex-col overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">変更の履歴</DialogTitle>
          </DialogHeader>
          {gone && <p className="mb-4 text-sm">{gone}。保存した本文と写真は、ここで読めます。</p>}
          <ol className={styles.history}>
            {changes.events.map((e) => (
              <Event key={e.noticedAt} event={e} date={date} photos={photos} />
            ))}
            <li>
              <b>{versionTime(changes.first.savedAt, date)} に保存</b>
              <p>
                {changes.first.atPublish ? "公開時の本文" : "保存した本文"}
                {changes.first.images > 0 && `と写真 ${changes.first.images} 枚`}
              </p>
            </li>
          </ol>
        </DialogContent>
      </Dialog>
      <Lightbox src={photo} alt="" onClose={() => setPhoto(null)} />
    </>
  );
}

function Event({ event: e, date, photos }: { event: BlogEvent; date: string | null; photos: (ids: string[]) => React.ReactNode }) {
  const swapped = e.swapped.reduce((n, s) => n + s.after.length, 0);
  return (
    <li>
      <b>{e.officialAt ? `${versionTime(e.officialAt, date)} に公式で更新` : `${versionTime(e.noticedAt, date)} に気付いた変更`}</b>
      {e.officialAt && <p className="meta">気付いたのは {versionTime(e.noticedAt, date)}</p>}
      {e.text.map((h, i) => (
        <p key={i}>
          {i === 0 && "本文　"}
          <Hunk parts={h} />
        </p>
      ))}
      {e.moreText > 0 && <p className="meta">ほかに {e.moreText} か所</p>}
      {swapped > 0 && <p>写真を {swapped} 枚差し替え</p>}
      {e.swapped.map((s) => (
        <div key={s.after.join()} className={styles.pair}>
          <div>
            {photos(s.before)}
            <p className="meta">前{s.before.length !== s.after.length && ` ${s.before.length} 枚`}</p>
          </div>
          <div>
            {photos(s.after)}
            <p className="meta">後{s.before.length !== s.after.length && ` ${s.after.length} 枚`}</p>
          </div>
        </div>
      ))}
      {e.added.length > 0 && (
        <div className={styles.goneBox}>
          写真を {e.added.length} 枚追加
          <div>{photos(e.added)}</div>
        </div>
      )}
      {e.removed.length > 0 && (
        <div className={styles.goneBox}>
          写真 {e.removed.length} 枚が公式から消えた。保存した写真は、ここで見られる
          <div>{photos(e.removed)}</div>
        </div>
      )}
    </li>
  );
}

const Hunk = ({ parts }: { parts: TextHunk }) =>
  parts.map((p, i) =>
    p.kind === "del" ? (
      <del key={i}>
        <span className="sr-only">（削除: </span>
        {p.text}
        <span className="sr-only">）</span>
      </del>
    ) : p.kind === "ins" ? (
      <ins key={i}>
        <span className="sr-only">（追加: </span>
        {p.text}
        <span className="sr-only">）</span>
      </ins>
    ) : (
      <span key={i}>{p.text}</span>
    )
  );
