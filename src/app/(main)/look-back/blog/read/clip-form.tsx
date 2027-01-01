"use client";

import type { RefObject } from "react";
import type { BlogBody } from "@/lib/domain/look-back-blogs";
import { write } from "@/lib/look-back/write";
import { stripImagePlaceholders } from "@/lib/utils";
import { ClipSheet, usePhone } from "../../clip-sheet";
import type { Pick } from "./blog-text";

/** 選んだ言葉にメモを付けて残す */
export function ClipForm({
  body,
  pick,
  onSaved,
  onFailed,
  ...rest
}: {
  body: { id: string; content: string; textType: string; quoted: BlogBody["quoted"] };
  pick: Pick;
  box: RefObject<HTMLElement | null>;
  note: string;
  onNote: (note: string) => void;
  byTouch: boolean;
  onClose: () => void;
  onSaved: (clip: { id: string; start: number; end: number; note: string; text: string }) => void;
  /** もう別のブログに移っていて、この欄に理由を出せないときのため */
  onFailed: () => void;
}) {
  const phone = usePhone();
  const text = stripImagePlaceholders(body.content.slice(pick.start, pick.end)).trim();
  const quotedIn = [...new Set(body.quoted.filter((r) => r.start < pick.end && r.end > pick.start).map((r) => r.article.title))];
  const save = async () => {
    const { note } = rest;
    const r = await write({ kind: "clip", assetId: body.id, note, excerpt: text, excerptType: body.textType, excerptStart: pick.start, excerptEnd: pick.end });
    if (!r.ok) {
      onFailed();
      return r.error;
    }
    onSaved({ id: r.id!, start: r.located ? pick.start : -1, end: r.located ? pick.end : -1, note: note.trim(), text });
    return null;
  };
  const hint = quotedIn.length > 0 ? `この言葉は、もう記事に引用しています（${quotedIn.join("、")}）` : phone && rest.byTouch ? "ほかの行を押すと、そこまで広がります" : null;
  return <ClipSheet {...rest} quote={text} picked={pick} button="クリップ" hint={hint} onSave={save} />;
}
