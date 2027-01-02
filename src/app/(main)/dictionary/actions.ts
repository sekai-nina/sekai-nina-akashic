"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { DictionaryKind } from "@prisma/client";
import { requireRole } from "@/lib/auth/require-role";
import {
  DictionaryInputError,
  addManualExample,
  addTerm,
  adoptCandidate,
  deleteEntry,
  placeExample,
  previewTerm,
  removeExample,
  saveEntry,
  searchVideoCaptions,
  setCandidateStatus,
  toggleExample,
} from "@/lib/domain/dictionary";
import { recountEntries } from "@/lib/domain/dictionary-corpus";
import { formatZodError } from "@/lib/zod-error";
import { parseTime } from "@/lib/video/watch";

const requireMember = () => requireRole(["admin", "member"]);

const KINDS = ["coinage", "nickname", "greeting", "phrase", "symbol", "corner", "favorite"] as const satisfies readonly DictionaryKind[];

function fail(e: unknown) {
  if (e instanceof DictionaryInputError) return { ok: false as const, error: e.message };
  console.error(`[dictionary] ${e instanceof Error ? e.message : String(e)}`);
  return { ok: false as const, error: "保存できませんでした" };
}

/** 候補を あとで・外す・戻す (pending) */
export async function setCandidateStatusAction(id: string, status: "pending" | "later" | "dismissed") {
  const user = await requireMember();
  if (!["pending", "later", "dismissed"].includes(status)) return { ok: false as const, error: "状態が正しくありません" };
  try {
    await setCandidateStatus(user, id, status);
    revalidatePath("/dictionary");
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

/** 採る: 項目の下書きを作る。返り値の id で編集画面へ */
export async function adoptCandidateAction(id: string) {
  const user = await requireMember();
  try {
    const entryId = await adoptCandidate(user, id);
    revalidatePath("/dictionary");
    return { ok: true as const, entryId };
  } catch (e) {
    return fail(e);
  }
}

const EntrySchema = z.object({
  headword: z.string().max(100),
  reading: z.string().max(200),
  kind: z.enum(KINDS).nullable(),
  meaning: z.string().max(5000),
  patterns: z.array(z.string().max(500)).max(20),
  published: z.boolean(),
  relatedIds: z.array(z.string().max(50)).max(50),
  articleIds: z.array(z.string().max(50)).max(50),
  readingUnconfirmed: z.boolean(),
  partOfSpeech: z.string().max(40).nullable(),
  /** ②以降。id は画面が付ける */
  moreSenses: z.array(z.object({ id: z.string().regex(/^[\w-]{1,40}$/), text: z.string().max(5000) })).max(19),
  supplement: z.string().max(5000),
  aliases: z.array(z.string().max(100)).max(50),
  symbolName: z.string().max(60).nullable(),
});

/** 使用例を付ける先 (null = ①) */
const Place = z.string().max(40).nullable();

export async function saveEntryAction(id: string, input: unknown) {
  const user = await requireMember();
  const parsed = EntrySchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    await saveEntry(user, id, parsed.data);
    revalidatePath("/dictionary");
    revalidatePath(`/dictionary/${id}`);
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

const OccSchema = z.object({
  assetId: z.string().max(50),
  text: z.string().max(500),
  at: z.string().max(40).nullable(),
  /** 動画の使用例の秒 (字幕から足すとき) */
  sec: z.number().int().min(0).max(86_400).nullable().optional(),
  senseId: Place.optional(),
});

/** 動画の字幕から語を探す (使用例に足す候補。回数には入れない) */
export async function searchVideoCaptionsAction(query: string) {
  const user = await requireMember();
  const q = z.string().max(100).safeParse(query);
  if (!q.success) return { ok: false as const, error: "探す語が長すぎます" };
  try {
    return { ok: true as const, hits: await searchVideoCaptions(user.clearance, q.data) };
  } catch (e) {
    return fail(e);
  }
}

export async function toggleExampleAction(entryId: string, occ: unknown, on: boolean) {
  const user = await requireMember();
  const parsed = OccSchema.safeParse(occ);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    await toggleExample(user, entryId, parsed.data, on);
    revalidatePath(`/dictionary/${entryId}`);
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

const ManualSchema = z.object({
  type: z.enum(["video", "other"]),
  url: z.string().max(2000).nullable(),
  time: z.string().max(20).nullable(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "日付は YYYY-MM-DD で入れてください")
    .nullable(),
  source: z.string().max(200),
  text: z.string().max(1000),
  senseId: Place.optional(),
});

/** 使用例を手で足す (動画の URL と時刻・その他の出典)。回数には入らない */
export async function addManualExampleAction(entryId: string, input: unknown) {
  const user = await requireMember();
  const parsed = ManualSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  const { time, ...rest } = parsed.data;
  let sec: number | null = null;
  if (rest.type === "video") {
    sec = time?.trim() ? parseTime(time.trim()) : null;
    if (sec == null) return { ok: false as const, error: "時刻は m:ss (または h:mm:ss) で入れてください" };
  }
  try {
    await addManualExample(user, entryId, { ...rest, sec });
    revalidatePath(`/dictionary/${entryId}`);
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

/** 選んだ使用例を、ほかの語釈・補説に付け替える */
export async function placeExampleAction(entryId: string, exampleId: string, senseId: string | null) {
  const user = await requireMember();
  const place = Place.safeParse(senseId);
  if (!place.success) return { ok: false as const, error: "付ける先が正しくありません" };
  try {
    await placeExample(user, entryId, exampleId, place.data);
    revalidatePath(`/dictionary/${entryId}`);
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

/** 選んだ使用例を 1 つ外す */
export async function removeExampleAction(entryId: string, exampleId: string) {
  const user = await requireMember();
  try {
    await removeExample(user, entryId, exampleId);
    revalidatePath(`/dictionary/${entryId}`);
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

/** 数え直す (本人の文を読み直す。数秒) */
export async function recountEntryAction(id: string) {
  await requireMember();
  try {
    await recountEntries([id]);
    revalidatePath(`/dictionary/${id}`);
    revalidatePath("/dictionary");
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteEntryAction(id: string) {
  const user = await requireMember();
  try {
    await deleteEntry(user, id);
    revalidatePath("/dictionary");
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

/** 語を本人のブログ・トークで数える (一覧の「語を足す」。字幕は数えない) */
export async function previewTermAction(term: string) {
  const user = await requireMember();
  if (typeof term !== "string") return { ok: false as const, error: "語が正しくありません" };
  try {
    return { ok: true as const, preview: await previewTerm(user.clearance, term) };
  } catch (e) {
    return fail(e);
  }
}

/** 候補に無い語を項目にする。返り値の id で編集画面へ */
export async function addTermAction(term: string) {
  const user = await requireMember();
  if (typeof term !== "string") return { ok: false as const, error: "語が正しくありません" };
  try {
    const entryId = await addTerm(user, term);
    revalidatePath("/dictionary");
    return { ok: true as const, entryId };
  } catch (e) {
    return fail(e);
  }
}
