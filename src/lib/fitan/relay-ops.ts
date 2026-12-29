import { OPS } from "@/lib/ops";
import type { Op } from "@/lib/ops/define";

/**
 * Discord から使える操作 (docs/discord-fitan-design.md の 10)。
 *
 * **読む操作と、すぐ戻せる操作は自動で渡す。** ペーンに操作を足せば、Discord でもそのまま使える。
 * 渡さないものだけを `HELD` に書く。確認カードの操作は種類で落ちるので書かなくてよい。そのうち公開と削除だけは、
 * `DECIDES` に書いたものを、別の入口・別の鍵 (remote.ts) で受ける。すぐ戻せる操作でも、公開サイトに出ているものを変えるとき・見られる人を
 * 広げるとき (`CardDraft.exposes`) は、その場で画面へ案内する (tools.ts)。
 */
export const HELD: Readonly<Record<string, string>> = {
  "scene.setAbsent": "映像を見て決める",
  "repo.pick": "ポストを 1 件ずつ読んで決める",
  "dictionary.setCandidates": "候補の言葉を 1 つずつ見て決める",
  "dictionary.examples": "使用例を読み比べて決める",
};

export const isRelayOp = (op: Pick<Op, "name" | "risk">) => (op.risk === "read" || op.risk === "undoable") && !(op.name in HELD);

/** Discord で、中身を見て 2 回押すもの */
export type DecideKind = "publish" | "delete";
/**
 * 公開・削除のうち、Discord で受けるもの (docs/discord-fitan-design.md の 6)。**ここに書いたものだけ。**
 * 機密・見られる人・告知・お金がかかるもの・下書きの確定などは受けない。実行できるのは remote.ts だけで、中継のボタン (relay-press.ts) は断る
 */
export const DECIDES: Readonly<Record<string, DecideKind>> = {
  "article.push": "publish",
  "article.hide": "publish",
  "anniversary.delete": "delete",
  "announcement.delete": "delete",
  "asset.delete": "delete",
  "clip.delete": "delete",
  "dictionary.delete": "delete",
  "dossier.delete": "delete",
  "event.delete": "delete",
  "place.delete": "delete",
  "repo.delete": "delete",
};
/** いま受けられる種類 (鍵の持ち主か・止めていないか・6 桁を登録したか) */
export type Decides = Readonly<Record<DecideKind, boolean>>;
export const NO_DECIDES: Decides = { publish: false, delete: false };
export const canRelay = (op: Pick<Op, "name" | "risk">, decides: Decides) => isRelayOp(op) || (op.name in DECIDES && decides[DECIDES[op.name]]);

/** 本文を書く頼み。操作ではないが、画面へ案内することがある */
export const WRITE_BODY = "article.write";

/** 操作の名前 (か、その頭) ごとの画面。`article.push` のように名前で書いたものが先 */
const SCREENS: Record<string, { name: string; path: string }> = {
  "article.push": { name: "送信待ちの記事", path: "/articles/push" },
  "article.listPush": { name: "送信待ちの記事", path: "/articles/push" },
  [WRITE_BODY]: { name: "企画の作業台", path: "/studio" },
  "progress.listRow": { name: "記事化の進捗", path: "/progress" },
  "dictionary.setCandidates": { name: "坂井新奈辞典", path: "/dictionary" },
  article: { name: "記事", path: "/articles" },
  tweet: { name: "告知ツイート", path: "/articles/tweets" },
  dossier: { name: "企画の作業台", path: "/studio" },
  asset: { name: "素材", path: "/assets" },
  caption: { name: "素材", path: "/assets" },
  clip: { name: "クリップ", path: "/clips" },
  dictionary: { name: "坂井新奈辞典", path: "/dictionary" },
  place: { name: "聖地マップ", path: "/places" },
  announcement: { name: "お知らせ", path: "/announcements" },
  anniversary: { name: "記念日", path: "/anniversaries" },
  discovery: { name: "今日の発見", path: "/discoveries" },
  scene: { name: "動画の場面", path: "/video-scenes" },
  meetgreet: { name: "ミーグリ", path: "/meetgreets" },
  live: { name: "ライブの記事", path: "/lives/work" },
  event: { name: "企画の作業台", path: "/studio" },
  progress: { name: "記事化の進捗", path: "/progress" },
  repo: { name: "X のレポ収集", path: "/repo" },
  mention: { name: "X 言及監視", path: "/mentions" },
  song: { name: "曲", path: "/songs" },
  testimonial: { name: "口コミ", path: "/testimonials" },
  collected: { name: "収集カバレッジ", path: "/coverage" },
  site: { name: "今日の発見", path: "/discoveries" },
};

/** できないことの案内。**文は Akashic が決め、AI は操作の名前を選ぶだけ** */
export interface Guide {
  op: string;
  label: string;
  screen: string;
  path: string;
}

/** `at` は、その操作の画面の中の 1 件のページなら使う */
export function guideFor(name: string, at: string | null = null): Guide | null {
  const op = OPS.find((o) => o.name === name);
  const screen = SCREENS[name] ?? SCREENS[name.split(".")[0]];
  const label = name === WRITE_BODY ? "本文を書く・直す" : op?.label;
  return screen && label ? { op: name, label, screen: screen.name, path: at?.startsWith(`${screen.path}/`) ? at.split(/[?#]/)[0] : screen.path } : null;
}

/** 案内できる操作。渡していないものと、サイトに出ているものを変えるとき */
export const GUIDED: readonly string[] = [WRITE_BODY, ...OPS.filter((o) => !isRelayOp(o) && o.tool !== null).map((o) => o.name)];
export const GUIDE_TOOL = "show_screen";
/** 1 回の頼みで案内する数 */
export const MAX_GUIDES = 3;

/** 操作の動詞を「〜しました」「〜しますか？」にする。`作る・直す` のように 2 つ以上あるものは、どちらをしたか言えないのでまとめる */
export function wording(label: string, tail: "done" | "ask"): string {
  const end = tail === "done" ? "ました" : "ますか？";
  if (/[うくぐすつぬぶむる]・[^・」]{1,6}[うくぐすつぬぶむる]$/.test(label)) return `${label.replace(/(?:[^\sをにかの]{1,6}・)+[^・]{1,6}$/, "") || label}変更し${end}`;
  const stem = label.replace(/する$/, "し").replace(/(作|送)る$/, "$1り").replace(/る$/, "");
  if (stem !== label) return `${stem}${end}`;
  const kana: Record<string, string> = { う: "い", く: "き", ぐ: "ぎ", す: "し", つ: "ち", ぬ: "に", ぶ: "び", む: "み" };
  const last = kana[label.slice(-1)];
  return last ? `${label.slice(0, -1)}${last}${end}` : `${label}: ${tail === "done" ? "変更しました" : "変更しますか？"}`;
}
