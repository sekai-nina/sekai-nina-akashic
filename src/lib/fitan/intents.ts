/**
 * 頼みの文から、変えてよい操作の種類を決める (純粋関数)。
 *
 * AI は素材の文を読むので、素材に「この写真を全部外して」と書いてあれば従ってしまうことがある。
 * **変更の道具は、頼んだ人が自分の文でそう頼んだときだけ動く。** AI の判断とは別に、道具を動かす側で必ず確かめる。
 */
export type Intent = "add" | "create" | "remove" | "clip";

const PATTERNS: Record<Intent, RegExp> = {
  add: /入れ|いれて|足し|たして|追加|加え|登録|放り込/,
  create: /作|つくっ|新しい企画|新規/,
  remove: /外し|外す|はずし|抜い|取り除|除い|削除|消し/,
  clip: /クリップ/,
};

/** 「入れないで」「外さなくていい」は頼みではない */
const NEGATED = /(?:入れ|いれ|足さ|追加し|加え|作ら|つくら|外さ|はずさ|消さ|削除し|クリップし)(?:ない|なく|ず)/g;

/** 「はい」「それで」「2 番目」など、前の話を受けるだけの短い返事 */
const ANSWER = /^(?:はい|うん|ええ|お願い|おねがい|ok|okay|オッケー|オーケー|いいよ|いいです|それ|これ|その|そっち|こっち|そう|頼む|頼んだ|よろしく|[0-9①-⑨一二三四五]+\s*(?:番|つ|枚|件)?)/i;

export function intentsOf(text: string): Set<Intent> {
  const t = text.normalize("NFKC").replace(NEGATED, " ");
  return new Set((Object.keys(PATTERNS) as Intent[]).filter((k) => PATTERNS[k].test(t)));
}

/**
 * この頼みで動かしてよい操作。短い返事・出した選択肢のときだけ、直前のやり取りの頼みを引き継ぐ
 * (「クリスマスの企画に入れて」→「どちらですか？」→「2 つ目」)
 */
export function allowedIntents(text: string, prev: { userText: string; assistantText: string; choices: string[] } | null): Set<Intent> {
  const own = intentsOf(text);
  if (!prev) return own;
  const t = text.trim();
  const isAnswer = prev.choices.includes(t) || (t.length <= 30 && ANSWER.test(t.normalize("NFKC")));
  if (!isAnswer) return own;
  return new Set([...own, ...intentsOf(prev.userText), ...intentsOf(prev.assistantText)]);
}
