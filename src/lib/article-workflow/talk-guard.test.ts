import { afterEach, describe, expect, it, vi } from "vitest";
import { ArticleAiError, type GeneratedDraft } from "./llm";
import { draftText, generateWithoutTalkCopies, talkRewritePrompt } from "./talk-guard";

const prompt = { system: ["s"], user: "素材と指示", included: 1, truncated: 0 };
const made = (body: string): GeneratedDraft => ({
  draft: { body, tags: [], title: null, date: null, dateDisplay: null },
  model: "m",
  usage: { inputTokens: 10, cachedInputTokens: 1, outputTokens: 5 },
});
const copy = { text: "写し", label: "トーク" };
const check = async (d: { body: string }) => (d.body.includes("写し") ? [copy] : []);

afterEach(() => vi.restoreAllMocks());

describe("generateWithoutTalkCopies", () => {
  it("写しが無ければ 1 回で終わる", async () => {
    const generate = vi.fn().mockResolvedValue(made("自分の文"));
    const r = await generateWithoutTalkCopies(prompt, "m", check, generate);
    expect(r).toMatchObject({ copies: [], requests: 1 });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("写しがあれば前の案と箇所を渡して言い直させ、費用は合計する", async () => {
    const generate = vi.fn().mockResolvedValueOnce(made("写しの文")).mockResolvedValueOnce(made("自分の文"));
    const r = await generateWithoutTalkCopies(prompt, "m", check, generate);
    expect(r).toMatchObject({ copies: [], requests: 2, usage: { inputTokens: 20, cachedInputTokens: 2, outputTokens: 10 } });
    expect(r.draft.body).toBe("自分の文");
    const second = generate.mock.calls[1][0];
    expect(second.system).toEqual(prompt.system);
    expect(second.user).toContain("素材と指示");
    expect(second.user).toContain("写しの文");
    expect(second.user).toContain("- 写し");
  });

  it("ひとことも確かめ、言い直しに前のひとことを渡す", () => {
    const draft = { ...made("本文").draft, title: "題", hitokoto: "一番は餅巾着" };
    expect([draftText(draft), draftText({ ...draft, title: null, hitokoto: "" })]).toEqual(["題\n本文\n\n一番は餅巾着", "本文"]);
    expect(talkRewritePrompt(prompt, draft, [copy]).user).toContain("hitokoto: 一番は餅巾着");
  });

  it("言い直しは 1 回だけ。残ったら印を付けて返す", async () => {
    const generate = vi.fn().mockResolvedValue(made("写しの文"));
    const r = await generateWithoutTalkCopies(prompt, "m", check, generate);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(r.copies).toEqual([copy]);
  });

  it("言い直しに失敗したら前の案を印つきで返す", async () => {
    const generate = vi.fn().mockResolvedValueOnce(made("写しの文")).mockRejectedValueOnce(new ArticleAiError("混雑"));
    expect(await generateWithoutTalkCopies(prompt, "m", check, generate)).toMatchObject({ copies: [copy], requests: 1 });
  });

  it("確かめられなかったら copies は null (入れさせない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const generate = vi.fn().mockResolvedValue(made("自分の文"));
    const r = await generateWithoutTalkCopies(prompt, "m", () => Promise.reject(new Error("DB")), generate);
    expect(r.copies).toBeNull();
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("時間が残っていなければ言い直させない", async () => {
    vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(260_000);
    const generate = vi.fn().mockResolvedValue(made("写しの文"));
    expect((await generateWithoutTalkCopies(prompt, "m", check, generate)).copies).toEqual([copy]);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
