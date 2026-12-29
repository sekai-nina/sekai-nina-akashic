"use client";

import { useState, useTransition } from "react";
import { Loader2, Unlink } from "lucide-react";
import { removeUnreferencedSourcesAction } from "../actions";

/**
 * 本文で使われていない出典を記事から外すボタン。1 件用 (`ids` が 1 つ) とまとめて用がある。
 *
 * 外すのは記事との紐づけ (`ArticleSource`) だけでアセットは残る。参照されているかは
 * サーバーが保存済みの本文で判定し直すので、画面が古くても使われている出典は外れない。
 * 押し間違いを避けるため confirm を挟み、スマホで押しやすいよう高さを取る。
 */
export function RemoveUnreferenced({
  shortId,
  ids,
  updatedAt,
  bulk = false,
}: {
  shortId: string;
  ids: string[];
  /** 楽観ロック。ページを描いた時点の Article.updatedAt (ISO) */
  updatedAt: string;
  bulk?: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const label = bulk ? `使われていない出典 ${ids.length} 件をまとめて外す` : "記事から外す";
  const message = bulk
    ? `本文で使われていない出典 ${ids.length} 件を記事から外しますか？\nアセット自体は消えません。企画に同じ素材があれば企画からも外れます (メモ・抜粋を書いたものは残ります)。次の push でサイトの出典からも消えます`
    : "この出典を記事から外しますか？\nアセット自体は消えません。企画に同じ素材があれば企画からも外れます (メモ・抜粋を書いたものは残ります)。次の push でサイトの出典からも消えます";

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        disabled={isPending}
        onClick={() => {
          if (!confirm(message)) return;
          setError(null);
          startTransition(async () => {
            const r = await removeUnreferencedSourcesAction(shortId, ids, updatedAt);
            if (r) setError(r.error);
          });
        }}
        className={
          bulk
            ? "inline-flex items-center gap-1.5 min-h-9 px-3 rounded-full border border-red-200 bg-white text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
            : "inline-flex items-center gap-1 min-h-8 px-2.5 rounded-full border border-slate-200 text-xs text-slate-600 hover:text-red-700 hover:border-red-200 hover:bg-red-50 disabled:opacity-50"
        }
      >
        {isPending ? <Loader2 size={bulk ? 14 : 12} className="animate-spin" /> : <Unlink size={bulk ? 14 : 12} />}
        {label}
      </button>
      {error && <span className="text-xs text-red-700">{error}</span>}
    </span>
  );
}
