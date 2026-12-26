import type { ArticleTemplate } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { getTemplate } from "@/lib/article-workflow/templates";
import { EDITORIAL_RULES } from "@/lib/article-workflow/templates/shared";
import { metaText, needsShape, shapeText } from "./shape";

vi.mock("@/lib/db", () => ({}));

const KEYS: ArticleTemplate[] = ["item", "outing", "attribute", "quote_situational", "quote_blog", "meetgreet", "live"];

describe("テンプレートの形", () => {
  it.each(KEYS)("%s: 形があり、作業台の決まりと重なる所は落ちている", (key) => {
    const def = getTemplate(key)!;
    const text = shapeText(def, null);
    expect(text).toMatch(/の形/);
    expect(text).not.toContain("JSON で返す");
    expect(text).not.toContain(EDITORIAL_RULES);
    if (def.needsAi) {
      expect(text).toContain("## 見本");
      expect(text.length).toBeLessThan(def.defaultRules.length * 0.75);
    }
  });
  it.each(["item", "outing", "attribute", "quote_situational"] as const)("%s: タグ・時期の決め方だけを取り出す", (key) => {
    const text = metaText(getTemplate(key)!, null);
    expect(text).toContain("- tags:");
    expect(text).toContain("dateDisplay");
    expect(text).not.toMatch(/JSON|- body:|## /);
  });
  it("設定画面で直した書き方は、1 字も変えずに渡す", () => {
    const custom = `わたしの書き方\n${EDITORIAL_RULES}\n## 出力\nJSON で返す\n## 見本\nx`;
    expect(shapeText(getTemplate("item")!, custom)).toBe(custom);
  });
});

it("書く・整える・足す頼みには形を渡し、言葉だけの直しには渡さない", () => {
  for (const t of ["書いて", "メモを整えて", "このメモを直して", "ほかにも言ってた？ 足して書いて", "見出しを直して", "テンプレートの形にして", "② に続けて書いて", "はい", "全部書き直して", "冒頭の文を直して", "1番好きな食べ物の話も入れて", "2番目でお願い", "もう少し読みやすく"]) expect(needsShape(t), t).toBe(true);
  for (const t of ["② はもっと短く", "③はもっとくわしく", "3番を直して", "選んだ所を短くして", "誤字を直して", "文章を短くして", "語尾をやわらかくして", "2 行目は消して"]) expect(needsShape(t), t).toBe(false);
});
