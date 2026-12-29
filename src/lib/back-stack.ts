/**
 * スマホの上の帯の「戻る」の行き先を決める (docs/site-look.md の「戻る」)。
 *
 * ブラウザの履歴は中身を読めないので、この中で開いた画面のパスを順に覚えておく。
 * 同じパスの中の移動 (条件の変更・拡大表示) は数えない。
 */
export interface BackStack {
  paths: string[];
  at: number;
}

const MAX = 50;

/** 新しい画面を開いた。今と同じパスなら変えない */
export function pushPath(stack: BackStack, path: string): BackStack {
  if (stack.paths[stack.at] === path) return stack;
  const paths = [...stack.paths.slice(0, stack.at + 1), path].slice(-MAX);
  return { paths, at: paths.length - 1 };
}

/** ブラウザの戻る・進む・端のスワイプ。向きは分からないので、近い方 (同じなら前) の同じパスへ移る */
export function popToPath(stack: BackStack, path: string): BackStack {
  if (stack.paths[stack.at] === path) return stack;
  for (let d = 1; d < stack.paths.length; d++) {
    if (stack.paths[stack.at - d] === path) return { ...stack, at: stack.at - d };
    if (stack.paths[stack.at + d] === path) return { ...stack, at: stack.at + d };
  }
  return { paths: [path], at: 0 };
}

/** 今の画面を置き換えた */
export function replacePath(stack: BackStack, path: string): BackStack {
  return { ...stack, paths: stack.paths.map((p, i) => (i === stack.at ? path : p)) };
}

/**
 * - 直前の画面が一覧か、本文の「← 〇〇へ」と同じ画面 → 履歴で戻る (条件と位置が残る)
 * - それ以外の画面から来た・URL を直接開いた → 本文の「← 〇〇へ」と同じ所
 * - 本文に「← 〇〇へ」が無い画面は直前の画面へ。直前が無ければ一覧 (parent)
 */
export function backAction(
  stack: BackStack,
  { pageBack, parent, isList }: { pageBack: string | null; parent: string; isList: (path: string) => boolean }
): { kind: "history" } | { kind: "replace"; href: string } {
  const prev = stack.at > 0 ? stack.paths[stack.at - 1] : undefined;
  if (prev && (!pageBack || prev === pageBack.split(/[?#]/)[0] || isList(prev))) return { kind: "history" };
  return { kind: "replace", href: pageBack ?? parent };
}
