/**
 * 企画の見返しメモ (DossierWatchNote)。作業台の「動画を見る」で動画を止めて書いた、時刻つきのメモ。
 * `docs/article-studio-design.md` の「見返しメモ」
 *
 * - 企画に残る (端末ではなく DB)。企画を見られる人に見え、編集できる人が書ける (RLS も同じ)
 * - 字幕の文は持たない。読むたびに VideoCaption から時刻で引く (その時刻の行・前後の行)
 * - 本文に入れる出典は「動画名（12:34）」で、抜粋は `[12:34] 字幕の文`。同じ時刻なら同じ出典を指す
 */
import { withSession } from "@/lib/db";
import { requireEditAccess } from "./dossiers";
import { captionContext, captionLineAt, readSegments, type CaptionSegment } from "@/lib/video/captions";
import { formatTime, youtubeId, youtubeTimeUrl } from "@/lib/video/watch";

interface ActingUser {
  id: string;
  role: string;
  clearance: string;
}

export class WatchNoteInputError extends Error {}

const MAX_NOTE = 2000;
const MAX_SEC = 24 * 3600;
/** 端末に残っていた印を企画へ移すとき、1 回に受け取る数 */
export const MAX_IMPORT = 200;
/** AI に渡す前後の字幕 (秒) */
export const CONTEXT_SECONDS = 15;
/** 1 回に AI に渡すメモの数 */
const MAX_NOTES_FOR_AI = 30;

export interface WatchNoteView {
  id: string;
  assetId: string;
  sec: number;
  note: string;
  /** その時刻の字幕の行 (無ければ空) */
  line: string;
  /** 表示の題 (`動画名（12:34）`) */
  label: string;
  /** 出典の題 (動画名)。出典は動画 1 本につき 1 つで、時刻は本文の脚注 `^[n@12:34]` が持つ */
  sourceLabel: string;
  /** 出典の URL (YouTube なら時刻なしの動画の URL) */
  sourceUrl: string | null;
  /** YouTube なら時刻つきの URL (AI に渡す・画面で開く) */
  url: string | null;
  createdBy: string | null;
  updatedAt: string;
}

export interface WatchNoteGroup {
  assetId: string;
  title: string;
  notes: WatchNoteView[];
}

type NoteRow = {
  id: string;
  assetId: string;
  sec: number;
  note: string;
  updatedAt: Date;
  createdBy: { name: string | null } | null;
  asset: { title: string; sourceRecords: { url: string | null }[]; videoCaption: { segments: unknown; error: string | null } | null };
};

const noteSelect = {
  id: true,
  assetId: true,
  sec: true,
  note: true,
  updatedAt: true,
  createdBy: { select: { name: true } },
  asset: {
    select: {
      title: true,
      sourceRecords: { where: { url: { contains: "youtu" } }, select: { url: true }, take: 5 },
      videoCaption: { select: { segments: true, error: true } },
    },
  },
} as const;

function segmentsOf(row: NoteRow, cache: Map<string, CaptionSegment[]>): CaptionSegment[] {
  let rows = cache.get(row.assetId);
  if (!rows) {
    const c = row.asset.videoCaption;
    rows = c && !c.error ? readSegments(c.segments) : [];
    cache.set(row.assetId, rows);
  }
  return rows;
}

function view(row: NoteRow, cache: Map<string, CaptionSegment[]>): WatchNoteView {
  const title = row.asset.title || "(無題)";
  const yt = row.asset.sourceRecords.map((s) => youtubeId(s.url)).find((x) => x) ?? null;
  const line = captionLineAt(segmentsOf(row, cache), row.sec);
  return {
    id: row.id,
    assetId: row.assetId,
    sec: row.sec,
    note: row.note,
    line,
    label: `${title}（${formatTime(row.sec)}）`,
    sourceLabel: title,
    sourceUrl: yt ? `https://www.youtube.com/watch?v=${yt}` : null,
    url: yt ? youtubeTimeUrl(yt, row.sec) : null,
    createdBy: row.createdBy?.name ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 企画のメモを、動画ごと・時刻の順に */
export async function listWatchNotes(user: ActingUser, dossierId: string): Promise<WatchNoteGroup[]> {
  const rows = (await withSession(user, (tx) =>
    tx.dossierWatchNote.findMany({
      where: { dossierId },
      orderBy: [{ assetId: "asc" }, { sec: "asc" }, { createdAt: "asc" }],
      select: noteSelect,
      take: 2000,
    })
  )) as NoteRow[];
  const cache = new Map<string, CaptionSegment[]>();
  const groups = new Map<string, WatchNoteGroup>();
  for (const r of rows) {
    if (!groups.has(r.assetId)) groups.set(r.assetId, { assetId: r.assetId, title: r.asset.title || "(無題)", notes: [] });
    groups.get(r.assetId)!.notes.push(view(r, cache));
  }
  return [...groups.values()];
}

function cleanSec(sec: unknown): number {
  const n = Math.floor(Number(sec));
  if (!Number.isFinite(n) || n < 0 || n > MAX_SEC) throw new WatchNoteInputError("時刻が正しくありません");
  return n;
}
function cleanNote(note: unknown): string {
  return String(note ?? "").slice(0, MAX_NOTE);
}

/** メモを残す (企画を編集できる人だけ) */
export async function addWatchNote(
  user: ActingUser,
  dossierId: string,
  input: { assetId: string; sec: number; note: string }
): Promise<WatchNoteView> {
  await requireEditAccess(user, dossierId);
  const sec = cleanSec(input.sec);
  const note = cleanNote(input.note);
  const row = (await withSession(user, async (tx) => {
    const asset = await tx.asset.findUnique({ where: { id: input.assetId }, select: { id: true } });
    if (!asset) throw new WatchNoteInputError("動画が見つかりません");
    return tx.dossierWatchNote.create({
      data: { dossierId, assetId: asset.id, sec, note, createdById: user.id },
      select: noteSelect,
    });
  })) as NoteRow;
  return view(row, new Map());
}

async function noteDossier(user: ActingUser, id: string): Promise<string> {
  const found = await withSession(user, (tx) => tx.dossierWatchNote.findUnique({ where: { id }, select: { dossierId: true } }));
  if (!found) throw new WatchNoteInputError("メモが見つかりません");
  return found.dossierId;
}

/** メモの文・時刻を直す */
export async function updateWatchNote(user: ActingUser, id: string, input: { sec?: number; note?: string }): Promise<WatchNoteView> {
  const dossierId = await noteDossier(user, id);
  await requireEditAccess(user, dossierId);
  const data: { sec?: number; note?: string } = {};
  if (input.sec !== undefined) data.sec = cleanSec(input.sec);
  if (input.note !== undefined) data.note = cleanNote(input.note);
  const row = (await withSession(user, (tx) => tx.dossierWatchNote.update({ where: { id }, data, select: noteSelect }))) as NoteRow;
  return view(row, new Map());
}

export async function removeWatchNote(user: ActingUser, id: string): Promise<void> {
  const dossierId = await noteDossier(user, id);
  await requireEditAccess(user, dossierId);
  await withSession(user, (tx) => tx.dossierWatchNote.delete({ where: { id } }));
}

/**
 * この端末に残っていた印 (以前の「動画を見る」は localStorage に置いていた) を企画のメモに移す。
 * 本人の端末で「動画を見る」を開いたときに画面が送る。同じ時刻のメモが既にあれば足さない (2 回送っても増えない)
 */
export async function importWatchNotes(
  user: ActingUser,
  dossierId: string,
  assetId: string,
  marks: { sec: number; text: string }[]
): Promise<number> {
  await requireEditAccess(user, dossierId);
  const items = marks.slice(0, MAX_IMPORT).map((m) => ({ sec: cleanSec(m.sec), note: cleanNote(m.text) }));
  if (!items.length) return 0;
  return withSession(user, async (tx) => {
    const asset = await tx.asset.findUnique({ where: { id: assetId }, select: { id: true } });
    if (!asset) throw new WatchNoteInputError("動画が見つかりません");
    const existing = new Set(
      (await tx.dossierWatchNote.findMany({ where: { dossierId, assetId }, select: { sec: true } })).map((r) => r.sec)
    );
    const fresh = items.filter((m) => !existing.has(m.sec) && (existing.add(m.sec), true));
    if (!fresh.length) return 0;
    const r = await tx.dossierWatchNote.createMany({
      data: fresh.map((m) => ({ dossierId, assetId, sec: m.sec, note: m.note, createdById: user.id })),
    });
    return r.count;
  });
}

/**
 * AI に渡したメモの番号 → 記事の出典。出典は動画 1 本 (`label` = 動画名・`url` = 時刻なし) で、
 * 画面が本文の `^[n]` を `^[記事の番号@時刻]` に直す
 */
export interface WatchAssistSource {
  no: number;
  assetId: string;
  label: string;
  /** メモの時刻 (秒) */
  at: number;
  url: string | null;
}

/** AI に渡すメモの行。企画のメモだけを、頼んだ人の権限で (30 件まで) */
async function pickedNotes(user: ActingUser, dossierId: string, ids: string[]): Promise<NoteRow[]> {
  const want = [...new Set(ids.filter((x) => typeof x === "string"))].slice(0, MAX_NOTES_FOR_AI);
  if (!want.length) return [];
  return (await withSession(user, (tx) =>
    tx.dossierWatchNote.findMany({
      where: { dossierId, id: { in: want } },
      orderBy: [{ assetId: "asc" }, { sec: "asc" }],
      select: noteSelect,
    })
  )) as NoteRow[];
}

export interface WatchNoteForPane {
  assetId: string;
  title: string;
  sec: number;
  note: string;
  /** 時刻つきの YouTube の URL (YouTube でなければ null) */
  url: string | null;
  /** 前後 15 秒の字幕 */
  lines: CaptionSegment[];
}

/** ふぃたんのペーンに渡すメモ。前後の字幕を付ける (中身は「AI に頼む」に渡すものと同じ) */
export async function watchNotesForPane(user: ActingUser, dossierId: string, ids: string[]): Promise<WatchNoteForPane[]> {
  const cache = new Map<string, CaptionSegment[]>();
  return (await pickedNotes(user, dossierId, ids)).map((r) => {
    const v = view(r, cache);
    return { assetId: r.assetId, title: v.sourceLabel, sec: r.sec, note: r.note.trim(), url: v.url, lines: captionContext(segmentsOf(r, cache), r.sec, CONTEXT_SECONDS, CONTEXT_SECONDS) };
  });
}

/**
 * 「AI に頼む」に渡すメモ。素材の続きの番号 (`firstNo` から) を出典として振り、メモと前後の字幕を素材の文にする。
 * 企画のメモだけを使う (他の企画の ID を混ぜても拾わない)
 */
export async function watchNotesForAssist(
  user: ActingUser,
  dossierId: string,
  ids: string[],
  firstNo: number
): Promise<{ text: string; sources: WatchAssistSource[] }> {
  const rows = await pickedNotes(user, dossierId, ids);
  if (!rows.length) return { text: "", sources: [] };
  const cache = new Map<string, CaptionSegment[]>();
  const parts = [
    "## 見返しメモ (動画の場面。人が見返して書いたメモと、その時刻の前後の字幕。字幕は自動のものがあり聞き違いがある。メモの事実はこの見出しの番号で ^[n] を付ける)",
    "",
  ];
  const sources: WatchAssistSource[] = [];
  rows.forEach((r, i) => {
    const v = view(r, cache);
    const no = firstNo + i;
    sources.push({ no, assetId: r.assetId, label: v.sourceLabel, at: r.sec, url: v.sourceUrl });
    parts.push(`### ^[${no}] ${v.label}`);
    if (v.url) parts.push(`URL: ${v.url}`);
    parts.push(`メモ: ${r.note.trim() || "(メモなし。この時刻の場面)"}`);
    const ctx = captionContext(segmentsOf(r, cache), r.sec, CONTEXT_SECONDS, CONTEXT_SECONDS);
    if (ctx.length) {
      parts.push(`字幕 (${formatTime(Math.max(0, r.sec - CONTEXT_SECONDS))}〜${formatTime(r.sec + CONTEXT_SECONDS)}):`);
      for (const c of ctx) parts.push(`[${formatTime(c.s)}] ${c.t}`);
    }
    parts.push("");
  });
  return { text: parts.join("\n"), sources };
}
