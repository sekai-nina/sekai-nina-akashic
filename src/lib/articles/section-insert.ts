/**
 * 本文の決まった章 (`## 本人の感想（ブログより）`・`## ファンによるミーグリレポ` など) の末尾に
 * 1 かたまりを差し込む位置と文字列を求める (作業台の「感想」「レポ」タブ。DB に触らない純粋関数)。
 *
 * - 章があれば、その章の最後の空でない行の後ろに `\n\n<block>` を入れる (章の区切りは次の `## `)
 * - 章が無ければ、`before` のうち本文にある最初の見出しの前に、見出し・導入文ごと作る。どれも無ければ末尾
 */
export interface SectionSpec {
  /** `## …` の見出し行そのもの */
  heading: string;
  /** 章を新しく作るときに見出しの下に置く導入文 */
  lead?: string;
  /** 章を新しく作るとき、この見出しのどれかより前に置く (記事の章の順を保つ) */
  before?: string[];
}

export interface SectionInsertion {
  /** 差し込む位置 (本文の先頭からの文字数) */
  pos: number;
  text: string;
}

export function insertIntoSection(body: string, spec: SectionSpec, block: string): SectionInsertion {
  const lines = body.split("\n");
  const offsets: number[] = [];
  let acc = 0;
  for (const line of lines) {
    offsets.push(acc);
    acc += line.length + 1;
  }
  const lineEnd = (i: number) => offsets[i] + lines[i].length;
  const h = lines.findIndex((l) => l.trim() === spec.heading.trim());
  if (h !== -1) {
    let end = lines.length;
    for (let i = h + 1; i < lines.length; i++) {
      if (/^## /.test(lines[i])) {
        end = i;
        break;
      }
    }
    let last = h;
    for (let i = end - 1; i > h; i--) {
      if (lines[i].trim() !== "") {
        last = i;
        break;
      }
    }
    return { pos: lineEnd(last), text: `\n\n${block}` };
  }
  const section = [spec.heading, "", ...(spec.lead ? [spec.lead, ""] : []), block].join("\n");
  for (const b of spec.before ?? []) {
    const i = lines.findIndex((l) => l.trim() === b.trim());
    if (i !== -1) return { pos: offsets[i], text: `${section}\n\n` };
  }
  const trimmed = body.replace(/\s+$/, "");
  return { pos: trimmed.length, text: `${trimmed ? "\n\n" : ""}${section}${trimmed.length === body.length ? "\n" : ""}` };
}

/** 本文にこの X のポストの埋め込みがあるか (`![](…/status/<id>)` / `![rep](…)`) */
export function hasTweetEmbed(body: string, tweetId: string): boolean {
  return new RegExp(`!\\[(?:rep)?\\]\\(https://(?:x|twitter)\\.com/[^)\\s/]+/status/${tweetId}(?![0-9])[^)]*\\)`).test(body);
}
