import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TalkBlockedDraft, TalkCopyText } from "./talk-copy";

const copies = [{ text: "写しの所", label: "架空トーク" }];

describe("トークの文の写しの表示", () => {
  it("重なっている所にだけ色と注意書きを付ける", () => {
    const html = renderToStaticMarkup(createElement(TalkCopyText, { text: "前。写しの所。後", copies }));
    expect(html).toMatch(/^<span>前。<\/span><span><mark[^>]*>写しの所<\/mark><span[^>]*>トークの文とほぼ同じです<\/span><\/span><span>。後<\/span>$/);
    expect(renderToStaticMarkup(createElement(TalkCopyText, { text: "自分の文", copies: [] }))).toBe("<span>自分の文</span>");
  });

  it("使わなかった下書きは、入れられないことと理由を出す", () => {
    const html = renderToStaticMarkup(createElement(TalkBlockedDraft, { blocked: { body: "写しの所", copies } }));
    expect(html).toContain("この案は本文に入れられません");
    expect(html).toContain("<mark");
  });
});
