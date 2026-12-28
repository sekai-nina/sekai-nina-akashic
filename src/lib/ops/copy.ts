import { withSession } from "@/lib/db";
import { findTalkCopies } from "@/lib/domain/talk-copy";
import { readStats } from "@/lib/domain/dictionary";
import { copiedFromPage } from "@/lib/fitan/proposal";
import { OpError, type OpContext } from "./define";

/** この会話で見た辞典の項目に出ているトークの素材。文だけが AI に渡り、素材そのものは見ていないことがある */
async function talksInWords(ctx: OpContext): Promise<string[]> {
  const ids = [...ctx.seen.words.keys()].slice(-20);
  if (!ids.length) return [];
  const words = await withSession(ctx.user, (tx) => tx.dictionaryEntry.findMany({ where: { id: { in: ids } }, select: { stats: true, examples: { where: { manual: false }, select: { assetId: true } } } }));
  return words.flatMap((w) => [
    ...w.examples.flatMap((x) => x.assetId ?? []),
    ...readStats(w.stats).occurrences.filter((o) => o.src !== "blog").map((o) => o.assetId),
  ]);
}

/** AI が書いた文 (辞典の意味・聖地の説明) に、この会話で読んだトークの文・ネットのページの文が写っていれば断る。頼んだ人が自分で書いた文は数えない */
export async function assertNoCopy(ctx: OpContext, label: string, text: string | undefined) {
  if (!text || ctx.confirmed) return;
  const copies = await findTalkCopies(ctx.user, text, { assetIds: [...[...ctx.seen.assets.keys()].slice(-100), ...(await talksInWords(ctx))], baseline: ctx.request });
  if (copies.length) throw new OpError(`${label}の文に、トークの文とほぼ同じ所があります。トークの文は写せないので、自分の言葉で書き直してください`);
  if (copiedFromPage(text, [...ctx.seen.web.values()].flatMap((p) => p.quotes), ctx.request)) {
    throw new OpError(`${label}の文に、ネットのページの文とほぼ同じ所があります。自分の言葉で短く書き直してください`);
  }
}
