/**
 * 公開後に変わったブログの、写真と本文の移り変わり (docs/look-back-design.md の「公開後に変わったブログ」)。純粋な部品だけ。
 *
 * 版は本文 (`AssetTextRevision`) が持つ。本文の `{{IMG:id}}` の並びを前の版と比べて、差し替え・追加・削除を出す。
 * 写真は差し替わるたびに別のアセットになるので、前の版の本文は前の写真を指したまま残る
 */
import { diffChars } from "diff";
import { IMG_PLACEHOLDER_RE, toJstDateTimeLocal } from "@/lib/utils";

/** 公開からこの時間の内に保存したものだけを「公開時の」と言う */
const AT_PUBLISH_MS = 60 * 60 * 1000;
/** 本文の直しの前後に付ける文字数 */
const CONTEXT_CHARS = 12;
/** 履歴に出す直しの上限 (全部は素材の画面の「版の履歴」で見る) */
const MAX_HUNKS = 12;
/** 比べるのをやめる時間。全文の書き直しは差分が読めないので、あきらめて全文の前後にする */
const DIFF_TIMEOUT_MS = 300;

/** 本文の中の写真の番号。出てくる順で、同じものは 1 回 */
export const imageIdsOf = (content: string): string[] => [...new Set([...content.matchAll(IMG_PLACEHOLDER_RE)].map((m) => m[0].slice(6, -2)))];

/** 写真の印を落として空白をならした文。空白と改行だけの違いは直しに数えない */
const wordsOf = (content: string) => content.replace(IMG_PLACEHOLDER_RE, " ").replace(/\s+/g, " ").trim();
const noSpace = (s: string) => s.replace(/\s+/g, "");

export interface ImageChange {
  /** 前の並びでこの写真があった所が、別の写真に替わった。枚数は前と後で違うことがある */
  swapped: { before: string[]; after: string[] }[];
  added: string[];
  removed: string[];
}

/** 本文を、写真と、写真のあいだの文に分ける。文は、離れた所の差し替えを別々に数えるための目印 */
function piecesOf(content: string): Piece[] {
  const seen = new Set<string>();
  return content.split(new RegExp(`(${IMG_PLACEHOLDER_RE.source})`)).flatMap((part, i): Piece[] => {
    const value = i % 2 ? part.slice(6, -2) : noSpace(wordsOf(part));
    if (!value || (i % 2 && seen.has(value))) return [];
    if (i % 2) seen.add(value);
    return [{ key: `${i % 2 ? "写真" : "文"}:${value}`, image: i % 2 ? value : null }];
  });
}
interface Piece { key: string; image: string | null }

/** 本文の写真の並びを比べる。並び替えだけなら何も出ない */
export function diffImages(beforeContent: string, afterContent: string): ImageChange {
  const [before, after] = [piecesOf(beforeContent), piecesOf(afterContent)];
  const both = new Set(before.map((p) => p.key).filter((key) => after.some((p) => p.key === key)));
  const common = longestCommon(before.flatMap((p) => (both.has(p.key) ? [p.key] : [])), after.flatMap((p) => (both.has(p.key) ? [p.key] : [])));
  const change: ImageChange = { swapped: [], added: [], removed: [] };
  const gone = gaps(before, common, both);
  const come = gaps(after, common, both);
  gone.forEach((was, i) => {
    const now = come[i];
    if (was.length && was.length === now.length) was.forEach((id, k) => change.swapped.push({ before: [id], after: [now[k]] }));
    else if (was.length && now.length) change.swapped.push({ before: was, after: now });
    else {
      change.removed.push(...was);
      change.added.push(...now);
    }
  });
  return change;
}

/** 動いていない写真と文 (common) で区切った、そのあいだの写真。場所だけ動いた写真 (both) は数えない */
function gaps(pieces: Piece[], common: string[], both: Set<string>): string[][] {
  const out: string[][] = [[]];
  let at = 0;
  for (const { key, image } of pieces) {
    if (key === common[at]) {
      at++;
      out.push([]);
    } else if (image && !both.has(key)) out[out.length - 1].push(image);
  }
  return out;
}

function longestCommon(a: string[], b: string[]): string[] {
  const len = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out: string[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      out.push(a[i]);
      i++;
      j++;
    } else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return out;
}

export interface TextPart { kind: "same" | "del" | "ins"; text: string }
/** 直した 1 か所。前後の文を少し付ける */
export type TextHunk = TextPart[];

/** 本文の直し。写真の印と空白だけの違いなら空 */
export function diffText(before: string, after: string): { hunks: TextHunk[]; more: number } {
  const [a, b] = [wordsOf(before), wordsOf(after)];
  if (noSpace(a) === noSpace(b)) return { hunks: [], more: 0 };
  const parts = diffChars(a, b, { timeout: DIFF_TIMEOUT_MS }) ?? [{ value: a, removed: true, added: false }, { value: b, removed: false, added: true }];
  const hunks: TextHunk[] = [];
  const keep = (hunk: TextHunk) => hunk.some((x) => x.kind !== "same" && noSpace(x.text)) && hunks.push(hunk);
  let now: TextHunk | null = null;
  parts.forEach((p, i) => {
    if (p.added || p.removed) {
      now ??= [];
      now.push({ kind: p.added ? "ins" : "del", text: p.value });
      return;
    }
    const last = i === parts.length - 1;
    if (now && !last && p.value.length <= CONTEXT_CHARS * 2) {
      now.push({ kind: "same", text: p.value });
      return;
    }
    if (now) {
      now.push({ kind: "same", text: head(p.value) });
      keep(now);
      now = null;
    }
    if (!last) now = [{ kind: "same", text: tail(p.value) }];
  });
  if (now) keep(now);
  return { hunks: hunks.slice(0, MAX_HUNKS), more: Math.max(0, hunks.length - MAX_HUNKS) };
}
// 絵文字を半分に切らないよう、文字ごとに分けて数える
const head = (s: string) => (s.length > CONTEXT_CHARS ? `${[...s].slice(0, CONTEXT_CHARS).join("")}…` : s);
const tail = (s: string) => (s.length > CONTEXT_CHARS ? `…${[...s].slice(-CONTEXT_CHARS).join("")}` : s);

/** 本文の 1 つの版。古い順に渡す */
export interface BlogVersion { content: string; fetchedAt: string }

/** ある時期にその場所にあった写真 */
export interface PhotoEra {
  ids: string[];
  /** 公式で替わった日時 (分からなければ null) */
  officialAt: string | null;
  /** 保存した・気付いた日時 */
  savedAt: string;
  /** いちばん初めに保存した版の写真 */
  first: boolean;
  /** 差し替えではなく、あとから足された写真 */
  added: boolean;
}
/** 差し替わった場所。`now` がいまの写真、`past` は新しい順 */
export interface PhotoSwap { now: PhotoEra; past: PhotoEra[] }

export interface BlogEvent extends ImageChange {
  officialAt: string | null;
  noticedAt: string;
  text: TextHunk[];
  /** 出しきれなかった直しの数 */
  moreText: number;
}

export interface BlogChanges {
  swaps: PhotoSwap[];
  /** 新しい順 */
  events: BlogEvent[];
  first: { savedAt: string; images: number; atPublish: boolean };
  /** 変わった写真の枚数 (差し替えは前と後の多い方) */
  photos: number;
  text: boolean;
}

/**
 * 版の並びから、いまの写真ごとの前の写真と、変更の履歴を出す。変わっていなければ null。
 * `officialAt` は写真ごとの公式の更新日時 (AssetRelation.metadata)
 */
export function blogChanges(versions: BlogVersion[], officialAt: (imageId: string) => string | null, publishedAt: string | null): BlogChanges | null {
  if (versions.length < 2) return null;
  const firstAt = versions[0].fetchedAt;
  let swaps: PhotoSwap[] = [];
  // 写真ごとの、その場所に出た時
  type Since = Pick<PhotoEra, "savedAt" | "first" | "added">;
  const since = new Map<string, Since>(imageIdsOf(versions[0].content).map((id) => [id, { savedAt: firstAt, first: true, added: false }]));
  const eraOf = (ids: string[]): PhotoEra => {
    const all = ids.flatMap((id) => since.get(id) ?? []);
    const last = all.reduce((a, b) => (b.savedAt > a.savedAt ? b : a), all[0]);
    return { ids, officialAt: latest(ids.map(officialAt)), ...last };
  };
  const events: BlogEvent[] = [];
  for (let i = 1; i < versions.length; i++) {
    const [prev, next] = [versions[i - 1], versions[i]];
    const change = diffImages(prev.content, next.content);
    const { hunks, more } = diffText(prev.content, next.content);
    const fresh = [...change.added, ...change.swapped.flatMap((s) => s.after)];
    if (!fresh.length && !change.removed.length && !hunks.length) continue;
    for (const { before, after } of change.swapped) {
      const older = swaps.filter((s) => s.now.ids.some((id) => before.includes(id)));
      const past = [eraOf(before), ...older.flatMap((s) => s.past)];
      for (const id of after) since.set(id, { savedAt: next.fetchedAt, first: false, added: false });
      // まとめて替わった写真のうち一部だけがまた替わったら、残りの写真の「前」はそのまま
      const rest = older.flatMap((s) => {
        const ids = s.now.ids.filter((id) => !before.includes(id));
        return ids.length ? [{ now: { ...s.now, ids }, past: s.past }] : [];
      });
      swaps = [...swaps.filter((s) => !older.includes(s)), ...rest, { now: eraOf(after), past }];
    }
    for (const id of change.added) since.set(id, { savedAt: next.fetchedAt, first: false, added: true });
    events.unshift({ ...change, officialAt: latest(fresh.map(officialAt)), noticedAt: next.fetchedAt, text: hunks, moreText: more });
  }
  if (!events.length) return null;
  const current = new Set(imageIdsOf(versions[versions.length - 1].content));
  return {
    // 差し替えたあとで消えた写真には、切り替えを付ける場所が無い (履歴で見る)
    swaps: swaps.flatMap((s) => {
      const ids = s.now.ids.filter((id) => current.has(id));
      const shown = new Set([ids.join()]);
      const past = s.past.filter((p) => !shown.has(p.ids.join()) && shown.add(p.ids.join()));
      return ids.length && past.length ? [{ now: { ...s.now, ids }, past }] : [];
    }),
    events,
    first: {
      savedAt: firstAt,
      images: imageIdsOf(versions[0].content).length,
      atPublish: !!publishedAt && Math.abs(Date.parse(firstAt) - Date.parse(publishedAt)) < AT_PUBLISH_MS,
    },
    photos: events.reduce((n, e) => n + e.added.length + e.removed.length + e.swapped.reduce((m, s) => m + Math.max(s.before.length, s.after.length), 0), 0),
    text: events.some((e) => e.text.length > 0),
  };
}

const latest = (dates: (string | null)[]): string | null => dates.reduce((a, b) => (b && (!a || b > a) ? b : a), null);

// ---------- 画面の文 ----------

/** 「1月1日 20:47」。ブログの年と違えば年から出す */
export function versionTime(iso: string, blogDate: string | null): string {
  const [date, time] = toJstDateTimeLocal(new Date(iso)).split("T");
  const [y, m, d] = date.split("-").map(Number);
  return `${blogDate && Number(blogDate.slice(0, 4)) === y ? "" : `${y}年`}${m}月${d}日 ${time.replace(/^0/, "")}`;
}

/** 写真の下に出す 1 行 */
export function eraCaption(era: PhotoEra, blogDate: string | null, atPublish: boolean): string {
  if (era.first) return `${versionTime(era.savedAt, blogDate)} に保存${atPublish ? "。公開時の写真" : ""}`;
  const how = era.added ? "追加" : "差し替え";
  return era.officialAt ? `${versionTime(era.officialAt, blogDate)} に${how}` : `${versionTime(era.savedAt, blogDate)} に気付いた${how}`;
}

/** 切り替えのボタンの名前。枚数が前と後で違うときは枚数も出す */
export function eraLabel(swap: PhotoSwap, index: number): string {
  const eras = [swap.now, ...swap.past];
  const name = index === 0 ? "今の写真" : index === 1 ? "前の写真" : `${index} つ前の写真`;
  return eras.some((e) => e.ids.length !== eras[0].ids.length) ? `${name} ${eras[index].ids.length} 枚` : name;
}

/** 題の下の札 (「公開後に変更：写真 1 枚・本文」) */
export const changesLabel = (c: Pick<BlogChanges, "photos" | "text">) => `公開後に変更：${[c.photos ? `写真 ${c.photos} 枚` : "", c.text ? "本文" : ""].filter(Boolean).join("・")}`;
