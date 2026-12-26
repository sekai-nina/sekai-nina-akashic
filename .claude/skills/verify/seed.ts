/** 使い捨ての DB に、本番と同じ表・RLS と見本データを作る。verify.mjs の up から呼ばれる (単独では使わない)。人物の名前のほかは、素材・記事・言葉ともすべて作り物 */
import { createHash } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { normalizeText } from "../../../src/lib/utils";
import { assertLocalDb, setupRlsDb } from "../../../src/test/rls-db";

const url = process.env.DATABASE_URL!;
const FAKE = process.env.VERIFY_FAKE!;
/** ギャラリーなどがこの ID を決め打ちしている */
const NINA = "cmmtp8vrg0004mo381neyztvn";
const BLOG = "https://example.com/diary/detail/99999";
const img = (n: number) => `${FAKE}/img/${n}.svg`;
const day = (d: number) => new Date(Date.UTC(2026, 10, d, 3));
const blobSha = (s: string) => createHash("sha1").update(`blob ${Buffer.byteLength(s)}\0${s}`).digest("hex");

async function main() {
  assertLocalDb(url);
  await setupRlsDb(url);
  const db = new PrismaClient({ datasources: { db: { url } } });
  // PGroonga の代わり。語が含まれるかだけを見る (表記ゆれ・索引・速さは確かめられない)
  await db.$executeRawUnsafe(`CREATE FUNCTION mihon_match(text, text) RETURNS boolean LANGUAGE sql IMMUTABLE LEAKPROOF AS 'SELECT position(lower($2) in lower($1)) > 0'`);
  await db.$executeRawUnsafe(`CREATE OPERATOR &@ (LEFTARG = text, RIGHTARG = text, FUNCTION = mihon_match)`);

  await db.user.createMany({
    data: ([["admin", "restricted"], ["member", "internal"], ["viewer", "public"]] as const).map(([role, clearance]) => ({ id: role, email: `${role}@example.com`, name: `見本 ${role}`, passwordHash: "", role, clearance })),
  });
  await db.entity.createMany({
    data: [
      { id: NINA, type: "person", canonicalName: "坂井新奈", normalizedName: "坂井新奈", generation: 5, reading: "さかいにいな" },
      { id: "tagblog", type: "tag", canonicalName: "ブログ", normalizedName: "ブログ" },
      { id: "tagtalk", type: "tag", canonicalName: "トーク", normalizedName: "トーク" },
      { id: "entcafe", type: "place", canonicalName: "見本カフェ", normalizedName: "見本カフェ" },
    ],
  });
  await db.place.create({ data: { id: "cafe", entityId: "entcafe", latitude: 35.68, longitude: 139.76, address: "東京都見本区 1-1", area: "東京", kind: "food", classification: "public" } });

  // 素材: 写真 12・動画 2・ブログ 2・トーク 1・上の機密 1
  const assets: (Prisma.AssetCreateManyInput & { id: string })[] = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `mihonphoto${i + 1}`, kind: "image" as const, title: `見本の写真 ${i + 1}`, thumbnailUrl: img(i + 1), classification: i < 3 ? ("public" as const) : ("internal" as const), canonicalDate: day(i + 1), ...(i === 5 ? { storageProvider: "gdrive" as const, storageKey: "mihon" } : {}) })),
    { id: "mihonvideo1", kind: "video", title: "見本の動画 1", thumbnailUrl: img(21), durationSec: 1800, canonicalDate: day(14) },
    { id: "mihonvideo2", kind: "video", title: "見本の動画 2", thumbnailUrl: img(22), durationSec: 45, canonicalDate: day(15) },
    { id: "mihonblog1", kind: "text", title: "坂井新奈ブログ「見本の帽子」", classification: "public", canonicalDate: day(16), mentionsNina: true },
    { id: "mihonblog2", kind: "text", title: "坂井新奈ブログ「見本の散歩」", classification: "public", canonicalDate: day(17), mentionsNina: true },
    { id: "mihontalk1", kind: "text", title: "見本のトーク", canonicalDate: day(18), messageBodyPreview: "見本のトークの文" },
    { id: "mihonsecret", kind: "image", title: "見本の機密の写真", thumbnailUrl: img(99), classification: "confidential", canonicalDate: day(19) },
  ];
  await db.asset.createMany({ data: assets.map((a) => ({ status: "organized", createdById: "admin", updatedById: "admin", ...a })) });
  const quote = "きょうは赤い帽子をもらいました。";
  const hat = `見本のブログです。\n${quote}\nとてもうれしかったので、すぐにかぶって出かけました。`;
  const texts: [string, "body" | "message_body", string][] = [
    ["mihonblog1", "body", hat],
    ["mihonblog2", "body", "見本のブログです。\n川ぞいを散歩して、見本カフェでココアを飲みました。"],
    ["mihontalk1", "message_body", "見本のトークの文。ココアはあたたかかったです。"],
  ];
  await db.assetText.createMany({ data: texts.map(([assetId, textType, content]) => ({ assetId, textType, content, normalizedContent: normalizeText(content) })) });
  await db.sourceRecord.createMany({
    data: [
      { assetId: "mihonblog1", sourceKind: "url", title: "見本の帽子", url: `${BLOG}1`, publisher: "坂井新奈", publishedAt: day(16) },
      { assetId: "mihonblog2", sourceKind: "url", title: "見本の散歩", url: `${BLOG}2`, publisher: "坂井新奈", publishedAt: day(17) },
      { assetId: "mihonvideo1", sourceKind: "url", title: "見本の動画 1", url: "https://www.youtube.com/watch?v=mihonmihon1", publishedAt: day(14) },
    ],
  });
  await db.assetEntity.createMany({
    data: [
      ...assets.map((a) => ({ assetId: a.id, entityId: NINA })),
      ...["mihonblog1", "mihonblog2"].map((assetId) => ({ assetId, entityId: "tagblog" })),
      { assetId: "mihontalk1", entityId: "tagtalk" },
      { assetId: "mihonphoto1", entityId: "entcafe" },
    ],
  });
  // ギャラリーは「顔が写っている」ものだけを既定で出す
  await db.faceDetection.createMany({
    data: assets.filter((a) => a.thumbnailUrl).map((a) => ({ assetId: a.id, modelVersion: "mihon", x1: 0.3, y1: 0.2, x2: 0.6, y2: 0.6, detScore: 0.9, embedding: Buffer.alloc(2048), predictedEntityId: NINA, similarity: 0.8, status: a.id === "mihonphoto12" ? ("pending" as const) : ("auto" as const) })),
  });
  const segments = [{ s: 60, e: 64, t: "見本の字幕 帽子の話" }, { s: 754, e: 760, t: "見本の字幕 ココアの話" }];
  await db.videoCaption.create({ data: { assetId: "mihonvideo1", source: "youtube_auto", segments, text: segments.map((s) => s.t).join("\n") } });

  // 企画: 記事の種類ごとに 1 つ (attribute だけ空)。記事があるのは kikaku_kiji だけ
  const templates = ["item", "outing", "quote_blog", "quote_situational", "attribute", "meetgreet", "live"] as const;
  await db.dossier.createMany({
    data: [
      ...templates.map((t) => ({ id: `kikaku_${t}`, ownerId: "admin", title: `見本の企画 (${t})`, articleTemplate: t })),
      { id: "kikaku_kiji", ownerId: "admin", title: "見本の企画 (記事あり)", articleTemplate: "item" as const, viewMode: "clearance" as const },
      { id: "clips", ownerId: "admin", title: "クリップ", kind: "clips" as const, viewMode: "clearance" as const, editMode: "clearance" as const },
      { id: "kikaku_none", ownerId: "admin", title: "見本の企画 (種類なし)", viewMode: "clearance" as const, editMode: "clearance" as const },
    ],
  });
  const excerptStart = hat.indexOf(quote);
  await db.dossierItem.createMany({
    data: [...templates.filter((t) => t !== "attribute").map((t) => `kikaku_${t}`), "kikaku_kiji", "kikaku_none"].flatMap((dossierId) => [
      { dossierId, assetId: "mihonphoto1", sortOrder: 0 },
      { dossierId, assetId: "mihonblog1", sortOrder: 1, excerpt: quote, excerptType: "body" as const, excerptStart, excerptEnd: excerptStart + quote.length },
      { dossierId, assetId: "mihonvideo1", sortOrder: 2 },
    ]),
  });
  // クリップ: 1 件ずつ 2 つと、2 件をまとめたもの 1 つ
  const clip = { dossierId: "clips", createdById: "admin" };
  await db.dossierItem.createMany({
    data: [
      { ...clip, id: "clip1", assetId: "mihonblog1", note: "帽子の話", excerpt: quote, excerptType: "body" as const, excerptStart, excerptEnd: excerptStart + quote.length },
      { ...clip, id: "clip2", assetId: "mihonphoto2" },
      { ...clip, id: "clip3", assetId: "mihonphoto3", note: "まとめたメモ", clipGroupId: "matome", sortOrder: 0 },
      { ...clip, id: "clip4", assetId: "mihonphoto4", clipGroupId: "matome", sortOrder: 1 },
    ],
  });
  await db.dossierPlaceCandidate.create({ data: { dossierId: "kikaku_outing", placeId: "cafe", name: "見本カフェ" } });
  await db.meetGreet.create({ data: { date: "2026-11-01", format: "online", label: "見本", dossierId: "kikaku_meetgreet", createdById: "admin" } });
  await db.live.create({ data: { name: "見本のライブ", dossierId: "kikaku_live", createdById: "admin" } });

  // 記事: kiji = 非公開で未 push、kokoa = 公開中で直しあり、yukidaruma = GitHub とずれた、mikakunin = AI の書きたて
  const base = { body: "坂井新奈がもらった赤い帽子^[1]\n\n- 見本の本文\n", type: "item" as const, dirty: true, date: day(17) };
  await db.article.createMany({
    data: [
      { ...base, id: "a_kiji", shortId: "kiji", path: "item/kiji.md", title: "見本の記事 (非公開)", draft: true, dossierId: "kikaku_kiji" },
      { ...base, id: "a_kokoa", shortId: "kokoa", path: "item/kokoa.md", title: "見本の記事 (公開中・直しあり)", githubSha: blobSha("old"), publishedAt: day(18) },
      { ...base, id: "a_yuki", shortId: "yukidaruma", path: "item/yukidaruma.md", title: "見本の記事 (GitHub とずれた)", githubSha: blobSha("before"), publishedAt: day(18) },
      { ...base, id: "a_mikakunin", shortId: "mikakunin", path: "item/mikakunin.md", title: "見本の記事 (未確認)", draft: true, needsReview: true, body: `${base.body}- 値段は 3,000 円（要確認）\n` },
    ],
  });
  await db.articleSource.createMany({
    data: ["a_kiji", "a_kokoa", "a_yuki", "a_mikakunin"].map((articleId) => ({ articleId, assetId: "mihonblog1", sourceNo: 1, status: "applied" as const, classification: "public" as const, label: "坂井新奈ブログ「見本の帽子」", url: `${BLOG}1`, date: day(16) })),
  });
  await db.articleTweet.createMany({ data: [
    { articleId: "a_kokoa", status: "posted" as const },
    { articleId: "a_yuki", status: "queued" as const },
  ] });

  await db.dictionaryEntry.createMany({
    data: [
      { id: "word1", shortId: "w1", headword: "にいなび", reading: "にいなび", kind: "coinage", patterns: ["にいなび"], meaning: "見本の意味。", published: true, firstAssetId: "mihonblog1", firstAt: day(16) },
      { id: "word2", shortId: "w2", headword: "ぽかぽかタイム", reading: "ぽかぽかたいむ", kind: "phrase", patterns: ["ぽかぽかタイム"] },
    ],
  });
  await db.dictionaryExample.create({ data: { entryId: "word1", assetId: "mihonblog1", text: "見本の使用例", at: day(16) } });
  await db.wordCandidate.create({ data: { term: "ほわほわココア", pattern: "ほわほわココア", kind: "phrase", score: 5, count: 4, docCount: 3, otherCount: 0, otherMembers: 0, monthly: { "2026-11": 4 }, computedAt: day(20) } });
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
