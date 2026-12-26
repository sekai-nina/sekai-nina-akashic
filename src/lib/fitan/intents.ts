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
  if (!prev || !isAnswer(text, prev.choices)) return own;
  return new Set([...own, ...intentsOf(prev.userText), ...intentsOf(prev.assistantText)]);
}

function isAnswer(text: string, choices: readonly string[]): boolean {
  const t = text.trim();
  return choices.includes(t) || (t.length <= 30 && ANSWER.test(t.normalize("NFKC")));
}

/** 書く・直す頼みの語 */
const WRITING = /書(?!いてた|いてあ|いてる|いていた|かれて)|直[しすせっそ]|整え|足し|たして|加え|短く|長く|まとめ|言い換|要約|下書|本文|記事に|文に|提案|案|箇条書き|時系列|削|見出し|リライト|[①-⑳]|\d\s*番/;
/** 探す・企画を動かすだけの頼みの語 */
const NOT_WRITING = /探し|さがし|見つけ|いつ|どこ|どれ|だれ|誰|何|なに|ある？|ある\?|言ってた|言ってない|入れて|外して|クリップ|作って|教えて|見せて/;

/**
 * 作業台での頼みが、本文を書く・直すものか。書く頼みだけ高いモデルを使う。短い返事なら前の頼みを引き継ぐ。
 * 迷ったら書くほうに倒す (「もう少しやわらかく」のように、語に出ない頼みがあるため)
 */
export function isWriting(text: string, prev: { userText: string; choices: string[] } | null = null): boolean {
  const t = text.normalize("NFC").replace(/企画に(?:も)?(?:足し|たし|加え|入れ)/g, "企画に入れ").replace(/(?:本文[はをも]?)?(?:まだ)?書かな(?:いで|くて)/g, "");
  if (WRITING.test(t)) return true;
  if (prev && isAnswer(text, prev.choices)) return isWriting(prev.userText);
  return !NOT_WRITING.test(t);
}

/**
 * 本文を書く頼みの中の「足して」「消して」「作って」は、本文のこと。企画と書いていなければ、企画は変えさせない
 */
export function intentsForWriting(text: string, allowed: ReadonlySet<Intent>): Set<Intent> {
  return /企画/.test(text) ? new Set(allowed) : new Set([...allowed].filter((i) => i === "clip"));
}
