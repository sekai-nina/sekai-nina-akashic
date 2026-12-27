// sekai-nina-site の src/utils/remark-table-trailing-note.ts からの移植。
// 公開サイトと同じ見た目を出すため、挙動を変えずにそのまま持ってきている。
// 元を直したらこちらも直すこと。

import { visit, SKIP } from 'unist-util-visit';
import type { Root, Table, Paragraph } from 'mdast';

/**
 * Remark plugin: 表の直後に空行なしで書いた行を、表の行ではなく表の注記にする。
 *
 *   | 日付 | 会場 | 備考 |
 *   | --- | --- | --- |
 *   | 2026/7/15 | ぴあアリーナMM | +ママのドレス |
 *   共通披露曲：円周率 / どこまでが道なんだ？ / …
 *
 * GFM はこの最終行を「1 列目だけ埋まった行」として表に取り込むため、長い文が
 * 1 列目の幅を押し広げて他の列が潰れる。Obsidian でも同じ解釈なので書き手は
 * 気づきにくく、記事は Akashic 管理で直せない。そこで、ソース上で `|` を
 * 含まない行（= lazy continuation）から作られた末尾の行だけを表から外し、
 * 表の直後の段落（.table-note）として描画する。
 */
export function remarkTableTrailingNote() {
  return (tree: Root, file: { value?: unknown }) => {
    const source = typeof file.value === 'string' ? file.value : '';
    if (!source) return;
    const lines = source.split('\n');

    visit(tree, 'table', (node: Table, index, parent) => {
      if (!parent || index === undefined) return;

      const notes: Paragraph[] = [];
      while (node.children.length > 1) {
        const row = node.children[node.children.length - 1];
        const line = row.position ? lines[row.position.start.line - 1] : undefined;
        if (line === undefined || line.includes('|')) break;
        const [first, ...rest] = row.children;
        if (!first || rest.some((c) => c.children.length > 0)) break;
        node.children.pop();
        notes.unshift({
          type: 'paragraph',
          children: first.children,
          data: { hProperties: { className: ['table-note'] } },
        });
      }
      if (notes.length === 0) return;

      parent.children.splice(index + 1, 0, ...notes);
      return [SKIP, index + 1 + notes.length];
    });
  };
}
