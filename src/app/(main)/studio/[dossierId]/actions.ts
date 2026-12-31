"use server";

import { rangeText } from "@/lib/look-back/media-time";
import { requireRole } from "@/lib/auth/require-role";
import { search } from "@/lib/search";
import { listClips } from "@/lib/domain/clips";
import { groupClipRows } from "@/lib/clips/group";
import { getDossierArticleWorkflow } from "@/lib/domain/dossier-article-workflow";
import { setMaterialSkipped } from "@/lib/domain/dossier-sync-queue";
import { getMeetGreet, listMaterialCandidates as listMeetGreetCandidates } from "@/lib/domain/meetgreets";
import { getLive, listMaterialCandidates as listLiveCandidates } from "@/lib/domain/lives";
import type { CandidateGroup } from "@/lib/meetgreet/candidates";
import type { RepoTweetStatus, TextType } from "@prisma/client";
import { addAssetItem } from "@/lib/domain/dossiers";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { assistArticleText, type AssistRequest, type AssistResult } from "@/lib/domain/article-assist";
import { WorkflowInputError } from "@/lib/domain/article-workflow";
import { withClearance, withSession } from "@/lib/db";
import { signPlaybackUrl } from "@/lib/r2/videos";
import { loadMaterialCards } from "@/lib/domain/material-preview";
import { previewFor, searchPreview, startNearHit, type MaterialCard, type MaterialPreview } from "@/lib/material/preview";
import { youtubeId } from "@/lib/video/watch";
import { readSegments, type CaptionSegment } from "@/lib/video/captions";
import {
  addWatchNote,
  importWatchNotes,
  listWatchNotes,
  removeWatchNote,
  updateWatchNote,
  WatchNoteInputError,
  type WatchNoteGroup,
  type WatchNoteView,
} from "@/lib/domain/watch-notes";
import { loadDossierForArticle, shapeDossierMaterials } from "@/lib/domain/dossier-materials";
import { blogLabel, classifyMaterials, normalizeTweetUrl, quotedBlogs } from "@/lib/article-workflow/render";
import { listTweets } from "@/lib/domain/repo";
import { revalidatePath } from "next/cache";
import { invalidateDossiers } from "@/lib/cache";
import { listBlogQuoteProgress, QuoteInputError, startBlogQuoteDossier } from "@/lib/domain/blog-quotes";

/**
 * 作業台の左の欄 (検索・クリップ・素材候補) が読むだけの Server Action。
 * タブを開いたときに引く (作業台の最初の描画を重くしない)。書き込みは既存の Action を使う
 * (企画に入れる `addAssetToDossierAction`・出典にする `addAssetToArticleAction`・クリップを移す `moveClipsAction`・
 * 候補を反映する ミーグリ / ライブの `applyMaterialsAction`)。
 * 例外は言葉記事の「抜粋」タブの `studioAddExcerptAction` と「次のブログへ」の `studioNextBlogAction`、
 * 「AI に頼む」の `studioAssistAction` (記事には書かないが、AI の費用がかかる)。
 * 「動画を見る」の `studioWatchAction` は読むだけ (再生の出どころを返す)
 */

export interface StudioSearchItem {
  assetId: string;
  title: string;
  kind: string;
  date: string | null;
  thumbnailUrl: string | null;
  fullImageUrl: string | null;
  preview: MaterialPreview | null;
  /** 本文・説明・文字起こしの、言葉が当たった所 */
  excerpt: string;
  /** 文でない所 (タグ・人物・出典の URL) で当たったときの、その手がかり */
  reason: string | null;
  /** 作業台で見返せる動画 (YouTube の URL がある・動画か音声) */
  watchable: boolean;
}

const SEARCH_PER_PAGE = 20;
/** 文でない所で当たったときの `matchField` */
const NOT_TEXT = new Set(["entity", "sourceUrl"]);
const IMG_TOKEN = /\{\{IMG:[a-zA-Z0-9_-]+\}\}/g;

/** 検索の絞り込み (おでかけの既定: 同じ時期・同行者)。日付は "YYYY-MM-DD" (JST) */
export interface StudioSearchFilters {
  dateFrom?: string | null;
  dateTo?: string | null;
  /** 同行者 (人物のエンティティ)。坂井新奈かこのどれかが紐づく素材 (OR)。本人のブログ・トークを落とさない */
  personIds?: string[];
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 検索ページと同じ検索 (クリアランスで絞る)。空の問い合わせは引かない
 * (語なしで時期・人物だけを引くと数千件・数秒かかり、一覧として役に立たない)
 */
export async function studioSearchAction(
  q: string,
  page = 1,
  filters: StudioSearchFilters = {}
): Promise<{ items: StudioSearchItem[]; total: number; hasMore: boolean }> {
  const user = await requireRole(["admin", "member"]);
  const query = typeof q === "string" ? q.trim().slice(0, 200) : "";
  const dateFrom = typeof filters?.dateFrom === "string" && DATE_ONLY.test(filters.dateFrom) ? filters.dateFrom : null;
  const dateTo = typeof filters?.dateTo === "string" && DATE_ONLY.test(filters.dateTo) ? filters.dateTo : null;
  const personIds = Array.isArray(filters?.personIds)
    ? filters.personIds.filter((id): id is string => typeof id === "string" && /^[a-z0-9]{10,40}$/.test(id)).slice(0, 10)
    : [];
  if (!query) return { items: [], total: 0, hasMore: false };
  const p = Number.isInteger(page) && page > 0 && page <= 50 ? page : 1;
  const result = await search(
    {
      q: query,
      page: p,
      perPage: SEARCH_PER_PAGE,
      // 検索ページの日付と同じ形 (YYYY-MM-DD を UTC 0 時の Date に。search が JST の 1 日に直す)
      ...(dateFrom ? { dateFrom: new Date(`${dateFrom}T00:00:00Z`) } : {}),
      ...(dateTo ? { dateTo: new Date(`${dateTo}T00:00:00Z`) } : {}),
      ...(personIds.length ? { entityIds: [NINA_ENTITY_ID, ...personIds] } : {}),
    },
    user.clearance
  );
  // 同じアセットが本文・題で別々に当たることがあるので 1 つにまとめる
  const seen = new Set<string>();
  const items: StudioSearchItem[] = [];
  for (const r of result.items) {
    if (seen.has(r.assetId)) continue;
    seen.add(r.assetId);
    const snippet = (r.snippets[0] ?? "").replace(IMG_TOKEN, "").replace(/[ \t]{2,}/g, " ").trim();
    const byText = r.matchField !== "title" && !NOT_TEXT.has(r.matchField);
    items.push({
      assetId: r.assetId,
      title: r.assetTitle,
      kind: r.assetKind,
      date: (r.canonicalDate ?? r.createdAt)?.toISOString() ?? null,
      thumbnailUrl: r.thumbnailUrl,
      fullImageUrl: null,
      preview: null,
      excerpt: byText ? snippet : "",
      reason: NOT_TEXT.has(r.matchField) ? snippet || null : null,
      watchable: r.assetKind === "video" || r.assetKind === "audio",
    });
  }
  if (items.length) {
    const rest = items.filter((i) => !i.watchable).map((i) => i.assetId);
    const { cards, yt } = await withClearance(user.clearance, async (tx) => ({
      cards: await loadMaterialCards(tx, items.map((i) => ({ id: i.assetId }))),
      // YouTube の URL だけの記録 (本文も本体も無い) も見返せる。出典の URL を 1 回で引く
      yt: rest.length
        ? await tx.sourceRecord.findMany({ where: { assetId: { in: rest }, url: { contains: "youtu" } }, select: { assetId: true, url: true } })
        : [],
    }));
    const ids = new Set(yt.filter((x) => youtubeId(x.url)).map((x) => x.assetId));
    for (const i of items) {
      if (ids.has(i.assetId)) i.watchable = true;
      const card = cards.get(i.assetId);
      if (!card) continue;
      i.fullImageUrl = card.fullImageUrl;
      Object.assign(i, searchPreview(card.preview, startNearHit(i.excerpt, query)));
    }
  }
  return { items, total: result.total, hasMore: p * SEARCH_PER_PAGE < result.total };
}

export interface StudioClipCard {
  id: string;
  memberIds: string[];
  excerpt: string;
  note: string;
  /** 動画・声のクリップの時刻。無ければ空 */
  time: string;
  mine: boolean;
  createdBy: string | null;
  asset: { id: string; title: string; kind: string; date: string | null; thumbnailUrl: string | null } | null;
  /** まとめたクリップなら、その全部の画像 */
  images: { src: string; fullSrc: string | null }[];
  preview: MaterialPreview | null;
}

/** 中身の書き出しまで引くクリップの数 (新しい順)。これより古いものは、抜粋・メモ・画像だけ */
const CLIP_PREVIEWS = 200;

/** まとめて抜粋したクリップは、抜粋だけで読める (先頭の素材の文を足すと、同じ文が 2 回出る) */
function clipPreview(card: MaterialCard | undefined, excerpts: string[]): MaterialPreview | null {
  return card && excerpts.length < 2 ? previewFor(card.preview.talk, card.preview.texts, excerpts.join("")) : null;
}

/** クリップのプール (記事未定の抜粋)。`/clips` と同じ並び (新しい順) */
export async function studioClipsAction(): Promise<{ clips: StudioClipCard[]; hasMore: boolean }> {
  const user = await requireRole(["admin", "member"]);
  const { clips, hasMore } = await listClips(user);
  const groups = groupClipRows(clips);
  const ids = groups.slice(0, CLIP_PREVIEWS).flatMap(({ members }) => members.flatMap((m) => (m.asset ? [{ id: m.asset.id }] : [])));
  const cards = await withClearance(user.clearance, (tx) => loadMaterialCards(tx, ids));
  return {
    hasMore,
    clips: groups.map(({ head: c, members }) => ({
      id: c.id,
      memberIds: members.map((m) => m.id),
      excerpt: members.map((m) => m.excerpt).filter(Boolean).join("\n\n"),
      note: c.note,
      time: c.asset ? rangeText({ start: c.mediaStartSec, end: c.mediaEndSec }) : "",
      mine: c.createdById === user.id,
      createdBy: c.createdBy?.name ?? null,
      asset: c.asset
        ? {
            id: c.asset.id,
            title: c.asset.title || c.caption || "(無題)",
            kind: c.asset.kind,
            date: c.asset.canonicalDate?.toISOString() ?? null,
            thumbnailUrl: c.asset.thumbnailUrl,
          }
        : null,
      images: [...new Map(members.flatMap((m) => (m.asset?.thumbnailUrl ? [[m.asset.thumbnailUrl, { src: m.asset.thumbnailUrl, fullSrc: cards.get(m.asset.id)?.fullImageUrl ?? null }] as const] : []))).values()],
      preview: clipPreview(c.asset ? cards.get(c.asset.id) : undefined, members.map((m) => m.excerpt).filter(Boolean)),
    })),
  };
}

export type StudioCandidates =
  | { kind: "meetgreet" | "live"; containerId: string; groups: CandidateGroup[] }
  | { kind: null };

/** ミーグリ・ライブの素材候補 (準備画面の「素材」と同じ)。器の無い企画は `kind: null` */
export async function studioCandidatesAction(dossierId: string): Promise<StudioCandidates> {
  const user = await requireRole(["admin", "member"]);
  const workflow = await getDossierArticleWorkflow(user, dossierId);
  const container = workflow?.dossier.container;
  if (!workflow || !container) return { kind: null };
  if (container.kind === "meetgreet") {
    const mg = await getMeetGreet(user, container.id);
    if (!mg) return { kind: null };
    return { kind: "meetgreet", containerId: mg.id, groups: await listMeetGreetCandidates(user, mg) };
  }
  const live = await getLive(user, container.id);
  if (!live) return { kind: null };
  return { kind: "live", containerId: live.id, groups: await listLiveCandidates(user, live) };
}

export interface StudioQuoteBlog {
  /** 出典にするアセット (ブログの本文。無ければ先頭の素材)。記事の出典と同じ選び方 */
  assetId: string;
  label: string;
  date: string;
  url: string | null;
  excerpts: string[];
}

/**
 * 「本人の感想」に入れられるブログの抜粋 (ミーグリ・ライブの記事と同じ選び方: 本人のブログで抜粋のあるもの)。
 * 企画のアイテムの抜粋から組む。抜粋そのものは「感想」タブの提案 (ExcerptStep) か素材の整理で付ける
 */
export async function studioQuotesAction(dossierId: string): Promise<StudioQuoteBlog[]> {
  const user = await requireRole(["admin", "member"]);
  const dossier = await withSession(user, (tx) => loadDossierForArticle(tx, dossierId));
  if (!dossier) return [];
  const { blogs } = classifyMaterials(shapeDossierMaterials(dossier).assets);
  return quotedBlogs(blogs).flatMap((b) =>
    b.ref ? [{ assetId: b.ref, label: blogLabel(b), date: b.date, url: b.url, excerpts: b.excerpts }] : []
  );
}

export interface StudioReportTweet {
  id: string;
  tweetId: string;
  url: string;
  author: string;
  text: string;
  tweetedAt: string | null;
  likeCount: number;
  status: RepoTweetStatus;
  media: { id: string; type: string; imageUrl: string | null }[];
}

export type StudioReports =
  | { kind: "meetgreet" | "live"; containerId: string; collectionId: string | null; tweets: StudioReportTweet[] }
  | { kind: null };

/** ミーグリ・ライブの X レポ (収集したポストすべて。採用・不採用は作業台で切り替える) */
export async function studioReportsAction(dossierId: string): Promise<StudioReports> {
  const user = await requireRole(["admin", "member"]);
  const workflow = await getDossierArticleWorkflow(user, dossierId);
  const container = workflow?.dossier.container;
  if (!workflow || !container) return { kind: null };
  const owner = container.kind === "meetgreet" ? await getMeetGreet(user, container.id) : await getLive(user, container.id);
  if (!owner) return { kind: null };
  const collectionId = owner.repoCollectionId ?? null;
  const tweets = collectionId ? await listTweets(collectionId, { sort: "newest" }, user.clearance) : [];
  return {
    kind: container.kind,
    containerId: owner.id,
    collectionId,
    tweets: tweets.map((t) => ({
      id: t.id,
      tweetId: t.tweetId,
      url: normalizeTweetUrl(t.url),
      author: t.authorName || t.authorUsername,
      text: t.text,
      tweetedAt: t.tweetedAt?.toISOString() ?? null,
      likeCount: t.likeCount,
      status: t.status,
      media: t.media.map((m) => ({ id: m.id, type: m.type, imageUrl: m.imageUrl })),
    })),
  };
}

/**
 * 言葉記事 (本人ブログ) の「次のブログへ」。進捗 (/progress/blog) と同じ新しい順で、今のブログより古い未着手の 1 本
 * (無ければ先頭の未着手) の言葉記事用の企画を用意して、その作業台の URL を返す。未着手が無ければ進捗の一覧へ
 */
export async function studioNextBlogAction(currentAssetId: string | null): Promise<{ ok: true; href: string } | { ok: false; error: string }> {
  const user = await requireRole(["admin", "member"]);
  try {
    const rows = await listBlogQuoteProgress(user);
    const at = currentAssetId ? rows.findIndex((r) => r.assetId === currentAssetId) : -1;
    const isTodo = (r: (typeof rows)[number]) => r.status === "todo" && r.assetId !== currentAssetId;
    const next = rows.slice(at + 1).find(isTodo) ?? rows.find(isTodo);
    if (!next) return { ok: true, href: "/progress/blog" };
    const dossierId = await startBlogQuoteDossier(user, next.assetId);
    invalidateDossiers();
    revalidatePath("/progress/blog");
    return { ok: true, href: `/studio/${dossierId}` };
  } catch (e) {
    if (e instanceof QuoteInputError) return { ok: false, error: e.message };
    console.error(e);
    return { ok: false, error: "次のブログを開けませんでした" };
  }
}

/**
 * 「抜粋」タブで選んだ範囲を企画に入れる (アセット詳細の範囲選択と同じ `addAssetItem`)。
 * 作業台を描き直して、素材・抜粋の一覧に出す
 */
export async function studioAddExcerptAction(
  dossierId: string,
  assetId: string,
  input: { caption: string; excerpt: string; excerptType: TextType; excerptStart: number; excerptEnd: number }
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requireRole(["admin", "member"]);
  const excerpt = String(input.excerpt ?? "").trim();
  if (!excerpt) return { ok: false, error: "範囲を選んでください" };
  try {
    await addAssetItem(user, dossierId, {
      assetId,
      caption: String(input.caption ?? ""),
      excerpt,
      excerptType: input.excerptType,
      excerptStart: input.excerptStart,
      excerptEnd: input.excerptEnd,
    });
  } catch (e) {
    console.error(e);
    return { ok: false, error: "抜粋を入れられませんでした" };
  }
  invalidateDossiers();
  revalidatePath(`/studio/${dossierId}`, "layout");
  return { ok: true };
}

/**
 * 「AI に頼む」: 人のメモ (選んだ部分か本文全体) を、素材と脚注で整えた案を返す (`src/lib/domain/article-assist.ts`)。
 * 記事には書かない (案は画面がエディタに入れ、人が保存する)。費用がかかる
 */
export async function studioAssistAction(dossierId: string, req: AssistRequest): Promise<AssistResult> {
  const user = await requireRole(["admin", "member"]);
  try {
    return await assistArticleText(user, dossierId, req);
  } catch (e) {
    if (e instanceof WorkflowInputError) return { ok: false, error: e.message };
    console.error(e);
    return { ok: false, error: "AI に頼めませんでした" };
  }
}

export type StudioWatch =
  | {
      ok: true;
      assetId: string;
      title: string;
      date: string | null;
      /** YouTube の動画 ID (あれば YouTube の埋め込みで再生する) */
      youtubeId: string | null;
      /** 再生用コピーの署名付き URL (非公開の R2。ブラウザが直接読む) */
      playbackUrl: string | null;
      /** Google Drive のファイル ID (コピーが無いときの埋め込み。時刻は手で入れる) */
      driveFileId: string | null;
      /** 時刻つきの字幕 (YouTube の字幕・文字起こし)。まだ無ければ null */
      captions: { source: "youtube" | "youtube_auto" | "whisper"; segments: CaptionSegment[] } | null;
    }
  | { ok: false; error: string };

/**
 * 「動画を見る」: アセットを作業台の中で再生する出どころ。YouTube → 再生用コピー → Drive の順に選ぶ。
 * **動画を Vercel の関数で中継しない** (`docs/performance.md`)。どれもブラウザが直接読む
 */
export async function studioWatchAction(assetId: string): Promise<StudioWatch> {
  const user = await requireRole(["admin", "member"]);
  if (typeof assetId !== "string" || !/^[a-z0-9]{10,40}$/.test(assetId)) return { ok: false, error: "動画が見つかりません" };
  const asset = await withClearance(user.clearance, (tx) =>
    tx.asset.findUnique({
      where: { id: assetId },
      select: {
        id: true,
        title: true,
        kind: true,
        canonicalDate: true,
        playbackKey: true,
        storageProvider: true,
        storageKey: true,
        sourceRecords: { where: { url: { contains: "youtu" } }, select: { url: true }, take: 5 },
        videoCaption: { select: { source: true, segments: true, error: true } },
      },
    })
  );
  if (!asset) return { ok: false, error: "動画が見つかりません" };
  const yt = asset.sourceRecords.map((s) => youtubeId(s.url)).find((x) => x) ?? null;
  const isMedia = asset.kind === "video" || asset.kind === "audio";
  const playbackUrl = isMedia ? await signPlaybackUrl(asset.playbackKey) : null;
  const driveFileId = isMedia && asset.storageProvider === "gdrive" && asset.storageKey ? asset.storageKey : null;
  if (!yt && !playbackUrl && !driveFileId) return { ok: false, error: "この素材は作業台で再生できません" };
  return {
    ok: true,
    assetId: asset.id,
    title: asset.title || "(無題)",
    date: asset.canonicalDate?.toISOString() ?? null,
    youtubeId: yt,
    playbackUrl,
    driveFileId,
    captions:
      asset.videoCaption && !asset.videoCaption.error
        ? { source: asset.videoCaption.source, segments: readSegments(asset.videoCaption.segments) }
        : null,
  };
}

// ---- 見返しメモ (企画に残る、時刻つきのメモ。`src/lib/domain/watch-notes.ts`) ----
// 画面が手元の一覧を直すので、作業台は描き直さない (revalidatePath しない)

type NoteResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function noteCall<T>(fn: (user: Awaited<ReturnType<typeof requireRole>>) => Promise<T>, failed: string): Promise<NoteResult<T>> {
  const user = await requireRole(["admin", "member"]);
  try {
    return { ok: true, value: await fn(user) };
  } catch (e) {
    if (e instanceof WatchNoteInputError) return { ok: false, error: e.message };
    if (e instanceof Error && /permission|not found/i.test(e.message)) return { ok: false, error: "この企画を編集する権限がありません" };
    console.error(e);
    return { ok: false, error: failed };
  }
}

/** 企画の見返しメモ (動画ごと・時刻の順) */
export async function studioWatchNotesAction(dossierId: string): Promise<NoteResult<WatchNoteGroup[]>> {
  return noteCall((user) => listWatchNotes(user, dossierId), "メモを読めませんでした");
}

export async function studioAddWatchNoteAction(
  dossierId: string,
  input: { assetId: string; sec: number; note: string }
): Promise<NoteResult<WatchNoteView>> {
  return noteCall((user) => addWatchNote(user, dossierId, input), "メモを残せませんでした");
}

export async function studioUpdateWatchNoteAction(id: string, input: { sec?: number; note?: string }): Promise<NoteResult<WatchNoteView>> {
  return noteCall((user) => updateWatchNote(user, id, input), "メモを直せませんでした");
}

export async function studioRemoveWatchNoteAction(id: string): Promise<NoteResult<null>> {
  return noteCall(async (user) => {
    await removeWatchNote(user, id);
    return null;
  }, "メモを消せませんでした");
}

/** この端末に残っていた以前の「印」を企画のメモに移す (本人の端末で「動画を見る」を開いたとき) */
export async function studioImportWatchNotesAction(
  dossierId: string,
  assetId: string,
  marks: { sec: number; text: string }[]
): Promise<NoteResult<number>> {
  return noteCall((user) => importWatchNotes(user, dossierId, assetId, Array.isArray(marks) ? marks : []), "端末のメモを移せませんでした");
}

/** 記事に入れていない素材を「入れない」にする・元に戻す。記事には触らない */
export async function studioSkipMaterialAction(dossierId: string, itemId: string, skip: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requireRole(["admin", "member"]);
  try {
    const workflow = await getDossierArticleWorkflow(user, dossierId);
    if (!workflow?.editable) return { ok: false, error: "この企画を編集する権限がありません" };
    const done = await setMaterialSkipped(user, dossierId, itemId, skip === true);
    revalidatePath(`/studio/${dossierId}`, "layout");
    revalidatePath("/studio");
    return done ? { ok: true } : { ok: false, error: "ほかの画面で変わっていました。いまの状態を出し直しました" };
  } catch (e) {
    if (e instanceof WorkflowInputError) return { ok: false, error: e.message };
    console.error("[studio-skip-material]", e);
    return { ok: false, error: "保存できませんでした。少し待って、もう一度押してください" };
  }
}
