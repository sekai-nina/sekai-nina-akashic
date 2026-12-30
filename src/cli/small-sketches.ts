/**
 * 前からあるスケッチに、小さい版 (`…-s.webp`) を足す。今あるファイルは書き換えも削除もしない。
 *
 *   pnpm cli:small-sketches            # 下見 (何枚足すか)
 *   pnpm cli:small-sketches --apply    # 足す。何度流しても、無いものだけ
 */
import "dotenv/config";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { smallSketch } from "@/lib/meetgreet/sketch-small";
import { makeSmallSketch } from "@/lib/meetgreet/sketch-store";

const Bucket = process.env.R2_BUCKET_NAME ?? "akashic-thumbnails";
const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID ?? "", secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? "" },
});

async function list(Prefix: string): Promise<{ key: string; size: number }[]> {
  const out: { key: string; size: number }[] = [];
  let ContinuationToken: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken }));
    for (const o of page.Contents ?? []) if (o.Key) out.push({ key: o.Key, size: o.Size ?? 0 });
    ContinuationToken = page.NextContinuationToken;
  } while (ContinuationToken);
  return out;
}

async function main() {
  if (!process.env.R2_ACCOUNT_ID) throw new Error("R2 が未設定です");
  const apply = process.argv.includes("--apply");
  const objects = (await Promise.all(["meetgreet/", "live/"].map(list))).flat();
  const have = new Set(objects.map((o) => o.key));
  const todo = objects.flatMap((o) => {
    const small = smallSketch(o.key);
    return small && !have.has(small) ? [{ ...o, small }] : [];
  });
  const mb = (n: number) => (n / 1e6).toFixed(1);
  console.log(`スケッチ ${objects.filter((o) => smallSketch(o.key)).length} 枚のうち、小さい版が無いもの ${todo.length} 枚 (原本 ${mb(todo.reduce((s, o) => s + o.size, 0))}MB)`);
  if (!apply) return console.log("下見です。足すには --apply");

  let bytes = 0;
  let failed = 0;
  let existed = 0;
  const queue = [...todo];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let o = queue.shift(); o; o = queue.shift()) {
        try {
          const original = await s3.send(new GetObjectCommand({ Bucket, Key: o.key }));
          const Body = await makeSmallSketch(Buffer.from(await original.Body!.transformToByteArray()));
          // 同時に画面から作られていても、先にあるものを書き換えない
          await s3.send(new PutObjectCommand({ Bucket, Key: o.small, Body, ContentType: "image/webp", CacheControl: "public, max-age=31536000, immutable", IfNoneMatch: "*" }));
          bytes += Body.length;
        } catch (e) {
          if ((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412) {
            existed++;
            continue;
          }
          failed++;
          console.error(`✗ ${o.key}`, e instanceof Error ? e.message : e);
        }
      }
    }),
  );
  console.log(`${todo.length - failed - existed} 枚を足しました (計 ${mb(bytes)}MB)。先にあった ${existed} 枚・失敗 ${failed} 枚`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
