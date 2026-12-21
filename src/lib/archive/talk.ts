/**
 * 年表・名言・はじめての章 (1・3・4 章) からトーク (有料) の文を外す (オーナーの決定)。
 *
 * 坂井新奈辞典と同じ方針: トークは「回数と時期だけ」出し、文は出さない。
 * アイテムごと外すと、トークの行が何件・いつあったか (= 辞典で言う回数と時期) まで消えるので、
 * 行は残し、本文に当たるもの (キャプション・メモ・抜粋・アセットの題・URL) を空にする。
 * 出典の種類 (`asset.sourceType` = `import`) と日付は残る。サイトは文の無い行を本文として出さない
 */

/** アセットの sourceType が import ならトーク (他メンバーのトーク・文字起こしも含む) */
export const TALK_SOURCE_TYPE = "import";

interface CuratedLike {
  caption: string;
  note: string;
  excerpt: string;
  asset: { title: string; sourceType: string; url: string | null } | null;
}

export function redactTalkItem<T extends CuratedLike>(item: T): T {
  if (item.asset?.sourceType !== TALK_SOURCE_TYPE) return item;
  return { ...item, caption: "", note: "", excerpt: "", asset: { ...item.asset, title: "", url: null } };
}
