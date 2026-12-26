import { findTalkCopies } from "@/lib/domain/talk-copy";
import { copiedFromPage } from "@/lib/fitan/proposal";
import { OpError, type OpContext } from "./define";

/** AI が書いた文 (辞典の意味・聖地の説明) に、この会話で読んだトークの文・ネットのページの文が写っていれば断る。頼んだ人が自分で書いた文は数えない */
export async function assertNoCopy(ctx: OpContext, label: string, text: string | undefined) {
  if (!text || ctx.confirmed) return;
  const copies = await findTalkCopies(ctx.user, text, { assetIds: [...ctx.seen.assets.keys()].slice(-100), baseline: ctx.request });
  if (copies.length) throw new OpError(`${label}の文に、トークの文とほぼ同じ所があります。トークの文は写せないので、自分の言葉で書き直してください`);
  if (copiedFromPage(text, [...ctx.seen.web.values()].flatMap((p) => p.quotes), ctx.request)) {
    throw new OpError(`${label}の文に、ネットのページの文とほぼ同じ所があります。自分の言葉で短く書き直してください`);
  }
}
