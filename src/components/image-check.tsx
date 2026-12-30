"use client";

import { useId } from "react";
import Link from "next/link";
import { Check, CircleAlert } from "lucide-react";
import type { CheckedImage, ImageAnswer, ImageAnswers } from "@/lib/domain/article-image-stop";
import { smallImageUrl } from "@/lib/articles/body-images";
import { cn } from "@/lib/utils";

/** 送れるか。使えない画像が無く、端末の写真は全部選んであり、引用なら引用元が書いてある */
export function imagesReady(images: readonly CheckedImage[], answers: ImageAnswers): boolean {
  return images.every((i) => i.state === "ok" || (i.state === "ask" && answers[i.url] && (answers[i.url].kind === "own" || !!(answers[i.url] as { source: string }).source.trim())));
}

/**
 * 公開の前に、本文の画像を 1 枚ずつ確かめる。端末の写真は「自分で撮った・作った」か「引用」を選ぶ (初めはどちらでもない)。
 * 記事の「公開する」と push の画面で同じものを使う
 */
export function ImageCheckList({
  shortId,
  images,
  answers,
  onChange,
  disabled,
}: {
  shortId: string;
  images: readonly CheckedImage[];
  answers: ImageAnswers;
  onChange: (answers: ImageAnswers) => void;
  disabled?: boolean;
}) {
  const group = useId();
  const answer = (url: string, a: ImageAnswer) => onChange({ ...answers, [url]: a });
  return (
    <ul className="divide-y divide-slate-200">
      {images.map((image, n) => {
        const a = answers[image.url];
        return (
          <li key={image.url} className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-3 py-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- R2 の画像。最適化の中継を通さない */}
            <img src={smallImageUrl(image.url)} alt={`本文の画像 ${n + 1}`} loading="lazy" className="h-[62px] w-[88px] rounded-lg bg-slate-100 object-cover" />
            {image.state === "ok" ? (
              <div className="min-w-0 text-sm">
                <p className="flex items-center gap-1 font-semibold text-teal-700">
                  <Check size={14} aria-hidden /> 出してよい画像
                </p>
                {image.note && <p className="line-clamp-2 break-words text-xs text-slate-600">{image.note}</p>}
              </div>
            ) : image.state === "refused" ? (
              <div className="min-w-0 text-sm">
                <p className="flex items-start gap-1 font-semibold text-red-700">
                  <CircleAlert size={14} aria-hidden className="mt-0.5 shrink-0" /> {image.note}
                </p>
                <Link href={`/articles/${shortId}/edit`} className="inline-flex min-h-11 items-center text-xs font-medium underline">
                  本文から消す
                </Link>
              </div>
            ) : (
              <fieldset className="min-w-0" disabled={disabled}>
                <legend className="sr-only">画像 {n + 1} はどちらですか</legend>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ["own", "自分で撮った・作った", { kind: "own" }],
                      ["quote", "引用", { kind: "quote", source: a?.kind === "quote" ? a.source : image.note }],
                    ] as const
                  )
                    .filter(([kind]) => kind === "own" || !image.inline)
                    .map(([kind, label, value]) => (
                    <label
                      key={kind}
                      className={cn(
                        "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border bg-white px-3 text-sm font-semibold has-focus-visible:outline-2 has-focus-visible:outline-teal-600",
                        a?.kind === kind ? "border-teal-700 text-teal-800" : "border-slate-300 text-slate-600",
                      )}
                    >
                      <input type="radio" name={`${group}-${n}`} checked={a?.kind === kind} onChange={() => answer(image.url, value)} className="h-4 w-4" />
                      {label}
                    </label>
                  ))}
                </div>
                {image.inline && <p className="mt-1 text-xs text-slate-600">引用なら、本文でこの画像を 1 行だけにすると選べます</p>}
                {a?.kind === "quote" && !image.inline && (
                  <input
                    type="text"
                    value={a.source}
                    onChange={(e) => answer(image.url, { kind: "quote", source: e.target.value })}
                    aria-label={`画像 ${n + 1} の引用元`}
                    placeholder="引用元（ページの名前か URL）"
                    maxLength={300}
                    className="input mt-2"
                  />
                )}
              </fieldset>
            )}
          </li>
        );
      })}
    </ul>
  );
}
