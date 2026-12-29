import type { ClearanceLevel } from "@prisma/client";
import { withClearance } from "@/lib/db";
import { SHOWS, episodeOf, subtitleOf, type ShowKey } from "@/lib/progress/shows";
import { SceneManifest } from "@/lib/video-scenes/policy";

/** 番組の画面 (/shows)。見本: 番組の入口は別の PR で先に出すので、そちらが入ったら合わせる */
export interface Episode {
  id: string;
  show: ShowKey;
  no: number;
  /** 放送回の題。まだ付いていない回は「12月28日配信」 */
  name: string;
  date: Date | null;
  durationSec: number | null;
  thumbnailUrl: string | null;
}

const KEYS = ["hinaai", "madamada"] as const;
const select = { id: true, title: true, canonicalDate: true, durationSec: true, thumbnailUrl: true } as const;

type Row = { id: string; title: string; canonicalDate: Date | null; durationSec: number | null; thumbnailUrl: string | null };

function toEpisode(a: Row): Episode | null {
  for (const key of KEYS) {
    const no = episodeOf(SHOWS[key], a.title);
    if (no === null) continue;
    const sub = subtitleOf(a.title);
    return { id: a.id, show: key, no, name: sub.replace(/^\d+\/(\d+)\/(\d+)配信$/, (_, m, d) => `${Number(m)}月${Number(d)}日配信`), date: a.canonicalDate, durationSec: a.durationSec, thumbnailUrl: a.thumbnailUrl };
  }
  return null;
}

export async function listEpisodes(clearance: ClearanceLevel, take = 60): Promise<Episode[]> {
  const rows = await withClearance(clearance, (tx) =>
    tx.asset.findMany({ where: { kind: "video", title: { contains: "日向坂で会いましょう" } }, select, orderBy: [{ canonicalDate: "desc" }, { title: "asc" }], take }),
  );
  return rows.map(toEpisode).filter((e): e is Episode => e !== null);
}

export async function getEpisode(clearance: ClearanceLevel, id: string) {
  const { asset, task } = await withClearance(clearance, async (tx) => ({
    asset: await tx.asset.findUnique({ where: { id }, select: { ...select, storageKey: true } }),
    task: await tx.videoSceneTask.findFirst({ where: { assetId: id, kind: "analyze", status: "ready" }, orderBy: { createdAt: "desc" }, select: { result: true } }),
  }));
  const episode = asset && toEpisode(asset);
  if (!episode) return null;
  const parsed = SceneManifest.safeParse(task?.result);
  return { episode, driveId: asset.storageKey, scenes: parsed.success ? parsed.data.scenes.map((s) => ({ id: s.id, start: s.start, end: s.end })) : [] };
}
