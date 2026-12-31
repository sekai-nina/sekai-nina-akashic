/**
 * コラムの著者 (frontmatter の `author` / `author_icon`)。
 *
 * 公開サイトは題名の下に「筆者 ただ」とアイコンを出す。モデル化せず `Article.frontmatterExtra` に入っている。
 * アイコンは公開サイトの `public/` のパス。無ければ名前だけが出る (崩れない)。
 * 画面から送るのは名前だけで、アイコンはこれまでのコラムから引く。
 */

export interface ArticleAuthor {
  name: string;
  /** 例: `/author-lightblue.webp`。無ければ null */
  icon: string | null;
}

export const AUTHOR_MAX = 30;

/** 著者の欄を出す記事か */
export const hasAuthorField = (type: string | null) => type === "column";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 前後の空白・改行・制御文字を落とす。空は「なし」 */
export const cleanAuthor = (raw: string) => raw.normalize("NFC").replace(/[\s\p{Cc}]+/gu, " ").trim();

export const authorError = (name: string): string | null => ([...name].length > AUTHOR_MAX ? `著者は ${AUTHOR_MAX} 字までです` : null);

/** 著者。入っていない (キーが無い・null・空) なら null */
export function readAuthor(extra: unknown): ArticleAuthor | null {
  if (!isRecord(extra)) return null;
  const name = text(extra.author);
  return name ? { name, icon: text(extra.author_icon) || null } : null;
}

/** `author` / `author_icon` だけを差し替える。無い値はキーごと消す。ほかのキーは触らない */
export function withAuthor(extra: unknown, author: ArticleAuthor | null): Record<string, unknown> {
  const { author: _name, author_icon: _icon, ...rest } = isRecord(extra) ? extra : {};
  return { ...rest, ...(author ? { author: author.name } : {}), ...(author?.icon ? { author_icon: author.icon } : {}) };
}

/** 使われている著者を多い順に。同じ名前は 1 つにまとめ、アイコンのあるほうを採る */
export function collectAuthors(extras: readonly unknown[]): ArticleAuthor[] {
  const found = new Map<string, ArticleAuthor & { count: number }>();
  for (const extra of extras) {
    const a = readAuthor(extra);
    if (!a) continue;
    const prev = found.get(a.name);
    found.set(a.name, { name: a.name, icon: prev?.icon ?? a.icon, count: (prev?.count ?? 0) + 1 });
  }
  return [...found.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ja")).map(({ name, icon }) => ({ name, icon }));
}

/** 著者が空のコラムか。公開の確認で知らせる (公開は止めない) */
export const isColumnWithoutAuthor = (a: { type: string | null; frontmatterExtra: unknown }) => hasAuthorField(a.type) && !readAuthor(a.frontmatterExtra);
