// sekai-nina-site の src/utils/remark-media-badge.ts からの移植。
// 公開サイトと同じ見た目を出すため、挙動を変えずにそのまま持ってきている。
// 元を直したらこちらも直すこと (共有パッケージ化は #44 で検討)。
// 見本 (同じ入力と期待値) は ../site-parity.test.ts。

import { visit } from 'unist-util-visit';
import type { ListItem, Paragraph, Root, Text } from 'mdast';

/**
 * Remark plugin: 関連メディアの行の頭の【トーク・画像】を、画像か動画かがぱっと見で分かる印にする。
 *
 *   - 【トーク・画像】坂井新奈トーク 2026.12.15 9:16^[1]
 *   →  (アイコン 画像) 坂井新奈トーク 2026.12.15 9:16[1]
 *
 * - 記事の本文（Akashic が作る文字）は変えず、表示だけを変える
 * - 「トーク」「ブログ」は後ろの題名に同じ語があれば消す。題名から出どころが分からないときは
 *   【ひなたぼっこ日記】のように残す（DESIGN.md 原則 5）
 * - 種類の書かれていない【SHOWROOM】や知らない形、番号つきのリスト、行の途中の【】は何もしない
 */

const RECT = '<rect x="3" y="4" width="18" height="16" rx="2"/>';

const KINDS: Record<string, { name: string; icon: string }> = {
  画像: { name: 'image', icon: `${RECT}<circle cx="9" cy="10" r="1.6"/><path d="M4 18l5-5 3 3 4-4 5 5"/>` },
  動画: { name: 'video', icon: `${RECT}<path d="M10 9l5 3-5 3z" fill="currentColor"/>` },
  音声: { name: 'audio', icon: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4"/>' },
  テキスト: { name: 'text', icon: '<path d="M4 6h16M4 12h16M4 18h10"/>' },
};

const HEAD = /^\s*【(?:([^【】]+)・)?(画像|動画|音声|テキスト)】\s*/;

function badgeHtml(kind: string): string {
  const { name, icon } = KINDS[kind];
  // 末尾の空白は、コピーや読み上げで題名とくっつかないようにするため（見た目には出ない）
  return `<span class="media-badge media-badge--${name}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${icon}</svg>${kind} </span>`;
}

function plainText(node: any): string {
  if (typeof node.value === 'string') return node.value;
  return (node.children ?? []).map(plainText).join('');
}

export function remarkMediaBadge() {
  return (tree: Root) => {
    visit(tree, 'listItem', (item: ListItem, _index, parent) => {
      if (parent?.type !== 'list' || parent.ordered) return;
      const para = item.children[0] as Paragraph | undefined;
      if (para?.type !== 'paragraph') return;

      // 更新箇所の印（remark-update-diff の span）に包まれていたら、その中の文字を見る
      let first: any = para.children[0];
      if (first?.type === 'updatedMark') first = first.children[0];
      if (first?.type !== 'text') return;
      const match = (first as Text).value.match(HEAD);
      if (!match) return;

      const [head, source, kind] = match;
      // 題名の「」の中（ブログの題など）にたまたま同じ語があっても、出どころが書いてあることにはならない
      const title = plainText(para).slice(head.length).replace(/「[^」]*」/g, '');
      const keep = source && !title.includes(source) ? `【${source}】` : '';
      first.value = keep + first.value.slice(head.length);

      // 印は更新箇所の色の外に置く
      para.children.unshift({ type: 'html', value: badgeHtml(kind) });
      item.data = {
        ...item.data,
        hProperties: { ...item.data?.hProperties, className: ['media-item', `media-item--${KINDS[kind].name}`] },
      };
    });
  };
}
