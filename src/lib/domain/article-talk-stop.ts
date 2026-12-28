import { createHash } from "node:crypto";
import { prismaInternal } from "@/lib/db";
import { findTalkCopies } from "./talk-copy";

/**
 * トーク (有料) と同じ文がある記事の push を、一度止める。
 *
 * 判定は AI の案・確認カードと同じ `findTalkCopies`。どこから送っても必ず通る `pushDirtyArticles` で見るので、
 * push の画面・記事の画面・ふぃたんの確認カード・出演一覧・bot の API のどれも素通りしない。
 *
 * ひとこと (サイトに出すものだけ) も本文と一緒に見る。
 *
 * **「それでも出す」の印 (`mark`) は、見せた記事・本文・同じ文に対してだけ有効。** 本文が 1 字でも変わるか、
 * 企画や出典にトークが増えて同じ文が増えれば、印が合わなくなってもう一度止まる。印は送るたびに受け取り、保存しない。
 */
export interface TalkStop {
  shortId: string;
  title: string;
  /** 記事の中の、トークと同じ文 (記事の文字のまま。どのトークかは出さない) */
  copies: string[];
  mark: string;
}

/** 「それでも出す」を選んだ記事 (shortId → 見せたときの `mark`) */
export type TalkAllowed = Readonly<Record<string, string>>;

/** 画面から来た「それでも出す」の印。形だけ整える (合っているかは送る直前に見る) */
export function parseTalkAllowed(v: unknown): TalkAllowed {
  if (!v || typeof v !== "object") return {};
  return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length <= 64));
}

/** トークと同じ文がある記事が、「それでも出す」の印なしで混ざっていた。何も送っていない */
export class TalkStopError extends Error {
  constructor(readonly stops: TalkStop[]) {
    super(`トークと同じ文があるので、送っていません: ${stops.map((s) => s.title).join("、")}`);
  }
}

/** 確かめられなかった。素通りさせず、何も送らない */
export class TalkCheckFailedError extends Error {
  constructor() {
    super("トークと同じ文が無いかを確かめられなかったので、送っていません。もう一度押してください");
  }
}

export interface ArticleBody {
  shortId: string;
  title: string;
  path: string;
  body: string;
  /** サイトに出すひとこと (`publishableHitokoto`)。本文と同じように確かめる */
  hitokoto?: string | null;
}

const checkedText = (a: ArticleBody) => (a.hitokoto ? `${a.body}\n\n${a.hitokoto}` : a.body);

/** 一度に確かめる記事の数 */
const AT_ONCE = 4;

/**
 * 記事ごとに、出典 (未反映も) と企画の素材にあるトークと同じ文を探す。無い記事は返さない。
 *
 * 送る人の権限で結果が変わらないように、いつも全部の素材と突き合わせる。返すのは記事の文だけで、
 * 素材の題や中身は返さない
 */
export async function findTalkStops(articles: readonly ArticleBody[]): Promise<TalkStop[]> {
  if (articles.length === 0) return [];
  try {
    const rows = await prismaInternal.article.findMany({
      where: { shortId: { in: articles.map((a) => a.shortId) } },
      select: {
        shortId: true,
        sources: { where: { assetId: { not: null } }, select: { assetId: true } },
        dossier: { select: { items: { where: { assetId: { not: null } }, select: { assetId: true } } } },
      },
    });
    const assets = new Map(rows.map((r) => [r.shortId, [...r.sources, ...(r.dossier?.items ?? [])].flatMap((x) => x.assetId ?? [])]));
    const stops: TalkStop[] = [];
    for (let i = 0; i < articles.length; i += AT_ONCE) {
      const found = await Promise.all(
        articles.slice(i, i + AT_ONCE).map((a) => findTalkCopies({ clearance: "restricted" }, checkedText(a), { assetIds: assets.get(a.shortId) ?? [] })),
      );
      found.forEach((copies, n) => {
        const a = articles[i + n];
        if (copies.length) stops.push(stopOf(a, [...new Set(copies.map((c) => c.text.replace(/\s+/g, " ").trim()))]));
      });
    }
    return stops;
  } catch (e) {
    console.error("[push] トークと同じ文が無いかを確かめられませんでした", e instanceof Error ? e.message : e);
    throw new TalkCheckFailedError();
  }
}

function stopOf(a: ArticleBody, copies: string[]): TalkStop {
  const mark = createHash("sha256").update(JSON.stringify([a.shortId, checkedText(a), copies])).digest("hex");
  return { shortId: a.shortId, title: a.title || a.path, copies, mark };
}

/** 印の無い記事が 1 本でもあれば、全部を送らずに止める。返すのは、印があって通した記事 */
export async function assertNoTalkStops(articles: readonly ArticleBody[], allowed: TalkAllowed = {}): Promise<TalkStop[]> {
  const stops = await findTalkStops(articles);
  const left = stops.filter((s) => !Object.hasOwn(allowed, s.shortId) || allowed[s.shortId] !== s.mark);
  if (left.length) throw new TalkStopError(left);
  return stops;
}
