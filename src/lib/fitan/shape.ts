import type { ArticleTemplateDef } from "@/lib/article-workflow/templates";
import { EDITORIAL_RULES } from "@/lib/article-workflow/templates/shared";

/**
 * 本文を書く頼みに渡す、テンプレートの形 (冒頭の文・章立て・箇条書き・引用の置き方)。純粋関数。
 *
 * オーナーが設定画面 (`/admin/article-prompts`) で直した書き方は、そのまま全部渡す。
 * 組み込みの書き方からは、`STUDIO_PROMPT` にもある鉄則と、記事の自動生成だけが使う JSON の返し方を落とす (半分ほどになる)。
 */
export function shapeText(def: ArticleTemplateDef, custom: string | null): string {
  if (!def.needsAi) return def.shape;
  return custom ?? def.defaultRules.replace(EDITORIAL_RULES, "").replace(/^## 出力\n[\s\S]*?(?=^## )/m, "").replace(/\n{3,}/g, "\n\n");
}

/** 形にかかわる頼みの語。あれば必ず渡す */
const SHAPING = /書いて|書き足|書き加|書き直|書き出し|本文|冒頭|順番|入れて|整え|記事|テンプレ|形に|形式|構成|(?<!文)章|見出し|箇条書き|まとめ|下書|メモ|全体|足し|たして|加え|追加|続き|仕上げ|清書|リライト/;
/** 言葉だけを直す頼みの語 */
const TOUCH_UP = /短く|長く|縮め|くわしく|詳しく|言い換|やわらか|柔らか|かたく|語尾|誤字|脱字|表記|漢字|ひらがな|削|消し|消す|直[しすせ]|戻し/;
/** 「② を」「3番を」 */
const POINTED = /[①-⑳㉑-㊿]|\d\s*番\s*[をはのがに]/;

/** 形を渡す頼みか。「② をもっと短く」「誤字を直して」のような言葉だけの直しには渡さない (毎回の費用を増やさない)。迷ったら渡す */
export function needsShape(text: string): boolean {
  const t = text.normalize("NFC");
  return SHAPING.test(t) || !(TOUCH_UP.test(t) || POINTED.test(t));
}
