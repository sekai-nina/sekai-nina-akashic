import { splitByTalkCopies, TALK_COPY_MESSAGE, type TalkCopy } from "@/lib/article-workflow/talk-copy";

/** AI の案の文。トークの文とほぼ同じ所に色と注意書きを付ける */
export function TalkCopyText({ text, copies }: { text: string; copies: readonly TalkCopy[] }) {
  return splitByTalkCopies(text, copies).map((part, i) =>
    part.copy ? (
      <span key={i}>
        <mark className="rounded bg-red-100 px-0.5 text-red-900">{part.text}</mark>
        <span className="mx-1 rounded bg-red-600 px-1 py-0.5 font-sans text-[0.72rem] text-white" title={part.copy.label}>
          {TALK_COPY_MESSAGE}
        </span>
      </span>
    ) : (
      <span key={i}>{part.text}</span>
    )
  );
}

/** 写しが残った案は入れられない、という知らせ。`next` は次にすること */
export function TalkCopyAlert({ count, next }: { count: number; next: string }) {
  return (
    <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[0.72rem] text-red-800">
      {TALK_COPY_MESSAGE}（{count} か所。AI に 1 回言い直させても残りました）。この案は本文に入れられません。{next}
    </p>
  );
}

/** 使わなかった AI の下書き (テンプレートで書かせたもの)。どこが重なっているかを見せる */
export function TalkBlockedDraft({ blocked }: { blocked: { body: string; copies: TalkCopy[] } }) {
  return (
    <div className="space-y-1.5">
      <TalkCopyAlert count={blocked.copies.length} next="もう一度書かせるか、手で書いてください" />
      <details className="rounded-md border border-slate-200 bg-white p-2">
        <summary className="cursor-pointer text-[0.72rem] text-slate-600">使わなかった AI の下書き</summary>
        <div className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700">
          <TalkCopyText text={blocked.body} copies={blocked.copies} />
        </div>
      </details>
    </div>
  );
}
