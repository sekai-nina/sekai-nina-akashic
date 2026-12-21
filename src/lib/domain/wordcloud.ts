import { prismaInternal } from "@/lib/db";
import { classificationFilter } from "@/lib/classification";
import { AUTHOR_ROLE_LABEL, NINA_ENTITY_ID } from "@/lib/nina";
import kuromoji from "kuromoji";
import path from "path";

export interface WordFrequency {
  word: string;
  score: number;
}

// 坂井新奈の Entity ID

// ストップワード（助詞・助動詞・一般的すぎる語など）
const STOPWORDS = new Set([
  // 助詞・接続詞
  "の", "に", "は", "を", "た", "が", "で", "て", "と", "し", "れ", "さ",
  "ある", "いる", "する", "なる", "られ", "ない", "よう", "よる",
  "この", "その", "あの", "どの", "ここ", "そこ", "あそこ",
  "これ", "それ", "あれ", "どれ",
  "こと", "もの", "ため", "とき", "ところ",
  "から", "まで", "より", "ほど", "など", "くらい", "ぐらい",
  "でも", "けど", "けれど", "だけ", "しか", "ばかり",
  "そして", "また", "しかし", "でも", "だから", "それで",
  "とても", "すごく", "かなり", "ちょっと", "もう", "まだ", "やっぱり",
  "ちゃん", "さん", "くん", "たち",
  // 一般動詞（基本形）
  "いう", "思う", "行く", "来る", "見る", "出る", "入る", "知る",
  "言う", "聞く", "書く", "読む", "食べる", "飲む", "使う",
  "できる", "なれる", "もらう", "くれる", "あげる",
  // 一般形容詞
  "いい", "良い", "多い", "少ない", "大きい", "小さい", "新しい", "古い",
  // 一般名詞
  "人", "方", "日", "年", "月", "時", "中", "前", "後", "上", "下",
  "今", "私", "僕", "自分", "皆", "みんな", "感じ", "気持ち",
  "本当", "最近", "一番", "全部", "全て", "色々",
]);

// 品詞フィルタ: 名詞、動詞、形容詞の基本形のみ抽出
const ALLOWED_POS = new Set(["名詞", "動詞", "形容詞"]);
const EXCLUDED_POS_DETAIL = new Set([
  "非自立", "代名詞", "接尾", "数", "接続詞的", "助動詞語幹",
]);

// URL / 英語ノイズ除去
const URL_NOISE = new Set([
  "https", "http", "www", "com", "jp", "co", "org", "net", "html",
  "amp", "th", "st", "nd", "rd", "detail", "official", "hinatazaka",
]);

// ユーザー辞書（メンバー名・ニックネーム・グループ用語）
// kuromojiはこれらを正しくトークナイズできないため、事前にマッチさせる
const USER_DICT_ENTRIES = [
  // フルネーム
  "坂井新奈", "佐藤優羽", "大田美月", "松尾桜", "下田衣珠季",
  "蔵盛妃那乃", "宮地すみれ", "片山紗希", "鶴崎仁香", "石塚瑶季",
  "平尾帆夏", "藤嶌果歩", "竹内希来里", "山下葉留花", "正源司陽子",
  "山口陽世", "上村ひなの", "小坂菜緒", "金村美玖", "森本茉莉",
  "清水理央", "渡辺莉奈", "小西夏菜実", "平岡海月", "高井俐香",
  "髙橋未来虹", "大野愛実",
  // ニックネーム
  "にいな", "にぃな", "さとうゆ", "いずきち", "まなみん",
  "にこちゃん", "さきてぃ",
  // グループ用語
  "ひな誕祭", "日向坂", "ミーグリ", "オンラインミーグリ",
];

// ユーザー辞書の正規表現パターン（長い語を先にマッチ）
const USER_DICT_PATTERN = new RegExp(
  USER_DICT_ENTRIES.sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|"),
  "g"
);

// Emoji / 記号除去パターン
const SYMBOL_RE = /[\p{Emoji}\p{S}\p{P}\p{M}\u2500-\u257F\u2580-\u259F]/gu;

let tokenizerPromise: Promise<kuromoji.Tokenizer<kuromoji.IpadicFeatures>> | null = null;

function getTokenizer(): Promise<kuromoji.Tokenizer<kuromoji.IpadicFeatures>> {
  if (!tokenizerPromise) {
    tokenizerPromise = new Promise((resolve, reject) => {
      kuromoji
        .builder({ dicPath: path.join(process.cwd(), "data/kuromoji-dict/") })
        .build((err, tokenizer) => {
          if (err) reject(err);
          else resolve(tokenizer);
        });
    });
  }
  return tokenizerPromise;
}

function extractWords(text: string, tokenizer: kuromoji.Tokenizer<kuromoji.IpadicFeatures>): string[] {
  const words: string[] = [];

  // ユーザー辞書の語を先にマッチして収集
  const userDictMatches = new Set<string>();
  let match: RegExpExecArray | null;
  USER_DICT_PATTERN.lastIndex = 0;
  while ((match = USER_DICT_PATTERN.exec(text)) !== null) {
    userDictMatches.add(match[0]);
    words.push(match[0]);
  }

  // kuromojiでトークナイズ
  const tokens = tokenizer.tokenize(text);

  for (const token of tokens) {
    const pos = token.pos;
    const posDetail = token.pos_detail_1;

    if (!ALLOWED_POS.has(pos)) continue;
    if (EXCLUDED_POS_DETAIL.has(posDetail)) continue;

    // 基本形を使う（活用形の正規化）
    const word = token.basic_form !== "*" ? token.basic_form : token.surface_form;

    // フィルタ
    if (!word || word.length < 2) continue;
    if (STOPWORDS.has(word)) continue;
    if (URL_NOISE.has(word.toLowerCase())) continue;
    if (SYMBOL_RE.test(word)) continue;
    // ユーザー辞書語の部分トークンを除外（例: 「坂井」「新奈」は「坂井新奈」として既に収集済み）
    if (userDictMatches.size > 0) {
      const surface = token.surface_form;
      const isPartOfUserDict = [...userDictMatches].some((ud) => ud.includes(surface) && ud !== surface);
      if (isPartOfUserDict) continue;
    }
    // ひらがなのみで2文字以下は除外
    if (/^[\u3040-\u309F]{1,2}$/.test(word)) continue;
    // ASCII英数のみの短い語を除外（URL断片など）
    if (/^[a-zA-Z0-9]{1,4}$/.test(word)) continue;

    words.push(word);
  }

  return words;
}

/**
 * 坂井新奈のブログテキストからワードクラウドデータを生成する。
 * TF-IDF スコアリング: 新奈のブログに特徴的な語を上位に。
 */
export async function getWordFrequencies(
  limit = 100,
  since?: Date,
  clearance: string = "public",
  until?: Date,
): Promise<WordFrequency[]> {
  const tokenizer = await getTokenizer();

  // 坂井新奈のブログ本文を取得
  // until は含まない (Sekai Nina Archive の締めの時刻)
  const dateFilter = since || until ? { canonicalDate: { ...(since ? { gte: since } : {}), ...(until ? { lt: until } : {}) } } : {};
  // prismaInternal (RLS バイパス) + classificationFilter の明示フィルタで絞る。
  // - 素の prisma だと app.clearance 未設定で無言の 0 件になり、空配列が 200 で返る
  // - withClearance だと本文全走査がインタラクティブトランザクションの 15 秒上限に
  //   近づく (実測 3.6 秒)。text-analysis.ts と同じ方針に揃える。
  const texts = await prismaInternal.assetText.findMany({
    where: {
      textType: { in: ["body", "message_body"] },
      asset: {
        ...classificationFilter(clearance),
        sourceType: "web",
        kind: "text",
        // 本人が書いたものだけ (出ているだけの YouTube・雑誌などを混ぜない)
        entities: { some: { entityId: NINA_ENTITY_ID, roleLabel: AUTHOR_ROLE_LABEL } },
        ...dateFilter,
      },
    },
    select: { content: true, assetId: true },
  });

  if (texts.length === 0) return [];

  // 記事ごとの単語集合（IDF計算用）
  const docCount = new Map<string, Set<string>>(); // word → set of assetIds
  const globalFreq = new Map<string, number>(); // word → total count

  for (const { content, assetId } of texts) {
    const words = extractWords(content, tokenizer);
    const seen = new Set<string>();

    for (const word of words) {
      globalFreq.set(word, (globalFreq.get(word) ?? 0) + 1);

      if (!seen.has(word)) {
        seen.add(word);
        if (!docCount.has(word)) docCount.set(word, new Set());
        docCount.get(word)!.add(assetId);
      }
    }
  }

  // 全記事数
  const totalDocs = new Set(texts.map((t) => t.assetId)).size;

  // TF-IDF スコアリング
  const scored: WordFrequency[] = [];
  for (const [word, tf] of globalFreq) {
    const df = docCount.get(word)?.size ?? 1;
    // 1記事のみに出現する語は除外（ノイズ軽減）
    if (df < 2) continue;
    const idf = Math.log(totalDocs / df);
    const score = tf * idf;
    scored.push({ word, score: Math.round(score * 100) / 100 });
  }

  // スコア降順でソートしてtop N
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
