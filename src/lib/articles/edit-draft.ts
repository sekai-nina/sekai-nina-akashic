import type { PlaceVisit } from "@/app/(main)/articles/[shortId]/edit/place-picker";
import { normalizeBody, type ArticleEditFormValues } from "@/lib/articles/edit";
import { cleanAuthor } from "@/lib/articles/author";
import type { NumberedSource } from "@/lib/articles/source-numbering";
import { putDraft } from "@/lib/kept-draft";

export interface ReservedSource {
  shortId: string;
  title: string;
  sourceNo: number;
}

/** 記事の書きかけ。**直した欄だけ**を持つ (戻したときに、触っていない欄の新しい保存を消さない) */
export interface ArticlePatch {
  values?: Partial<ArticleEditFormValues>;
  places?: PlaceVisit[];
  related?: string[];
  /** コラムの著者の名前。"" は「なし」 */
  author?: string;
  hitokoto?: { value: string | null; by: "hand" | "ai" | null };
  reserved?: ReservedSource[];
  numbered?: NumberedSource[];
  reviewed?: boolean;
}

export const articleDraftKey = (shortId: string) => `akashic:draft:article:${shortId}`;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function articlePatch(
  now: { values: ArticleEditFormValues; places: PlaceVisit[]; related: string[]; author?: string | null; hitokoto: ArticlePatch["hitokoto"] | null; reserved: ReservedSource[]; numbered: NumberedSource[]; reviewed: boolean },
  saved: { values: ArticleEditFormValues; places: PlaceVisit[]; related: string[] | null },
): ArticlePatch {
  const values = Object.fromEntries(Object.entries(now.values).filter(([k, v]) => !same(v, saved.values[k as keyof ArticleEditFormValues])));
  return {
    ...(Object.keys(values).length ? { values } : {}),
    ...(same(now.places, saved.places) ? {} : { places: now.places }),
    ...(same(now.related, saved.related) ? {} : { related: now.related }),
    ...(now.author == null ? {} : { author: now.author }),
    ...(now.hitokoto ? { hitokoto: now.hitokoto } : {}),
    ...(now.reserved.length ? { reserved: now.reserved } : {}),
    ...(now.numbered.length ? { numbered: now.numbered } : {}),
    ...(now.reviewed ? { reviewed: true } : {}),
  };
}

/** 控えの中身が、もう保存済みと同じか (保存は届いたが、返事を受け取れなかったときなど) */
export function isArticlePatchSaved(
  p: ArticlePatch,
  saved: { values: ArticleEditFormValues; places: PlaceVisit[]; related: string[]; author?: string; hitokoto: string | null; sources: { id: string; sourceNo: number | null }[]; needsReview: boolean },
): boolean {
  const taken = new Set(saved.sources.map((s) => s.sourceNo));
  return (
    Object.entries(p.values ?? {}).every(([k, v]) => {
      const s = saved.values[k as keyof ArticleEditFormValues];
      return k === "body" ? normalizeBody(String(v)) === normalizeBody(String(s)) : same(v, s);
    }) &&
    (!p.places || same(p.places, saved.places)) &&
    (!p.related || same(p.related, saved.related)) &&
    (p.author === undefined || cleanAuthor(p.author) === (saved.author ?? "")) &&
    (!p.hitokoto || p.hitokoto.value === saved.hitokoto) &&
    (p.reserved ?? []).every((r) => taken.has(r.sourceNo)) &&
    (p.numbered ?? []).every((n) => saved.sources.some((s) => s.id === n.id && s.sourceNo != null)) &&
    (!p.reviewed || !saved.needsReview)
  );
}

/** 前の形の控え (作業台の本文だけ) を、いまの置き場へ移す */
export function moveOldArticleDraft(shortId: string): void {
  if (typeof window === "undefined") return;
  const old = `akashic:studio-draft:${shortId}`;
  try {
    const d = JSON.parse(localStorage.getItem(old) ?? "null");
    if (typeof d?.body !== "string") return;
    const patch: ArticlePatch = { values: { body: d.body }, ...(Array.isArray(d.numbered) && d.numbered.length ? { numbered: d.numbered } : {}) };
    if (putDraft(articleDraftKey(shortId), { id: "old", at: typeof d.at === "number" ? d.at : 0, base: null, patch })) localStorage.removeItem(old);
  } catch {
    // 壊れた控えは無いものとして扱う
  }
}
