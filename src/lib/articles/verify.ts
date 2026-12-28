import { canonicalJson } from "./changes";
import {
  parseArticle,
  parseFrontmatterDate,
  renderArticleMarkdown,
  toArticleColumns,
  type ArticleColumns,
  type ArticleFrontmatterInput,
  type ArticlePlaceRow,
  type ArticleSourceRow,
} from "./frontmatter";

/**
 * DB から組み立てた記事 Markdown と、リポジトリの実ファイルの突き合わせ。
 *
 * `pnpm cli:verify-article-push` の中身。CLI に直接書くとテストが付かず、
 * 「日付が {} に潰れて差分を見逃す」類のミスに気づけないので純粋関数として切り出す。
 */

export type Verdict = "identical" | "normalized" | "ref_added" | "places" | "hitokoto" | "changed";

export const VERDICT_LABELS: Record<Verdict, string> = {
  identical: "一致",
  normalized: "正規化のみ",
  ref_added: "ref 追加",
  places: "聖地の差分",
  hitokoto: "ひとことの差分",
  changed: "値の差分",
};

export interface Comparison {
  verdict: Verdict;
  /** 何が違うかの説明。changed のときは必ず 1 行以上入る */
  notes: string[];
}

/** 値の比較キー。Date は ISO で比べる (canonicalJson が Date を扱えるのに依存) */
const key = (v: unknown) => JSON.stringify(canonicalJson(v));

/**
 * 元ファイルの frontmatter のうち、`toArticleColumns` が黙って捨てる値を拾う。
 *
 * 両辺を同じ lossy な parse に通して比べるので、parse が落とす値は両側で消えて
 * 「一致」に見える。ここで元ファイル側の生の値とカラムを突き合わせて補う。
 */
function lossyParseNotes(raw: ReturnType<typeof parseArticle>, cols: ReturnType<typeof toArticleColumns>): string[] {
  const fm = raw.frontmatter;
  const notes: string[] = [];
  if (fm.type != null && cols.type == null) notes.push(`type: ${String(fm.type)} は ArticleType に無く push で消える`);
  for (const [k, col] of [
    ["date", cols.date],
    ["published_at", cols.publishedAt],
    ["updated_at", cols.articleUpdatedAt],
  ] as const) {
    if (fm[k] != null && fm[k] !== "" && col == null) notes.push(`${k}: ${String(fm[k])} は日付として読めず push で消える`);
  }
  if (fm.tags != null && !Array.isArray(fm.tags)) notes.push("tags: 配列でないので push で消える");
  if (fm.source != null && !Array.isArray(fm.source)) notes.push("source: 配列でないので push で消える");
  // 聖地 (place_id) の要素は ArticlePlace に入り、name / place_id / certainty / certainty_note 以外は書き出されない
  if (Array.isArray(fm.locations)) {
    fm.locations.forEach((loc, i) => {
      if (!loc || typeof loc !== "object" || !(loc as Record<string, unknown>).place_id) return;
      const lost = Object.keys(loc).filter((k) => !["name", "place_id", "certainty", "certainty_note"].includes(k));
      if (lost.length) notes.push(`locations[${i}]: 聖地の要素の ${lost.join(", ")} は push で消える`);
    });
  }
  return notes;
}

/**
 * 値レベルの比較。
 *
 * - バイト単位で同じなら identical
 * - カラム・本文・source が同じで、source の差が「ref が新たに生えた」だけなら ref_added
 *   (url / label で照合して applied になった行に ref が補完される。合意済み: #74)
 * - 値は同じでバイトが違うなら normalized (引用符・キー順・日付のゼロ埋め等)
 * - 違いが locations の聖地 (`places`) だけなら places。聖地の正は ArticlePlace なので、
 *   改名・非公開化・削除で DB 側が変わったのはファイルを直すべき差分 (#283。push してよい)
 * - 違いがひとこと (`hitokoto`) だけなら hitokoto。正は DB なので、ファイルを直すべき差分 (push してよい)
 * - それ以外は changed。**取りこぼしの疑いがあるので push してはいけない**
 */
export function compareArticle(fileRaw: string, generated: string, path: string): Comparison {
  if (fileRaw === generated) return { verdict: "identical", notes: [] };

  const rawA = parseArticle(fileRaw);
  const a = toArticleColumns(rawA, path);
  const b = toArticleColumns(parseArticle(generated), path);
  const notes = lossyParseNotes(rawA, a);

  const { sources: aSources, places: aPlaces, hitokoto: aHitokoto, hitokotoBodyHash: _a, ...aCols } = a;
  const { sources: bSources, places: bPlaces, hitokoto: bHitokoto, hitokotoBodyHash: _b, ...bCols } = b;
  for (const k of Object.keys(aCols) as (keyof typeof aCols)[]) {
    const av = key(aCols[k]);
    const bv = key(bCols[k]);
    if (av !== bv) notes.push(`${k}: ${av} → ${bv}`);
  }

  let refsAdded = 0;
  if (aSources.length !== bSources.length) {
    notes.push(`source の件数: ${aSources.length} → ${bSources.length}`);
  } else {
    aSources.forEach((s, i) => {
      const t = bSources[i];
      for (const k of ["id", "url", "label"] as const) {
        if (s[k] !== t[k]) notes.push(`source[${i}].${k}: ${JSON.stringify(s[k])} → ${JSON.stringify(t[k])}`);
      }
      // 日付は値で比べる (`2026-01-8` → `2026-01-08` のゼロ埋めは正規化の範囲)
      const sd = parseFrontmatterDate(s.date)?.getTime() ?? null;
      const td = parseFrontmatterDate(t.date)?.getTime() ?? null;
      if (sd !== td) notes.push(`source[${i}].date: ${JSON.stringify(s.date)} → ${JSON.stringify(t.date)}`);
      if (s.ref !== t.ref) {
        if (s.ref == null && t.ref != null) refsAdded++;
        else notes.push(`source[${i}].ref: ${JSON.stringify(s.ref)} → ${JSON.stringify(t.ref)}`);
      }
    });
  }

  const placesNote = key(aPlaces) !== key(bPlaces) ? `places: ${key(aPlaces)} → ${key(bPlaces)}` : null;

  const hitokotoNote = aHitokoto !== bHitokoto ? `hitokoto: ${key(aHitokoto)} → ${key(bHitokoto)}` : null;
  const known = [placesNote, hitokotoNote].filter((n): n is string => n !== null);

  // ref の補完は changed のときも原因調査の材料になるので必ず載せる
  if (refsAdded) notes.push(`ref を ${refsAdded} 件補完`);
  if (notes.length > (refsAdded ? 1 : 0)) return { verdict: "changed", notes: [...notes, ...known] };
  if (known.length) return { verdict: placesNote ? "places" : "hitokoto", notes: [...notes, ...known] };
  if (refsAdded) return { verdict: "ref_added", notes };
  return { verdict: "normalized", notes: [] };
}

export interface ImportDirtyDecision {
  /** `Article.dirty` に書く値 */
  dirty: boolean;
  verdict: Verdict;
  notes: string[];
}

/**
 * 取り込み直後の `dirty` を決める。
 *
 * `dirty` は「DB から組み立てた Markdown が GitHub 側のファイルと食い違っている
 * (= push すると差分が出る)」の意味。取り込みは DB をファイルに合わせる操作だが、
 * push は frontmatter を丸ごと生成し直すので、値が同じでも引用符やキー順が違えば
 * 差分になる。ここで先に判定して dirty を立てておけば、初回の全件正規化も
 * 通常の push 画面から出せる。
 *
 * - identical → false
 * - normalized / ref_added / places / hitokoto → true (合意済みの差分。push してよい。places は聖地を
 *   非公開にした・改名したのをファイルに反映する差分で、ここで落とすと公開サイトに残り続ける)
 * - changed → **false**。取りこぼしの疑いがあり、push すると値が消えるので
 *   dirty にせず呼び出し側が警告する (#42 の浮動小数点のような既知の 1 件を含む)
 *
 * `rows` は取り込みが書く行 (`toArticleSourceRow`) なので全て public / 非 pending。
 * push (`renderArticlesForPush`) が public クリアランスで読む行と同じ集合になる。
 * `places` は取り込み後の ArticlePlace のうち push が読む行 (Place が public / internal)。
 * name は聖地の正式名 (push と同じ)
 * `hiddenPlaces` / `publishedPlaces` は push と同じもの。限定の聖地・未登録の場所の座標や地図のカードがファイルに残っていれば、
 * 聖地の差分として dirty にする (本文が変わるが、取りこぼしではない)
 */
export function dirtyAfterImport(
  fileRaw: string,
  cols: Omit<ArticleColumns, "sources" | "places">,
  rows: ArticleSourceRow[],
  places: ArticlePlaceRow[],
  redact: Pick<ArticleFrontmatterInput, "hiddenPlaces" | "publishedPlaces"> = {},
): ImportDirtyDecision {
  const { markdown, blocked } = renderArticleMarkdown({ ...cols, sources: rows, places, ...redact });
  if (blocked.length) {
    // 取り込みの行は public 固定なのでここには来ないはず。来たら取り込み側の規則が壊れている
    // (黙って dirty=false にすると、push 時に blocked で止まる記事を「同期済み」と表示してしまう)
    throw new Error(`取り込みの行に非 public の出典があります (${cols.path})`);
  }
  if (fileRaw !== markdown) {
    const whole = renderArticleMarkdown({ ...cols, sources: rows, places }).markdown;
    if (whole !== markdown && compareArticle(fileRaw, whole, cols.path).verdict !== "changed") {
      return { dirty: true, verdict: "places", notes: ["サイトに出さない場所 (限定の聖地・未登録) の座標か地図のカードが残っている"] };
    }
  }
  const { verdict, notes } = compareArticle(fileRaw, markdown, cols.path);
  return { dirty: verdict === "normalized" || verdict === "ref_added" || verdict === "places" || verdict === "hitokoto", verdict, notes };
}

/**
 * 最小限の行差分 (LCS)。`-` が元ファイル、`+` が生成側。
 * unified 形式ではない (hunk ヘッダも文脈行も無い)。記事は高々数百行なので O(n·m) で足りる
 */
export function lineDiff(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push(`- ${a[i++]}`);
    } else {
      out.push(`+ ${b[j++]}`);
    }
  }
  while (i < n) out.push(`- ${a[i++]}`);
  while (j < m) out.push(`+ ${b[j++]}`);
  return out.join("\n");
}
