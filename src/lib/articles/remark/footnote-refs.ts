import { visit } from "unist-util-visit";
import type { Root, Text, Html, Parent, RootContent } from "mdast";
import { replaceOutsideTags } from "./html-text";
import { footnoteRe, formatFootnoteTime, parseFootnoteTime } from "../footnotes";

/**
 * 本文中の `^[n]` を出典一覧へのアンカーリンクに変換する。
 *
 * これは akashic 独自のプラグイン (sekai-nina-site には無い)。
 * 公開サイトは `^[n]` をクライアント JS でホバーポップアップにしているが、
 * akashic では出典が ArticleSource として構造化され、詳細ページに一覧が
 * あるので、そこへ飛ばすだけで足りる (#40 の設計合意 5)。
 *
 * 実データでは 214 記事に 1536 箇所ある。
 */
const REF = footnoteRe();

// class と `[n]` の表記は公開サイト (記事ページのクライアント JS) に合わせる。
// 見た目は article-content.site.css の `.footnote-link` が付ける。
// 時刻つき (`^[n@27:39]`) は `data-at` に秒を持ち、出典の欄のその時刻 (`#src-n-t<秒>`) を指す
const toAnchor = (n: string, at?: string) => {
  const sec = parseFootnoteTime(at);
  if (sec == null) {
    return `<sup class="footnote-ref"><a class="footnote-link" href="#src-${n}" data-source-no="${n}">[${n}]</a></sup>`;
  }
  return `<sup class="footnote-ref"><a class="footnote-link" href="#src-${n}-t${sec}" data-source-no="${n}" data-at="${sec}" title="${formatFootnoteTime(sec)}">[${n}]</a></sup>`;
};

export function remarkFootnoteRefs() {
  return (tree: Root) => {
    // 先に走る remarkObsidianCallouts がコールアウトのタイトルを生 HTML ノードに
    // 変換してしまうため、text ノードだけを見ていると中の ^[n] を取りこぼす。
    visit(tree, "html", (node: Html) => {
      if (!node.value.includes("^[")) return;
      node.value = replaceOutsideTags(node.value, (t) =>
        t.replace(footnoteRe(), (_, n: string, at: string | undefined) => toAnchor(n, at)),
      );
    });

    visit(tree, "text", (node: Text, index: number | undefined, parent: Parent | undefined) => {
      if (!parent || index === undefined) return;
      const value = node.value;
      if (!REF.test(value)) return;
      REF.lastIndex = 0;

      const out: RootContent[] = [];
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = REF.exec(value)) !== null) {
        if (m.index > last) out.push({ type: "text", value: value.slice(last, m.index) });
        out.push({ type: "html", value: toAnchor(m[1], m[2]) });
        last = m.index + m[0].length;
      }
      if (last < value.length) out.push({ type: "text", value: value.slice(last) });

      parent.children.splice(index, 1, ...out);
      // 差し込んだ分をスキップする (再訪すると無限ループになる)
      return index + out.length;
    });
  };
}
