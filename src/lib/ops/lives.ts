import * as z from "zod";
import { Prisma } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { cleanReportTags, listMaterialCandidates, createLive, getLive, listLives, livePeriodLabel, replacePerformanceSetlist, replaceSetlist, updateLive, type LiveDetail, type LivePerformanceView, type SetlistItemInput, type SetlistSource } from "@/lib/domain/lives";
import { previewSuSetlist } from "@/lib/domain/live-su";
import { listSongParticipation } from "@/lib/domain/songs";
import { MAX_LIVE_NAME, MAX_LIVE_NOTE, MAX_PERFORMANCE_LABEL, MAX_PERFORMANCE_NOTE, MAX_REPORT_TAG_LENGTH, MAX_REPORT_TAGS, MAX_SONG_TITLE, MAX_VENUE } from "@/lib/live/config";
import { jsonStringArray } from "@/lib/meetgreet/config";
import { MAX_SETLIST_ITEMS, SETLIST_SECTIONS } from "@/lib/live/setlist";
import { isAutoReportSearch } from "@/lib/live/report-query";
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { formatJpDate, isValidDateString, normalizeText } from "@/lib/utils";
import { assertSeen, canonical, defineOp, ID, OpError, type CardDraft, type OpContext, type WriteContext } from "./define";
import { asked, candidatesForAi, containerForAi, dropFreshContainer, hasSketch, inOrder, noteContainer, SKETCH } from "./events";
import { saidUrl } from "./picked";
import { audit, WRITERS } from "./write";

/**
 * ライブ (docs/fitan-pane-design.md の 16)。公開サイトはライブの登録を読まない (出るのは記事だけ) ので、聞かずに変えて戻せる。
 *
 * 公演・セットリスト・曲は互いに組み直されるので、「元に戻す」は変える前の丸ごとの控えに戻す。
 */
const hrefOf = (id: string) => `/lives/${id}`;
const perfName = (p: { date: string; venue: string; label: string }) => [formatJpDate(p.date), p.venue, p.label].filter(Boolean).join(" ");

const setlistForAi = (p: LivePerformanceView) => p.setlist.map((s, n) => `${n + 1}. ${s.title}${s.section ? `（${s.section}）` : ""}${s.center ? "【センター】" : s.participated ? "【参加】" : ""}`);

export const readLivesOp = defineOp({
  name: "live.read",
  tool: "read_lives",
  label: "ライブを見る",
  risk: "read",
  roles: WRITERS,
  area: "live",
  step: "ライブを見ています",
  description:
    "ライブ・ツアーの登録を読む。id か dossierId を渡すと、その 1 つの公演と、まだ企画に入れていない素材の候補 (candidates。入れるのは add_to_dossier) を返す。performanceId も渡すと、その公演のセットリスト (番号・参加・センター) を返す。渡さなければ一覧を返す (q は名前・会場・日付の一部)。",
  input: z.object({ id: ID.optional(), dossierId: ID.optional(), performanceId: ID.optional(), q: z.string().trim().max(60).default("") }),
  async run({ user, seen }, i) {
    if (i.id || i.dossierId) {
      const id = i.id ?? (await withSession(user, (tx) => tx.live.findUnique({ where: { dossierId: i.dossierId! }, select: { id: true } })))?.id;
      const l = id ? await getLive(user, id) : null;
      if (!l) throw new OpError("そのライブは見つかりません");
      seen.lives.set(l.id, { title: l.name });
      noteContainer(seen, l);
      if (i.performanceId) {
        const p = l.performances.find((x) => x.id === i.performanceId);
        if (!p) throw new OpError("その公演は見つかりません");
        return { id: l.id, name: l.name, performance: perfName(p), setlist: setlistForAi(p), source: p.setlistSource };
      }
      return {
        id: l.id, name: l.name, note: l.note, period: livePeriodLabel(l), hashtags: jsonStringArray(l.reportTags),
        performances: l.performances.map((p) => ({ performanceId: p.id, date: p.date, venue: p.venue, label: p.label, ...(p.note ? { note: p.note } : {}), setlist: p.setlist.length ? `${p.setlist.length} 曲（参加 ${p.setlist.filter((s) => s.participated).length}）` : "なし" })),
        ...containerForAi(l), candidates: candidatesForAi(seen, await listMaterialCandidates(user, l)),
      };
    }
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const hit = (await listLives(user)).filter((l) => words.every((w) => normalizeText(`${l.name} ${l.note} ${l.performances.map((p) => `${p.date} ${p.venue} ${p.label}`).join(" ")}`).includes(w)));
    const shown = hit.slice(0, 25);
    for (const l of shown) {
      seen.lives.set(l.id, { title: l.name });
      noteContainer(seen, l);
    }
    return {
      total: hit.length,
      items: shown.map((l) => ({ id: l.id, name: l.name, period: livePeriodLabel(l), performances: l.performances.length, setlists: l.performances.filter((p) => p.setlist.length).length, dossierId: l.dossierId, article: l.article ? { shortId: l.article.shortId, published: !l.article.draft, newMaterials: l.needsSync } : null })),
    };
  },
});

// ---------- 控え ----------

type Tx = TransactionClient;
/** ライブの、この操作で変わりうる所の全部 */
async function snapshot(tx: Tx, id: string) {
  const l = await tx.live.findUnique({
    where: { id },
    select: {
      name: true, note: true, reportTags: true,
      performances: { orderBy: { id: "asc" }, select: { id: true, date: true, venue: true, label: true, note: true, sortOrder: true, setlistSourceLabel: true, setlistSourceUrl: true } },
      songs: { orderBy: [{ performanceId: "asc" }, { role: "asc" }, { sortOrder: "asc" }, { songId: "asc" }], select: { performanceId: true, songId: true, role: true, sortOrder: true } },
      setlistItems: { orderBy: [{ performanceId: "asc" }, { position: "asc" }], select: { performanceId: true, songId: true, position: true, section: true, participated: true, center: true } },
      repoCollection: { select: { id: true, groups: true, groupOp: true, query: true, extra: true, startDate: true, endDate: true } },
    },
  });
  if (!l) throw new OpError("そのライブは見つかりません");
  return l;
}
type Snapshot = Prisma.PromiseReturnType<typeof snapshot>;
const lockLive = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM "Live" WHERE id = ${id} FOR UPDATE`;

async function restore(tx: Tx, id: string, s: Snapshot) {
  await tx.live.update({ where: { id }, data: { name: s.name, note: s.note, reportTags: s.reportTags as Prisma.InputJsonValue } });
  // 公演を消すと、曲とセットリストも消える。同じ ID で入れ直す
  await tx.liveSong.deleteMany({ where: { liveId: id } });
  await tx.livePerformance.deleteMany({ where: { liveId: id } });
  await tx.livePerformance.createMany({ data: s.performances.map((p) => ({ ...p, liveId: id })) });
  await tx.liveSong.createMany({ data: s.songs.map((x) => ({ ...x, liveId: id })) });
  await tx.liveSetlistItem.createMany({ data: s.setlistItems.map((x) => ({ ...x, liveId: id })) });
  if (s.repoCollection) {
    const { id: collectionId, groups, ...rest } = s.repoCollection;
    await tx.repoCollection.updateMany({ where: { id: collectionId }, data: { ...rest, groups: groups as Prisma.InputJsonValue } });
  }
}

/** レポを集める条件が、人の手直しのままか (タグを直しても変わらない) */
const handEditedSearch = (l: LiveDetail) => !!l.repoCollection && !isAutoReportSearch(l.repoCollection, jsonStringArray(l.reportTags));

/** DB とこちらの時計のずれを見込む */
const justNow = () => new Date(Date.now() - 3_000);

/** この操作で曲マスタにできた曲。戻すときに、どこからも使われていなければ消す */
const newSongs = async (tx: Tx, s: Snapshot, since: Date) =>
  (await tx.song.findMany({ where: { id: { in: [...new Set([...s.songs, ...s.setlistItems].map((x) => x.songId))] }, createdAt: { gte: since } }, select: { id: true } })).map((x) => x.id);
const dropUnusedSongs = (tx: Tx, ids: string[]) =>
  tx.song.deleteMany({ where: { id: { in: ids }, participation: "unknown", note: "", liveSongs: { none: {} }, setlistItems: { none: {} }, tracks: { none: {} } } });

/** ドメイン層で変えてから、前後の控えを記録する */
async function changeLive(ctx: WriteContext, id: string, name: string, change: readonly (() => Promise<unknown>)[], summary: (now: LiveDetail) => string[]) {
  const since = justNow();
  const before = await withSession(ctx.user, (tx) => snapshot(tx, id));
  const failed = await inOrder(change);
  const now = (await getLive(ctx.user, id))!;
  ctx.seen.lives.set(id, { title: now.name });
  return withSession(ctx.user, async (tx) => {
    const after = await snapshot(tx, id);
    if (canonical(before) === canonical(after)) return { ok: true, note: "もうその内容だったので、何も変えていない" };
    await ctx.record(tx, { summary: [`ライブ「${name}」を直しました`, ...summary(now), ...(failed ? [`できなかったこと: ${failed}`] : [])].join("\n"), href: hrefOf(id), count: 1, before, after: { id, now: after, songs: await newSongs(tx, after, since) } });
    await audit(tx, ctx, "live.update", "Live", id, {});
    return { ok: true, id, performances: now.performances.map((p) => ({ performanceId: p.id, name: perfName(p) })), ...(failed ? { failed } : {}) };
  });
}

// ---------- 登録・公演 ----------

const PERF = { venue: z.string().trim().max(MAX_VENUE).optional(), label: z.string().trim().max(MAX_PERFORMANCE_LABEL).optional().describe("昼公演・DAY1 など"), note: z.string().trim().max(MAX_PERFORMANCE_NOTE).optional() };
const DATE = z.string().refine(isValidDateString, "暦にある YYYY-MM-DD で渡してください");
const SAVE = z.object({
  id: ID.optional().describe("直すとき。新しく登録するなら省く"),
  name: z.string().trim().min(1).max(MAX_LIVE_NAME).optional(),
  note: z.string().trim().max(MAX_LIVE_NOTE).optional(),
  hashtags: z.array(z.string().trim().min(1).max(MAX_REPORT_TAG_LENGTH + 1)).max(MAX_REPORT_TAGS).optional().describe("レポを集めるハッシュタグの全部 (今のものと入れ替わる)"),
  addPerformances: z.array(z.object({ date: DATE, ...PERF })).max(20).default([]),
  editPerformances: z.array(z.object({ performanceId: ID, date: DATE.optional(), ...PERF })).max(20).default([]),
  removePerformances: z.array(ID).max(20).default([]).describe("performanceId。セットリストも一緒に消える"),
});
type Save = z.output<typeof SAVE>;

async function findLive(ctx: OpContext, id: string): Promise<LiveDetail> {
  assertSeen(ctx, "lives", [id]);
  const l = await getLive(ctx.user, id);
  if (!l) throw new OpError("そのライブは見つかりません");
  return l;
}

/** 公演の並びを、足し・直し・外したあとの形にする (曲はそのまま) */
function performancesAfter(l: LiveDetail, i: Save) {
  const known = new Set(l.performances.map((p) => p.id));
  if ([...i.editPerformances.map((p) => p.performanceId), ...i.removePerformances].some((id) => !known.has(id))) throw new OpError("その公演は見つかりません。read_lives で読み直してください");
  const left = l.performances
    .filter((p) => !i.removePerformances.includes(p.id))
    .map((p) => {
      const e = i.editPerformances.find((x) => x.performanceId === p.id);
      return { id: p.id, songs: p.songs, centerSongs: p.centerSongs, date: e?.date ?? p.date, venue: e?.venue ?? p.venue, label: e?.label ?? p.label, note: e?.note ?? p.note };
    });
  return [...left, ...i.addPerformances].sort((a, b) => a.date.localeCompare(b.date));
}

const CreatedLive = z.object({ created: z.literal(true), id: z.string(), dossierId: z.string(), collectionId: z.string().nullable(), entityId: z.string().nullable(), title: z.string(), summary: z.string() });
const linesOf = (l: LiveDetail) => l.performances.map(perfName);

export const saveLiveOp = defineOp({
  name: "live.save",
  tool: "save_live",
  label: "ライブを登録する・直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add", "create", "edit", "remove"],
  about: "live",
  area: "live",
  step: "ライブを登録しています",
  description:
    "ライブ・ツアーを登録する (企画と X レポの収集も一緒にできる。レポは集めない)、または名前・メモ・ハッシュタグ・公演 (日付・会場・昼夜) を足す・直す・外す。新しく登録するには name と addPerformances が要る。渡した欄だけが変わる。" +
    "会場・日付は、頼んだ人が言ったものか、search_web などで確かめたものだけ。セットリストは set_live_setlist。",
  input: SAVE,
  count: (i) => Math.max(1, i.addPerformances.length + i.editPerformances.length + i.removePerformances.length),
  async bulk(ctx, i): Promise<CardDraft> {
    const l = i.id ? await findLive(ctx, i.id) : null;
    const name = (id: string) => { const p = l?.performances.find((x) => x.id === id); return p ? perfName(p) : "(もう無い公演)"; };
    return {
      title: l ? "このライブを直しますか？" : "このライブを登録しますか？",
      button: l ? "直す" : "登録する",
      rows: [
        { label: "ライブ", lines: [l?.name ?? i.name ?? ""], strong: true },
        ...(l && i.name && i.name !== l.name ? [{ label: "名前", lines: [`${l.name} → ${i.name}`] }] : []),
        ...(i.note !== undefined ? [{ label: "メモ", lines: [i.note || "(消す)"] }] : []),
        ...(i.hashtags ? [{ label: "ハッシュタグ", lines: [i.hashtags.join("、") || "(消す)"] }] : []),
        ...(i.addPerformances.length ? [{ label: "足す公演", lines: i.addPerformances.map((p) => perfName({ venue: "", label: "", ...p })) }] : []),
        ...(i.editPerformances.length ? [{ label: "直す公演", lines: i.editPerformances.map((p) => `${name(p.performanceId)} → ${[p.date, p.venue, p.label, p.note].filter(Boolean).join(" ")}`) }] : []),
        ...(i.removePerformances.length ? [{ label: "外す公演", lines: i.removePerformances.map(name) }] : []),
      ],
      note: "押したあとも「元に戻す」で戻せます。",
      href: l ? hrefOf(l.id) : "/lives/work",
      state: { updatedAt: l?.updatedAt.toISOString() ?? null, performances: l?.performances.map((p) => [p.id, p.date, p.venue, p.label, p.note]) ?? [] },
    };
  },
  async run(ctx, i) {
    // 公演を変えたあとで断られないように、先に確かめる
    if (i.hashtags) await asked(async () => cleanReportTags(i.hashtags!));
    if (!i.id) return create(ctx, i);
    const l = await findLive(ctx, i.id);
    const perf = i.addPerformances.length + i.editPerformances.length + i.removePerformances.length > 0;
    const next = perf ? performancesAfter(l, i) : null;
    if (next && !next.length) throw new OpError("公演を全部外すことはできません。登録ごと消すなら prepare_event_delete を使ってください");
    const meta = { ...(i.name !== undefined ? { name: i.name } : {}), ...(i.note !== undefined ? { note: i.note } : {}), ...(i.hashtags ? { reportTags: i.hashtags } : {}) };
    if (!next && !Object.keys(meta).length) throw new OpError("直す所を入れてください");
    return changeLive(
      ctx, l.id, l.name,
      [
        ...(next ? [() => replaceSetlist(ctx.user, l, { performances: next, commonSongs: l.commonSongs })] : []),
        ...(Object.keys(meta).length ? [() => updateLive(ctx.user, l.id, meta)] : []),
      ],
      (now) => [...(i.name ? [`名前: ${now.name}`] : []), ...(i.note !== undefined ? [`メモ: ${now.note || "なし"}`] : []), ...(i.hashtags ? [`ハッシュタグ: ${jsonStringArray(now.reportTags).join("、") || "なし"}${handEditedSearch(now) ? "（レポを集める条件は手直しされているので、変えていません）" : ""}`] : []), ...(next ? [`公演: ${linesOf(now).join("、")}`] : [])],
    );
  },
  async undo(tx, _user, saved) {
    const made = CreatedLive.safeParse(saved.after);
    const { id, now, songs } = saved.after as { id: string; now: Snapshot; songs: string[] };
    await lockLive(tx, id);
    if (canonical(await snapshot(tx, id)) !== canonical(now)) throw new OpError("そのあとでこのライブが直されているので戻せません");
    if (!made.success) {
      await restore(tx, id, saved.before as Snapshot);
    } else {
      const l = await tx.live.findUniqueOrThrow({ where: { id }, select: { articleId: true, repoCollectionId: true, ...SKETCH } });
      if (l.articleId || hasSketch(l) || l.repoCollectionId !== made.data.collectionId) throw new OpError("登録したあとで、記事・スケッチ・レポの収集がつながっているので戻せません。消すときは「登録を消して」と頼んでください");
      await tx.live.delete({ where: { id } });
      await dropFreshContainer(tx, made.data);
      await dropUnusedEvent(tx, made.data.entityId);
    }
    await dropUnusedSongs(tx, songs);
  },
});

/** 登録と一緒にできた「イベント」の項目。だれも使っていなければ消す */
async function dropUnusedEvent(tx: Tx, id: string | null) {
  if (id) await tx.entity.deleteMany({ where: { id, type: "event", description: "", assets: { none: {} }, testimonials: { none: {} }, lives: { none: {} } } });
}

async function create(ctx: WriteContext, i: Save) {
  const { name } = i;
  if (!name || !i.addPerformances.length) throw new OpError("新しく登録するには、ライブの名前と、公演の日付が 1 つ以上要ります。分からなければ聞いてください");
  if (i.editPerformances.length + i.removePerformances.length) throw new OpError("新しく登録するときは、公演は addPerformances に入れてください");
  const key = (s: string) => normalizeText(s.normalize("NFKC")).replace(/\s/g, "");
  const same = (await withSession(ctx.user, (tx) => tx.live.findMany({ select: { id: true, name: true } }))).find((l) => key(l.name) === key(name));
  if (same) {
    ctx.seen.lives.set(same.id, { title: same.name });
    throw new OpError(`「${same.name}」は、もう登録されています (id: ${same.id})。公演を足すなら、この id で頼んでください`);
  }
  const since = justNow();
  const { id } = await asked(() => createLive(ctx.user, { name, note: i.note, performances: [...i.addPerformances].sort((a, b) => a.date.localeCompare(b.date)) }));
  const failed = await inOrder([async () => {}, ...(i.hashtags?.length ? [() => updateLive(ctx.user, id, { reportTags: i.hashtags })] : [])]);
  const now = (await getLive(ctx.user, id))!;
  ctx.seen.lives.set(id, { title: now.name });
  noteContainer(ctx.seen, now);
  return withSession(ctx.user, async (tx) => {
    const [d, entity] = [await tx.dossier.findUniqueOrThrow({ where: { id: now.dossierId }, select: { title: true, summary: true } }), now.entityId ? await tx.entity.findUnique({ where: { id: now.entityId }, select: { id: true, createdAt: true } }) : null];
    await ctx.record(tx, {
      summary: [`ライブ「${now.name}」を登録しました`, `公演: ${linesOf(now).join("、")}`, ...(failed ? [`できなかったこと: ${failed}`] : i.hashtags?.length ? [`ハッシュタグ: ${i.hashtags.join("、")}`] : [])].join("\n"),
      href: hrefOf(id),
      count: 1,
      after: { created: true, id, dossierId: now.dossierId, collectionId: now.repoCollectionId, entityId: entity && entity.createdAt >= since ? entity.id : null, ...d, now: await snapshot(tx, id), songs: [] },
    });
    await audit(tx, ctx, "live.create", "Live", id, {});
    return { ok: true, id, name: now.name, dossierId: now.dossierId, performances: now.performances.map((p) => ({ performanceId: p.id, name: perfName(p) })), note: "企画と X レポの収集も作った。レポはまだ集めていない", ...(failed ? { failed } : {}) };
  });
}

// ---------- セットリスト ----------

const SETLIST = z.object({
  liveId: ID,
  performanceId: ID,
  from: z.enum(["universe", "text", "edit", "clear"]).describe("universe=Sakamichi Universe から読み込む、text=頼んだ人が書いた曲順を items に入れる、edit=今の曲を直す (edit)、clear=消す"),
  starttime: z.string().regex(/^\d{2}:\d{2}:\d{2}$/).optional().describe("universe で同じ日に複数あるとき、選んだ開演時刻"),
  items: z.array(z.object({ title: z.string().trim().min(1).max(MAX_SONG_TITLE), section: z.enum(SETLIST_SECTIONS).default(""), participated: z.boolean().optional(), center: z.boolean().optional() })).max(MAX_SETLIST_ITEMS).default([]),
  source: z.string().trim().max(100).optional().describe("text のときの出典 (どこの曲順か)"),
  sourceUrl: z.string().trim().max(1_000).optional(),
  edit: z.array(z.object({ no: z.number().int().min(1).max(MAX_SETLIST_ITEMS), participated: z.boolean().optional(), center: z.boolean().optional(), title: z.string().trim().min(1).max(MAX_SONG_TITLE).optional() })).max(MAX_SETLIST_ITEMS).default([]).describe("read_lives の番号の曲の、参加・センター・曲名"),
});

export const setSetlistOp = defineOp({
  name: "live.setlist",
  tool: "set_live_setlist",
  label: "公演のセットリストを入れる・直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add", "create", "edit", "remove", "mark", "fetch"],
  about: "live",
  area: "live",
  step: (i) => (i.from === "universe" ? "Sakamichi Universe からセットリストを読んでいます" : "セットリストを直しています"),
  description:
    "ライブの公演 1 つのセットリストを入れる・直す・消す。先に read_lives で performanceId を確かめる。曲順や、坂井新奈が出たか (participated)・センター (center) を、覚えていることから書かない。" +
    "読み込んだら、参加とした曲とその理由を返事で伝え、確かめるよう言う。",
  input: SETLIST,
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const { p, l } = await findPerformance(ctx, i);
    const next = await nextSetlist(ctx, i, l, p);
    const songs = (list: readonly SetlistItemInput[]) => (list.length ? list.map((x, n) => `${n + 1}. ${x.title}${x.center ? "【センター】" : x.participated ? "【参加】" : ""}`) : ["なし"]);
    return { title: "セットリストを変えますか？", button: "変える", rows: [{ label: "公演", lines: [l.name, perfName(p)], strong: true }, { label: "今", lines: songs(p.setlist) }, { label: "変えたあと", lines: songs(next.items) }, ...(next.source.label ? [{ label: "出典", lines: [[next.source.label, next.source.url].filter(Boolean).join(" ")] }] : [])], note: "押したあとも「元に戻す」で戻せます。", href: hrefOf(l.id), state: { now: p.setlist } };
  },
  async run(ctx, i) {
    const { p, l } = await findPerformance(ctx, i);
    const next = await nextSetlist(ctx, i, l, p);
    const r = await changeLive(
      ctx, l.id, l.name,
      [() => replacePerformanceSetlist(ctx.user, l, p.id, next.items, next.source)],
      (now) => {
        const s = now.performances.find((x) => x.id === p.id)?.setlist ?? [];
        return [`${perfName(p)}のセットリスト: ${s.length ? `${s.length} 曲（参加 ${s.filter((x) => x.participated).length}・センター ${s.filter((x) => x.center).length}）` : "なし"}`];
      },
    );
    return { ...r, ...(next.report ? { songs: next.report, source: next.source.label } : {}) };
  },
  async undo(tx, _user, saved) {
    const { id, now, songs } = saved.after as { id: string; now: Snapshot; songs: string[] };
    await lockLive(tx, id);
    if (canonical(await snapshot(tx, id)) !== canonical(now)) throw new OpError("そのあとでこのライブが直されているので戻せません");
    await restore(tx, id, saved.before as Snapshot);
    await dropUnusedSongs(tx, songs);
  },
});

async function findPerformance(ctx: OpContext, i: { liveId: string; performanceId: string }) {
  const l = await findLive(ctx, i.liveId);
  const p = l.performances.find((x) => x.id === i.performanceId);
  if (!p) throw new OpError("その公演は見つかりません。read_lives で読み直してください");
  return { l, p };
}

async function nextSetlist(ctx: OpContext, i: z.output<typeof SETLIST>, l: LiveDetail, p: LivePerformanceView): Promise<{ items: SetlistItemInput[]; source: SetlistSource; report?: string[] }> {
  if (i.from === "clear") {
    if (!p.setlist.length) throw new OpError("この公演には、もともとセットリストがありません");
    return { items: [], source: { label: "", url: "" } };
  }
  if (i.from === "universe") {
    const r = await previewSuSetlist({ ...p, current: { songs: [...l.commonSongs, ...p.songs], centerSongs: p.centerSongs } }, await listSongParticipation(), { starttime: i.starttime }).catch((e: unknown) => {
      console.error("[fitan] セットリストを読み込めませんでした", e);
      throw new OpError("Sakamichi Universe を読めませんでした。少し待ってから、もう一度頼んでください");
    });
    if (r.ok) return { items: r.rows, source: r.source, report: r.rows.map((x) => `${x.title}${x.center ? "【センター】" : x.participated ? "【参加】" : ""}${x.reason ? `（${x.reason}）` : ""}`) };
    if (r.reason === "ambiguous") throw new OpError(`同じ日のライブが複数あります。どれか聞いてください: ${r.candidates.map((c) => `${c.starttime} ${c.title}`).join(" / ")}`);
    throw new OpError(r.reason === "empty" ? "Sakamichi Universe に、まだセットリストがありません" : `Sakamichi Universe に ${p.date} のライブが見つかりません`);
  }
  const said = normalizeSongTitle(ctx.said);
  const wrote = (t: string) => ctx.confirmed || said.includes(normalizeSongTitle(t));
  if (i.from === "edit") {
    if (!i.edit.length) throw new OpError("直す曲を edit に入れてください");
    if (i.edit.some((e) => e.no > p.setlist.length)) throw new OpError("その番号の曲はありません。read_lives に performanceId を渡して読み直してください");
    if (i.edit.some((e) => e.title && !wrote(e.title))) throw new OpError("曲名は、頼んだ人が書いたとおりの名前だけです");
    return {
      items: p.setlist.map((s, n) => {
        const e = i.edit.find((x) => x.no === n + 1);
        const participated = e?.participated ?? s.participated;
        return { ...s, title: e?.title ?? s.title, participated, center: e?.center ?? (participated && s.center) };
      }),
      source: p.setlistSource,
    };
  }
  if (!i.items.length) throw new OpError("曲順を items に入れてください");
  const unknown = i.items.filter((x) => !wrote(x.title) && !p.setlist.some((s) => normalizeSongTitle(s.title) === normalizeSongTitle(x.title)));
  if (unknown.length) throw new OpError(`頼んだ人が書いていない曲があります: ${unknown.slice(0, 5).map((x) => x.title).join("、")}。曲順を書いてもらってください`);
  if (!i.source && !p.setlistSource.label) throw new OpError("どこの曲順か (公式ブログ・自分のメモなど) を聞いて、source に入れてください");
  if (i.sourceUrl && !ctx.confirmed && !saidUrl(ctx.said, i.sourceUrl)) throw new OpError("頼んだ人が書いた URL だけを使えます");
  // 言われていない曲を「参加」にしない (画面の初めの値は「参加」だが、AI が黙って付けると気づけない)
  return { items: i.items.map((x) => ({ ...x, participated: x.participated ?? false })), source: { label: i.source ?? p.setlistSource.label, url: i.sourceUrl ?? (i.source ? "" : p.setlistSource.url) } };
}
