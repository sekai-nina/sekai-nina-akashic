import { describe, expect, it } from "vitest";
import { meetGreetLead } from "@/lib/meetgreet/article";
import { LIVE_TEMPLATE, MEETGREET_TEMPLATE, selectableTemplates } from "./index";
import { TALK_RULE, aiSystemPrompt } from "./shared";

/** 記事の本文での呼び名は「トーク」。"Talk" は出典の題・発行元のデータの値だけ */
describe("本文での呼び名は「トーク」", () => {
  it("ミーグリの冒頭の文", () => {
    for (const format of ["online", "real"] as const) {
      expect(meetGreetLead({ date: "2026-11-08", format })).toContain("後日のブログやトークでその様子を振り返っている。");
    }
  });

  it("テンプレートの書き方と見本に「Talk」が無い", () => {
    for (const t of [MEETGREET_TEMPLATE, LIVE_TEMPLATE, ...selectableTemplates()]) {
      const rules = t.needsAi ? t.defaultRules : t.shape;
      expect(rules, t.key).toBeTruthy();
      expect(rules, t.key).not.toContain("Talk");
    }
  });

  it("ルール文を画面で差し替えても、「Talk」と書かない決まりが付く", () => {
    const system = aiSystemPrompt("既定", { rules: "ブログやTalkでの言及をもとにまとめる", tagVocabulary: [], existingTitles: [] }).join("\n");
    expect(system).toContain(TALK_RULE);
    expect(TALK_RULE).toContain("「Talk」と書かない");
    // 組み込みは既存の行が変わると案ごと捨てるので、既存の「Talk」は直させない
    expect(TALK_RULE).toContain("既存の行は、「Talk」とあってもそのまま残す");
  });
});
