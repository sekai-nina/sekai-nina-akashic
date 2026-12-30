"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { runPush, type PushRunState } from "@/lib/domain/article-push-run";
import { parseImageAnswers, type ImageAnswers } from "@/lib/domain/article-image-stop";
import { parseTalkAllowed, type TalkAllowed } from "@/lib/domain/article-talk-stop";

/**
 * 選んだ dirty な記事を GitHub に 1 コミットで push する (#328)。**admin のみ。**
 * 「内容が同じ」記事 (コミットに載らず未 push の印だけ外す) は画面が `shortIds` に混ぜて送る。
 * `publishShortIds` は画面で選んだ非公開の記事。公開にしてから一緒に送る。
 *
 * 公開リポジトリへの書き込みなので、他の書き込み系 (admin / member) より狭くする。
 * `talkAllowed` は、トークと同じ文があっても「それでも出す」を選んだ記事の印 (前の呼び出しが返した `stops` の `mark`)。
 * `images` は、本文に入れた端末の写真について選んだもの。
 * 認可の失敗は他の Server Action と同じく throw (UI は admin にしかボタンを出さない)。
 * 検査と実行は `runPush` (ふぃたんの確認カードと共用)。
 * GitHub 側の失敗は例外にせず戻り値で返す (画面にそのまま出す)。422 は
 * 「tree を読んでから commit するまでにブランチが進んだ」= 別経路の push と
 * 重なったときなので、読み直して再実行してもらう。
 */
export async function pushArticlesAction(
  subject: string,
  shortIds: string[],
  publishShortIds: string[] = [],
  talkAllowed: TalkAllowed = {},
  images: ImageAnswers = {},
): Promise<PushRunState> {
  const session = await auth();
  if (!session?.user) throw new Error("Unauthorized");
  if (session.user.role !== "admin") throw new Error("Forbidden");
  // 選んだ記事だけ push する (#328)。空なら何もしない (全部 push に化けさせない)
  const valid = (list: string[]) => [
    ...new Set((Array.isArray(list) ? list : []).filter((id) => typeof id === "string" && /^[0-9A-Za-z]{7}$/.test(id))),
  ];
  const publishIds = valid(publishShortIds);
  const ids = [...new Set([...valid(shortIds), ...publishIds])];
  if (!ids.length) return { ok: false, error: "push する記事が選ばれていません" };
  const state = await runPush({ id: session.user.id }, subject, ids, publishIds, undefined, parseTalkAllowed(talkAllowed), parseImageAnswers(images));
  if (state.ok) {
    // 一覧・詳細・この画面の「未 push」表示をまとめて更新する (配下を丸ごと)
    revalidatePath("/articles", "layout");
    if (state.result.published) revalidatePath("/studio", "layout");
  } else if (state.untagged) {
    // 見せたあとでタグが消えた。描き直して、その記事を選べなくする
    revalidatePath("/articles/push");
  }
  return state;
}
