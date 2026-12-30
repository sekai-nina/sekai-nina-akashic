import { SKIP, visitParents } from "unist-util-visit-parents";
import type { Html, Image, Paragraph, Parent, PhrasingContent, Root } from "mdast";

/**
 * X (Twitter) の投稿を指す画像記法を埋め込み用の blockquote に変換する。
 *
 * 記事では `![...](https://x.com/<user>/status/<id>)` と画像として書かれている。
 * sekai-nina-site はこれをクライアント JS で差し替えているが、akashic では
 * サーバー側の HTML 生成時に済ませる (クライアントの DOM 操作に依存しない)。
 * 出力するマークアップは widgets.js が探す形と同じなので見た目は揃う。
 * リンクの文字は、widgets.js が読めないとき・投稿が消えているときに残る (描けたときは blockquote ごと外れる)。
 *
 * 実データでは 16 記事に 215 件ある。
 */
const STATUS_RE = /(?:twitter\.com|x\.com)\/[^/]+\/status\/(\d+)/;

export function remarkTweets() {
  return (tree: Root) => {
    const tweets = new Set<unknown>();
    const paragraphs = new Set<Paragraph>();
    visitParents(tree, "image", (node: Image, ancestors: Parent[]) => {
      const parent = ancestors[ancestors.length - 1];
      const index = parent?.children.indexOf(node as never);
      if (!parent || index === undefined || index === -1) return;
      const m = node.url.match(STATUS_RE);
      if (!m) return;
      // リンクに包まれた画像は <a> が空になり blockquote が外へ飛び出すので触らない
      if (parent.type === "link") return;

      const html: Html = {
        type: "html",
        value:
          `<blockquote class="twitter-tweet"><a href="https://twitter.com/x/status/${m[1]}" target="_blank" rel="noopener noreferrer">X の投稿を見る</a></blockquote>`,
      };
      parent.children.splice(index, 1, html);
      tweets.add(html);
      if (parent.type === "paragraph") paragraphs.add(parent as Paragraph);
    });
    if (paragraphs.size === 0) return;
    visitParents(tree, "paragraph", (node: Paragraph, ancestors: Parent[]) => {
      if (!paragraphs.has(node)) return;
      const parent = ancestors[ancestors.length - 1];
      const parts = splitAtTweets(node, tweets);
      const at = parent.children.indexOf(node as never);
      parent.children.splice(at, 1, ...(parts as never[]));
      return [SKIP, at + parts.length];
    });
  };
}

/**
 * blockquote はブロック要素なので、段落の外に出す。段落の中に入れたままだと parse5 が段落を割り、
 * 空の <p></p> や、ツイートの下の空の 1 行 (残った改行)、段落に入らない文ができる。
 * 文と続けて書いてあれば、前後の文をそれぞれ段落にし、ツイートとの間の改行は落とす
 */
function splitAtTweets(p: Paragraph, tweets: ReadonlySet<unknown>): (Paragraph | PhrasingContent)[] {
  const out: (Paragraph | PhrasingContent)[] = [];
  let run: PhrasingContent[] = [];
  const flush = () => {
    const children = trimBreaks(run);
    if (children.length > 0) out.push({ type: "paragraph", children });
    run = [];
  };
  for (const c of p.children) {
    if (tweets.has(c)) {
      flush();
      out.push(c);
    } else {
      run.push(c);
    }
  }
  flush();
  return out;
}

/** 両端の空白と改行を落とす (全角の字下げは残す) */
function trimBreaks(nodes: PhrasingContent[]): PhrasingContent[] {
  const out = [...nodes];
  for (const [end, trim] of [[0, /^[ \t\r\n]+/], [-1, /[ \t\r\n]+$/]] as const) {
    for (let n = out.at(end); n; n = out.at(end)) {
      if (n.type === "text") {
        const value = n.value.replace(trim, "");
        if (value) {
          out.splice(end, 1, { ...n, value });
          break;
        }
      } else if (n.type !== "break") {
        break;
      }
      out.splice(end, 1);
    }
  }
  return out;
}
