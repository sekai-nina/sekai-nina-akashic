import { SKIP, visit } from "unist-util-visit";
import type { Root, Element } from "hast";

/**
 * src の無い iframe を外し、中身だけ残す (rehype 側。サニタイズの直後に置く)。
 *
 * どの URL を許すかは sanitize-schema.ts が決める。許していない URL は src の属性だけが落ちるので、
 * そのままだと空の枠が残る。サニタイズが許していない要素を外すときと同じ形 (中身は残す) にそろえる。
 */
export function rehypeDropEmptyIframes() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element, index, parent) => {
      if (node.tagName !== "iframe" || node.properties.src || !parent || index === undefined) return;
      parent.children.splice(index, 1, ...node.children);
      return [SKIP, index];
    });
  };
}
