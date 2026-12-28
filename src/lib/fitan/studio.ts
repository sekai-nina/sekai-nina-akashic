import * as z from "zod";
import { meetGreetTitle } from "@/lib/domain/meetgreets";
import type Anthropic from "@anthropic-ai/sdk";
import type { ArticleTemplate } from "@prisma/client";
import { prisma, withSession } from "@/lib/db";
import { canEditDossier } from "@/lib/auth/dossier-permissions";
import { accessibleClassifications } from "@/lib/classification";
import { getTemplate } from "@/lib/article-workflow/templates";
import type { TalkCopy } from "@/lib/article-workflow/talk-copy";
import { getArticlePromptRules } from "@/lib/domain/article-prompt-setting";
import { findTalkCopies } from "@/lib/domain/talk-copy";
import { noteAsset, dossierContents, dossierWhere } from "@/lib/ops/read";
import type { OpUser, Seen } from "@/lib/ops/define";
import { ARTICLE_TEMPLATE_LABELS } from "@/lib/utils";
import {
  bodyLines, checkEdit, checkMeta, copiedFromPage, MAX_PROPOSALS, selectedLines, toAiText, wikiTitles,
  type EditContext, type Proposal, type ProposalSet,
} from "./proposal";
import { listArticleTags } from "@/lib/domain/articles";
import { watchNotesForPane } from "@/lib/domain/watch-notes";
import { formatTime } from "@/lib/video/watch";
import { metaText, shapeText } from "./shape";
import type { StudioViewing } from "./types";

/**
 * 作業台で、本文への提案を受け取る所。**AI の書いたものは信じず、出典・時刻・要確認・トークの写しをここで確かめる。**
 * 本文にも DB の記事にも書かない。入れるのは人が画面で押したとき、保存も人。
 */
export interface StudioSession {
  dossierId: string;
  articleId: string | null;
  /** この企画の記事 */
  article: { shortId: string; published: boolean } | null;
  body: string;
  lines: string[];
  citations: Map<number, string | null>;
  template: ArticleTemplate | null;
  /** テンプレートの形。要る頼みのときだけ `loadShape` で入れる (service.ts) */
  rules: string | null;
  /** タグ・時期の決め方と、使ってよいタグ。記事がまだ無く、形を渡すときだけ */
  meta: { rules: string; tags: string[] } | null;
  /** この会話で、この本文にこれまでに出した案 */
  previous: Proposal[];
  /** 次の案の番号 (会話を通して続ける) */
  nextNo: number;
  /** 断って書き直させた回数 */
  rejected: number;
  /** トークの写しを言い直させたか (1 回だけ) */
  rewritten: boolean;
  /** 受け取った提案。入ったら頼みは終わり */
  result: { set: ProposalSet; reply: string } | null;
}

/** この回数を超えて直らない案は捨て、確かめられた案だけを出す */
const MAX_REJECTIONS = 2;
/** AI に見せる本文の長さ (文字)。長い記事は選んだ所のまわりだけ */
const BODY_SHOWN = 16_000;

/** 素材ごとの抜粋・メモを AI に見せる長さ (文字) */
const ITEM_NOTE_CHARS = 500;

export const PROPOSE_TOOL = "propose_edits";

const ProposeInput = z.object({
  edits: z
    .array(
      z.object({
        from: z.number().int().min(1).optional().describe("書き直す最初の行。書き直すときだけ"),
        to: z.number().int().min(1).optional().describe("書き直す最後の行。1 行なら省く"),
        after: z.number().int().min(0).optional().describe("この行の後に足す。0 は先頭。足すときだけ"),
        text: z.string().min(1).describe("書き直した行、または足す行。段落 1 つか箇条書き 1 項目"),
        check: z.string().optional().describe("人に確かめてほしいことがあれば 1 文で"),
        revises: z.number().int().min(1).optional().describe("前に出した案を直すときの、その番号。場所が同じなら from・after は要らない"),
      }),
    )
    .min(1)
    .max(MAX_PROPOSALS),
  meta: z
    .object({
      tags: z.array(z.string()).optional(),
      date: z.string().nullish().describe("YYYY-MM-DD"),
      dateDisplay: z.string().nullish(),
      title: z.string().nullish(),
      hitokoto: z.string().nullish().describe("スナップのひとこと。<article_meta> に決まりがあるときだけ"),
    })
    .optional()
    .describe("記事のタグ・時期の案。<article_meta> があるときだけ、その決め方で。本文の案と一緒に出す"),
  reply: z.string().max(400).describe("頼んだ人への返事。何が分かり、何を提案したかを 1〜2 文で。案の本文は書かない"),
});

export function proposeTool(): Anthropic.Tool {
  const { $schema: _, ...schema } = z.toJSONSchema(ProposeInput, { io: "input" }) as Record<string, unknown>;
  return {
    name: PROPOSE_TOOL,
    description:
      "作業台の本文への提案を出す。1 つの提案は段落 1 つか箇条書き 1 項目で、頼んだ人が 1 つずつ入れるかを選ぶ。変えなくてよい行は出さない。" +
      "これを呼ぶと頼みは終わるので、調べ終えてから 1 回だけ、全部まとめて呼ぶ。",
    input_schema: schema as Anthropic.Tool.InputSchema,
    eager_input_streaming: true,
  };
}

export const SWITCH_TOOL = "switch_to_operations";

/** 本文を書く回に来てしまった操作の頼みを、操作の道具がそろった回に渡す (agent.ts が受ける) */
export function switchTool(): Anthropic.Tool {
  return {
    name: SWITCH_TOOL,
    description:
      "頼みが本文を書く・直すことでなく、Akashic の操作 (聖地の登録・記事や企画への追加、素材を企画に入れる・外す、タグ・人、辞典、公開・push・隠す、告知ツイート、クリップ、企画を作る・消す・題名・メモ・リンク・並べ替え・共有、素材の題名・日付・機密・坂井新奈の印・文字起こし・OCR・削除、今日の発見・お知らせ・記念日、ミーグリ・ライブの登録と記事を組むこと、進捗の印、レポ・X 言及監視・曲・口コミ・収集日) だけのときに、" +
      "ほかの道具より先に、最初に 1 回だけ呼ぶ。操作の道具がそろった担当が、同じ頼みを引き受ける。",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  };
}

export const EVENT = { id: true, date: true, format: true, label: true } as const;
/** ミーグリ・ライブの企画なら、その回・ライブも「これ」と言えるようにする */
export function noteEvent(seen: Seen, d: { meetGreet: Parameters<typeof meetGreetTitle>[0] & { id: string } | null; live: { id: string; name: string } | null }): object {
  if (d.meetGreet) seen.meetGreets.set(d.meetGreet.id, { title: meetGreetTitle(d.meetGreet) });
  if (d.live) seen.lives.set(d.live.id, { title: d.live.name });
  return { ...(d.meetGreet ? { meetGreet: { id: d.meetGreet.id, title: meetGreetTitle(d.meetGreet) } } : {}), ...(d.live ? { live: d.live } : {}) };
}

/** 作業台の「見ているもの」。編集できない・機密が上の企画なら null */
export async function readStudio(user: OpUser, v: StudioViewing, seen: Seen): Promise<{ label: string; data: object; session: StudioSession; unsavedArticle?: string } | null> {
  const d = await withSession(user, (tx) =>
    tx.dossier.findFirst({
      where: { ...dossierWhere(user), id: v.dossierId },
      select: { id: true, title: true, ownerId: true, classification: true, viewMode: true, editMode: true, articleTemplate: true, meetGreet: { select: EVENT }, live: { select: { id: true, name: true } } },
    }),
  );
  if (!d || !canEditDossier(user, d)) return null;
  const template: ArticleTemplate | null = d.articleTemplate ?? (d.meetGreet ? "meetgreet" : d.live ? "live" : null);
  const lines = bodyLines(v.body);
  const wanted = [...new Set(v.citations.flatMap((c) => c.assetId ?? []))];
  const [dossier, article, assets, notes] = await Promise.all([
    dossierContents({ user, seen }, d.id, ITEM_NOTE_CHARS),
    v.articleId ? prisma.article.findUnique({ where: { id: v.articleId }, select: { shortId: true, title: true, dossierId: true, draft: true, body: true } }) : null,
    wanted.length
      ? withSession(user, (tx) =>
          tx.asset.findMany({ where: { id: { in: wanted }, classification: { in: accessibleClassifications(user.clearance) } }, select: { id: true, title: true, kind: true, canonicalDate: true } }),
        )
      : [],
    v.watchNoteIds?.length ? watchNotesForPane(user, d.id, v.watchNoteIds) : [],
  ]);
  for (const a of assets) noteAsset(seen, a);
  for (const n of notes) {
    // 人が見返して選んだ場面。時刻も中身も見せるので、そのまま出典にしてよい
    if (!seen.assets.has(n.assetId)) seen.assets.set(n.assetId, { title: n.title, meta: "動画" });
    seen.opened.add(n.assetId);
    seen.moments.set(n.assetId, (seen.moments.get(n.assetId) ?? new Map<number, string>()).set(n.sec, n.url ?? ""));
  }
  const visible = new Set(assets.map((a) => a.id));
  const citations = new Map(v.citations.map((c) => [c.no, c.assetId && visible.has(c.assetId) ? c.assetId : null]));
  const selected = selectedLines(v);
  const mine = article?.dossierId === d.id ? article : null;
  if (mine) seen.articles.set(mine.shortId, { title: mine.title });
  return {
    label: `「${d.title || "無題の企画"}」の企画と本文${selected ? `（選んだ ${selected.from === selected.to ? `${selected.from} 行目` : `${selected.from}〜${selected.to} 行目`}）` : ""}${notes.length ? `・見返しメモ ${notes.length} 件` : ""}`,
    data: {
      studio: {
        dossier,
        ...noteEvent(seen, d),
        template: template ? ARTICLE_TEMPLATE_LABELS[template] : null,
        article: mine ? { shortId: mine.shortId, title: mine.title, published: !mine.draft } : null,
        body: lines.length ? numbered(lines, selected?.from ?? null) : "(まだ空)",
        ...(selected ? { selected } : {}),
        ...(notes.length
          ? {
              watchNotes: notes.map((n) => ({
                mark: `^[asset:${n.assetId}@${formatTime(n.sec)}]`,
                title: n.title,
                memo: n.note || "(メモなし。この時刻の場面)",
                captions: n.lines.map((l) => `${formatTime(l.s)} ${l.t}`),
              })),
            }
          : {}),
        citations: [...citations].map(([no, assetId]) => ({ mark: `^[${no}]`, assetId, title: assetId ? seen.assets.get(assetId)?.title : "(渡せない出典・アセットでない出典)" })),
      },
    },
    session: { dossierId: d.id, articleId: v.articleId, article: mine && { shortId: mine.shortId, published: !mine.draft }, body: v.body, lines, citations, template, rules: null, meta: null, previous: [], nextNo: 1, rejected: 0, rewritten: false, result: null },
    ...(mine && mine.body.trim() !== v.body.trim() ? { unsavedArticle: mine.shortId } : {}),
  };
}

/** テンプレートの形。オーナーが設定画面で直していれば、それを使う。記事がまだ無ければ、タグ・時期の決め方も */
export async function loadShape({ template, articleId }: Pick<StudioSession, "template" | "articleId">): Promise<Pick<StudioSession, "rules" | "meta">> {
  const def = template && getTemplate(template);
  if (!def) return { rules: null, meta: null };
  if (!def.needsAi) return { rules: shapeText(def, null), meta: null };
  const [custom, tags] = await Promise.all([getArticlePromptRules(def.key), articleId ? null : listArticleTags()]);
  return { rules: shapeText(def, custom), meta: tags && { rules: metaText(def, custom), tags } };
}

/** `12| 文`。長い本文は、選んだ所 (無ければ終わり) のまわりだけ */
function numbered(lines: string[], focus: number | null): string {
  let from = 0;
  let to = lines.length;
  const size = (a: number, b: number) => lines.slice(a, b).reduce((n, l) => n + l.length + 5, 0);
  if (size(0, to) > BODY_SHOWN) {
    const mid = (focus ?? lines.length) - 1;
    from = to = mid;
    for (let grew = true; grew; ) {
      grew = false;
      if (to < lines.length && size(from, to + 1) <= BODY_SHOWN) (to++, (grew = true));
      if (from > 0 && size(from - 1, to) <= BODY_SHOWN) (from--, (grew = true));
    }
  }
  return [
    ...(from > 0 ? [`(1〜${from} 行目は長いので省略)`] : []),
    ...lines.slice(from, to).map((l, i) => `${from + i + 1}| ${l}`),
    ...(to < lines.length ? [`(${to + 1}〜${lines.length} 行目は長いので省略)`] : []),
  ].join("\n");
}

/** 前に出した案を AI に見せる形にする */
export function previousForAi(previous: readonly Proposal[]): object[] {
  return previous
    .slice(-MAX_PROPOSALS * 2)
    .map((p) => ({
      n: p.n,
      state: { open: "まだ入れていない", inserted: "本文に入れた", skipped: "入れないと決めた" }[p.state],
      where: p.kind === "replace" ? `書き直し: ${p.original}` : p.anchor === null ? "空の本文に書く" : `足す: 「${p.anchor}」の後`,
      text: toAiText(p),
    }));
}

/** 直す案の、いまの本文での場所 */
function relocate(lines: readonly string[], p: Proposal): { from: number; to: number } | { after: number } | null {
  if (p.kind === "insert" && (p.anchor === null || p.anchor === "")) return { after: p.anchor === null ? lines.length : 0 };
  const want = (p.kind === "replace" ? p.original : p.anchor!).split("\n");
  const at = (i: number) => i >= 0 && want.every((l, k) => lines[i + k] === l);
  const i = at(p.line - 1) ? p.line - 1 : lines.findIndex((_, k) => at(k));
  if (i < 0) return null;
  return p.kind === "replace" ? { from: i + 1, to: i + want.length } : { after: i + 1 };
}

/** 提案の道具。断った理由は AI に返して直させる。受け取ったら `studio.result` に置く */
export async function runPropose(user: OpUser, seen: Seen, s: StudioSession, rawInput: unknown): Promise<{ content: object; isError: boolean }> {
  const fail = (error: string) => ({ content: { error }, isError: true });
  const parsed = ProposeInput.safeParse(rawInput);
  if (!parsed.success) return fail(`入力が正しくありません: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join(" / ")}`);
  const { edits, reply } = parsed.data;
  const meta = s.meta && parsed.data.meta ? checkMeta(parsed.data.meta, s.meta.tags, s.template === "quote_situational", s.template === "attribute") : null;

  const names = wikiTitles(edits.map((e) => e.text));
  const titles = new Set(names.length ? (await prisma.article.findMany({ where: { title: { in: names } }, select: { title: true } })).map((a) => a.title) : []);
  const ctx: EditContext = {
    lines: s.lines,
    citations: s.citations,
    isOpened: (id) => seen.opened.has(id),
    label: (id) => seen.assets.get(id)?.title ?? "(題名なし)",
    moments: (id) => seen.moments.get(id),
    page: (id) => seen.web.get(id),
    titles,
  };

  const pageTexts = [...seen.web.values()].flatMap((p) => p.quotes);
  const errors: string[] = [];
  const good: (Omit<Proposal, "n" | "copies" | "state"> & { revises?: number })[] = [];
  const taken: [number, number][] = [];
  edits.forEach((e, i) => {
    const where = `${i + 1} つ目`;
    let place: { from?: number; to?: number; after?: number } = { from: e.from, to: e.to, after: e.after };
    if (e.revises !== undefined) {
      const old = s.previous.findLast((p) => p.n === e.revises);
      if (!old) return void errors.push(`${where}: ${e.revises} 番の案はありません`);
      if (old.state === "inserted") return void errors.push(`${where}: ${e.revises} 番はもう本文に入っています。revises を外し、いまの本文の行を from で指定してください`);
      if (e.from === undefined && e.after === undefined) {
        const at = relocate(s.lines, old);
        if (!at) return void errors.push(`${where}: ${e.revises} 番の場所は、本文が変わって見つかりません。from か after で指定してください`);
        place = at;
      }
    }
    if (place.from !== undefined && place.after !== undefined) return void errors.push(`${where}: from と after はどちらか 1 つにしてください`);
    const r = checkEdit({ ...place, text: e.text, check: e.check }, ctx);
    if (!r.ok) return void errors.push(`${where}: ${r.error}`);
    // 出典に付けていないページの文でも、写しは断る
    const same = copiedFromPage(r.value.text, pageTexts, s.body);
    if (same) return void errors.push(`${where}: ネットのページの文がそのまま入っています (「${same.slice(0, 20)}…」)。事実だけを、自分の短い文で書いてください`);
    if (r.value.kind === "replace") {
      const range: [number, number] = [r.value.line, r.value.line + r.value.original.split("\n").length - 1];
      if (taken.some(([a, b]) => range[0] <= b && a <= range[1])) return void errors.push(`${where}: 同じ行を 2 つの案で書き直しています`);
      taken.push(range);
    }
    good.push({ ...r.value, ...(e.revises === undefined ? {} : { revises: e.revises }) });
  });
  if (errors.length && (s.rejected < MAX_REJECTIONS || good.length === 0)) {
    s.rejected++;
    return fail(`まだ出していません。直して、全部をもう一度出してください。${errors.join(" ／ ")}`);
  }

  // トークの写し。会話で見せたもの全部 (検索の抜粋も) と突き合わせる
  const texts = [...good.map((g) => g.text), ...(meta?.title ? [meta.title] : []), ...(meta?.hitokoto ? [meta.hitokoto] : [])];
  const copies = await findTalkCopies(user, texts.join("\n\n"), { assetIds: [...seen.assets.keys()], baseline: s.body }).catch((e: unknown) => {
    console.error("[fitan] トークの写しを確かめられませんでした", e);
    return null;
  });
  if (copies?.length && !s.rewritten) {
    s.rewritten = true;
    return fail(
      `まだ出していません。次の所がトーク (有料のメッセージ) の文とほぼ同じです。何があったかだけを自分の文で書き直し (語尾だけでなく文の組み立てから変える)、全部をもう一度出してください: ${copies.map((c) => c.text.replace(/\s+/g, " ")).join(" ／ ")}`,
    );
  }

  let next = s.nextNo;
  s.result = {
    reply: reply.trim(),
    set: {
      dossierId: s.dossierId,
      articleId: s.articleId,
      ...(meta ? { meta } : {}),
      items: good.map(({ revises, ...g }) => ({ ...g, n: revises ?? next++, copies: copiesOf(g.text, texts, copies), state: "open" as const })),
    },
  };
  return { content: { ok: true }, isError: false };
}

/** 写しを、それがある案に割り当てる。どの案か決められない写しは全部の案に付ける (止める側に倒す) */
function copiesOf(text: string, all: readonly string[], copies: TalkCopy[] | null): TalkCopy[] | null {
  return copies && copies.filter((c) => text.includes(c.text) || !all.some((t) => t.includes(c.text)));
}
