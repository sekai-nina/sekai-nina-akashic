import { lensApiGone } from "@/lib/coverage/gone";

/** 観点ごとのチェックの読み取り互換は #253 で終了。素材の一覧は「見返す」(/look-back) を使う。 */
export async function GET(request: Request) {
  return lensApiGone(request, "read");
}
