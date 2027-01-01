/**
 * 見返す画面の「ほか」(docs/look-back-design.md)。雑誌・ラジオ・Instagram・X 公式を 1 件ずつ見る。
 *
 * 何が並ぶか (重い) は 5 分覚え、印とクリップは開くたびに読む。「どこまで済んだか」の表も `listCountedMore` を使うので、数が食い違わない。
 */
import { unstable_cache } from "next/cache";
import { matchArticleQuotes } from "@/lib/articles/asset-references";
import { withSession } from "@/lib/db";
import { arrangePieces, MORE_KINDS, moreTitle, pieceLabel, type MoreItem, type MoreKey, type MorePiece, type MoreRow, type MoreText } from "@/lib/look-back/more";
import { largeImageKey, signPlaybackUrl } from "@/lib/r2/videos";
import { listArticleReferencesForAsset } from "./articles";
import { doneKey, readDoneOf } from "./clip-viewpoints";
import { getNinaTerms } from "./coverage-items";
import { PIECE_MEDIA_SELECT, pieceMedia, readPieceClips, TEXT_CLIP_SELECT, textClip } from "./look-back-pieces";
import { byNewest, findMaterial, listCountedMaterials, listMarkedMaterials, type CountedMaterial } from "./material-clip-progress";

interface Actor { id: string; clearance: string }

type Counted = Record<MoreKey, CountedMaterial[]>;
const counting = new Map<string, Promise<Counted>>();

/** 1 種類ずつ順に引く。同じ機密の段の作り直しが重なったら、1 本に相乗りする (docs/performance.md の 3) */
function countMore(clearance: string): Promise<Counted> {
  const running = counting.get(clearance);
  if (running) return running;
  const started = (async () => {
    const out = {} as Counted;
    for (const { key } of MORE_KINDS) out[key] = await listCountedMaterials(clearance, key);
    return out;
  })().finally(() => counting.delete(clearance));
  counting.set(clearance, started);
  return started;
}

/** 自動で数えに入るもの。種類ごとに、新しい順 */
export const listCountedMore = (clearance: string) => unstable_cache(() => countMore(clearance), ["look-back-more", clearance], { revalidate: 300 })();

/** 自動では入らないものも、印が付いている間は数える */
export async function addMarkedMore(clearance: string, key: MoreKey, counted: CountedMaterial[], marked: readonly string[]): Promise<CountedMaterial[]> {
  const known = new Set(counted.map((m) => m.itemKey));
  const added = await listMarkedMaterials(clearance, key, [...new Set(marked)].filter((k) => !known.has(k)));
  return added.length > 0 ? [...counted, ...added].sort(byNewest) : counted;
}

export async function listMoreRows(user: Actor, keys: readonly MoreKey[]): Promise<Partial<Record<MoreKey, MoreRow[]>>> {
  const where = { dataSourceKey: { in: [...keys] } };
  const select = { dataSourceKey: true, itemKey: true } as const;
  const [counted, marked] = await Promise.all([listCountedMore(user.clearance), withSession(user, async (tx) => [
    ...(await tx.materialClipStatus.findMany({ where: { ...where, done: true }, select })),
    ...(await tx.clipViewpointMark.findMany({ where, select })),
  ])]);
  const lists: { key: MoreKey; items: CountedMaterial[] }[] = [];
  for (const key of keys) lists.push({ key, items: await addMarkedMore(user.clearance, key, counted[key], marked.filter((m) => m.dataSourceKey === key).map((m) => m.itemKey)) });
  const all = lists.flatMap(({ key, items }) => items.map((i) => ({ sourceKey: key, itemKey: i.itemKey, assets: i.assets })));
  if (all.length === 0) return {};
  const { clips, done } = await withSession(user, async (tx) => ({
    // 誌面や投稿の写真は、言葉もメモも無いままクリップすることが多いので、入れただけのものも数える
    clips: await tx.dossierItem.groupBy({ by: ["assetId"], where: { assetId: { in: all.flatMap((i) => i.assets) }, kind: "asset_ref" }, _count: { _all: true } }),
    done: await readDoneOf(tx, all),
  }));
  const clipsOf = new Map(clips.map((c) => [c.assetId, c._count._all]));
  return Object.fromEntries(
    lists.map(({ key, items }) => [
      key,
      items.map((i): MoreRow => ({
        key: i.itemKey,
        title: moreTitle(key, i.title),
        date: i.itemDate,
        photos: i.kinds.image ?? 0,
        videos: i.kinds.video ?? 0,
        voice: !!i.kinds.audio,
        clips: i.assets.reduce((n, id) => n + (clipsOf.get(id) ?? 0), 0),
        done: done.get(doneKey(key, i.itemKey)) ?? {},
      })),
    ])
  );
}

/** 1 件の中身。写真・動画・声は手元の並び順で、文はその下に。見えない・無いなら null */
export async function getMoreItem(user: Actor, key: MoreKey, itemKey: string): Promise<MoreItem | null> {
  const found = await findMaterial(user.clearance, key, itemKey);
  if (!found) return null;
  const { assets, clips, excerpts } = await withSession(user, async (tx) => ({
    assets: await tx.asset.findMany({
      where: { id: { in: found.assets } },
      select: {
        ...PIECE_MEDIA_SELECT, id: true, title: true, canonicalDate: true, createdAt: true,
        texts: { where: { textType: { in: ["body", "ocr", "transcript", "extracted", "message_body"] } }, orderBy: { createdAt: "asc" }, select: { id: true, textType: true, content: true } },
      },
    }),
    clips: await readPieceClips(tx, found.assets),
    excerpts: await tx.dossierItem.findMany({ where: { assetId: { in: found.assets }, kind: "asset_ref" }, orderBy: { createdAt: "asc" }, select: { ...TEXT_CLIP_SELECT, assetId: true } }),
  }));
  const ordered = arrangePieces(key, assets);
  const label = new Map(ordered.map((a, i) => [a.id, pieceLabel(key, a.title, found.title, i)]));
  const written = ordered.flatMap((a) => a.texts.filter((t) => t.content.trim()).map((t) => ({ ...t, asset: a })));
  const [first, ...rest] = [...new Map(written.map((t) => [t.asset.id, t.asset])).values()];
  const [refs, terms] = first
    ? await Promise.all([listArticleReferencesForAsset(first.id, rest.map((a, position) => ({ id: a.id, title: a.title, kind: a.kind, position })), user.clearance), getNinaTerms(user.clearance)])
    : [[], []];
  const { ranges } = matchArticleQuotes(refs, written);
  const texts = written.map((t): MoreText => ({
    id: t.id,
    assetId: t.asset.id,
    label: t.asset.kind === "text" ? "" : `${label.get(t.asset.id)} の${t.textType === "transcript" ? "文字起こし" : "文字"}`,
    content: t.content,
    textType: t.textType,
    clips: excerpts.filter((c) => c.assetId === t.asset.id).map((c) => textClip(c, t)).filter((c) => c.start >= 0),
    quoted: ranges[t.id] ?? [],
    terms,
  }));
  const located = new Set(texts.flatMap((t) => t.clips.map((c) => c.id)));
  // 写真・動画・声に付けたものは、その下に出る (`readPieceClips`)
  const plain = new Set(ordered.filter((a) => a.kind === "text").map((a) => a.id));
  const main = ordered.find((a) => a.kind === "text") ?? ordered[0];
  return {
    key: itemKey,
    title: moreTitle(key, found.title),
    date: found.itemDate,
    assetId: main?.id ?? null,
    url: found.urls.find((u) => /^https?:\/\//.test(u)) ?? null,
    pieces: await Promise.all(
      ordered.filter((a) => a.kind === "image" || a.kind === "video" || a.kind === "audio").map(async (a): Promise<MorePiece> => ({
        id: a.id,
        kind: a.kind as MorePiece["kind"],
        time: label.get(a.id)!,
        body: "",
        transcript: "",
        ...(await pieceMedia(a)),
        large: a.kind === "image" ? await signPlaybackUrl(largeImageKey(a.id)) : null,
        clips: clips.get(a.id) ?? [],
      }))
    ),
    texts,
    loose: excerpts.filter((c) => plain.has(c.assetId!) && !located.has(c.id)).map((c) => ({ id: c.id, text: c.excerpt, note: c.note.trim() })),
  };
}
