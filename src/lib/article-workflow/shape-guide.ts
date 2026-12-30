import type { ArticleTemplate } from "@prisma/client";
import { footnoteRe } from "@/lib/articles/footnotes";
import { isAboutArticle } from "@/lib/fitan/proposal";
import type { CardPlace } from "./place-cards";

/**
 * 記事の形の案内 (`docs/article-studio-design.md` の「記事の形を本文の欄に出す」)。純粋関数。
 *
 * **案内は本文の文字ではない。** ここが返すのは「どの行を出すか」と「行を押したときに本文へ足す記号」だけで、
 * 案内の文 (`label`・`example`) を本文に入れる口は無い。足す記号は改行・`## `・`- `・`> ` に限る。
 */

/** 作業台の素材の欄のタブ (足りない準備を開くボタンの行き先) */
export type GuideTab = "materials" | "links" | "places" | "excerpt" | "quotes" | "reports" | "sketch" | "setlist";

/** 人が書く行 */
export interface HumanRow {
  id: string;
  kind: "lead" | "situation" | "head" | "list" | "quote" | "reaction" | "add";
  label: string;
  example: string;
  /** 無くてもよい */
  optional?: boolean;
}

/** Akashic が記事を作るときに入れる行 */
export interface MachineRow {
  id: string;
  kind: "machine";
  label: string;
  /** 記事に入る文・並び。**この企画の値で言えないときは「例:」を付ける** (見本の日付が記事に入るように見えないように) */
  example(f: GuideFacts): string;
  /** いまの状態 (「抜粋 0 件」「まだ」) */
  state(f: GuideFacts): { text: string; missing: boolean };
  /** 足りないときに開くタブ */
  open?: { tab: GuideTab; label: string };
}

export type GuideRow = HumanRow | MachineRow;

/** 灰色の行に出す、この企画の実際の値 (`shape-facts.ts` が記事を作るときと同じ関数で数える) */
export interface GuideFacts {
  /** 企画のアイテムの数 */
  materials: number;
  /** 記事に入る冒頭の文。作れなければ null */
  lead: string | null;
  /** 引用になる抜粋の数 */
  excerpts: number;
  /** 抜粋はあるのに引用にできないわけ */
  excerptProblem: string | null;
  reports: number;
  /** 関連メディアに並ぶ数。nina = 坂井新奈が出ているもの */
  media: { nina: number; other: number };
  /** 記事のいちばん上の画像: スケッチ / 「サムネ」にした画像 / 企画の最初の画像 */
  image: "sketch" | "thumb" | "first" | null;
  links: number;
  /** 企画の場所 (記事に出せるものだけ。並びは `{{場所:K}}` の番号の順) */
  places: CardPlace[];
  /** 記事に出せない場所の数 (機密が高い・名前が無い) */
  hiddenPlaces: number;
  performances: number;
  /** 公演の表に出る列 */
  performanceColumns: string[];
}

/** まだ何も用意が無いときの値 */
export const NO_FACTS: GuideFacts = {
  materials: 0, lead: null, excerpts: 0, excerptProblem: null, reports: 0, media: { nina: 0, other: 0 }, image: null, links: 0, places: [], hiddenPlaces: 0, performances: 0, performanceColumns: [],
};

const none = () => "";
const count = (label: string, unit: string, of: (f: GuideFacts) => number) => (f: GuideFacts) => ({ text: `${label} ${of(f)} ${unit}`.trim(), missing: of(f) === 0 });

/** 冒頭の文。`sample` は、この企画の値で作れないときに見せる見本 */
const intro = (sample: string): MachineRow => ({
  id: "intro",
  kind: "machine",
  label: "冒頭の文",
  example: (f) => f.lead ?? `例: ${sample}`,
  state: (f) => (f.lead ? { text: "作ると入る", missing: false } : { text: "まだ", missing: true }),
});
/** `nina` は、坂井新奈が出ているものの小見出し。無い種類 (ミーグリ・ライブ) は、トーク・ブログの画像などで分かれる */
const related = (nina?: string): MachineRow => ({
  id: "media",
  kind: "machine",
  label: "関連メディア",
  example: (f) => (nina && f.media.nina ? [`${nina} ${f.media.nina} 件`, ...(f.media.other ? [`そのほか ${f.media.other} 件`] : [])].join("、") : "企画に入れた画像・動画・トークなど"),
  state: count("", "件", (f) => f.media.nina + f.media.other),
  open: { tab: "materials", label: "素材を開く" },
});
const IMAGE_FROM = { sketch: "スケッチ", thumb: "「サムネ」にした画像", first: "企画に入れた最初の画像" };
const SKETCH: MachineRow = {
  id: "sketch",
  kind: "machine",
  label: "サムネイル",
  example: (f) => (f.image ? IMAGE_FROM[f.image] : "スケッチか、「サムネ」にした画像"),
  state: (f) => (f.image ? { text: "あり", missing: false } : { text: "まだ", missing: true }),
  open: { tab: "sketch", label: "スケッチを開く" },
};
const QUOTES: MachineRow = { id: "quotes", kind: "machine", label: "本人の感想（ブログより）", example: none, state: count("抜粋", "件", (f) => f.excerpts), open: { tab: "quotes", label: "感想を開く" } };
const reports = (label: string): MachineRow => ({ id: "reports", kind: "machine", label, example: none, state: count("", "件", (f) => f.reports), open: { tab: "reports", label: "レポを開く" } });

/** 種類ごとの行 (公開中の記事を読んで決めた。根拠は設計書の表) */
export const GUIDE_ROWS: Record<ArticleTemplate, readonly GuideRow[]> = {
  // コラムに決まった形は無い
  column: [],
  item: [
    { id: "image", kind: "machine", label: "冒頭の画像", example: (f) => (f.image ? IMAGE_FROM[f.image] : "企画に入れた画像"), state: (f) => (f.image ? { text: "あり", missing: false } : { text: "なし", missing: true }), open: { tab: "links", label: "画像・リンクを開く" } },
    { id: "lead", kind: "lead", label: "冒頭の文", example: "例: 坂井新奈が先輩からもらった、赤い服を着たカンガルーのぬいぐるみ。2025年6月29日のブログでの言及をもとにまとめる。" },
    { id: "list", kind: "list", label: "事実の箇条書き", example: "例: もらった・買ったいきさつ → 使い方と本人の感想 → その後" },
    { id: "links", kind: "machine", label: "購入リンク", example: none, state: (f) => (f.links ? { text: `${f.links} 件`, missing: false } : { text: "なし", missing: true }), open: { tab: "links", label: "画像・リンクを開く" } },
    related("着用・使用しているところ"),
  ],
  outing: [
    { id: "lead", kind: "lead", label: "冒頭の文", example: "例: 2026年8月、坂井新奈は先輩の石塚瑶季に餃子を食べに連れて行ってもらった。本記事では坂井新奈のブログでの言及をもとにまとめる。" },
    { id: "head", kind: "head", label: "章: 場所・したことごと", example: "例: きっかけ / 映画 / 上映後。1 つだけでもよい" },
    { id: "list", kind: "list", label: "その章の箇条書き", example: "例: 二人で映画を観に行った" },
    { id: "places", kind: "machine", label: "場所", example: () => "その場所の話が出る章の下に、地図のカードを入れる。記事ができたあとに、消したり動かしたりできる", state: count("", "件", (f) => f.places.length), open: { tab: "places", label: "場所を開く" } },
    related("坂井新奈が出ているもの"),
  ],
  attribute: [
    { id: "lead", kind: "lead", label: "冒頭の文", example: "例: 坂井新奈は癖っ毛である。／ 坂井新奈の父についてまとめる。", optional: true },
    { id: "list", kind: "list", label: "事実の箇条書き", example: "1 行に 1 つ。1 行だけでもよい" },
  ],
  quote_situational: [
    { id: "lead", kind: "lead", label: "どんな言葉か", example: "例: 食事中のリアクションに対して坂井新奈が放ったツッコミ。同期の大野愛実のブログで紹介された。" },
    { id: "situation", kind: "situation", label: "そのときの状況", example: "いつ・どこで・だれと・何が起きて言ったか" },
    { id: "quote", kind: "quote", label: "発言そのもの", example: "> の後に、原文のまま" },
    { id: "reaction", kind: "reaction", label: "まわりの反応", example: "例: 大野愛実は 2 人の様子を〜と綴っている。", optional: true },
  ],
  quote_blog: [
    intro("坂井新奈ブログでの名言を紹介する。"),
    { id: "excerpts", kind: "machine", label: "引用", example: (f) => f.excerptProblem ?? "抜粋 1 つが、引用 1 つになる", state: count("抜粋", "件", (f) => f.excerpts), open: { tab: "excerpt", label: "抜粋を開く" } },
  ],
  meetgreet: [
    SKETCH,
    intro("2026年11月8日、オンラインミート＆グリートが開催された。…"),
    { id: "add", kind: "add", label: "その日のことを足す", example: "例: ペアの相手・コーデ・出来事を 1〜2 文", optional: true },
    QUOTES,
    reports("ファンによるミーグリレポ"),
    related(),
  ],
  live: [
    SKETCH,
    intro("2026年4月4日〜4月5日、7回目のひな誕祭が開催された。…"),
    { id: "add", kind: "add", label: "ライブのことを足す", example: "例: 初めて披露した曲・出来事を 1〜2 文", optional: true },
    { id: "setlist", kind: "machine", label: "公演の表", example: (f) => (f.performanceColumns.length ? f.performanceColumns.join("・") : "例: 日付・会場・追加曲・センター曲"), state: count("", "公演", (f) => f.performances), open: { tab: "setlist", label: "公演を開く" } },
    QUOTES,
    reports("ファンによるライブレポ"),
    related(),
  ],
};

/** Akashic が入れる行のある種類か (無ければ、企画の値を読まなくてよい) */
export const hasMachineRows = (template: ArticleTemplate) => GUIDE_ROWS[template].some((r) => r.kind === "machine");

// ------------------------------------------------------------
// 埋まったか
// ------------------------------------------------------------

/** 機械が作る章 (この中の行は、人が書いた行と数えない) */
const MACHINE_SECTION = /^##\s+(?:関連メディア|購入リンク|公演|本人の感想（ブログより）|ファンによる(?:ミーグリ|ライブ)?レポ)\s*$/;
const HEADING = /^(#{2,6})(?:\s+(.*))?$/;
const BULLET = /^\s*(?:[-*+]|\d+\.)\s+\S/;
const QUOTE = /^\s*>\s*\S/;
/** 地の文でない行 (見出し・箇条書き・引用・表・HTML・画像・差し込み) */
const NOT_TEXT = /^\s*(?:#{1,6}(?:\s|$)|[-*+](?:\s|$)|\d+\.\s|>|\||<|\{\{|!\[|\*引用: )/;
const cited = (s: string) => footnoteRe().test(s);

const linesOf = (body: string) => body.replace(/\r\n?/g, "\n").split("\n");

/** 本文で埋まっている行の id。出典の無いメモは数えない */
export function filledRows(template: ArticleTemplate, body: string): Set<string> {
  const texts: ("before" | "after")[] = [];
  let lead = false;
  let list = false;
  let head = false;
  let quote = false;
  let inHead = true;
  let machine = false;
  let paragraph: string[] = [];
  const close = () => {
    const text = paragraph.join("\n");
    paragraph = [];
    if (!text || machine) return;
    const about = text.split("\n").some(isAboutArticle);
    if (inHead && (cited(text) || about)) lead = true;
    if (cited(text)) texts.push(quote ? "after" : "before");
  };
  for (const l of linesOf(body)) {
    if (l.trim() && !NOT_TEXT.test(l)) {
      paragraph.push(l);
      continue;
    }
    close();
    const h = l.match(HEADING);
    if (h?.[1] === "##") {
      machine = MACHINE_SECTION.test(l.trim());
      inHead = false;
      if (h[2]?.trim() && !machine) head = true;
    } else if (!machine && BULLET.test(l) && cited(l)) list = true;
    else if (!machine && QUOTE.test(l)) quote = true;
  }
  close();
  const before = texts.filter((t) => t === "before").length;
  const done: Record<HumanRow["kind"], boolean> = {
    lead,
    situation: before >= 2,
    head,
    list,
    quote,
    reaction: texts.includes("after"),
    add: texts.length > 0,
  };
  return new Set(GUIDE_ROWS[template].flatMap((r) => (r.kind !== "machine" && done[r.kind] ? [r.id] : [])));
}

/** まだ埋まっていない、人が書く行 */
export function openRows(template: ArticleTemplate, body: string): HumanRow[] {
  const filled = filledRows(template, body);
  return GUIDE_ROWS[template].filter((r): r is HumanRow => r.kind !== "machine" && !filled.has(r.id));
}

// ------------------------------------------------------------
// 行を押したとき
// ------------------------------------------------------------

/** 本文に足す記号と、そのあとのカーソル。**今ある文字は 1 つも変えない** */
export interface GuideEdit {
  at: number;
  text: string;
  cursor: number;
}

const MARK: Partial<Record<HumanRow["kind"], string>> = { head: "## ", list: "- ", quote: "> " };

/** 行を押したら、その行を書き始められるようにする */
export function pressRow(kind: HumanRow["kind"], body: string): GuideEdit {
  // 冒頭: いちばん上に空けて書く (下のメモとは空行で分ける)
  if (kind === "lead") {
    const have = body.trim() ? body.length - body.replace(/^\n+/, "").length : 2;
    return { at: 0, text: "\n".repeat(Math.max(0, 2 - have)), cursor: 0 };
  }
  const end = endFor(kind, body);
  // 書きかけの `- ` の後ろの空白は残す
  const until = body.slice(0, end);
  const at = until.trim() ? until.replace(/(?:\n[ \t]*)+$/, "").length : 0;
  const mark = MARK[kind] ?? "";
  const above = body.slice(0, at).split("\n").at(-1) ?? "";
  const gap = at === 0 ? "" : kind === "list" && BULLET.test(above) ? "\n" : "\n\n";
  // すぐ下に文があるときは、つながらないように空ける
  const after = body.slice(at);
  const below = after.trim() && !after.startsWith("\n\n") ? "\n\n".slice(after.startsWith("\n") ? 1 : 0) : "";
  return { at, text: `${gap}${mark}${below}`, cursor: at + gap.length + mark.length };
}

/** どこまでの後ろに足すか。機械の章の後ろには足さない */
function endFor(kind: HumanRow["kind"], body: string): number {
  let pos = 0;
  for (const l of body.split("\n")) {
    if (MACHINE_SECTION.test(l.trim()) || (kind === "add" && /^##\s/.test(l)) || (kind === "situation" && /^\s*>/.test(l))) return pos;
    pos += l.length + 1;
  }
  return body.length;
}

// ------------------------------------------------------------
// 保存の前: 中身の無い見出し・記号
// ------------------------------------------------------------

export interface EmptyPart {
  /** 0 始まりの行 */
  line: number;
  /** 画面に出す名前 (「帰り道」。名前も無ければ記号) */
  label: string;
  heading: boolean;
}

/** 見出しだけで中身の無い章と、記号だけの行。機械の章は見ない */
export function emptyParts(body: string): EmptyPart[] {
  const lines = linesOf(body);
  return lines.flatMap((l, i): EmptyPart[] => {
    if (/^\s*(?:[-*+]|>)\s*$/.test(l)) {
      // 引用の中の空行 (`>` だけ) は書き方の一部
      if (l.trim() === ">" && (/^\s*>/.test(lines[i - 1] ?? "") || /^\s*>/.test(lines[i + 1] ?? ""))) return [];
      return [{ line: i, label: l.trim(), heading: false }];
    }
    const h = l.match(HEADING);
    if (!h || MACHINE_SECTION.test(l.trim())) return [];
    if (!h[2]?.trim()) return [{ line: i, label: h[1], heading: true }];
    // 次の同じ深さの見出しまでに、文が 1 行も無い (下の小見出しも空なら、この見出しも空)
    for (const x of lines.slice(i + 1)) {
      const next = x.match(HEADING);
      if (next && next[1].length <= h[1].length) break;
      if (!next && x.trim() && !/^\s*(?:[-*+]|>)\s*$/.test(x)) return [];
    }
    return [{ line: i, label: h[2].trim(), heading: true }];
  });
}

/** 中身の無い見出し・記号を消す。`only` を渡すと、その名前のものだけ。ほかの行は変えない */
export function dropEmptyParts(body: string, only?: (p: EmptyPart) => boolean): string {
  let lines = linesOf(body);
  for (;;) {
    const part = emptyParts(lines.join("\n")).find((p) => !only || only(p));
    if (!part) return lines.join("\n");
    const above = lines.slice(0, part.line);
    const below = lines.slice(part.line + 1);
    // 消した所の前後の空行は 1 つにする
    if (!(above.at(-1) ?? "").trim()) while (below.length && !below[0].trim()) below.shift();
    lines = [...above, ...below];
  }
}

// ------------------------------------------------------------
// 「ふぃたんに頼む」に入れる文
// ------------------------------------------------------------

export interface AskState {
  title: string;
  template: ArticleTemplate | null;
  body: string;
  /** 本文の一部を選んでいる */
  selected: boolean;
  /** 「メモ」タブで選んだ見返しメモの数 */
  notes: number;
  materials: number;
  /** 種類を変えたあと */
  changed: boolean;
}

/** いまの状態に合う頼み。空なら、入力欄を開くだけ */
export function askPreset(s: AskState): string {
  if (s.notes) return "見返しメモの場面を、メモの順に記事の文にして";
  if (s.selected) return "選んだ所を整えて";
  const machine = s.template !== null && s.template !== "column" && !GUIDE_ROWS[s.template].some((r) => r.kind !== "machine" && !r.optional);
  if (!s.body.trim()) {
    if (!s.materials) return `「${s.title}」の話を探して`;
    return s.template ? "この素材で、この形に書いて" : "この企画の素材で本文を書いて";
  }
  if (machine) return "書き足せることを探して";
  if (!cited(s.body)) return s.template ? "メモをこの形に整えて" : "メモを整えて";
  if (s.changed && s.template) return "本文をこの形に直して";
  if (s.template && openRows(s.template, s.body).some((r) => !r.optional)) return "残りをこの形で書いて";
  return "";
}
