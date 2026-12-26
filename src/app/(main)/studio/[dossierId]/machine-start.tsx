"use client";

import type { ArticleTemplate } from "@prisma/client";
import type { GuideFacts } from "@/lib/article-workflow/shape-guide";
import { AskFitan, useCanAskFitan } from "./ask-entry";
import { KeptDraft } from "./kept-draft";
import { ShapeGuide } from "./shape-guide";

/**
 * 本文を Akashic が組む種類 (ミーグリ・ライブ・言葉（ブログ）) の、記事を作る前。
 * 形と足りない準備を見せる。本文はまだ無いので、書くのは下の「記事を作る」のあと
 */
export function MachineStart({ dossierId, title, template, facts }: { dossierId: string; title: string; template: ArticleTemplate; facts: GuideFacts }) {
  const canAsk = useCanAskFitan();
  return (
    <>
      <KeptDraft dossierId={dossierId} />
      {canAsk && (
        <AskFitan template={template} title={title} body="" materials={facts.materials} preset={facts.materials ? "この企画に合いそうで、まだ入っていない素材を探して" : undefined} />
      )}
      <div data-editor-box className="rounded border border-slate-200 bg-white pt-2">
        <ShapeGuide dossierId={dossierId} template={template} body="" facts={facts} onPress={null} />
      </div>
      <p className="text-xs text-slate-600">灰色の行は、記事を作るときに Akashic が入れます。揃ったら、下で記事を作ります。</p>
    </>
  );
}
