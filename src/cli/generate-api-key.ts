/**
 * APIキーを生成するCLIスクリプト
 *
 * Usage:
 *   pnpm cli:keygen <user-email> <key-name> [permissions]
 *   pnpm cli:keygen admin@akashic.local "discord-bot"
 *   pnpm cli:keygen admin@akashic.local "ipad-insta-worker" insta_worker
 *
 * permissions はカンマ区切り (省略時 read,write)。iPad ワーカー (#178) には
 * `insta_worker` だけを与え、read / write を持たせない (iPad が漏れても他の API は叩けない)。
 * **permission はルートを絞るだけで、RLS の範囲はキーの持ち主のクリアランスのまま。**
 * ワーカー用キーは clearance が internal の専用ユーザーに発行する (admin の垢に付けない)。
 */
import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes } from "crypto";
import { WORKER_PERMISSION } from "@/lib/insta/jobs";
import { ARTICLE_PUSH_PERMISSION } from "@/lib/articles/append";
import { CLIP_PERMISSION } from "@/lib/clips/errors";
import { FACE_WORKER_PERMISSION } from "@/lib/faces/policy";
import { SCENE_WORKER_PERMISSION } from "@/lib/video-scenes/policy";
import { auditName, logPermissionChange } from "@/lib/domain/permission-audit";
import { CAPTION_WORKER_PERMISSION } from "@/lib/domain/video-captions";
import { RELAY_PERMISSION } from "@/lib/fitan/relay-rules";
import { PUBLISH_PERMISSION } from "@/lib/fitan/remote-rules";

const prisma = new PrismaClient();

/**
 * アプリが見る permission。`insta_worker` は /api/v1/insta/jobs の iPad 側だけを通す。
 * `article_push` は記事を公開リポジトリに push する (Discord bot 用。#209)。
 * `clip` は POST /api/v1/clips だけを通す (Discord の返信からクリップ。#286)。
 * `face_worker` は /api/v1/faces だけを通す (顔認識の推論ワーカー。#384)
 * `caption_worker` は /api/v1/captions/youtube だけを通す (sakura の YouTube 字幕ワーカー)
 * `fitan_relay` は /api/v1/fitan だけを通す (Discord のふぃたんの中継。動くのは鍵の持ち主ではなく、発言した管理者として)
 * `fitan_publish` は /api/v1/fitan/decide だけを通す (Discord からの公開・削除)。**押せるのは鍵の持ち主本人だけ**なので、
 *   押す人 (admin) に、この権限だけの鍵を発行する
 */
const KNOWN_PERMISSIONS = ["read", "write", WORKER_PERMISSION, ARTICLE_PUSH_PERMISSION, CLIP_PERMISSION, FACE_WORKER_PERMISSION, SCENE_WORKER_PERMISSION, CAPTION_WORKER_PERMISSION, RELAY_PERMISSION, PUBLISH_PERMISSION];

async function main() {
  const [, , email, name, permissionsArg] = process.argv;

  if (!email || !name) {
    console.error("Usage: pnpm cli:keygen <user-email> <key-name> [permissions]");
    console.error('Example: pnpm cli:keygen admin@akashic.local "discord-bot"');
    console.error('         pnpm cli:keygen admin@akashic.local "ipad-insta-worker" insta_worker');
    process.exit(1);
  }

  const permissions = (permissionsArg ?? "read,write")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const unknown = permissions.filter((p) => !KNOWN_PERMISSIONS.includes(p));
  if (permissions.length === 0 || unknown.length > 0) {
    console.error(`Unknown permission: ${unknown.join(", ") || "(empty)"} (known: ${KNOWN_PERMISSIONS.join(", ")})`);
    process.exit(1);
  }

  if (permissions.includes(PUBLISH_PERMISSION) && permissions.length > 1) {
    console.error(`${PUBLISH_PERMISSION} は、ほかの権限と一緒にできません`);
    process.exit(1);
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    console.error(`User not found: ${email}`);
    process.exit(1);
  }

  const rawKey = "ak_" + randomBytes(32).toString("hex");
  const keyHash = createHash("sha256").update(rawKey).digest("hex");
  const keyPrefix = rawKey.slice(0, 11);

  // 発行と記録を一緒に通す。CLI からはだれが実行したか分からないので actorId は空
  await prisma.$transaction(async (tx) => {
    const key = await tx.apiKey.create({
      data: {
        name,
        keyHash,
        keyPrefix,
        userId: user.id,
        permissions,
      },
    });
    await logPermissionChange(tx, {
      actorId: null,
      action: "api_key.create",
      targetId: key.id,
      targetName: auditName(user),
      after: user,
      keyPermissions: permissions,
    });
  });

  console.log("API key created successfully!");
  console.log(`  Name:   ${name}`);
  console.log(`  User:   ${user.email} (${user.role})`);
  console.log(`  Perms:  ${permissions.join(", ")}`);
  if (permissions.includes(WORKER_PERMISSION) && user.clearance !== "internal") {
    console.log("");
    console.log(`⚠ ${WORKER_PERMISSION} のキーは clearance=internal の専用ユーザーに発行してください`);
    console.log(`  (このユーザーは ${user.clearance}。RLS の範囲は permission ではなく持ち主のクリアランスで決まります)`);
  }
  console.log(`  Key:    ${rawKey}`);
  console.log("");
  console.log("⚠ Save this key now — it cannot be retrieved later.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
