/**
 * 既存の記事に「増えた分だけ」足す (#109)。
 *
 * `diff_dossier.py` の移植。**既存の本文・脚注番号・並び順には一切さわらない**のが鉄則で、
 * 編集者が手で入れた `![rep]` マーカーや `{q}…{/q}`、文章の微調整を壊さないため。
 *
 * DB に触らない純粋関数。`isPureAppend` で「既存行が消えていないこと」を機械的に検査する。
 */

import {
  MEETGREET_REPORTS_LAYOUT,
  normalizeSourceUrl,
  normalizeTweetUrl,
  type ArticleParts,
  type RenderedSource,
} from "./article";
import {
  LEGACY_NINA_MEDIA_HEADING,
  LINKS_HEADING,
  NINA_MEDIA_HEADING,
  OTHER_MEDIA_HEADING,
  QUOTES_HEADING,
  type MarkerBlock,
  type RelatedMediaStyle,
} from "@/lib/article-workflow/render";
import { TemplateInputError } from "@/lib/article-workflow/errors";
import type { ExclusionKind } from "./types";
import { renumberFootnotes, TRAILING_FOOTNOTE } from "@/lib/articles/footnotes";

/**
 * 章の置き方 (#170)。テンプレートごとに違うのはここだけで、「まだ無いものだけ足す」規則は同じ。
 * 既定はミーグリ記事の形
 */
export interface AppendLayout {
  /**
   * 引用を入れる章の見出し。**null なら見出しを作らず本文の先頭の節 (地の文) の末尾に足す**
   * (言葉記事は引用そのものが本文で、章も出典行も持たない)
   */
  quotesHeading: string | null;
  /** 引用の後ろに `*引用: […]*^[n]` の出典行を置くか */
  quoteAttribution: boolean;
  /** ファンのレポの章 */
  reports: { heading: string; lead: string };
  /**
   * 関連メディアの章の形 (`renderRelatedMediaSection` と同じ)。省略は `sections`。
   * `flat` は `### トーク` などの小見出しを作らず、`## 関連メディア` の箇条書きの末尾に足す
   */
  media?: RelatedMediaStyle;
  /**
   * 本文に足す行が無い出典も「足すもの」に並べる (#267)。本文を AI / 人が書くテンプレートは
   * 追記で足す章を持たないので、これが無いと新しい素材を出典にする口が無い。
   * チェックしたものは出典だけ入り、本文の `^[n]` は人が記事の編集画面で書く
   */
  bareSources?: boolean;
}

export const MEETGREET_APPEND_LAYOUT: AppendLayout = {
  quotesHeading: QUOTES_HEADING,
  quoteAttribution: true,
  reports: MEETGREET_REPORTS_LAYOUT,
};

const H_MEDIA = "## 関連メディア";
const H_TIKTOK = "### TikTok";
const H_TALK = "### トーク";
const H_BLOG_IMAGES = "### ブログ（画像）";

/** 見出しで区切った本文 */
interface Section {
  heading: string | null;
  lines: string[];
}

function parseSections(body: string): Section[] {
  const sections: Section[] = [{ heading: null, lines: [] }];
  for (const line of body.split("\n")) {
    if (/^#{2,3} /.test(line)) sections.push({ heading: line.trim(), lines: [] });
    else sections[sections.length - 1].lines.push(line);
  }
  return sections;
}

/**
 * 節を本文に戻す。**末尾の空行を削らない。**
 * 削ると「既存の行が消えた」と判定され (isPureAppend)、本文末に空行が 2 つある記事は
 * 永久に追記できなくなる。
 */
function toBody(sections: Section[]): string {
  const out: string[] = [];
  for (const s of sections) {
    if (s.heading) out.push(s.heading);
    out.push(...s.lines);
  }
  const body = out.join("\n");
  return body.endsWith("\n") ? body : `${body}\n`;
}

/** 末尾の空行を除いた位置 (= 追記する場所) */
function appendIndex(lines: string[]): number {
  let i = lines.length;
  while (i > 0 && lines[i - 1].trim() === "") i--;
  return i;
}

function findSection(sections: Section[], heading: string): Section | undefined {
  return sections.find((s) => s.heading === heading);
}

/**
 * 見出しが無ければ作る。`after` に挙げた見出しの後ろ、`before` に挙げた見出しの前に置く
 * (節の並びを既定の順序に保つ)。
 */
function ensureSection(sections: Section[], heading: string, before: string[]): Section {
  const found = findSection(sections, heading);
  if (found) return found;
  // フル生成と同じく見出しの直後に空行を置く (両経路の出力を同じ形に保つ)
  const section: Section = { heading, lines: ["", ""] };
  const idx = sections.findIndex((s) => s.heading && before.includes(s.heading));
  if (idx >= 0) sections.splice(idx, 0, section);
  else sections.push(section);
  return section;
}

/** トークのタイトルから並べ替え用の値を作る ("… 2026.8.2 13:15" → "2026-08-02 13:15") */
export function talkSortKeyFromLine(line: string): string {
  const m = line.match(/(\d{4})\.(\d{1,2})\.(\d{1,2})\s+(\d{1,2}):(\d{2})/);
  if (!m) return "";
  const [, y, mo, d, h, mi] = m;
  return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")} ${h.padStart(2, "0")}:${mi}`;
}

/** `^[12]` などの脚注番号を差し替える */
function renumber(line: string, map: Map<number, number>): string {
  return renumberFootnotes(line, (n) => map.get(n));
}

/** 行の末尾の `^[n]` から番号を取り出す */
function footnoteOf(line: string): number | null {
  const m = line.match(TRAILING_FOOTNOTE);
  return m ? Number(m[1]) : null;
}

/** 抜粋の identity に使う先頭行 (重複判定と除外キーで同じものを使う) */
export function quoteHead(excerpt: string): string {
  return excerpt.split("\n").find((l) => l.trim())?.trim() ?? "";
}

/** 脚注番号を外した行の中身 */
function lineCore(line: string): string {
  return line.replace(TRAILING_FOOTNOTE, "").trim();
}

/**
 * その行が既に本文にあるか。**行ごとの完全一致で見る。**
 *
 * 部分一致 (`body.includes`) だと、`(n/m)` が付かない 1 枚だけのブログ画像の題
 * (`…「待ち合わせ」`) が `…「待ち合わせ」 (1/11)` に前方一致して取りこぼす。
 * アセット ID では判定できない: ブログ画像は 1 本のブログ (本文アセット) を出典として
 * 共有するので、画像自身の ID は出典に現れない。
 */
function hasLine(bodyLines: Set<string>, line: string): boolean {
  const core = lineCore(line);
  return core.length > 0 && bodyLines.has(core);
}

export interface ExistingSource {
  sourceNo: number | null;
  assetId: string | null;
  url: string | null;
  /** 番号の無い反映済みの出典 (手書きの古い記事) に番号を振るときに使う */
  id?: string;
  status?: string;
}

/** 追記で足される 1 項目 (画面がチェックボックスを出すのに使う) */
export interface AppendItem {
  key: string;
  kind: ExclusionKind;
  /** 画面に出す短い説明 */
  label: string;
}

export interface AppendPlan {
  body: string;
  /**
   * 「純粋な追記」の比較元。毎回作り直す区間 (`parts.blocks`) を差し替えたあとの既存本文で、
   * 区間が無いテンプレートでは `existingBody` そのもの。`isPureAppend(baseBody, body)` で検査する
   */
  baseBody: string;
  /** 追加する出典 (sourceNo は採番済み) */
  newSources: RenderedSource[];
  /** `bareSources` は本文の行を伴わない出典 (`AppendLayout.bareSources`) の数 */
  added: { quotes: number; reports: number; links: number; talks: number; blogImages: number; tiktoks: number; bareSources: number };
  /** 足されるものの一覧。ここから外したものを除外リストに入れる */
  additions: AppendItem[];
  /** 毎回作り直す区間の中身が変わった (公演や曲を直した) */
  blocksChanged: boolean;
  /**
   * 画面で色を付ける行 (`body` の 0 始まりの位置): 足した行 + 差し替えた区間の中身。
   * `appendDiff(existingBody, body)` は区間の中で行が変わる / 減ると以降を全部「増えた」にしてしまうので使わない
   */
  changedLines: number[];
  /** 何も増えなかった (区間の変化も無い) */
  empty: boolean;
  /**
   * 組み立てた出典番号 (`sources[].sourceNo`) → 記事での番号。既存の出典に当たったものは既存の番号、
   * 今回足すものは採番した番号。どちらでもない (足さない) 出典は入らない。
   * AI に既存の本文へ組み込ませるとき、素材の番号を記事の番号に揃えるのに使う (#275)
   */
  renumber: Map<number, number>;
}

/**
 * 「足さない」と決めたものを覚えるためのキー (#134)。
 *
 * 追記は「記事の本文に無い = まだ足していない」としか判断できないので、人が意図的に
 * 消したもの (X 側で削除されたレポなど) を外したことをここで覚える。
 *
 * **効くのは「これから足すもの」だけ。** 既に追記済みのものを後から外しても、そのとき
 * 作った `ArticleSource` は残る (手で本文の行を消した場合も同じで、これは #134 以前からの
 * 課題)。frontmatter から出典を取り下げるのは記事の編集画面から行う。
 */
export type { ExclusionKind } from "./types";

/** 文字列の短い指紋 (FNV-1a)。抜粋のキーに使う */
function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function exclusionKey(kind: ExclusionKind, value: string): string {
  // ツイートは status ID だけで持つ。ユーザー名が変わっても、mobile.twitter.com 等の
  // 表記で入っても同じキーになる
  if (kind === "report") {
    const id = value.match(/\/status\/(\d+)/)?.[1];
    return `report:${id ?? normalizeTweetUrl(value)}`;
  }
  // video ID が取れない短縮 URL は記事に載らない (resolveTiktokUrl が落とす) ので、
  // ここに来るのは本来 ID 付きだけ。念のため URL そのままで持つ
  if (kind === "tiktok") return `tiktok:${tiktokVideoId(value) ?? value}`;
  // 除外キーの長さには上限があり、URL は長いので指紋で持つ
  if (kind === "link") return `link:${fingerprint(value)}`;
  // 抜粋は**先頭行**で見る。重複判定も先頭行なので identity を揃える
  // (下の行を直しただけで別キーになると、除外したはずの引用が復活する)
  if (kind === "quote") return `quote:${fingerprint(quoteHead(value))}`;
  // 記事に載っている素材に後から付けたメモ・抜粋。出典は増えないので、企画のアイテムの ID で持つ
  if (kind === "item") return `item:${value}`;
  return `asset:${value}`; // talk / blogImage / source はアセット単位
}

/** 本文に書かれた URL。購入リンクの突き合わせは URL 全体で見る (前方一致だと別の商品を載っていると見誤る) */
export function bodyUrls(body: string): Set<string> {
  return new Set(body.match(/https?:\/\/[^\s)"'<>\]]+/g) ?? []);
}

/** TikTok の URL から video ID を取り出す (短縮 URL からは取れない) */
export function tiktokVideoId(url: string): string | null {
  return url.match(/\/video\/(\d+)/)?.[1] ?? null;
}

/**
 * 既存の本文に、まだ載っていないものだけを足す。
 *
 * 出典は**末尾に番号を足すだけ**で、既存の番号は絶対に振り直さない (`^[N]` がずれるため)。
 */
export function planAppend(input: {
  existingBody: string;
  parts: ArticleParts;
  /** フル生成したときの出典 (assetId / url で既存と突き合わせる) */
  sources: RenderedSource[];
  existingSources: ExistingSource[];
  /** 「足さない」と決めたもののキー (#134) */
  excluded?: readonly string[];
  /** 章の置き方。省略時はミーグリ記事の形 */
  layout?: AppendLayout;
}): AppendPlan {
  const layout = input.layout ?? MEETGREET_APPEND_LAYOUT;
  const H_QUOTES = layout.quotesHeading;
  const H_REPORTS = layout.reports.heading;
  const { parts } = input;

  // --- 0. 毎回作り直す区間を差し替える (公演の表)。以降はこれを「既存の本文」として扱う ---
  const replaced = replaceBlocks(input.existingBody, parts.blocks ?? []);
  const existingBody = replaced.body;
  const excluded = new Set(input.excluded ?? []);
  const additions: AppendItem[] = [];
  /** 除外されていなければ一覧に足して true を返す */
  const takenKeys = new Set<string>();
  const take = (kind: ExclusionKind, value: string, label: string): boolean => {
    const key = exclusionKey(kind, value);
    if (excluded.has(key)) return false;
    const dup = takenKeys.has(key);
    takenKeys.add(key);
    // **キーが同じなら同じもの** — ドシエに同じレポが x.com と twitter.com の 2 表記で
    // 入っていると、同じ行が 2 本並ぶ。落とす
    if (dup && kind !== "quote") return false;
    // 抜粋だけは別扱い。キーは**先頭行**の指紋なので、先頭行が同じ別の抜粋がありうる。
    // 落とすと本文が欠けるので両方足し、チェックボックスは 1 つにまとめる
    // (連動して見えるのを避ける。外せばどちらも足さない)
    if (!dup) additions.push({ key, kind, label });
    return true;
  };

  // 既に本文にある行 (脚注番号を外したもの)。トーク / ブログ画像の重複判定に使う
  const bodyLines = new Set(existingBody.split("\n").map(lineCore).filter((l) => l.length > 0));
  const sections = parseSections(existingBody);
  const added = { quotes: 0, reports: 0, links: 0, talks: 0, blogImages: 0, tiktoks: 0, bareSources: 0 };

  // --- 1. 何を足すか決める (ここで除外を効かせる) ---

  const freshQuotes = parts.quotes
    .map((q) => ({
      ...q,
      excerpts: q.excerpts.filter((ex) => {
        const head = quoteHead(ex);
        if (head.length === 0 || existingBody.includes(head)) return false;
        return take("quote", ex, `引用「${head.slice(0, 24)}…」`);
      }),
    }))
    .filter((q) => q.excerpts.length > 0);

  const seenReports = new Set(
    (existingBody.match(/https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[^\s)]+/g) ?? []).map(normalizeTweetUrl)
  );
  const freshReports = parts.reports.filter(
    (u) => !seenReports.has(normalizeTweetUrl(u)) && take("report", u, `レポ ${u}`)
  );

  const seenUrls = bodyUrls(existingBody);
  const freshLinks = (parts.links ?? []).filter((l) => !seenUrls.has(l.url) && take("link", l.url, l.url));

  // TikTok は **video ID で突き合わせる** (ドシエには短縮 URL、記事には解決済みの URL が
  // 載るので、URL の文字列比較だと毎回「新規」になる)
  const freshTiktoks = parts.tiktoks.filter((u) => {
    const id = tiktokVideoId(u);
    const already = id ? existingBody.includes(id) : existingBody.includes(normalizeTweetUrl(u));
    return !already && take("tiktok", u, `TikTok ${u}`);
  });

  const freshTalks = parts.talks.filter(
    (t) => !hasLine(bodyLines, t.line) && take("talk", t.assetId, lineCore(t.line))
  );

  const freshImages = parts.blogImages.filter(
    (b) => !hasLine(bodyLines, b.line) && take("blogImage", b.assetId, lineCore(b.line))
  );

  // --- 2. 足すものが参照する出典にだけ番号を振る ---
  //
  // **除外したものの出典を作らないこと。** 本文から消えても ArticleSource が残ると、
  // 記事の frontmatter に載って公開リポジトリに push されてしまう (#134 が防ぎたい漏れ)。
  // 番号は applySources が max+1 で順に採るので、飛び番を作らないことも大事。
  const neededSourceNos = new Set<number>();
  for (const q of freshQuotes) neededSourceNos.add(q.sourceNo);
  for (const b of freshImages) {
    const n = footnoteOf(b.line);
    if (n !== null) neededSourceNos.add(n);
  }
  // トークも**本文の `^[n]` から引く** (画像と同じ)。assetId で引くと、突き合わせが
  // 外れたときに行だけ出て宛先の無い脚注が残る
  for (const t of freshTalks) {
    const n = footnoteOf(t.line);
    if (n !== null) neededSourceNos.add(n);
  }

  // 本文の行 (引用・画像・トーク) が参照する出典。**外した / 既にある行の分も含める。**
  // これらは行に付いて足すか足さないかが決まるので、出典だけの提示 (`bareSources`) には出さない。
  // 出すと、画像を外したのにそのブログの出典だけが入る (画像の除外キーは画像の ID、出典はブログ本文の ID で別物)
  const lineSourceNos = new Set<number>();
  if (layout.bareSources) {
    for (const q of parts.quotes) lineSourceNos.add(q.sourceNo);
    for (const l of [...parts.blogImages, ...parts.talks]) {
      const n = footnoteOf(l.line);
      if (n !== null) lineSourceNos.add(n);
    }
  }

  const byAsset = new Map<string, number>();
  const byUrl = new Map<string, number>();
  let maxNo = 0;
  // 番号の無い反映済みの出典。手で書いた古い記事は本文でリンクを直接書き、frontmatter の出典に番号が無い。
  // 新しい出典として作り直すと同じ出典が 2 行になるので、行が参照するときだけ既存の行に番号を振る
  const legacyByAsset = new Map<string, string>();
  const legacyByUrl = new Map<string, string>();
  for (const e of input.existingSources) {
    if (e.sourceNo == null) {
      if (e.status !== "applied" || !e.id) continue;
      if (e.assetId) legacyByAsset.set(e.assetId, e.id);
      if (e.url) legacyByUrl.set(normalizeSourceUrl(e.url), e.id);
      continue;
    }
    maxNo = Math.max(maxNo, e.sourceNo);
    if (e.assetId) byAsset.set(e.assetId, e.sourceNo);
    if (e.url) byUrl.set(normalizeSourceUrl(e.url), e.sourceNo);
  }
  const renumberMap = new Map<number, number>();
  const newSources: RenderedSource[] = [];
  for (const s of input.sources) {
    const hit =
      (s.assetId ? byAsset.get(s.assetId) : undefined) ??
      (s.url ? byUrl.get(normalizeSourceUrl(s.url)) : undefined);
    if (hit !== undefined) {
      renumberMap.set(s.sourceNo, hit);
      continue;
    }
    const existingId =
      (s.assetId ? legacyByAsset.get(s.assetId) : undefined) ??
      (s.url ? legacyByUrl.get(normalizeSourceUrl(s.url)) : undefined);
    if (existingId !== undefined) {
      // 記事にもう載っている。行が参照しないなら何もしない (出典だけの提示にも出さない)
      if (!neededSourceNos.has(s.sourceNo)) continue;
      maxNo += 1;
      renumberMap.set(s.sourceNo, maxNo);
      newSources.push({ ...s, sourceNo: maxNo, existingId });
      continue;
    }
    // 足すものが無い出典は作らない。ただし本文を人が書くテンプレートは、どの行にも付かない
    // 出典を出典だけで提示する (除外も同じ口で効く。キーはトーク / 画像と同じアセット単位)
    if (!neededSourceNos.has(s.sourceNo)) {
      if (!layout.bareSources || !s.assetId || lineSourceNos.has(s.sourceNo)) continue;
      if (!take("source", s.assetId, `出典: ${s.label}（本文は記事の編集画面で書く）`)) continue;
      added.bareSources++;
    }
    maxNo += 1;
    renumberMap.set(s.sourceNo, maxNo);
    newSources.push({ ...s, sourceNo: maxNo });
  }

  // --- 3. 本文に差し込む ---

  if (freshQuotes.length > 0) {
    // 見出しが無い形 (言葉記事) は先頭の節 = 地の文の末尾に足す。地の文が無い (本文が見出しで
    // 始まる手書きの記事) なら、先頭見出しの上に割り込ませず末尾の節に足す
    const sec = H_QUOTES
      ? ensureSection(sections, H_QUOTES, [H_REPORTS, H_MEDIA])
      : appendIndex(sections[0].lines) > 0
        ? sections[0]
        : sections[sections.length - 1];
    let at = appendIndex(sec.lines);
    const lines: string[] = [];
    // 引用はブロックなので、前の行と空行で区切る。区切らないと直前の引用と 1 つの
    // ブロックに繋がる (言葉記事は抜粋ごとに空行で分けるのが形)。
    // 節を作ったばかり (= 空行だけ) なら見出し直後の空行は残して、その次に入れる
    if (at === 0 && sec.lines[0]?.trim() === "") at = 1;
    else if (at > 0 && sec.lines[at - 1].trim() !== "") lines.push("");
    for (const q of freshQuotes) {
      for (const ex of q.excerpts) {
        lines.push(ex.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n"));
        lines.push("");
        added.quotes++;
      }
      if (layout.quoteAttribution) {
        lines[lines.length - 1] = `*引用: [${q.label}（${q.date}）](${q.url})*^[${renumberMap.get(q.sourceNo) ?? q.sourceNo}]`;
        lines.push("");
      }
    }
    sec.lines.splice(at, 0, ...lines);
  }

  if (freshReports.length > 0) {
    const sec = ensureSection(sections, H_REPORTS, [H_MEDIA]);
    if (sec.lines.every((l) => l.trim() === "")) {
      sec.lines = ["", layout.reports.lead, ""];
    }
    sec.lines.splice(appendIndex(sec.lines), 0, ...freshReports.map((u) => `![](${u})`));
    added.reports = freshReports.length;
  }

  if (freshLinks.length > 0) {
    const sec = ensureSection(sections, LINKS_HEADING, [H_MEDIA]);
    const cards = freshLinks.flatMap((l, i) => [...(i > 0 ? [""] : []), ...l.card.split("\n")]);
    if (sec.lines.every((l) => l.trim() === "")) sec.lines = ["", ...cards, ""];
    else sec.lines.splice(appendIndex(sec.lines), 0, "", ...cards);
    added.links = freshLinks.length;
  }

  /**
   * トークを時系列の正しい位置に差し込む (脚注番号は飛んでよい。順序 > 番号の連続性)。
   * `fallback` は後ろに時刻の合う行が無いときの位置 (flat ではブログ画像の前、それ以外は末尾)
   */
  const insertTalks = (
    sec: Section,
    fallback: () => number = () => appendIndex(sec.lines),
    talks: typeof freshTalks = freshTalks
  ) => {
    for (const t of talks) {
      const line = renumber(t.line, renumberMap);
      const key = talkSortKeyFromLine(t.line);
      let at = fallback();
      if (key) {
        for (let i = 0; i < sec.lines.length; i++) {
          const k = talkSortKeyFromLine(sec.lines[i]);
          if (k && k > key) {
            at = i;
            break;
          }
        }
      }
      sec.lines.splice(at, 0, line);
      added.talks++;
    }
  };

  if (layout.media?.kind === "flat") {
    // おでかけ・物の記事: `## 関連メディア` の箇条書きに足す。坂井新奈が出ているものがあれば
    // `### 坂井新奈が出ているもの` (物は「着用・使用しているところ」) / `### そのほか` に分ける (フル生成と同じ)
    if (freshTiktoks.length > 0 || freshTalks.length > 0 || freshImages.length > 0) {
      ensureSection(sections, H_MEDIA, []);
      const shownTalks = freshTalks.filter((t) => t.ninaAppears);
      const shownImages = freshImages.filter((b) => b.ninaAppears);
      // 公開済みの記事は前の小見出しのまま。新しい小見出しを並べず、あるほうに足す
      const current = layout.media.ninaHeading ?? NINA_MEDIA_HEADING;
      const ninaHeading =
        [current, NINA_MEDIA_HEADING, LEGACY_NINA_MEDIA_HEADING].find((h) => findSection(sections, h)) ?? current;
      const split = shownTalks.length > 0 || shownImages.length > 0 || !!findSection(sections, ninaHeading);
      /** 箇条書きに足す。トークはブログ画像より前 (フル生成の並び)、画像の行が無ければ末尾 */
      const fill = (sec: Section, tiktoks: string[], talks: typeof freshTalks, images: typeof freshImages) => {
        if (tiktoks.length + talks.length + images.length === 0) return;
        const imageLines = images.map((b) => renumber(b.line, renumberMap));
        if (sec.lines.every((l) => l.trim() === "")) {
          // 章を作ったばかり: フル生成と同じ形 (空行 → 箇条書き → 空行)。`parts.talks` は時系列で来る
          const talkLines = talks.map((t) => renumber(t.line, renumberMap));
          sec.lines = ["", ...tiktoks.map((u) => `![](${u})`), ...talkLines, ...imageLines, ""];
          added.talks += talks.length;
          return;
        }
        sec.lines.splice(appendIndex(sec.lines), 0, ...tiktoks.map((u) => `![](${u})`));
        const beforeImages = () => {
          const i = sec.lines.findIndex((l) => /^- 【(?:[^】]*・)?(画像|動画|音声|メディア)】/.test(l) && !l.startsWith("- 【トーク"));
          return i >= 0 ? i : appendIndex(sec.lines);
        };
        insertTalks(sec, beforeImages, talks);
        sec.lines.splice(appendIndex(sec.lines), 0, ...imageLines);
      };
      if (split) {
        // 章を作ったばかりなら、見出しの直後の空行は 1 つ (小見出しが続く。フル生成と同じ形)
        const media = findSection(sections, H_MEDIA)!;
        if (media.lines.every((l) => l.trim() === "")) media.lines = [""];
        const otherTalks = freshTalks.filter((t) => !t.ninaAppears);
        const otherImages = freshImages.filter((b) => !b.ninaAppears);
        // 足すものがある小見出しだけ作る (先に作ると中身の無い見出しが本文に残る)
        if (shownTalks.length + shownImages.length > 0) {
          fill(ensureSection(sections, ninaHeading, [OTHER_MEDIA_HEADING]), [], shownTalks, shownImages);
        }
        if (freshTiktoks.length + otherTalks.length + otherImages.length > 0) {
          fill(ensureSection(sections, OTHER_MEDIA_HEADING, []), freshTiktoks, otherTalks, otherImages);
        }
      } else {
        fill(findSection(sections, H_MEDIA)!, freshTiktoks, freshTalks, freshImages);
      }
      added.tiktoks = freshTiktoks.length;
      added.blogImages = freshImages.length;
    }
  } else {
    if (freshTiktoks.length > 0) {
      ensureSection(sections, H_MEDIA, []);
      const sec = ensureSection(sections, H_TIKTOK, [H_TALK, H_BLOG_IMAGES]);
      sec.lines.splice(appendIndex(sec.lines), 0, ...freshTiktoks.map((u) => `![](${u})`));
      added.tiktoks = freshTiktoks.length;
    }

    if (freshTalks.length > 0) {
      ensureSection(sections, H_MEDIA, []);
      insertTalks(ensureSection(sections, H_TALK, [H_BLOG_IMAGES]));
    }

    if (freshImages.length > 0) {
      ensureSection(sections, H_MEDIA, []);
      const sec = ensureSection(sections, H_BLOG_IMAGES, []);
      sec.lines.splice(
        appendIndex(sec.lines),
        0,
        ...freshImages.map((b) => renumber(b.line, renumberMap))
      );
      added.blogImages = freshImages.length;
    }
  }

  // 出典だけの追加 (bareSources) は行を増やさないので数えない。`empty` は newSources で見る
  const total = added.quotes + added.reports + added.links + added.talks + added.blogImages + added.tiktoks;
  const body = toBody(sections);
  return {
    body,
    baseBody: existingBody,
    newSources,
    added,
    additions,
    blocksChanged: replaced.changed,
    changedLines: changedLineIndices(existingBody, body, replaced.changed ? (parts.blocks ?? []) : []),
    empty: total === 0 && newSources.length === 0 && !replaced.changed,
    renumber: renumberMap,
  };
}

/** 足した行 (差し替え後の本文との差分) と、変わった区間の中身の行 */
function changedLineIndices(baseBody: string, body: string, changedBlocks: MarkerBlock[]): number[] {
  const out = new Set(appendDiff(baseBody, body).added);
  if (changedBlocks.length > 0) {
    const lines = body.split("\n");
    for (const block of changedBlocks) {
      const start = lines.findIndex((l) => l.trim() === block.start);
      const end = start >= 0 ? lines.findIndex((l, i) => i > start && l.trim() === block.end) : -1;
      if (start >= 0 && end > start) for (let i = start + 1; i < end; i++) out.add(i);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * 毎回作り直す区間 (`MarkerBlock`) を既存の本文に当てる。
 * - 区間が両方のマーカーごとあれば、中身だけ差し替える (マーカーの外は一切さわらない。中に人が足した行は、後ろに残す)
 * - 無ければ、`section.heading` の章を (無ければ作って) その末尾にマーカーごと置く
 * 返す `changed` は「中身が変わった / 新しく置いた」
 */
function replaceBlocks(existingBody: string, blocks: MarkerBlock[]): { body: string; changed: boolean } {
  if (blocks.length === 0) return { body: existingBody, changed: false };
  let lines = existingBody.split("\n");
  let changed = false;
  for (const block of blocks) {
    const start = lines.findIndex((l) => l.trim() === block.start);
    const end = start >= 0 ? lines.findIndex((l, i) => i > start && l.trim() === block.end) : -1;
    if (start >= 0 && end > start) {
      const current = lines.slice(start + 1, end);
      const kept = block.handWritten?.(current) ?? [];
      const next = kept.length > 0 ? [...block.lines, "", ...kept] : block.lines;
      if (current.join("\n") !== next.join("\n")) changed = true;
      lines = [...lines.slice(0, start + 1), ...next, ...lines.slice(end)];
      continue;
    }
    // **開始だけ残っている区間は止める。** 末尾に区間をもう 1 つ足すと、次の追記で「古い開始 〜 新しい終了」が
    // 区間と見なされ、間に人が書いた文章ごと差し替えてしまう
    if (start >= 0) {
      throw new TemplateInputError(
        `${block.start} はあるのに ${block.end} が見つかりません。記事の編集画面で終了のマーカーを戻すか、開始のマーカーも消してください`
      );
    }
    // 区間が無い (両方のマーカーを消された / 旧い記事): 章の末尾にマーカーごと置く。
    // 形はフル生成と同じ (前の行と空行で区切り、区間の後ろに空行 1 つ)
    const sections = parseSections(lines.join("\n"));
    const sec = ensureSection(sections, block.section.heading, block.section.before);
    const at = appendIndex(sec.lines);
    const fresh = at === 0;
    const gap = !fresh && sec.lines[at - 1].trim() !== "" ? [""] : [];
    const after = sec.lines[at]?.trim() === "" ? [] : [""];
    if (fresh) sec.lines = ["", block.start, ...block.lines, block.end, ""];
    else sec.lines.splice(at, 0, ...gap, block.start, ...block.lines, block.end, ...after);
    lines = toBody(sections).split("\n");
    changed = true;
  }
  const body = lines.join("\n");
  return { body: body.endsWith("\n") ? body : `${body}\n`, changed };
}

/**
 * 既存の行がすべて残っているか (= 純粋な追記か)。
 * 1 行でも消えていたら適用しない。`![rep]` や `{q}` の手編集を守るための最後の砦。
 */
export function isPureAppend(before: string, after: string): boolean {
  const a = before.split("\n");
  const b = after.split("\n");
  let i = 0;
  for (const line of b) {
    if (i < a.length && a[i] === line) i++;
  }
  return i === a.length;
}

/** 追記でどの行が増えたかを行単位で返す (画面に差分を出す用) */
export function appendDiff(before: string, after: string): { added: number[]; lines: string[] } {
  const a = before.split("\n");
  const b = after.split("\n");
  const added: number[] = [];
  let i = 0;
  for (let j = 0; j < b.length; j++) {
    if (i < a.length && a[i] === b[j]) i++;
    else added.push(j);
  }
  return { added, lines: b };
}
