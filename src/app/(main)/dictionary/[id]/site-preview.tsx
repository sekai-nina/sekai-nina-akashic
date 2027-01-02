"use client";

import type { DictionaryKind } from "@prisma/client";
import { layoutSenses, senseMark, type Sense } from "@/lib/dictionary/senses";
import { frequencyLevel } from "@/lib/dictionary/text";
import type { ChosenExample } from "@/lib/domain/dictionary";
import { dictionaryKindLabel, formatDate } from "@/lib/utils";
import { formatTime } from "@/lib/video/watch";

/**
 * サイトの項目ページのだいたいの見え方。書きかけの値と、いま選んである使用例で組む。
 * 使用例の分け方は API と同じ `layoutSenses`。トークの使用例は、サイトと同じくここにも出さない
 */
export function SitePreview({
  form,
  examples,
  total,
}: {
  form: { headword: string; reading: string; readingUnconfirmed: boolean; kind: DictionaryKind | null; partOfSpeech: string; meaning: string; moreSenses: Sense[]; supplement: string };
  examples: ChosenExample[];
  total: number;
}) {
  const shown = examples.filter((x) => x.kind !== "talk");
  const { senses, supplement } = layoutSenses(form, shown, (x) => x.senseId);
  const kind = dictionaryKindLabel(form.kind);
  const level = total > 0 ? frequencyLevel(total) : 0;
  const reading = form.reading.trim();
  return (
    <div>
      <p className="mb-2 text-xs text-slate-500">書きかけの内容もそのまま出ます (保存はされません)。文字の大きさや色は、サイトと少し違います</p>
      <article aria-label="サイトでの見え方" className="rounded-lg border border-slate-200 bg-[#f8f7f4] p-4 leading-relaxed text-[#2d4a52]">
        <header className="border-b-[3px] border-double border-slate-300 pb-3">
          <p className="break-all font-serif text-3xl font-bold">{form.headword}</p>
          {(form.readingUnconfirmed || (reading && reading !== form.headword)) && (
            <p className={`text-base opacity-80 ${reading ? "-ml-1.5" : ""}`}>
              {reading && `【${reading}】`}{form.readingUnconfirmed && <span className="text-xs">読みは未確認</span>}
            </p>
          )}
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs opacity-80">
            {form.partOfSpeech.trim() && <span>{form.partOfSpeech}</span>}
            {kind && kind !== form.partOfSpeech.trim() && <span>{kind}</span>}
            {level > 0 ? (
              <span className="inline-flex gap-0.5" role="img" aria-label={`よく使う度 5 のうち ${level}`}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <i key={n} className={`h-2 w-2 rounded-full border border-[#9b59b6] ${n <= level ? "bg-[#9b59b6]" : ""}`} />
                ))}
              </span>
            ) : (
              <span>回数の記録なし</span>
            )}
          </p>
        </header>
        {senses.length === 0 ? (
          <>
            <p className="py-6 text-center text-xs opacity-70">まだ意味が書かれていません</p>
            <Examples items={shown} />
          </>
        ) : (
          <ol className="mt-4 space-y-5">
            {senses.map((s, i) => (
              <li key={i} className="flex gap-2">
                {senses.length > 1 && <b className="font-semibold">{senseMark(i + 1)}</b>}
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-wrap text-base">
                    <Linked text={s.text} />
                  </p>
                  <Examples items={s.examples} />
                </div>
              </li>
            ))}
          </ol>
        )}
        {supplement && (
          <div className="mt-5 flex gap-3 border-t border-slate-200 pt-3">
            <span className="shrink-0 pt-0.5 text-xs font-bold opacity-80">補説</span>
            <div className="min-w-0 flex-1">
              <p className="whitespace-pre-wrap">
                <Linked text={supplement.text} />
              </p>
              <Examples items={supplement.examples} />
            </div>
          </div>
        )}
      </article>
      {shown.length < examples.length && <p className="mt-2 text-xs text-slate-500">トークの使用例 {examples.length - shown.length} 件は、サイトに出ないので入っていません</p>}
    </div>
  );
}

function Examples({ items }: { items: ChosenExample[] }) {
  if (!items.length) return null;
  return (
    <ul aria-label="用例" className="mt-2 space-y-2">
      {items.map((x) => (
        <li key={x.id}>
          <p className="break-words">「{x.text}」</p>
          <p className="text-xs opacity-80">
            {[x.at && formatDate(x.at), x.kind === "blog" ? `ブログ「${x.title}」` : x.kind === "video" ? `動画「${x.title || "動画"}」▶ ${formatTime(x.sec ?? 0)}` : x.title].filter(Boolean).join(" · ")}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** `[[語]]` / `[[語|見せる文字]]` はサイトで項目へのリンクになる */
function Linked({ text }: { text: string }) {
  return text.split(/(\[\[[^\]]+\]\])/g).map((part, i) => {
    const m = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/.exec(part);
    return m ? (
      <span key={i} className="text-[#3d7a73] underline">
        {m[2] ?? m[1]}
      </span>
    ) : (
      part
    );
  });
}
