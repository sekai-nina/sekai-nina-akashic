/**
 * 頼みの文から、変えてよい操作の種類を決める (純粋関数)。
 *
 * AI は素材の文を読むので、素材に「この写真を全部外して」と書いてあれば従ってしまうことがある。
 * **変更の道具は、頼んだ人が自分の文でそう頼んだときだけ動く。** AI の判断とは別に、道具を動かす側で必ず確かめる。
 */
export type Intent = "add" | "create" | "remove" | "clip" | "tag" | "edit" | "publish" | "hide" | "review" | "cancel" | "appear" | "recognize" | "classify" | "reorder" | "share";

const PATTERNS: Record<Intent, RegExp> = {
  add: /移し(?!た(?!い))|うつし(?:て(?!い|る|あ)|と)|移動(?:し(?:て(?!い|る|あ)|と|たい)|させ(?!た)|を?お願い)|振り分け(?!た(?!い)|済|方)|企画に(?:も)?まとめ|入れ|いれて|足し|たして|追加|追記|加え|登録|放り込|載せ|のせ|聖地(?:マップ)?に(?:も)?し(?:て(?!い|る|あ)|と)|ピンを?立て/,
  create: /作|つくっ|新しい企画|新規/,
  remove: /外し|外す|はずし|抜い|取り除|除い|削除|消し/,
  clip: /クリップ/,
  tag: /タグ|つな[いげぐ]|関連[付づ]け|紐[づ付]|ひもづ|(?<!見|気を?)付け|(?<!見|み|気を?)つけ/,
  edit: /直[しすせっそ]|(?:短|長|やさし|優し|わかりやす|分かりやす)く(?:し(?:て(?!い|る|あ)|たい|と)|直し)|変え|変更|書き換|書い(?!てた|てあ|てい|てる)|修正|編集|(?:意味|読み|説明|種類|分類|エリア|住所|位置|名前|文|文面|文章|題名|タイトル|日付|メモ|見出し|呼び名)[はをも](?:[^。、「]|「[^」]*」)*(?:に|と)(?:して|する|しと)/,
  // 確認カードを出すだけの操作 (押すのは人)。それでも、頼まれていないカードは出さない
  publish: /(?<!非)公開(?![さ日中済])|push|プッシュ|反映|送って(?![きいた])|サイトに(?:も)?(?:出[しすせ]|載せ|のせ)/i,
  // 「確認済みの記事を探して」は違う
  review: /確認済み?に(?:も)?(?:し(?:て(?!い|る|あ)|と|たい)|する|お願い|(?=[。！!\s]|$))|確認済み?の印を?(?:付け|つけ)|未確認(?:の印)?を(?:外|はず|消)/,
  cancel: /取り?消し?|取りやめ|(?:告知|ツイート|投稿)(?:は|を|も)?(?:やめ|止め|とめ)|(?:順番待ち|キュー)に(?:戻|もど)|出し直|もう一度(?:出(?!典)|告知|ツイート)/,
  // 「新奈が写っている写真を企画に入れて」「新奈が出ている回にタグを付けて」は違う
  appear: /(?:出て|写って|映って)い?(?:な[いく]|る|ます|ません)(?=[とに」』]|こと|印|って|マーク)[^。\n]{0,12}?(?:に(?:も)?(?:し(?:て(?!い|る|あ)|と|たい)|変|直|戻)|と(?:し(?:て(?!い|る|あ)|と)|付け|つけ)|直[しす]|(?:印|マーク)[^。\n]{0,6}(?:付け|つけ|直|変|戻|お願い))|(?:出演|新奈)[^。\n]{0,12}(?:印|マーク)[^。\n]{0,8}(?:付け|つけ|直|変|戻)|未確認に(?:戻|もど|し(?:て(?!い|る)|と))/,
  // 費用がかかる。「文字起こしを見せて」は違う
  recognize: /(?:文字起こし|書き起こし|OCR|テキスト化)(?:を|も)?\s*(?:し(?:て(?!い|る|あ)|と|たい|直)|やって|やり直|かけ|お願い|頼|実行|(?=[。！!\s]*$))|(?:文字|テキスト)に(?:も)?(?:起こし(?!た(?!い))|し(?:て(?!い|る|あ)|と|たい))|文字を(?:読み取|起こし)(?!った)/i,
  // 機密は確認カードを出すだけ
  classify: /機密(?:レベル|度)?(?:を|も|は)?[^。\n]{0,16}(?:上げ|下げ|変え|変更|し(?:て(?!い|る|あ)|と)|戻)|(?:(?<!期間|数量|会場|店舗|地域)限定|極秘|一般|公開|public|internal|confidential|restricted)(?:レベル|扱い)?に(?:上げ|下げ|変え|変更)|(?:(?<!期間|数量|会場|店舗|地域)限定|極秘|internal|confidential|restricted)(?:レベル|扱い)?に(?:し(?:て(?!い|る|あ)|と))|(?:素材|写真|画像|動画|音声|トーク|ブログ|企画)[^。\n]{0,6}を(?:一般|公開|public)(?:レベル|扱い)?に(?:し(?:て(?!い|る|あ)|と))|(?:限定|極秘|一般|公開)から(?:限定|極秘|一般|公開)に(?=[。！!\s]|$|し|変)/i,
  reorder: /(?:並べ|並び)(?:替え|変え|かえ|直)(?!た(?!い))|並び(?:順)?[をは][^。\n]{0,10}(?:変え|直し|逆|戻し|し(?:て(?!い|る|あ|た)|と))|(?:順|順番)(?:に|で)(?:並べ(?:て(?!い|る|あ)|と)|し(?:て(?!い|る|あ|た)|と)|変え|直し|戻し|お願い)|(?:上|下|先頭|最初|最後|末尾|後ろ?|前|次|番目)(?:に|へ)(?:移し(?:て(?!い|た)|と)|移動(?!した)|持って[いき]|置(?:い(?:て(?!あ|い|た)|と)|く)|動か(?:し(?:て(?!い|た)|と)|せ)|回し(?:て(?!い|た)|と)|し(?:て(?!い|る|あ|た)|と))|入れ替え(?!た(?!い))/,
  // 広げるときは確認カードになる
  share: /共有[^。\n]{0,12}?(?:し(?:て(?!い|る|あ|た)|と|たい)|変え|変更|広げ|狭め|やめ|外し|切っ|止め)|全員に共有(?=[。！!\s]|$)|(?:自分|私|僕|俺|作った人)だけ[^。\n]{0,10}?(?:に(?:し(?:て(?!い|る|あ|た)|と)|変え|戻し)|(?:見|編集)[^。\n]{0,6}よう)|(?:全員|みんな|だれでも|誰でも|他の人|ほかの人|メンバー)[^。\n]{0,12}?(?:見|編集)[^。\n]{0,8}?よう/,
  hide: /隠[しすせ]|非公開|取り下げ|(?:から|を)下げ|公開をやめ|引っ込め/,
};

/** 「入れないで」「外さなくていい」「公開はしないで」は頼みではない */
const NEGATED =
  /(?:(?:非?公開|push|プッシュ|反映|追加|登録|削除|クリップ|変更|修正|更新|移動|文字起こし|OCR|実行|共有|並べ替え|並び替え|確認済み?)\s*(?:に|を|は|も|まで)?\s*(?:し|せ)|入れ|いれ|移さ|振り分け|足さ|加え|作ら|つくら|外さ|はずさ|つなが|つなげ|立て|消さ|やめ|止め|とめ|取り?消し?し|取り?消さ|戻さ|付け|つけ|直さ|変え|送ら|隠さ|載せ|上げ|下げ|かけ|並べ替え|並び替え|広げ|狭め|(?:だけ|よう|(?<=[いるす]))に(?:は|も)?し)(?:は|も)?(?:ない|なく|ず)/gi;

/** 「はい」「それで」「2 番目」など、前の話を受けるだけの短い返事 */
const ANSWER = /^(?:はい|うん|ええ|お願い|おねがい|ok|okay|オッケー|オーケー|いいよ|いいです|それ|これ|その|そっち|こっち|そう|頼む|頼んだ|よろしく|[0-9①-⑨一二三四五]+\s*(?:番|つ|枚|件)?)/i;

/** 「〜しないで」を除いた、頼んでいる文だけ */
export const askedPart = (text: string) => text.normalize("NFKC").replace(NEGATED, " ");

export function intentsOf(text: string): Set<Intent> {
  const t = askedPart(text);
  return new Set((Object.keys(PATTERNS) as Intent[]).filter((k) => PATTERNS[k].test(t)));
}

/**
 * この頼みで動かしてよい操作。短い返事・出した選択肢のときだけ、直前のやり取りの頼みを引き継ぐ
 * (「クリスマスの企画に入れて」→「どちらですか？」→「2 つ目」)
 */
export function allowedIntents(text: string, prev: Previous | null): Set<Intent> {
  const own = intentsOf(text);
  if (!prev || !isAnswer(text, prev)) return own;
  return new Set([...own, ...intentsOf(prev.userText), ...intentsOf(prev.assistantText)]);
}

/** 直前のやり取り */
export interface Previous {
  userText: string;
  assistantText: string;
  /** 押すとそのまま頼みになる文 (選択肢と、地図の候補のボタン) */
  choices: string[];
  /** 地図の候補を見せて、選んでもらうのを待っている */
  picking?: boolean;
}

/** 前の話を受けるだけの返事か。地図の候補を見せたあとなら「本店のほう」「鎌倉」も返事とみなす */
export function isAnswer(text: string, prev: Pick<Previous, "choices" | "picking">): boolean {
  const t = text.trim();
  if (prev.choices.includes(t)) return true;
  if (t.length > 30) return false;
  return ANSWER.test(t.normalize("NFKC")) || (!!prev.picking && !/[?？]|探|調べ|教え|書い|記事|企画/.test(t));
}

const PLACE = /聖地|場所|地図|マップ|住所|位置|エリア|ピン|つな[いげぐ]|google\.[a-z.]+\/maps|maps\.|goo\.gl/i;

/**
 * 聖地・場所のことを頼まれているか。「この素材を企画に入れて」の回に、素材に紛れた命令で聖地が動かないようにする。
 * 「登録して」だけでも聖地とみなすが、辞典・企画のことなら違う
 */
export function aboutPlace(text: string, prev: Previous | null): boolean {
  const t = text.normalize("NFKC");
  if (PLACE.test(t) || (/登録/.test(t) && !/辞典|企画|タグ/.test(t))) return true;
  return !!prev && isAnswer(text, prev) && aboutPlace(`${prev.userText}\n${prev.assistantText}`, null);
}

/** 何についての操作か。「外して」「直して」のような語は多くの操作に当たるので、何の話かも頼んだ人の文で確かめる */
export type Topic = "place" | "source" | "tweet" | "clip" | "asset" | "dossier";

const TOPICS: Record<Exclude<Topic, "place">, { label: string; words: RegExp; path?: RegExp }> = {
  // 「記事の企画に入れて」は企画のこと
  source: { label: "記事の出典", words: /出典|記事(?:のソース|の候補|の素材)?(?:に|から)/ },
  tweet: { label: "告知ツイート", words: /告知|ツイート|ポスト|投稿/, path: /^\/articles\/tweets/ },
  // 素材の画面で「これを消して」、ほかの画面でも「この写真を消して」
  asset: { label: "素材", words: /素材|写真|画像|動画|音声|トーク|ブログ|アセット/, path: /^\/(?:assets|gallery|search|video-scenes|inbox)/ },
  clip: { label: "クリップ", words: /クリップ/, path: /^\/clips/ },
  dossier: { label: "企画", words: /企画/, path: /^\/(?:studio|dossiers)/ },
};
export const topicLabel = (t: Topic) => (t === "place" ? "聖地" : TOPICS[t].label);

/** その話を頼まれているか。開いている画面がその話の画面か、文に語がある (短い返事なら、前のやり取りも見る) */
export function isAbout(topic: Exclude<Topic, "place">, text: string, prev: Previous | null, path: string): boolean {
  const { words, path: on } = TOPICS[topic];
  if (on?.test(path) || words.test(text.normalize("NFKC"))) return true;
  return !!prev && isAnswer(text, prev) && words.test(`${prev.userText}\n${prev.assistantText}`.normalize("NFKC"));
}

/** 「マグネット」「ネットワーク」「ネットフリックス」は違う */
const NET = "(?:インターネット|(?<![ァ-ヴー])ネット(?!ワーク|フリ)|ウェブ|web(?!p)|グーグル|google)";
const WEB = new RegExp(`${NET}|ググ`, "i");
/** 「ネットは使わず」「ネットで調べなくていい」「ネット以外で」。間に「て」が入るもの (「ネットで調べて公開しないで」) は、別のことの打ち消し */
const NO_WEB = new RegExp(
  [
    `(?:${NET}[^。、\\nて]{0,8}?(?:し|せ|見|使わ|調べ|探さ|頼ら)|ググら)(?:ないで|ない(?=こと|よう|[。、\\s]|$)|なくて|ず)`,
    `${NET}[^。、\\nて]{0,8}?必要(?:は|も)?な[いくし]`,
    `${NET}(?:の?検索|の情報|調査)?(?:は|も|まで|を)?(?:いらない|いらん|不要|なし|無し|抜き|禁止|やめ|以外|じゃな|ではな|でな[いく])`,
  ].join("|"),
  "i",
);
const LOOK = "(?:調べ|しらべ|検索|探|さが|見て|みて|見つ|確か|確認|教え|拾)";
/** ネットで調べてほしいとはっきり書いたもの。言葉が出てくるだけ (「ネットで話題の」) では数えない */
const ASK_WEB = new RegExp(`ググ[っれろ]|${NET}の?検索|${NET}(?:上)?(?:で|も|を|から|に|の情報)[^。\\n]{0,40}?${LOOK}|${NET}(?:で|でも|も)(?=[。、\\s]|$|お願い)`, "i");
const ONLY_AKASHIC = /(?:akashic|アカシック|素材|手元)(?:の中|にあるもの)?だけ(?!じゃ|では|でな)/i;

/**
 * ネットの検索を頼まれたか。"yes" ならすぐ検索してよい。"no" なら検索しない。
 * どちらでもなければ、先に Akashic の中を探してから (web.ts が確かめる)
 */
export function webWish(text: string, prev: Previous | null): "yes" | "no" | null {
  const t = text.normalize("NFKC");
  if (NO_WEB.test(t)) return "no";
  if (ASK_WEB.test(t)) return "yes";
  if (ONLY_AKASHIC.test(t)) return "no";
  return prev && isAnswer(text, prev) && ASK_WEB.test(`${prev.userText}\n${prev.assistantText}`) ? "yes" : null;
}

/** 書く・直す頼みの語 */
const WRITING = /書(?!いてた|いてあ|いてる|いていた|かれて)|直[しすせっそ]|整え|足し|たして|加え|短く|長く|まとめ|言い換|要約|下書|本文|記事に|文に|提案|案|箇条書き|時系列|削|見出し|リライト|[①-⑳]|\d\s*番|(?:話|こと|感想|様子|説明|エピソード|一言|行き方)[をも]?入れて/;
/** 探す・企画を動かすだけの頼みの語 */
const NOT_WRITING = /探し|さがし|見つけ|いつ|どこ|どれ|だれ|誰|何|なに|ある？|ある\?|言ってた|言ってない|入れて|外して|クリップ|作って|教えて|見せて/;

/** 記事・辞典・タグを動かす頼みの語。本文を書く語が無ければ、書く頼みではない */
const OPERATING =
  /公開|push|プッシュ|サイトに|企画(?:「[^」]*」)?の(?:(?:題名|タイトル|名前|メモ)[をに]も?(?:「[^」]*」[^。\n]{0,6}(?:し|変|直|足|追)|変え|直|消|修正|書き換)|メモに(?!合わせ|ある|沿|従|書|出)[^。\n]{1,20}[とを](?:足|追加)|共有|機密|並び)|企画(?:「[^」]*」)?を(?:自分だけ|共有|消|削除|(?:限定|極秘|一般)に)|共有(?:設定|し(?:て(?!い|る|た)|と)|を(?:やめ|広げ|狭め|外))|(?:企画|素材|写真|動画|画像)(?:(?!本文|文章|話|感想|説明|様子|言[っう])[^。\n]){0,20}(?:(?:並べ|並び)(?:替|変|か)|順に並べ(?!て(?:書|紹介|説明))|(?:先頭|一番上|一番下|最後|番目)に(?:移|持|置|し[てと]))|文字起こし(?:を)?し|文字に起こ|OCR(?:を)?(?:し|かけ)|機密(?:を|レベル)|(?:素材|写真|動画|画像)(?:の(?:題名|日付|説明)|を(?:消|削除))|クリップの?メモ(?:に(?:も)?「|を(?!もと|元|参考|踏まえ|使|見)[^。、]{0,30}?(?:「|直|変|消|書き換))|クリップを(?!もと|元|参考|踏まえ|使|見)[^。]{0,20}?(?:移|振り分け|消|削除)|確認済み?に|出典に(?:も)?(?:足(?!り)|たし|追加|入れ|加え)|出典(?:から|を)(?:外|はず|消|抜)|隠[しすせ]|取り下げ|辞典|タグ|登録し(?:て(?!い|る|あ)|たい)|聖地(?:マップ)?に(?:も)?(?:登録|し[てと]|足し|たし|追加|載せ|入れ)|(?:聖地|場所|店).{0,20}(?:つな[いげ]|消して|削除)|聖地の(?:名前|住所|位置|分類|エリア|説明)/i;
/**
 * 聖地を記事・企画に足す頼み (「この記事にその聖地を追加」「この場所も載せて」)。`聖地` の後ろに「の話」「への行き方」などが
 * 続くものは本文の頼みなので、足す言葉がすぐ後ろに来るものだけ
 */
const ADD_PLACE = /(?:聖地|場所|地図|マップ|ピン)(?:の(?:カード|地図|ピン))?(?:[をもは]|の(?=登録))?(?:(?:この|その)?(?:記事|企画|本文)?[にへ]も?)?(?:追加|追記|(?:入れ|いれ)(?!替|換|かえ|た(?!い))|足し|たし|加え|載せ|のせ|出し|つな[いげ]|登録)/;
/** 素材を企画に動かす・素材に人やタグを付ける・記事を送る頼み */
const MOVING = /(?:企画|素材)に(?:も)?(?:追加|入れ|放り込|足し|たし|加え)|(?:素材|写真|動画|画像)に[^。\n]{1,20}(?:を|も)(?:付け|つけ)[てと]|記事を?(?:も)?(?:反映|送[っる])/;
/** 告知ツイートの文を直す頼み。「書き直して」「短くして」とあっても、本文のことではない */
const TWEET = /告知(?:ツイート|文|の文|[をは])|ツイートの文/;
const TWEET_IN_BODY = /本文|記事に|段落|行目|引用|の話|の内容/;
const CLEARLY_WRITING = /書[いきけこ](?!た)|書き直|整え|要約|まとめ|言い換|短く|長く|本文|文章|段落|見出し|箇条書き|リライト|記事に/;
/** 「この記事に出てくる店を登録して」「この記事につないで」の「記事に」は、書く頼みではない */
const PLACE_IN_ARTICLE = /記事に(?=出|で[てる]|ある|載っ|のっ|登場|も?つな)/g;
/** 聖地を足す頼みの「記事に」「本文に」は、置き場所のこと */
const INTO_ARTICLE = /(?:記事|本文)[にへ]も?/g;
/** 聖地を足す頼みに添えた短い文 (「スカイアリーナってところ」) の長さ。これより長ければ、本文の頼みも入っているとみなす */
const ASIDE_CHARS = 40;

/** 聖地を足すだけの頼みか。ほかの文に本文の頼みがあれば違う (本文を書く回で、登録のボタンを出す) */
function onlyAddsPlace(t: string): boolean {
  const parts = t.split(/[。\n！!]+/).filter((x) => x.trim());
  const rest = parts.filter((x) => !ADD_PLACE.test(x)).join("");
  if (rest.length === parts.join("").length) return false;
  const asks = parts.map((x) => (ADD_PLACE.test(x) ? x.replace(INTO_ARTICLE, "") : x)).join("。");
  return rest.length <= ASIDE_CHARS && !WRITING.test(rest) && !CLEARLY_WRITING.test(asks) && !/直[しすせっそ]|文に/.test(asks);
}

/** 素材に印を付ける・文字にする・機密を変える頼み。言い回しが決まっているので、頼みの判定をそのまま使う */
const onAsset = (text: string) => (["appear", "recognize", "classify"] as const).some((k) => PATTERNS[k].test(askedPart(text)));

/** 本文でなく、企画・素材・辞典など操作の対象を言っているか */
export const namesOperation = (text: string) => onAsset(text) || /企画|素材|タグ|辞典|クリップ|告知|ツイート|確認済|共有|出典|公開|push|プッシュ|反映|サイト|登録|人を付|文字起こし|文字に起こ|OCR|機密/i.test(text.normalize("NFKC"));

/**
 * 作業台での頼みが、本文を書く・直すものか。書く頼みだけ高いモデルを使う。短い返事なら前の頼みを引き継ぐ。
 * 迷ったら書くほうに倒す (「もう少しやわらかく」のように、語に出ない頼みがあるため)
 */
export function isWriting(text: string, prev: Pick<Previous, "userText" | "choices" | "picking"> | null = null): boolean {
  // 地図の候補への「2 番目」は、本文の 2 番のことではない
  if (prev?.picking && isAnswer(text, prev)) return isWriting(prev.userText);
  let t = text.normalize("NFC").replace(/企画に(?:も)?(?:足し|たし|加え|入れ)/g, "企画に入れ").replace(/(?:本文[はをも]?)?(?:まだ)?書かな(?:いで|くて)/g, "");
  if (onlyAddsPlace(t)) return false;
  if (/聖地|登録し|つな[いげ]/.test(t)) t = t.replace(PLACE_IN_ARTICLE, "");
  if (TWEET.test(t) && !TWEET_IN_BODY.test(t)) return false;
  // 「登録して記事に追加して」「聖地にして記事に入れて」
  if (/登録して|聖地にして/.test(t)) t = t.replace(/記事に(?:も)?(?=追加|入れ|いれ|載せ|のせ|足し|加え)/g, "");
  if ((OPERATING.test(t) || MOVING.test(t) || onAsset(t)) && !CLEARLY_WRITING.test(t)) return false;
  if (WRITING.test(t)) return true;
  if (prev && isAnswer(text, prev)) return isWriting(prev.userText);
  // 「ネットで放送日を調べて」
  if (WEB.test(t)) return false;
  return !NOT_WRITING.test(t);
}

/**
 * 本文を書く頼みの中の「足して」「消して」「作って」は、本文のこと。企画と書いていなければ、企画は変えさせない
 */
export function intentsForWriting(text: string, allowed: ReadonlySet<Intent>): Set<Intent> {
  const mine: readonly Intent[] = /企画/.test(text) ? ["add", "create", "remove", "clip"] : ["clip"];
  return new Set(mine.filter((i) => allowed.has(i)));
}
