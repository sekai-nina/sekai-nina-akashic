import { mapWithConcurrency } from "@/lib/async";
import { logAudit } from "@/lib/domain/audit";
import { isDriveEnabled } from "@/lib/drive";
import { storeImageFromUrl, type StoredImage } from "@/lib/mcp/store-image";
import { toJstDateOnly } from "@/lib/utils";
import { toAiUser, type FitanUser } from "./config";

/** 1 回の頼みで受ける写真の数 (Discord の 1 つの発言は 10 枚まで) */
export const MAX_PHOTOS = 10;
const CONCURRENCY = 3;
/** これを過ぎたら、次の 1 枚に取りかからない。返事を作る時間を残す */
const START_DEADLINE_MS = 45_000;
const HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

/** Discord に付けた写真の URL か。ほかの場所の画像は取りに行かない */
export function isDiscordPhoto(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  return url.protocol === "https:" && HOSTS.has(url.hostname) && !url.port && /^\/(?:ephemeral-)?attachments\//.test(url.pathname);
}

export interface SavedPhotos {
  assets: { id: string; title: string }[];
  failed: number;
}

/**
 * Discord の写真を素材に登録する。同じ写真がもうあれば、それを使う (二重に作らない)。
 * 登録したものは仕分け待ち (inbox)・`internal`。URL は期限と署名が付いていてすぐ使えなくなるので、出典には残さない
 */
export async function savePhotos(user: FitanUser, urls: readonly string[], now = new Date()): Promise<SavedPhotos> {
  const targets = [...new Set(urls)].filter(isDiscordPhoto).slice(0, MAX_PHOTOS);
  if (!targets.length || !isDriveEnabled()) return { assets: [], failed: targets.length };
  const reader = toAiUser(user);
  const seen = new Map<string, number>();
  const day = toJstDateOnly(now)!;
  const startedAt = Date.now();
  const results = await mapWithConcurrency(targets, CONCURRENCY, async (url, index): Promise<StoredImage> =>
    Date.now() - startedAt > START_DEADLINE_MS ? { status: "failed", error: "時間切れ" } : storeImageFromUrl(reader, {
      url, index, seen,
      title: `Discord の写真 ${day} #${index + 1}`,
      data: { classification: reader.clearance === "public" ? "public" : "internal", status: "inbox", sourceType: "discord" },
      onCreated: (id) => logAudit({ actorId: user.id, action: "asset.create", targetType: "Asset", targetId: id, metadata: { via: "fitan.discord" } }),
    }),
  );
  const assets = results.flatMap((r) => (r.status === "created" || r.status === "duplicate" ? [{ id: r.id, title: r.title }] : []));
  return { assets, failed: results.filter((r) => r.status === "duplicate_hidden" || (r.status === "failed" && !r.same)).length };
}
