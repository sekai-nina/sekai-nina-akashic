import { describe, expect, it } from "vitest";

import {
  auditFootnotes,
  footnoteNoAt,
  footnoteSafeInsertPos,
  footnoteRefsInBody,
  paragraphsCiting,
  parseBodySegments,
  unreferencedSourceIds,
  wikiLinkTargetsInBody,
} from "./footnotes";

const NO_LINKS = new Map<string, string>();
const split = (body: string, known: Set<number>) => parseBodySegments(body, known, NO_LINKS);

describe("footnoteRefsInBody", () => {
  it("出現順・重複なしで拾う", () => {
    expect(footnoteRefsInBody("A^[2] B^[1] C^[2]")).toEqual([2, 1]);
  });

  it("脚注が無ければ空", () => {
    expect(footnoteRefsInBody("脚注のない本文")).toEqual([]);
  });

  it("2 桁以上も拾う", () => {
    expect(footnoteRefsInBody("A^[13]")).toEqual([13]);
  });

  it("似た記法を誤検出しない", () => {
    // 配列の添字や単なる括弧を脚注と誤認しない
    expect(footnoteRefsInBody("arr[1] ^[a] ^[] x")).toEqual([]);
  });
});

describe("parseBodySegments (脚注)", () => {
  it("本文を素のテキストと脚注に分ける", () => {
    expect(split("前^[1]後", new Set([1]))).toEqual([
      { kind: "text", text: "前" },
      { kind: "footnote", num: 1, known: true, at: null },
      { kind: "text", text: "後" },
    ]);
  });

  it("対応する出典が無い脚注に印を付ける", () => {
    expect(split("x^[9]", new Set([1]))).toEqual([
      { kind: "text", text: "x" },
      { kind: "footnote", num: 9, known: false, at: null },
    ]);
  });

  it("脚注が先頭・末尾でも欠けない", () => {
    expect(split("^[1]", new Set([1]))).toEqual([
      { kind: "footnote", num: 1, known: true, at: null },
    ]);
  });

  it("分解しても元の本文に戻せる", () => {
    const body = "- 口をすぼめる^[1]\n\t- 肩を組む^[2]^[3]\n";
    const joined = split(body, new Set([1, 2, 3]))
      .map((s) => {
        if (s.kind === "text") return s.text;
        if (s.kind === "footnote") return `^[${s.num}]`;
        return `[[${s.label}]]`;
      })
      .join("");
    expect(joined).toBe(body);
  });
});

describe("auditFootnotes", () => {
  it("対応が取れていれば何も出さない", () => {
    expect(auditFootnotes("A^[1] B^[2]", [1, 2])).toMatchObject({
      missingSources: [],
      unreferenced: [],
    });
  });

  it("本文が存在しない出典を指していたら出す", () => {
    expect(auditFootnotes("A^[3]", [1]).missingSources).toEqual([3]);
  });

  it("どこからも参照されていない出典を出す", () => {
    expect(auditFootnotes("A^[1]", [1, 2, 3]).unreferenced).toEqual([2, 3]);
  });

  it("番号の無い出典は未参照として数えない", () => {
    // akashic 側で足した紐づけは frontmatter の source[] に載らないので
    // 本文から参照されていなくて当然
    expect(auditFootnotes("A^[1]", [1, null, null]).unreferenced).toEqual([]);
  });

  it("本文に脚注が 1 つも無ければ未参照を出さない", () => {
    // 記事全体がその出典から来ている形 (quote 記事はほぼこれ)。
    // ここを出すと 76 本が警告だらけになり、本物の取りこぼし 11 本が埋もれる
    expect(auditFootnotes("引用だけの本文", [1]).unreferenced).toEqual([]);
  });

  it("脚注を使っている記事なら未参照を出す", () => {
    expect(auditFootnotes("A^[1]", [1, 2]).unreferenced).toEqual([2]);
  });

  it("同じ番号の出典が重複していても 1 件として扱う", () => {
    expect(auditFootnotes("A^[1]", [1, 1]).unreferenced).toEqual([]);
  });
});

describe("記事間リンク", () => {
  const links = new Map([["お披露目での自己紹介", "abc1234"]]);

  it("[[タイトル]] を解決してリンクにする", () => {
    expect(parseBodySegments("初出は[[お披露目での自己紹介]]である", new Set(), links)).toEqual([
      { kind: "text", text: "初出は" },
      { kind: "link", label: "お披露目での自己紹介", shortId: "abc1234" },
      { kind: "text", text: "である" },
    ]);
  });

  it("[[タイトル|表示名]] は表示名を使う", () => {
    expect(parseBodySegments("[[お披露目での自己紹介|あの日]]", new Set(), links)).toEqual([
      { kind: "link", label: "あの日", shortId: "abc1234" },
    ]);
  });

  it("解決できないリンクはそのまま出す", () => {
    expect(parseBodySegments("[[存在しない記事]]", new Set(), links)).toEqual([
      { kind: "deadLink", label: "存在しない記事", target: "存在しない記事" },
    ]);
  });

  it("脚注と記事間リンクが混在しても位置順に分解する", () => {
    const segs = parseBodySegments("A^[1]B[[お披露目での自己紹介]]C", new Set([1]), links);
    expect(segs.map((s) => s.kind)).toEqual(["text", "footnote", "text", "link", "text"]);
  });

  it("wikiLinkTargetsInBody は出現順・重複なしで返す", () => {
    expect(wikiLinkTargetsInBody("[[B]] [[A]] [[B]]")).toEqual(["B", "A"]);
  });

  it("[[3]] は脚注の書き間違いとして拾う", () => {
    // 実データで 1 記事 6 箇所。その記事の「未参照の出典」の正体がこれだった
    const r = auditFootnotes("A[[3]]B[[4]]", [3, 4]);
    expect(r.numericWikiLinks).toEqual([3, 4]);
    // 書き間違いを参照とみなすので未参照にはしない
    expect(r.unreferenced).toEqual([]);
  });

  it("解決できないリンクを列挙する", () => {
    const r = auditFootnotes("[[ある記事]] [[ない記事]]", [], new Set(["ある記事"]));
    expect(r.brokenLinks).toEqual(["ない記事"]);
  });
});

describe("Obsidian のエスケープされたパイプ", () => {
  const links = new Map([["ハリー・ポッターが好き", "abc1234"]]);

  it("テーブル内の [[題\\|表示]] を解決する", () => {
    // Obsidian は Markdown テーブル内で | を \| にエスケープする。
    // 宛先の末尾に \ が残ると実在する記事に解決できず、偽の broken 警告になる
    const segs = parseBodySegments("| [[ハリー・ポッターが好き\\|ハリー・ポッター]] |", new Set(), links);
    expect(segs).toContainEqual({ kind: "link", label: "ハリー・ポッター", shortId: "abc1234" });
  });

  it("エスケープされていても broken 扱いにしない", () => {
    const r = auditFootnotes("[[ハリー・ポッターが好き\\|ハリー・ポッター]]", [], new Set(["ハリー・ポッターが好き"]));
    expect(r.brokenLinks).toEqual([]);
  });
});

describe("paragraphsCiting", () => {
  it("脚注を含む段落だけを、マーカーを外して返す", () => {
    const body = "導入。\n\n髪を切った^[1]。\n\n別の話^[2]。";
    expect(paragraphsCiting(body, 1)).toEqual(["髪を切った。"]);
  });

  it("番号の前方一致で誤ヒットしない", () => {
    expect(paragraphsCiting("A^[1]\n\nB^[12]", 1)).toEqual(["A"]);
    expect(paragraphsCiting("A^[1]\n\nB^[12]", 12)).toEqual(["B"]);
  });

  it("同じ番号を 2 段落が参照していれば両方返す", () => {
    expect(paragraphsCiting("A^[3]\n\nB^[3]", 3)).toEqual(["A", "B"]);
  });

  it("wikilink・強調・見出し・リンク・画像を読める文にする", () => {
    const body = "## 見出し^[1]\n\n- **太字**と[[記事|表示]]と[リンク](http://x)と![img](http://y)^[1]";
    expect(paragraphsCiting(body, 1)).toEqual(["見出し", "太字と表示とリンクと"]);
  });

  it("表の行も 1 段落として拾う", () => {
    const body = "| 項目 | 値 |\n|---|---|\n| 身長 | 160^[4] |";
    expect(paragraphsCiting(body, 4)).toEqual(["項目 値\n身長 160"]);
  });

  it("脚注の直後に数字が続いても拾う", () => {
    expect(paragraphsCiting("2023年^[1]12月に更新", 1)).toEqual(["2023年12月に更新"]);
  });

  it("CRLF の本文でも段落に分かれる", () => {
    expect(paragraphsCiting("a\r\n\r\nb^[1]\r\n\r\nc", 1)).toEqual(["b"]);
  });

  it("無ければ空", () => {
    expect(paragraphsCiting("本文", 1)).toEqual([]);
  });
});

describe("unreferencedSourceIds", () => {
  const src = (id: string, sourceNo: number | null, url: string | null = null) => ({ id, sourceNo, url });

  it("本文の ^[n] に無い番号の出典だけを選ぶ", () => {
    const body = "冒頭^[1]。\n\n次^[3]。";
    expect(unreferencedSourceIds(body, [src("a", 1), src("b", 2), src("c", 3), src("d", 4)])).toEqual(["b", "d"]);
  });

  it("本文に脚注が 1 つも無い記事では何も選ばない (記事全体が出典から来ている形)", () => {
    expect(unreferencedSourceIds("脚注の無い本文", [src("a", 1), src("b", 2)])).toEqual([]);
  });

  it("番号の無い出典は選ばない", () => {
    expect(unreferencedSourceIds("本文^[1]", [src("a", 1), src("b", null)])).toEqual([]);
  });

  it("書き間違いの [[n]] も参照とみなす", () => {
    expect(unreferencedSourceIds("本文^[1] と [[2]]", [src("a", 1), src("b", 2)])).toEqual([]);
  });

  it("出典の URL が本文に書かれていれば参照とみなす", () => {
    const body = "本文^[1]\n\n![](https://x.com/aaa/status/111)";
    expect(
      unreferencedSourceIds(body, [src("a", 1), src("b", 2, "https://x.com/aaa/status/111"), src("c", 3, "https://example.com/z")]),
    ).toEqual(["c"]);
  });

  it("^[1] が ^[12] の参照に化けない", () => {
    expect(unreferencedSourceIds("本文^[12]", [src("a", 1), src("b", 12)])).toEqual(["a"]);
  });
});

describe("footnoteNoAt", () => {
  const line = "栗ごはん^[1]と焼き芋^[12]。";
  it("^[n] の上・直後のカーソルで番号を返す", () => {
    expect(footnoteNoAt(line, line.indexOf("^[1]"))).toBe(1);
    expect(footnoteNoAt(line, line.indexOf("^[1]") + 4)).toBe(1);
    expect(footnoteNoAt(line, line.indexOf("^[12]") + 2)).toBe(12);
  });
  it("^[n] の外では null", () => {
    expect(footnoteNoAt(line, 0)).toBeNull();
    expect(footnoteNoAt("脚注なし", 2)).toBeNull();
  });
});

describe("footnoteSafeInsertPos", () => {
  const line = "a^[2]、b^[13]";
  it("^[n] の内側なら直後へ出す", () => {
    expect(footnoteSafeInsertPos(line, 3)).toBe(5);
    expect(footnoteSafeInsertPos(line, 10)).toBe(12);
  });
  it("両端と外はそのまま", () => {
    expect(footnoteSafeInsertPos(line, 1)).toBe(1);
    expect(footnoteSafeInsertPos(line, 5)).toBe(5);
    expect(footnoteSafeInsertPos(line, 6)).toBe(6);
  });
});

describe("時刻つきの脚注 ^[n@27:39]", () => {
  it("番号は同じ出典として数え、時刻を出典ごとに集める", async () => {
    const { footnoteTimesInBody, stripFootnoteTimes, renumberFootnotes, parseFootnoteTime, footnoteMark } = await import("./footnotes");
    const body = "a^[3@27:39] b^[3@28:24] c^[3] d^[3@27:39] e^[5@1:02:03]";
    expect(footnoteRefsInBody(body)).toEqual([3, 5]);
    expect(Object.fromEntries(footnoteTimesInBody(body))).toEqual({ 3: [1659, 1704], 5: [3723] });
    expect(stripFootnoteTimes(body)).toBe("a^[3] b^[3] c^[3] d^[3] e^[5]");
    expect(renumberFootnotes(body, (n) => (n === 3 ? 7 : n === 5 ? null : undefined))).toBe("a^[7@27:39] b^[7@28:24] c^[7] d^[7@27:39] e");
    expect(parseFootnoteTime("27:61")).toBeNull();
    expect(footnoteMark(4, 75)).toBe("^[4@1:15]");
    expect(footnoteMark(4)).toBe("^[4]");
  });
  it("段落・カーソル位置・監査も時刻つきを同じ番号として扱う", () => {
    expect(paragraphsCiting("言った^[2@1:00]\n\n別^[12]", 2)).toEqual(["言った"]);
    expect(footnoteNoAt("x^[4@12:34]y", 5)).toBe(4);
    expect(auditFootnotes("x^[4@12:34]", [4]).missingSources).toEqual([]);
  });
});

describe("push の時刻つき脚注 (ARTICLE_FOOTNOTE_TIMES)", () => {
  const raw = "---\ntitle: t\ntype: fact\ndate: 2026-12-22\ntags: []\nsource:\n  - id: 3\n    label: 動画\n    url: https://www.youtube.com/watch?v=XD0RAZz2BcE\n---\n\n言った^[3@27:39]\n";
  it("既定 (サイトが未対応) は ^[n] に戻して書く。1 なら時刻ごと書く", async () => {
    const { roundtrip } = await import("./roundtrip");
    const prev = process.env.ARTICLE_FOOTNOTE_TIMES;
    try {
      delete process.env.ARTICLE_FOOTNOTE_TIMES;
      expect(roundtrip(raw)).toContain("言った^[3]\n");
      process.env.ARTICLE_FOOTNOTE_TIMES = "1";
      expect(roundtrip(raw)).toContain("言った^[3@27:39]\n");
    } finally {
      if (prev === undefined) delete process.env.ARTICLE_FOOTNOTE_TIMES;
      else process.env.ARTICLE_FOOTNOTE_TIMES = prev;
    }
  });
});
