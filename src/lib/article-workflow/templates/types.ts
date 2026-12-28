/**
 * 記事テンプレートの定義 (#169 / #170)。
 *
 * テンプレートは「ドシエの素材 → 記事」の組み立て方で、`ArticleTemplate` (Prisma enum) ごとに
 * 1 つ。DB に触らない純粋関数だけを持ち、domain 層 (`src/lib/domain/article-generate.ts`) が
 * 素材の読み込み・保存・追記を共通に受け持つ。
 */

import { hitokotoFromAi } from "@/lib/articles/hitokoto";
import type { ArticleTemplate, ArticleType, PlaceCertainty } from "@prisma/client";
import * as z from "zod";
import type { AppendLayout } from "@/lib/meetgreet/append";
import type { ArticleAssetInput, RenderedArticle } from "../render";
import type { PlaceCardChoice } from "../place-cards";
import type { TalkCopy } from "../talk-copy";

/** 器を持たないテンプレートの組み立てに渡す、ドシエの素材 */
export interface DossierRenderInput {
  dossier: { id: string; title: string; updatedAt: string; itemCount: number };
  /** asset_ref のアイテム (機密で落としたものは含まない。同じアセットは 1 件にまとめ済み) */
  assets: ArticleAssetInput[];
  /** external_link の X の URL (ドシエの並び順) */
  reports: string[];
  /** external_link の TikTok の URL (video ID 付きに解決済み) */
  tiktoks: string[];
  /** external_link のうち TikTok 以外の URL (X も含む)。物の記事の購入リンクになる */
  links?: DossierLink[];
  /** ドシエの「サムネ」(external_image) の URL。キャプション「サムネ」が無ければ先頭の画像 */
  thumbnailUrl: string | null;
  /**
   * 場所候補 (`DossierPlaceCandidate`、ドシエの並び順)。おでかけ記事の `locations` になる。
   * `placeId` があれば聖地に昇格済み (frontmatter は `place_id` だけ)、無ければ座標をインラインで持つ
   */
  places: DossierPlace[];
  /** 場所のカードについて、画面で見せたもの・人が外したもの。無ければすべて自動で入れる */
  placeCards?: PlaceCardChoice;
  /**
   * 聖地に昇格済みの場所候補の Place ID (非公開の聖地も含む)。記事の ArticlePlace になる (#283)。
   * 非公開の聖地の名前・座標は `places` に入らないので、ここには ID しか無い
   */
  linkedPlaceIds?: string[];
  /** `linkedPlaceIds` の聖地ごとの確度・理由 (企画の候補に付けたもの、#333)。無い聖地は確定 */
  placeCertainties?: Record<string, PlaceVisitCertainty>;
  /** published_at / synced_at に入れる JST の今日 */
  today: string;
}

/** 訪問の確度と理由 (#333)。企画の候補 → 記事の ArticlePlace に引き継ぐ */
export interface PlaceVisitCertainty {
  certainty: PlaceCertainty;
  certaintyNote: string;
}

export interface DossierLink {
  url: string;
  /** アイテムのキャプション。組み立ての前にリンク先のページのタイトルで埋める。取れなければ空 */
  caption: string;
}

export interface DossierPlace {
  name: string;
  placeId: string | null;
  lat: number | null;
  lng: number | null;
  address: string | null;
  googleMapsUrl: string | null;
  note: string;
}

/**
 * AI が書いた下書き (#171)。テンプレートが必要な項目だけ使う (スナップは title / date を使わない)。
 * プレビューが返し、画面が保存に渡す (保存で生成し直すと別の文になり指紋が合わないため)。
 *
 * **この zod スキーマが唯一の定義。** Claude の Structured Output (`zodOutputFormat`)、
 * REST / Server Action の入力検証、TS の型 (`AiDraft`) がすべてここから出る。
 * 上限は記事編集と同じ桁 (スナップは数百字なので十分)。生成側は `clampAiDraft` で収める
 */
export const AiDraftSchema = z
  .object({
    body: z.string().max(20_000),
    tags: z.array(z.string().max(100)).max(10),
    /** ドシエタイトルと違うタイトルを提案するとき (quote_situational が使う) */
    title: z.string().max(200).nullable(),
    /** "YYYY-MM-DD" (outing / quote_situational が使う) */
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    dateDisplay: z.string().max(100).nullable(),
    /** スナップのひとこと。"" = なし (短くすると誤解になる)、無い・null = 書いていない (前の控えには無い) */
    hitokoto: z.string().max(100).nullish(),
  })
  .strict();

/** Claude に返させる形。ひとことはスナップの下書きだけで聞く (`AiPrompt.hitokotoRule`)。長さは `clampAiDraft` で見る (長くても本文を捨てない) */
export const AiDraftOutput = AiDraftSchema.omit({ hitokoto: true });
export const AiDraftWithHitokotoOutput = AiDraftOutput.extend({ hitokoto: z.string() });

export type AiDraft = z.infer<typeof AiDraftSchema>;

/** 暦に実在する "YYYY-MM-DD" か (2025-13-45 を通さない。`createArticle` が後で弾いて払った生成を捨てないように) */
function isRealDate(value: string): boolean {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** 制御文字を除く (タイトルは記事の path と frontmatter に出る。`createArticle` と同じ扱い) */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/** モデルの返答を上限に収め、path になるタイトルを正規化する (プレビューで通ったものが保存で弾かれないように) */
export function clampAiDraft(raw: {
  body: string;
  tags: string[];
  title: string | null;
  date: string | null;
  dateDisplay: string | null;
  /** AI の答え (「なし」も) */
  hitokoto?: string | null;
}): AiDraft {
  const title = raw.title?.normalize("NFC").replace(CONTROL_CHARS, "").trim().slice(0, 200) || null;
  return {
    body: raw.body.slice(0, 20_000),
    tags: raw.tags.map((t) => t.trim().slice(0, 100)).filter((t) => t.length > 0).slice(0, 10),
    title,
    date: raw.date && isRealDate(raw.date) ? raw.date : null,
    dateDisplay: raw.dateDisplay ? raw.dateDisplay.trim().slice(0, 100) || null : null,
    ...(raw.hitokoto == null ? {} : { hitokoto: hitokotoFromAi(raw.hitokoto) }),
  };
}

/** プロンプトに入れる、素材以外の文脈 */
export interface AiContext {
  /** 既存記事のタイトル (wikilink はこの中にだけ張らせる。下書きは除く) */
  existingTitles: string[];
  /** 既存記事のタグ (使用頻度順)。tags はここから選ばせる */
  tagVocabulary: string[];
  /**
   * 画面 (`/admin/article-prompts`) で直したルール文。null / 空ならテンプレートの `defaultRules`。
   * システムプロンプトの前半 (役割・本文の形・鉄則・出力・見本) を丸ごと差し替える
   */
  rules?: string | null;
}

export interface AiPrompt {
  /**
   * 毎回同じ部分。**前から順にキャッシュの区切りにする** (`cache_control`)。
   * 鉄則・見本 (滅多に変わらない) と語彙 (記事を保存すると変わる) を分けておくと、
   * 語彙が変わっても前半のキャッシュは残る
   */
  system: string[];
  /**
   * ひとことの決まり。あれば `system` の後ろに足し、本文と同じ返事でひとことも書かせる。
   * `system` に混ぜない (組み込みの AI は `system` だけを使い、ひとことを聞かない)
   */
  hitokotoRule?: string;
  /** 素材 (毎回変わる) */
  user: string;
  /** 素材に入れた出典の数 (本文・抜粋・キャプションのどれかがあるもの) */
  included: number;
  /** 本文を切った出典の数 */
  truncated: number;
}

export interface AiUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

/** AI の状態 (画面に出す) */
export interface ArticleAiStatus {
  /** generated: 今回書いた / given: 画面から受け取った下書きを使った / unavailable: 使えなかった (骨組みだけ) */
  status: "generated" | "given" | "unavailable";
  model: string | null;
  /** unavailable の理由 (画面に出してよい文言) */
  reason: string | null;
  /** 素材に入れた出典の数 / 本文を切った出典の数 */
  included: number;
  truncated: number;
  usage: AiUsage | null;
  /** 今回の分の費用 (単価表に無ければ null) */
  costUsd: number | null;
  /**
   * 言い直してもトークの文の写しが残ったので使わなかった下書き (`status` は unavailable、`aiDraft` は null)。
   * 画面がどこが重なっているかを見せる。null は無し
   */
  talkBlocked: { body: string; copies: TalkCopy[] } | null;
}

interface ArticleTemplateBase {
  key: ArticleTemplate;
  /** 記事の type (= path の先頭ディレクトリ) */
  articleType: ArticleType;
  /** 追記の章の置き方 (`planAppend`) */
  appendLayout: AppendLayout;
  /**
   * 追記のたびに frontmatter で作り直す `frontmatterExtra` のキー (ライブの `live:` など、機械が持つブロック)。
   * `dossier` (スナップショット) は常に作り直す。ここに無いキー (`meetgreet:` / `locations`) は
   * 新規作成時のまま (人が直しうるので触らない)
   */
  refreshExtraOnAppend?: string[];
  /**
   * ドシエの素材から記事を組み立てる。
   * **器 (MeetGreet / Live) を持つテンプレートは null** で、器側の関数
   * (`buildMeetGreetArticle` 等) が開催日などの構造化メタと合わせて組む。
   *
   * `needsAi` のテンプレートは `draft` を受け取る: AI の下書きなら差し込み、
   * **null なら AI が使えなかった**ので本文はプレースホルダ (骨組みだけ。人が後で書く)
   */
  render: ((input: DossierRenderInput, draft?: AiDraft | null) => RenderedArticle) | null;
}

/** 本文を AI が書くか (#171)。書くテンプレートは必ずプロンプトを持ち、新規作成を draft で保存する */
export type ArticleTemplateDef = ArticleTemplateBase &
  (
    | {
        needsAi: true;
        prompt: (input: DossierRenderInput, context: AiContext) => AiPrompt;
        /** 組み込みのルール文 (システムプロンプトの前半)。画面で直していなければこれを使う */
        defaultRules: string;
      }
    | {
        needsAi: false;
        prompt?: undefined;
        defaultRules?: undefined;
        /** 記事の形と、人が書く所・機械が作る所 (ふぃたんが本文を直すときに渡す。`lib/fitan/shape.ts`) */
        shape: string;
      }
  );
