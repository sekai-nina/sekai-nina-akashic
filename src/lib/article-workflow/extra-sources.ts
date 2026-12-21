import { footnoteRe, renumberFootnotes } from "@/lib/articles/footnotes";

/**
 * 記事を作る前の本文で足した出典 (作業台の「メモ」「見返す」から入れた動画など、テンプレートが拾わない素材)。
 *
 * 作る前の本文は、テンプレートの出典に 1..N の番号を振ったうえで、ここにある出典に N+1.. を振って `^[n]` を書く。
 * テンプレートは本文から**自分の出典に無い番号の脚注を落とす** (`normalizeAiBody`) ので、
 * 組み立ての前に印 (`⟦脚注n@t⟧`) に逃がし、番号を決めてから `^[n@t]` に戻す。
 */
export interface ExtraSourceInput {
  /** 作る前の本文で振った番号 */
  no: number;
  assetId: string;
  label: string;
  /** 出典の URL (動画は時刻なし。時刻は本文の `^[n@27:39]` が持つ) */
  url: string | null;
}

const TOKEN_RE = /⟦脚注(\d+)(?:@(\d{1,2}(?::\d{2}){1,2}))?⟧/g;

/** 本文の脚注のうち `nos` の番号のものを印に逃がす (テンプレートの組み立てで落とされないように) */
export function protectExtraFootnotes(body: string, nos: ReadonlySet<number>): string {
  if (nos.size === 0) return body;
  return body.replace(footnoteRe(), (whole, n: string, at: string | undefined) =>
    nos.has(Number(n)) ? `⟦脚注${n}${at ? `@${at}` : ""}⟧` : whole
  );
}

/** 印を `^[n@t]` に戻す。`map` は作る前の番号 → 記事の番号。対応の無い印は外す (宛先の無い脚注を出さない) */
export function restoreExtraFootnotes(body: string, map: ReadonlyMap<number, number>): string {
  return body.replace(TOKEN_RE, (_whole, n: string, at: string | undefined) => {
    const no = map.get(Number(n));
    return no == null ? "" : `^[${no}${at ? `@${at}` : ""}]`;
  });
}

/**
 * 足す出典に記事の番号を振る。テンプレートの出典に同じアセットがあればその番号を使い (足さない)、
 * 無ければテンプレートの最大番号の続きを振る。同じアセットは 1 つにまとめる (動画 1 本につき 1 行)
 */
export function assignExtraSources(
  extras: readonly ExtraSourceInput[],
  rendered: readonly { sourceNo: number; assetId: string | null }[]
): { add: (ExtraSourceInput & { sourceNo: number })[]; map: Map<number, number> } {
  const byAsset = new Map<string, number>();
  for (const s of rendered) if (s.assetId && !byAsset.has(s.assetId)) byAsset.set(s.assetId, s.sourceNo);
  let next = rendered.reduce((max, s) => Math.max(max, s.sourceNo), 0);
  const add: (ExtraSourceInput & { sourceNo: number })[] = [];
  const map = new Map<number, number>();
  for (const e of extras) {
    let no = byAsset.get(e.assetId);
    if (no == null) {
      no = ++next;
      byAsset.set(e.assetId, no);
      add.push({ ...e, sourceNo: no });
    }
    map.set(e.no, no);
  }
  return { add, map };
}

/** テンプレートが振った出典 (作る前の本文の番号 1..N) */
export interface UnsavedTemplateSource {
  sourceNo: number;
  assetId: string | null;
  label: string;
  url: string | null;
}

/**
 * 作る前の本文に出典を引く。テンプレートの出典か足した出典に同じアセットがあればその番号、
 * 無ければ続きの番号で足す (動画 1 本につき 1 つ)
 */
export function citeUnsavedSource(
  template: readonly UnsavedTemplateSource[],
  extras: readonly ExtraSourceInput[],
  source: { assetId: string; label: string; url: string | null }
): { no: number; extras: ExtraSourceInput[] } {
  const hit = template.find((s) => s.assetId === source.assetId) ?? extras.find((e) => e.assetId === source.assetId);
  if (hit) return { no: "no" in hit ? hit.no : hit.sourceNo, extras: [...extras] };
  const no = Math.max(0, ...template.map((s) => s.sourceNo), ...extras.map((e) => e.no)) + 1;
  return { no, extras: [...extras, { no, assetId: source.assetId, label: source.label, url: source.url }] };
}

/**
 * 素材が増減してテンプレートの出典を取り直したとき、作る前の本文の番号をアセットで付け替える。
 * - テンプレートの出典 → 新しいテンプレートの同じアセットの番号。外れたアセットは足した出典に回す
 * - 足した出典 → 新しいテンプレートにあればその番号 (足した出典からは外す)、無ければ新しい最大番号の続き
 * - どちらでもない番号 (手で書いた番号) はそのまま
 */
export function reconcileUnsaved(
  body: string,
  before: readonly UnsavedTemplateSource[],
  extras: readonly ExtraSourceInput[],
  after: readonly UnsavedTemplateSource[]
): { body: string; extras: ExtraSourceInput[] } {
  const afterByAsset = new Map<string, number>();
  for (const s of after) if (s.assetId && !afterByAsset.has(s.assetId)) afterByAsset.set(s.assetId, s.sourceNo);
  let next = after.reduce((max, s) => Math.max(max, s.sourceNo), 0);
  const map = new Map<number, number>();
  const kept: ExtraSourceInput[] = [];
  const carry = (no: number, src: { assetId: string; label: string; url: string | null }) => {
    const to = afterByAsset.get(src.assetId);
    if (to != null) {
      map.set(no, to);
      return;
    }
    const mine = ++next;
    afterByAsset.set(src.assetId, mine);
    kept.push({ no: mine, assetId: src.assetId, label: src.label, url: src.url });
    map.set(no, mine);
  };
  for (const s of before) {
    if (s.assetId) carry(s.sourceNo, { assetId: s.assetId, label: s.label, url: s.url });
  }
  for (const e of extras) carry(e.no, e);
  return { body: renumberFootnotes(body, (n) => map.get(n)), extras: kept };
}
