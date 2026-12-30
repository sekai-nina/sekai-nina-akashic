/**
 * 同じ中身 (SHA256) のファイルがもう一度送られたとき、既存の素材に入れる日付。
 *
 * 題は最初の取り込みのまま変えないので、日付も最初のものを残す。上書きすると、同じ画像を
 * 後日もう一度送ったトークで「題は 7/21 なのに日付は 7/22」になり、記事の出典にもその日付が載る。
 * 2 回目の日付は `SourceRecord.publishedAt` に残る。日付の無い素材だけ、ここで埋める。
 * 日付を直したいときは PATCH /assets/{id} を使う
 */
export function duplicateDate(existing: { canonicalDate: Date | null }, incoming: string | null | undefined): { canonicalDate?: Date } {
  return !existing.canonicalDate && incoming ? { canonicalDate: new Date(incoming) } : {};
}
