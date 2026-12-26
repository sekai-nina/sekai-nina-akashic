import { describe, expect, it } from "vitest";
import type { AssistAdapter } from "@/app/(main)/studio/[dossierId]/ai-assist";
import type { Proposal } from "@/lib/fitan/proposal";
import { insertAll, insertProposal } from "./insert-proposal";

/** 本文 1 つと、出典の番号を順に振るだけのエディタ */
function editor(start: string) {
  let body = start;
  const urls: (string | null | undefined)[] = [];
  const nos = new Map<string, number>();
  const adapter: AssistAdapter = {
    getBody: () => body,
    getSelection: () => ({ from: body.length, to: body.length, text: "" }),
    replace(from, to, text) {
      body = body.slice(0, from) + text + body.slice(to);
      return true;
    },
    citations: () => [],
    async resolve(used) {
      return new Map(
        used.map((u) => {
          urls.push(u.url);
          const key = u.assetId ?? u.url!;
          if (!nos.has(key)) nos.set(key, nos.size + 1);
          return [u.no, u.at === undefined ? nos.get(key)! : `${nos.get(key)}@1:00`];
        }),
      );
    },
  };
  return { get: () => adapter, body: () => body, set: (b: string) => (body = b), urls };
}

const p = (n: number, over: Partial<Proposal>): Proposal => ({ n, kind: "insert", line: 0, original: "", anchor: null, text: `文${n}^[1]`, sources: [{ no: 1, assetId: `a${n}`, label: "x" }], check: null, copies: [], state: "open", ...over });

describe("案を本文に入れる", () => {
  it("残りを番号の順に全部入れる。出典の番号は記事の番号になる", async () => {
    const e = editor("");
    const all = [p(1, {}), p(2, { text: "## 章\n\n- い^[1]" }), p(3, { text: "- ろ^[1]", sources: [{ no: 1, assetId: "a1", label: "x" }] })];
    const done: number[] = [];
    expect(await insertAll(e.get, all, [3, 1, 2], (n) => done.push(n))).toEqual([]);
    expect(done).toEqual([1, 2, 3]);
    expect(e.body()).toBe("文1^[1]\n\n## 章\n\n- い^[2]\n- ろ^[1]");
  });

  it("トークの写しが残った案・行が変わった案・決めた案は飛ばし、理由を返す", async () => {
    const e = editor("い\nろ");
    const all = [
      p(1, { copies: [{ text: "x" } as never] }),
      p(2, { copies: null }),
      p(3, { kind: "replace", line: 1, original: "変わる前", text: "x" , sources: [] }),
      p(4, { state: "skipped" }),
      p(5, { kind: "replace", line: 2, original: "ろ", text: "ろ直し", sources: [] }),
    ];
    const done: number[] = [];
    const errors = await insertAll(e.get, all, [1, 2, 3, 4, 5], (n) => done.push(n));
    expect(done).toEqual([5]);
    expect(errors.map((x) => x[0])).toEqual(["①", "②", "③"]);
    expect(e.body()).toBe("い\nろ直し");
  });

  it("出典を足している間に本文が変わったら入れない", async () => {
    const e = editor("い");
    const resolve = e.get().resolve;
    e.get().resolve = async (u) => {
      e.set("別の文");
      return resolve(u);
    };
    expect(await insertProposal(e.get, p(1, { kind: "replace", line: 1, original: "い" }), [])).toMatchObject({ ok: false });
    expect(e.body()).toBe("別の文");
  });

  it("動画の出典は時刻なしの URL で作り、時刻は脚注が持つ", async () => {
    const e = editor("");
    await insertProposal(e.get, p(1, { sources: [{ no: 1, assetId: "v", label: "x", at: 60, url: "https://www.youtube.com/watch?v=abcdefghijk&t=60s" }] }), []);
    expect(e.urls).toEqual(["https://www.youtube.com/watch?v=abcdefghijk"]);
    expect(e.body()).toBe("文1^[1@1:00]");
  });
});
