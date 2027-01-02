/** 使い捨ての DB に、本番と同じ表・RLS と見本データを作る。verify.mjs の up から呼ばれる (単独では使わない)。人物の名前のほかは、素材・記事・言葉ともすべて作り物 */
import { hitokotoFingerprint } from "@/lib/articles/hitokoto";
import { PLACE_BODY, PLACE_FILE, PLACE_LOCATION } from "./place-article.mjs";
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

/** 公開後に写真と本文が変わったブログ (yomublog9)。1 枚 → 1 枚、2 枚 → 3 枚の差し替えと、本文の直し・消えた写真 */
async function changedBlog(db: PrismaClient, url: string) {
  const at = (h: number, m: number, plus = 0) => new Date(day(6).getTime() - (day(6).getTime() % 86_400_000) + (h * 60 + m - 540) * 60_000 + plus * 86_400_000);
  const img = (...ns: number[]) => ns.map((n) => `{{IMG:mihonphoto${n}}}\n`).join("");
  const bodies = [
    `写真を入れ替えた日のお話です。\n\n${img(5)}\nきょうは寒かったので、手袋をしました。\n\n${img(10, 11)}\n帰り道の写真です。\n\n${img(9)}`,
    `写真を入れ替えた日のお話です。\n\n${img(8)}\nきょうは寒かったので、手袋をしました。\n\n${img(7, 12, 4)}\n帰り道の写真です。\n\n${img(9)}`,
    `写真を入れ替えた日のお話です。\n\n${img(8)}\nきょうはとても寒かったので、手袋をしました。\n\n${img(7, 12, 4)}\n帰り道の写真です。\n`,
  ];
  const content = bodies[2];
  await db.asset.create({ data: { id: "yomublog9", kind: "text", sourceType: "web", title: "写真を入れ替えた日", classification: "public", canonicalDate: at(19, 49) } });
  const text = await db.assetText.create({ data: { assetId: "yomublog9", textType: "body", content, normalizedContent: normalizeText(content) } });
  await db.assetTextRevision.createMany({ data: [at(19, 50), at(20, 48), at(9, 12, 2)].map((fetchedAt, i) => ({ assetId: "yomublog9", assetTextId: text.id, version: i + 1, content: bodies[i], fetchedAt })) });
  await db.assetEntity.create({ data: { assetId: "yomublog9", entityId: "entmember", roleLabel: "author" } });
  await db.sourceRecord.create({ data: { assetId: "yomublog9", sourceKind: "url", title: "写真を入れ替えた日", url, publisher: "見本メンバー", publishedAt: at(19, 49) } });
  const now = [8, 7, 12, 4].map((n) => ({ n, metadata: { official: { url: `https://example.com/${n}.jpg`, updatedAt: at(20, 47).toISOString() } } }));
  const gone = (n: number, replacedBy: number[]) => ({ n, metadata: { removed: { at: at(20, 48).toISOString(), replacedBy: replacedBy.map((x) => `mihonphoto${x}`) } } });
  await db.assetRelation.createMany({ data: [...now, gone(5, [8]), gone(10, [7, 12, 4]), gone(11, [7, 12, 4]), gone(9, [])].map(({ n, metadata }, sortOrder) => ({ sourceId: "yomublog9", targetId: `mihonphoto${n}`, relationType: "parent_child" as const, sortOrder, metadata })) });
}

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
  // 表の幅を見る用 (スマホで右のボタンが切れないか)
  await db.instaWatchTarget.create({ data: { handle: "mihon_no_nagai_handle", note: "見本のメモ" } });
  await db.job.create({ data: { key: "mihon.nagai_job_key", name: "見本の長い名前の収集ジョブ", lastRunAt: new Date(), lastOkAt: new Date(), lastStatus: "ok", runs: { create: { status: "ok", count: 12, durationMs: 3400, message: "見本の収集が終わりました" } } } });
  await db.entity.createMany({
    data: [
      { id: NINA, type: "person", canonicalName: "坂井新奈", normalizedName: "坂井新奈", generation: 5, reading: "さかいにいな" },
      { id: "tagblog", type: "tag", canonicalName: "ブログ", normalizedName: "ブログ" },
      { id: "tagtalk", type: "tag", canonicalName: "トーク", normalizedName: "トーク" },
      // 長い名前。閉じた select はいちばん長い選択肢の幅になるので、スマホ幅ではみ出さないかを見る
      { id: "tagnagai", type: "tag", canonicalName: "見本のとても長い名前の番組で会いましょうスペシャル 秋の夜長の二時間生放送", normalizedName: "見本のとても長い名前の番組で会いましょうスペシャル 秋の夜長の二時間生放送" },
      { id: "eventnagai", type: "event", canonicalName: "見本の全国ツアー 2026 千秋楽 とても長い名前の会場で開かれた二日目の夜公演", normalizedName: "見本の全国ツアー 2026 千秋楽 とても長い名前の会場で開かれた二日目の夜公演" },
      { id: "entcafe", type: "place", canonicalName: "見本カフェ", normalizedName: "見本カフェ" },
    ],
  });
  await db.place.create({ data: { id: "cafe", entityId: "entcafe", latitude: 35.68, longitude: 139.76, address: "東京都見本区 1-1", area: "東京", kind: "food", classification: "public" } });

  // 素材: 写真 12・動画 2・ブログ 2・トーク 1・上の機密 1
  const assets: (Prisma.AssetCreateManyInput & { id: string })[] = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `mihonphoto${i + 1}`, kind: "image" as const, title: `見本の写真 ${i + 1}`, thumbnailUrl: img(i + 1), classification: i < 3 ? ("public" as const) : ("internal" as const), canonicalDate: day(i + 1), ...(i === 5 ? { storageProvider: "gdrive" as const, storageKey: "mihon" } : {}) })),
    { id: "mihonvideo1", kind: "video", title: "見本の動画 1", thumbnailUrl: img(21), durationSec: 1800, canonicalDate: day(14) },
    { id: "mihonvideo2", kind: "video", title: "見本の動画 2", thumbnailUrl: img(22), durationSec: 145, storageProvider: "gdrive", storageKey: "mihon", canonicalDate: day(15) },
    { id: "mihonvideo3", kind: "video", title: "見本の動画 3", thumbnailUrl: img(25), durationSec: 145, storageProvider: "gdrive", storageKey: "mihon3", canonicalDate: day(15) },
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

  // 企画: 記事の種類ごとに 1 つ (attribute と column は空)。記事があるのは kikaku_kiji だけ
  const templates = ["item", "outing", "quote_blog", "quote_situational", "attribute", "meetgreet", "live", "column"] as const;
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
    data: [...templates.filter((t) => t !== "attribute" && t !== "column").map((t) => `kikaku_${t}`), "kikaku_kiji", "kikaku_none"].flatMap((dossierId) => [
      { dossierId, assetId: "mihonphoto1", sortOrder: 0 },
      { dossierId, assetId: "mihonblog1", sortOrder: 1, excerpt: quote, excerptType: "body" as const, excerptStart, excerptEnd: excerptStart + quote.length },
      { dossierId, assetId: "mihonvideo1", sortOrder: 2 },
    ]),
  });
  // スケッチの参照を選ぶ一覧 (小さい写真が 2 段に並ぶ)
  await db.dossierItem.createMany({ data: [2, 3, 4, 5, 6].map((n) => ({ dossierId: "kikaku_meetgreet", assetId: `mihonphoto${n}`, sortOrder: n + 1 })) });
  await seedMaterials(db);
  // 本文に入れる画像を選ぶ企画: 入れられる写真 2・トークの画像・上の機密
  await db.asset.createMany({
    data: [
      { id: "gazou1", title: "見本のブログの写真 (1/2)", classification: "public" as const, n: 41 },
      { id: "gazou2", title: "見本の会場の写真", classification: "internal" as const, n: 42 },
      { id: "gazoutalk", title: "坂井新奈トーク 2026.11.20 9:00", classification: "internal" as const, n: 43 },
      { id: "gazousecret", title: "見本の限定の写真", classification: "confidential" as const, n: 44 },
    ].map(({ n, ...a }) => ({ ...a, kind: "image" as const, thumbnailUrl: img(n).replace(".svg", ".png"), status: "organized" as const, canonicalDate: day(20), createdById: "admin", updatedById: "admin" })),
  });
  await db.sourceRecord.create({ data: { assetId: "gazou1", sourceKind: "url", title: "見本のブログ", url: `${BLOG}3`, publisher: "坂井新奈", publishedAt: day(20) } });
  await db.dossier.create({ data: { id: "kikaku_gazou", ownerId: "admin", title: "見本の企画 (画像)", articleTemplate: "column" } });
  await db.dossierItem.createMany({ data: ["gazou1", "gazou2", "gazoutalk", "gazousecret"].map((assetId, sortOrder) => ({ dossierId: "kikaku_gazou", assetId, sortOrder })) });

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
  // 動画の場面: 分析が済んだ動画 1 本 (場面 2 つ)
  await db.videoSceneTask.create({ data: { id: "bamen", assetId: "mihonvideo2", requestKey: "scenes-v1:analyze:mihonvideo2", kind: "analyze", status: "ready", requestedById: "admin" } });
  await db.videoSceneFile.createMany({ data: [1, 2].flatMap((n) => [{ id: `kirinuki${n}`, taskId: "bamen", slot: `video-${n}`, storageKey: `k${n}`, filename: `${n}.mp4`, mimeType: "video/mp4" }, { id: `hyoushi${n}`, taskId: "bamen", slot: `poster-${n}`, storageKey: `p${n}`, filename: `${n}.jpg`, mimeType: "image/jpeg" }]) });
  const scenes = [[12, 31], [80, 104]].map(([start, end], i) => ({ id: `s${i + 1}`, start, end, videoFileId: `kirinuki${i + 1}`, posterFileId: `hyoushi${i + 1}`, shots: [{ fileId: `hyoushi${i + 1}`, time: start }] }));
  await db.videoSceneTask.update({ where: { id: "bamen" }, data: { result: { duration: 145, scenes } } });

  await db.dossierPlaceCandidate.create({ data: { dossierId: "kikaku_outing", placeId: "cafe", name: "見本カフェ" } });
  await db.dossier.create({ data: { id: "kikaku_basho", ownerId: "admin", title: "見本のおでかけ (公開済み)", articleTemplate: "outing" } });
  await db.dossierPlaceCandidate.create({ data: { id: "kouho_shokudo", dossierId: "kikaku_basho", name: PLACE_LOCATION.name, latitude: PLACE_LOCATION.lat, longitude: PLACE_LOCATION.lng, googleMapsUrl: PLACE_LOCATION.google_maps_url } });
  await db.meetGreet.create({ data: { id: "mihonmg", date: "2026-11-01", format: "online", label: "見本", dossierId: "kikaku_meetgreet", repoCollectionId: "sozairepo", createdById: "admin" } });
  // これからの回 (公開サイトに出る)
  await db.dossier.create({ data: { id: "kikaku_tsugi", title: "次のミーグリ", ownerId: "admin", articleTemplate: "meetgreet" } });
  await db.meetGreet.create({ data: { id: "mihonmg2", date: "2099-01-10", format: "real", label: "京都", venue: "見本会館", dossierId: "kikaku_tsugi", createdById: "admin" } });
  // 条件を手直しした収集 (ハッシュタグを保存しても変わらない)
  await db.repoCollection.create({ data: { id: "liverepo", name: "見本のライブのレポ", groups: [{ tags: ["坂井新奈", "見本ツアー"], op: "and" }], query: "(坂井新奈 OR ((新奈 OR にーたん) #見本ツアー)) lang:ja -is:retweet", startDate: "2026-11-03", endDate: "2026-11-05" } });
  await db.live.create({ data: { id: "mihonlive", name: "見本のライブ", dossierId: "kikaku_live", createdById: "admin", repoCollectionId: "liverepo", reportTags: ["見本ツアー"], performances: { create: [{ id: "kouen1", date: "2026-11-03", venue: "見本アリーナ", sortOrder: 0, setlistSourceLabel: "見本のメモ" }, { id: "kouen2", date: "2026-11-04", venue: "見本アリーナ", label: "昼", sortOrder: 1 }] } } });
  await db.song.createMany({ data: [1, 2].map((n) => ({ id: `kyoku${n}`, title: `見本の曲 ${n}`, normalizedTitle: `見本の曲${n}` })) });
  await db.liveSetlistItem.createMany({ data: [1, 2].map((n) => ({ liveId: "mihonlive", performanceId: "kouen1", songId: `kyoku${n}`, position: n - 1, participated: n === 1 })) });
  await db.liveSong.create({ data: { liveId: "mihonlive", performanceId: "kouen1", songId: "kyoku1", role: "performed" } });
  // 映像の衣装のコマ。衣装 3 着・7 枚と、自信のない 1 枚。絵は fake.mjs が番号から作る
  await db.liveFrame.createMany({
    data: ([[10, 1, "03", 1], [11, 1, "04", 1], [12, 1, "03", 1], [20, 2, "03", 2], [21, 2, "04", 2], [30, 3, "03", 2], [31, 3, "04", 1], [22, 2, "04", 1]] as const).map(([n, outfit, d, song], i) => ({
      liveId: "mihonlive", date: `2026-11-${d}`, atMs: n * 300_000, song: `見本の曲 ${song}`, outfit, sortOrder: i, unsure: n === 22,
      rect: { x: 0.313, y: 0, w: 0.375, h: 1 }, cropKey: `live-frames/mihon/${n}-crop.webp`, fullKey: `live-frames/mihon/${n}-full.webp`,
    })),
  });
  // 衣装ごとの絵と曲。1 は済み、2 は絵の候補だけ、3 は何もない (コマも無い)
  await db.dossier.create({ data: { id: "kikaku_live2", title: "衣装のあるライブ", ownerId: "admin", articleTemplate: "live", viewMode: "clearance", editMode: "clearance" } });
  await db.live.create({ data: { id: "mihonlive2", name: "衣装のあるライブ", dossierId: "kikaku_live2", createdById: "admin", performances: { create: [{ date: "2026-11-03", venue: "見本アリーナ", sortOrder: 0 }, { date: "2026-11-04", venue: "見本アリーナ", sortOrder: 1 }] } } });
  const isho = (n: number) => `live-frames/mihon/${n}-crop.webp`;
  await db.liveOutfit.createMany({ data: [
    { id: "isho1", liveId: "mihonlive2", sortOrder: 0, name: "チェックのワンピース", note: "足元は未確認", sketchKey: isho(10), sketchCandidates: [isho(10)], songsCheckedAt: new Date("2026-11-20") },
    { id: "isho2", liveId: "mihonlive2", sortOrder: 1, sketchCandidates: [isho(20), isho(21)] },
    { id: "isho3", liveId: "mihonlive2", sortOrder: 2, name: "黒い T シャツ" },
  ] });
  await db.liveFrame.createMany({ data: [[12, 1], [20, 2], [21, 2]].map(([n, o], i) => ({ liveId: "mihonlive2", date: "2026-11-03", atMs: n * 300_000, song: `見本の曲 ${o}`, outfit: o, outfitId: `isho${o}`, sortOrder: i, isRef: n === 20, rect: { x: 0.313, y: 0, w: 0.375, h: 1 }, cropKey: isho(n), fullKey: `live-frames/mihon/${n}-full.webp` })) });
  await db.liveOutfitSong.createMany({ data: ([
    ["03", "isho1", "見本の曲 1"], ["03", "isho2", "とても長い名前の、折り返しを確かめるための見本の曲 feat. だれか"], ["03", null, "衣装の分からない曲"], ["03", "isho1", "アンコールの曲"], ["04", "isho1", "見本の曲 1"], ["04", "isho2", "見本の曲 2"],
  ] as const).map(([d, outfitId, title], position) => ({ liveId: "mihonlive2", outfitId, date: `2026-11-${d}`, position, title, unsure: position === 5 })) });
  // 曲ごとに見返す画面 (/lives/mihonlive2/watch)。4 日は 1 曲少なく、片方の日だけの曲・動画の無い曲・要確認の曲・曲の前が長い曲がある。
  // 動画は fake.mjs が作る 40 秒のもの
  const kyoku = [["kyoku1", "見本の曲 1"], ["kyokunagai", "とても長い名前の、折り返しを確かめるための見本の曲 feat. だれか"], ["kyokunazo", "衣装の分からない曲"], ["kyoku2", "見本の曲 2"], ["kyokuen", "アンコールの曲"]] as const;
  await db.song.createMany({ data: kyoku.filter(([id]) => !/^kyoku\d/.test(id)).map(([id, title]) => ({ id, title, normalizedTitle: title.replace(/[\s、.]/g, "") })) });
  const kouen = await db.livePerformance.findMany({ where: { liveId: "mihonlive2" }, orderBy: { date: "asc" } });
  const setlist = kouen.flatMap((k, d) => kyoku.filter(([id]) => d === 0 || id !== "kyokunagai").map(([songId, title], position) => ({ d, date: k.date, performanceId: k.id, songId, title, position })));
  await db.liveSetlistItem.createMany({ data: setlist.map(({ performanceId, songId, position, d }) => ({ liveId: "mihonlive2", performanceId, songId, position, section: songId === "kyokuen" ? "アンコール" : "", participated: songId !== "kyokunazo" && !(songId === "kyoku2" && d === 0), center: songId === "kyoku1" })) });
  await db.liveSongClip.createMany({
    data: setlist.filter((x) => x.songId !== "kyokunazo").map((x, i) => ({
      liveId: "mihonlive2", date: x.date, position: x.position, songId: x.songId, title: x.title, videoAssetId: x.d === 0 ? "mihonvideo2" : "mihonvideo3", startMs: (x.d === 0 ? i : i - 4) * 40_000, key: `live-songs/mihon/${i + 1}.mp4`, sizeBytes: 900_000, durationMs: 40_000,
      headMs: x.songId === "kyokunagai" ? 24_000 : 4_000, endMs: 38_000, unsure: x.songId === "kyokunagai",
    })),
  });
  // 一覧と曲の行の絵 (docs/live-thumbs.md)。3 日の曲だけにあり、曲に結ばない 1 枚と、Akashic の写真 1 枚も候補に並ぶ。mihonlive には絵が無い
  const kyokuClips = await db.liveSongClip.findMany({ where: { liveId: "mihonlive2", date: "2026-11-03" }, orderBy: { position: "asc" } });
  await db.liveThumb.createMany({ data: [
    ...kyokuClips.map((c, i) => ({ liveId: "mihonlive2", songClipId: c.id, caption: `11/3 ${c.title}`, key: `live-thumbs/mihon/${(i + 1) * 10}.webp`, videoAssetId: "mihonvideo2", atMs: i * 40_000, sortOrder: i })),
    { liveId: "mihonlive2", caption: "11/4", key: "live-thumbs/mihon/90.webp", videoAssetId: "mihonvideo2", atMs: 0, sortOrder: 90 },
    { liveId: "mihonlive2", caption: "本人のブログの写真", assetId: "mihonphoto1", focusY: 0.3, sortOrder: 91 },
  ] });
  // 進捗: 出演一覧に行が無い回 1 つ
  await db.asset.create({ data: { id: "bangumi400", kind: "video", title: "日向坂で会いましょう【みほんの回】#400", canonicalDate: day(12), thumbnailUrl: img(23), storageProvider: "gdrive", storageKey: "mihon400" } });
  // 動画のページ (/watch) の番組: 過去の回をたどる分と、まだまだ (仮の題)。機密の回は member に出ない
  await db.asset.createMany({
    data: [
      ...Array.from({ length: 24 }, (_, i) => ({ id: `bangumi${399 - i}`, title: `日向坂で会いましょう【前の回 ${399 - i}】#${399 - i}`, canonicalDate: new Date(day(5).getTime() - i * 7 * 86_400_000), storageKey: `mihon${399 - i}` })),
      { id: "madamada400", title: "まだまだ！日向坂で会いましょう 【26/11/12配信】#400", canonicalDate: day(12), thumbnailUrl: img(24), storageKey: "madamada400" },
      { id: "madamada399", title: "まだまだ！日向坂で会いましょう【前の回の続き】#399", canonicalDate: day(5), storageKey: "madamada399" },
      { id: "madamada401", title: "まだまだ！日向坂で会いましょう【見せない回】#401", canonicalDate: day(19), storageKey: "madamada401", classification: "confidential" as const },
    ].map((a) => ({ kind: "video" as const, storageProvider: "gdrive" as const, ...a })),
  });

  // 動画のページのほかのまとまり。YouTube・タグ・題名で決まるものと、並べないもの (トーク・短い投稿・ゲーム)
  const yt = (id: string, title: string, d: number, url: string, publisher: string, more = {}) =>
    db.asset.create({ data: { id, kind: "video", title, canonicalDate: day(d), durationSec: 754, sourceRecords: { create: { sourceKind: "url", title, url, publisher, ...more } } } });
  await yt("ytch1", "見本のちゃんねるの動画、題がとても長くて二行に折り返すところを確かめるためのもの", 14, "https://www.youtube.com/watch?v=mihonch0001", "日向坂ちゃんねる");
  await yt("ytch2", "見本のちゃんねるの前の動画", 7, "https://www.youtube.com/watch?v=mihonch0002", "日向坂ちゃんねる");
  await yt("ytchs", "見本のショート", 13, "https://www.youtube.com/shorts/mihonch0003", "日向坂ちゃんねる");
  await yt("ytof1", "見本の公式の動画", 10, "https://www.youtube.com/watch?v=mihonof0001", "日向坂46公式チャンネル");
  await yt("ytgone", "見本の非公開になった配信", 9, "https://www.youtube.com/watch?v=mihonof0002", "日向坂46公式チャンネル", { metadata: { youtubeGone: true } });
  await yt("ytmv1", "日向坂46『見本の曲』MUSIC VIDEO", 8, "https://www.youtube.com/watch?v=mihonmv0001", "日向坂46公式チャンネル");
  await db.asset.create({ data: { id: "ytmvsaved", kind: "video", title: "日向坂46『見本の長い版』MUSIC VIDEO", canonicalDate: day(6), durationSec: 427, storageProvider: "gdrive", storageKey: "ytmvsaved", sourceRecords: { create: { sourceKind: "url", title: "見本の長い版", url: "https://www.youtube.com/watch?v=mihonmv0002", publisher: "日向坂46公式チャンネル", metadata: { playSaved: true } } } } });
  const tagTv = await db.entity.create({ data: { id: "tagtv", type: "tag", canonicalName: "外番組", normalizedName: "外番組" } });
  const tagBd = await db.entity.create({ data: { id: "tagbd", type: "tag", canonicalName: "BD", normalizedName: "bd" } });
  const tagTalk = await db.entity.create({ data: { id: "tagtalkv", type: "tag", canonicalName: "ひなこい", normalizedName: "ひなこい" } });
  const drv = (id: string, title: string, d: number, durationSec: number, tag?: { id: string }) =>
    db.asset.create({ data: { id, kind: "video", title, canonicalDate: day(d), durationSec, storageProvider: "gdrive", storageKey: id, entities: tag ? { create: { entityId: tag.id } } : undefined } });
  await drv("hinanari1", "日向坂になりましょう【見本の回】#1", 6, 1800);
  await drv("tv1", "見本の音楽番組", 6, 1800, tagTv);
  await drv("tv2", "見本の短い外番組", 7, 40, tagTv);
  await db.asset.update({ where: { id: "tv2" }, data: { playbackKey: "videos/mihon/tv2.mp4" } });
  await drv("showroom1", "見本のSHOWROOM", 5, 3600);
  await drv("insta1", "hinatazaka46 video 2026-11-04T20:00", 4, 1500);
  await drv("instashort", "hinatazaka46 video 2026-11-05T20:00", 5, 30);
  await drv("bd1", "見本のライブ Blu-ray DISC1「本編」", 3, 7200, tagBd);
  await drv("bd2", "見本のライブ Blu-ray DISC2「特典映像」", 3, 1200, tagBd);
  await drv("gamev", "見本のゲームのSHOWROOM", 5, 3600, tagTalk);
  // ミーグリの定点。題はファイル名のままで、データの日付は UTC で見ると前の日。11/8 と 10/25 は両方、11/1 は全体だけ、2/14 は題に日付が無い
  const jst = (d: string) => new Date(`${d}T00:00:00+09:00`);
  await db.asset.createMany({
    data: [
      { id: "teitennina1", title: "nitan_teiten_20261108", canonicalDate: jst("2026-11-08"), durationSec: 96, thumbnailUrl: img(22) },
      { id: "teitenall1", title: "teiten_20261108", canonicalDate: jst("2026-11-08"), durationSec: 2260 },
      { id: "teitenall2", title: "teiten_20261101", canonicalDate: jst("2026-11-01"), durationSec: 3676 },
      { id: "teitenall3", title: "teiten_20261025", canonicalDate: jst("2026-10-25"), durationSec: 3876, thumbnailUrl: img(24) },
      { id: "teitennina3", title: "nitan_teiten_20261025", canonicalDate: jst("2026-10-25"), durationSec: 524 },
      { id: "teitenlive", title: "2026-08-14 応募者全員当選！17thシングル「Kind of love」ミニライブ・アーカイブ配信（定点）", canonicalDate: jst("2026-08-14"), durationSec: 3959 },
      // ミニライブ。18 枚目は 11/1 (ミーグリの定点もある日) のライブで、定点の配信は 11/8 (同じくミーグリの定点もある日)、解説付きは 11/15。17 枚目 (teitenlive) はライブの登録がまだ無い
      { id: "minifull", title: "2026-11-01 応募者全員当選！18thシングル「あおぞら」ミニライブ", canonicalDate: jst("2026-11-01"), durationSec: 5062, thumbnailUrl: img(26) },
      { id: "minifixed", title: "2026-11-08 応募者全員当選！18thシングル「あおぞら」ミニライブ・アーカイブ配信（定点）", canonicalDate: jst("2026-11-08"), durationSec: 3959 },
      { id: "minitalk", title: "2026-11-15 応募者全員当選！18thシングル「あおぞら」ミニライブ・メンバー解説付き配信", canonicalDate: jst("2026-11-15"), durationSec: 4682 },
      { id: "teitenkikan", title: "クリフハンガー期間のミーグリの定点カメラ", canonicalDate: jst("2026-02-14") },
    ].map((a) => ({ kind: "video" as const, storageProvider: "gdrive" as const, storageKey: a.id, ...a })),
  });
  const tagLive = await db.entity.create({ data: { id: "taglive", type: "tag", canonicalName: "ライブ", normalizedName: "ライブ" } });
  await db.assetEntity.create({ data: { assetId: "minifull", entityId: tagLive.id } });
  await db.dossier.create({ data: { id: "kikaku_mini", title: "18thシングル「あおぞら」ミニライブ", ownerId: "admin", articleTemplate: "live" } });
  await db.live.create({ data: { id: "minilive18", name: "18thシングル「あおぞら」ミニライブ", dossierId: "kikaku_mini", createdById: "admin", performances: { create: [{ date: "2026-11-01", venue: "" }] } } });
  await drv("mihonradio", "どこにも入っていない見本の動画", 2, 600);

  // 記事: kiji = 非公開で未 push、kokoa = 公開中で直しあり、yukidaruma = GitHub とずれた、mikakunin = AI の書きたて、
  // utsushi = 非公開で、見本のトークと同じ文がある (push が一度止まる)、futsuu1 = 公開中で直しあり、
  // snap = タグが空のスナップ (公開できない。企画なし)、snapkikaku = 同じもの (企画あり。作業台で開く)
  const base = { body: "坂井新奈がもらった赤い帽子^[1]\n\n- 見本の本文\n", type: "item" as const, dirty: true, date: day(17) };
  await db.article.createMany({
    data: [
      { ...base, id: "a_kiji", shortId: "kiji", path: "item/kiji.md", title: "見本の記事 (非公開)", draft: true, dossierId: "kikaku_kiji" },
      { ...base, id: "a_kokoa", shortId: "kokoa", path: "item/kokoa.md", title: "見本の記事 (公開中・直しあり)", githubSha: blobSha("old"), publishedAt: day(18) },
      { ...base, id: "a_yuki", shortId: "yukidaruma", path: "item/yukidaruma.md", title: "見本の記事 (GitHub とずれた)", githubSha: blobSha("before"), publishedAt: day(18) },
      { ...base, id: "a_mikakunin", shortId: "mikakunin", path: "item/mikakunin.md", title: "見本の記事 (未確認)", draft: true, needsReview: true, body: `${base.body}- 値段は 3,000 円（要確認）\n` },
      { ...base, id: "a_utsushi", shortId: "utsushi", path: "item/utsushi.md", title: "見本の記事 (トークと同じ文)", draft: true, body: `${base.body}- 見本のトークの文。ココアはあたたかかったです。\n` },
      { ...base, id: "a_futsuu", shortId: "futsuu1", path: "item/futsuu1.md", title: "見本の記事 (少し直した)", githubSha: blobSha("old"), publishedAt: day(18) },
    ],
  });
  await db.dossier.create({ data: { id: "kikaku_snap", ownerId: "admin", title: "見本のスナップの企画", articleTemplate: "attribute" } });
  await db.article.createMany({ data: [
    { ...base, id: "a_snap", shortId: "snapmi1", path: "attribute/snap.md", title: "見本のスナップ (タグなし)", type: "attribute", draft: true },
    { ...base, id: "a_snap2", shortId: "snapmi2", path: "attribute/snap2.md", title: "見本のスナップ (タグなし・企画あり)", type: "attribute", draft: true, dossierId: "kikaku_snap" },
  ] });
  // snapode = ひとことが確認済み、snapfur = 確認したあとで本文が変わった、snapmik = AI の書きたて (ひとことも未確認)
  const oden = "坂井新奈の好きなおでんの具についてまとめる。\n\n- 一番は餅巾着^[1]\n- 大根も好き^[1]\n";
  const snap = { ...base, type: "attribute" as const, tags: ["見本タグ"], body: oden, dirty: false, publishedAt: day(18), githubSha: blobSha("old") };
  await db.article.createMany({ data: [
    { ...snap, id: "a_snapode", shortId: "snapode", path: "attribute/oden.md", title: "好きなおでんの具", hitokoto: "一番は餅巾着", hitokotoBodyHash: hitokotoFingerprint("好きなおでんの具", oden) },
    { ...snap, id: "a_snapfur", shortId: "snapfur", path: "attribute/oden2.md", title: "好きなおでんの具 (本文を直したあと)", hitokoto: "一番は大根", hitokotoBodyHash: hitokotoFingerprint("好きなおでんの具 (本文を直したあと)", "- 一番は大根") },
    { ...snap, id: "a_snapmik", shortId: "snapmik", path: "attribute/oden3.md", title: "好きなおでんの具 (未確認)", hitokoto: "一番は餅巾着", draft: true, needsReview: true, githubSha: null, publishedAt: null },
  ] });
  // 記事はあるのに、企画に入れただけの素材が残っている 5 本 (一覧の「入れていない素材」)。
  // mg = 行を足して保存する種類、it = 画像の抜粋とメモは本文に入らない、sn = AI が書き足す種類、no = 種類が決まっていない、li = 直したセトリも一緒に入るライブ
  const ireru = [["mg", "見本の入れていないミーグリ", "meetgreet", "event"], ["it", "見本の入れていない物", "item", "item"], ["sn", "見本の入れていないスナップ", "attribute", "attribute"], ["no", "見本の種類の無い企画", null, "item"], ["li", "見本の入れていないライブ", "live", "event"]] as const;
  for (const [k, title, articleTemplate, type] of ireru) {
    await db.dossier.create({ data: { id: `ireru_${k}`, ownerId: "admin", title, articleTemplate } });
    await db.article.create({ data: { ...base, id: `a_ireru_${k}`, shortId: `ireru${k}`, path: `${type}/ireru_${k}.md`, title, type, tags: ["見本"], dirty: false, dossierId: `ireru_${k}`, githubSha: blobSha("old"), publishedAt: day(18) } });
  }
  await db.meetGreet.create({ data: { id: "ireru_mg", date: "2026-11-08", format: "online", label: "見本", dossierId: "ireru_mg", articleId: "a_ireru_mg", createdById: "admin" } });
  await db.live.create({ data: { id: "ireru_li", name: "見本の入れていないライブ", dossierId: "ireru_li", articleId: "a_ireru_li", createdById: "admin", performances: { create: [{ date: "2026-11-07", venue: "見本アリーナ" }] } } });
  await db.dossierItem.createMany({ data: [
    { dossierId: "ireru_li", assetId: "mihonphoto2" },
    ...[1, 2, 3, 4].map((n) => ({ dossierId: "ireru_mg", assetId: `mihonphoto${n}`, sortOrder: n })),
    { dossierId: "ireru_mg", assetId: "mihonblog1", sortOrder: 5, excerpt: quote, excerptType: "body" as const },
    { dossierId: "ireru_it", assetId: "mihonphoto3", excerpt: "見本の雑誌の抜粋。帽子は赤がいちばん好きです。", note: "12 ページの右下" },
    // 同じブログの抜粋 2 つ。片方だけ「入れない」にできる
    { dossierId: "ireru_sn", assetId: "mihonblog2", excerpt: "見本の抜粋の一つ目です。" },
    { dossierId: "ireru_sn", assetId: "mihonblog2", excerpt: "見本の抜粋の二つ目です。" },
    { dossierId: "ireru_no", assetId: "mihonphoto2" },
  ] });
  // コラムの著者: 著者つきの公開中 2 本 (欄の選択肢になる) と、著者が空の非公開 1 本
  const column = { ...base, type: "column" as const, tags: ["見本"], publishedAt: day(18) };
  await db.dossier.create({ data: { id: "kikaku_chosha", ownerId: "admin", title: "見本のコラム (著者なし)", articleTemplate: "column" } });
  await db.article.createMany({
    data: [
      { ...column, id: "a_chosha1", shortId: "chosha1", path: "column/chosha1.md", title: "見本のコラム 1", dirty: false, githubSha: blobSha("old"), frontmatterExtra: { author: "見本の筆者", author_icon: "/mihon.webp" } },
      { ...column, id: "a_chosha2", shortId: "chosha2", path: "column/chosha2.md", title: "見本のコラム 2", dirty: false, githubSha: blobSha("old"), frontmatterExtra: { author: "見本の別の筆者", author_icon: "/mihon2.webp" } },
      { ...column, id: "a_chosha3", shortId: "chosha3", path: "column/chosha3.md", title: "見本のコラム (著者なし)", draft: true, dossierId: "kikaku_chosha", frontmatterExtra: { og_image: "/og.png", related: ["見本のコラム 1"] } },
    ],
  });
  // 店を聖地にする前に公開した記事。企画の候補を「限定」で聖地にすると、GitHub のファイルから店が消える
  await db.article.create({ data: { id: "a_basho", shortId: "bashomi", path: "event/basho.md", title: "見本の記事 (場所つき)", type: "event", dirty: false, dossierId: "kikaku_basho", githubSha: blobSha(PLACE_FILE), body: PLACE_BODY, frontmatterExtra: { locations: [PLACE_LOCATION] } } });
  await db.article.create({ data: { id: "a_ichiran", shortId: "ichiran", path: "list/ichiran.md", title: "【8年目】日向坂で会いましょう出演一覧", date: day(1), dirty: false, githubSha: blobSha("old"), publishedAt: day(1), body: "| # | 放送日 | タイトル | 言動 | 補足 |\n|---|---|---|---|---|\n| 399 | 2026/11/5 | 前の回 | ○ |  |\n" } });
  // kanren = 関連メディアの行ひととおり (種類の印が付く 4 種類・出どころを残す行・文字のままの行・折り返す長い題名・入れ子)
  const media = [
    "【トーク・画像】坂井新奈トーク 2026.11.16 9:16^[1]", "【トーク・動画】坂井新奈トーク 2026.11.16 16:47^[1@1:02]", "【トーク・音声】坂井新奈トーク 2026.11.13 8:00", "【トーク・テキスト】坂井新奈トーク 2026.11.13 20:51",
    "【ブログ・画像】坂井新奈ブログ「見本の帽子を選んだ日のことを、朝から夜まで順番に書いた、とても長い題名のブログ」 (1/9)^[1]", "【見本の日記・画像】花火でも見に行く？ (1/4)", "【動画】[見本の配信](https://example.com/)\n  - 【画像】入れ子の行",
    "【ブログ】坂井新奈ブログ「見本の帽子」", "【SHOWROOM】見本の配信",
  ];
  await db.article.create({ data: { ...base, id: "a_kanren", shortId: "kanren", path: "item/kanren.md", title: "見本の記事 (関連メディア)", dirty: false, githubSha: blobSha("old"), publishedAt: day(18), body: `${base.body}\n## 関連メディア\n\n${media.map((m) => `- ${m}`).join("\n")}\n` } });
  // 聖地: cafe = 公開中の記事に載っている (サイトに出る)、himitsu = 限定 (サイトに出ない)
  await db.articlePlace.create({ data: { articleId: "a_kanren", placeId: "cafe" } });
  await db.entity.create({ data: { id: "enthimitsu", type: "place", canonicalName: "見本の限定の場所", normalizedName: "見本の限定の場所" } });
  await db.place.create({ data: { id: "himitsu", entityId: "enthimitsu", latitude: 35.7, longitude: 139.7, classification: "confidential" } });
  // site = 公開サイトに合わせた変換ひととおり (Google マップ・中央寄せ・番号で出典を指すリンク・表の直後の注記) と、アプリの紹介カード
  const siteBody = [
    "## 番号で指す出典\n\n[[1|坂井新奈ブログ「見本の帽子」]]によると、赤い帽子を選んだ。出典の無い番号は[[9|見本の題名]]。",
    "## 表の直後の注記\n\n| 日付 | 会場 | 備考 |\n| --- | --- | --- |\n| 2026/7/15 | 見本アリーナ | 赤い帽子 |\n共通披露曲：見本の曲 1 / 見本の曲 2 / 見本の曲 3 / とても長い題名の見本の曲 4 / 見本の曲 5",
    '## 中央寄せ\n\n<div style="text-align: center;">\n一行目の見本。<br />\n二行目の見本の文。\n</div>',
    '## 地図\n\n<iframe src="https://maps.google.com/maps?q=35.6586,139.7454&z=17&output=embed" width="600" height="450" style="border:0;" allowfullscreen="" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>\n\n地図の下の文。',
    "## アプリの紹介カード\n\nカードの上の文。\n\n![](https://sekai-nina.github.io/meetrail-site/)\n\nカードの下の文。",
  ].join("\n\n");
  await db.article.create({ data: { ...base, id: "a_site", shortId: "site", path: "item/site.md", title: "見本の記事 (サイトの変換)", dirty: false, githubSha: blobSha("old"), publishedAt: day(18), body: `${siteBody}\n` } });
  await db.articleSource.createMany({
    data: ["a_snapode", "a_snapfur", "a_snapmik", "a_snap", "a_snap2", "a_kanren", "a_site", "a_kiji", "a_kokoa", "a_yuki", "a_mikakunin", "a_utsushi", "a_futsuu", "a_ireru_mg", "a_ireru_it", "a_ireru_sn", "a_ireru_no", "a_ireru_li"].map((articleId) => ({ articleId, assetId: "mihonblog1", sourceNo: 1, status: "applied" as const, classification: "public" as const, label: "坂井新奈ブログ「見本の帽子」", url: `${BLOG}1`, date: day(16) })),
  });
  await db.articleSource.create({ data: { articleId: "a_utsushi", assetId: "mihontalk1", status: "pending", classification: "internal", label: "見本のトーク" } });
  // shashin = 出典がブログの本体でなく写真に付いた記事 (多くの記事がこの形)。本体の画面の「記事での参照」に「画像 2」と出る
  await db.assetRelation.createMany({
    data: ["mihonphoto1", "mihonphoto2"].map((targetId, sortOrder) => ({ sourceId: "mihonblog2", targetId, relationType: "parent_child" as const, sortOrder })),
  });
  await db.article.create({ data: { ...base, id: "a_shashin", shortId: "shashin", path: "item/shashin.md", title: "見本の記事 (写真が出典)", dirty: false, githubSha: blobSha("old"), publishedAt: day(18), body: "川ぞいの散歩の話。^[1]\n\n写真に写った帽子の話。^[2]^[3]\n" } });
  await db.articleSource.createMany({
    data: ["mihonphoto2", "mihonblog2", "mihonphoto1"].map((assetId, n) => ({ articleId: "a_shashin", assetId, status: "applied" as const, sourceNo: n + 1, sortOrder: n, classification: "public" as const, label: "坂井新奈ブログ「見本の散歩」" })),
  });
  await db.articleTweet.createMany({ data: [
    { articleId: "a_kokoa", status: "posted" as const },
    { articleId: "a_yuki", status: "queued" as const },
  ] });

  await db.dictionaryEntry.createMany({
    data: [
      { id: "word1", shortId: "w1", headword: "にいなび", reading: "にいなび", kind: "coinage", patterns: ["にいなび"], meaning: "見本の意味。", published: true, firstAssetId: "mihonblog1", firstAt: day(16) },
      { id: "word2", shortId: "w2", headword: "ぽかぽかタイム", reading: "ぽかぽかたいむ", kind: "phrase", patterns: ["ぽかぽかタイム"] },
      // 辞典らしい欄をひととおり持つ項目
      { id: "word3", shortId: "w3", headword: "◯かいめまして", reading: "かいめまして", kind: "coinage", patterns: ["かいめまして"], partOfSpeech: "感動詞", meaning: "見本の書き出しに用いるあいさつ。◯には回の数が入る。[[にいなび]]も見よ。", moreSenses: [{ id: "s2", text: "（「の」を伴って）その回の見本。" }], supplement: "見本の補説。語源は見本による。", readingUnconfirmed: true, aliases: ["にかいめまして", "さんかいめまして"], published: true, firstAssetId: "mihonblog1", firstAt: day(16), stats: { total: 34, bySource: { blog: 30, talk: 4 }, monthly: { "2026-10": 14, "2026-11": 20 }, occurrences: [{ assetId: "mihonblog1", at: day(16).toISOString(), src: "blog", title: "坂井新奈ブログ「見本の帽子」", text: "皆さん、にかいめまして！" }, { assetId: "mihonblog2", at: day(17).toISOString(), src: "blog", title: "坂井新奈ブログ「見本」", text: "ごかいめましての見本です" }, { assetId: "mihontalk1", at: day(18).toISOString(), src: "talk", title: "見本のトーク", text: "見本のトークの文" }] } },
    ],
  });
  await db.dictionaryExample.create({ data: { entryId: "word1", assetId: "mihonblog1", text: "見本の使用例", at: day(16) } });
  await db.dictionaryExample.createMany({ data: [
    { entryId: "word3", assetId: "mihonblog1", text: "皆さん、にかいめまして！", at: day(16) },
    { entryId: "word3", text: "さんかいめましての見本", manual: true, source: "見本の動画", url: "https://www.youtube.com/watch?v=abcdefghijk", sec: 754, at: day(17), senseId: "s2" },
    { entryId: "word3", assetId: "mihontalk1", text: "見本のトークの文", at: day(18), senseId: "s2" },
  ] });
  await db.wordCandidate.create({ data: { term: "ほわほわココア", pattern: "ほわほわココア", kind: "phrase", score: 5, count: 4, docCount: 3, otherCount: 0, otherMembers: 0, monthly: { "2026-11": 4 }, computedAt: day(20) } });
  // 今日の発見: 確認待ち 1・確定済み 1。お知らせ: 下書き 1・公開中 1。記念日 2
  await db.entity.create({ data: { id: "taghakken", type: "tag", canonicalName: "今日の発見", normalizedName: "今日の発見" } });
  // 発見を足す頼みは、この文にある抜粋だけを受け付ける
  const found = "きょうの発見は、プリンにきなこをかけるとわらび餅になることです。\n帽子は赤がいちばん似合うかもしれません。\nココアは二回まぜるとおいしいです。";
  await db.assetText.create({ data: { assetId: "mihonblog1", textType: "extracted", content: found, normalizedContent: normalizeText(found) } });
  await db.assetEntity.createMany({ data: ["mihonblog1", "mihonblog2"].map((assetId) => ({ assetId, entityId: "taghakken" })) });
  await db.discovery.createMany({
    data: [
      { assetId: "mihonblog1", position: 0, heading: "プリンにきなこをかけるとわらび餅", excerpt: "きょうの発見は、プリンにきなこをかけるとわらび餅になることです。", isFood: true, ingredients: ["プリン", "きなこ"], result: "わらび餅", confidence: "certain" },
      { assetId: "mihonblog1", position: 1, heading: "帽子は赤が似合う", excerpt: "帽子は赤がいちばん似合うかもしれません。", isFood: false, ingredients: [], confidence: "maybe" },
      { assetId: "mihonblog2", position: 0, heading: "ココアに塩", excerpt: "ココアに塩を入れるとおいしいらしいです。", isFood: true, ingredients: ["ココア", "塩"], confidence: "hearsay", reviewedAt: day(18) },
    ],
  });
  await db.discoveryFood.createMany({ data: [{ name: "プリン", category: "sweet" }, { name: "ココア", category: "drink" }, { name: "塩", category: "seasoning" }] });
  await db.announcement.createMany({
    data: [
      { id: "oshirase1", title: "見本のお知らせ (下書き)", body: "見本の本文です。", kind: "info" },
      { id: "oshirase2", title: "見本のお知らせ (公開中)", body: "公開中の本文です。", kind: "feature", publishedAt: day(18) },
    ],
  });
  await db.anniversary.createMany({
    data: [
      { id: "kinenbi1", date: "2024-11-16", title: "見本の帽子の日", description: "はじめて赤い帽子をもらった日。", assetId: "mihonblog1", classification: "internal" },
      { id: "kinenbi2", date: "2025-11-17", title: "見本の散歩の日", classification: "internal" },
    ],
  });
  // X 言及監視・口コミ・収集日・下書きに失敗したブログ
  await db.xMentionWatch.create({ data: { id: "kanshi1", query: '"見本の言葉"', hits: { create: { tweetId: "2000000000000000001", authorUsername: "mihon_x", authorName: "見本の投稿者", text: "見本の言葉の話です。", url: "https://x.com/mihon_x/status/2000000000000000001", tweetedAt: day(18) } } } });
  await db.testimonial.createMany({
    data: [
      { id: "kuchikomi1", assetId: "mihonblog2", entityId: NINA, quote: "いつも笑わせてくれる", trait: "面白い", speakerName: "見本メンバー", confidence: 0.9 },
      { id: "kuchikomi2", assetId: "mihonblog2", entityId: NINA, quote: "だれより優しい", trait: "優しい", speakerName: "見本メンバー", status: "approved", confidence: 0.8 },
    ],
  });
  await db.dataSource.create({ data: { key: "mihonzasshi", name: "見本の雑誌", kind: "other", public: true, classification: "public", collectedUntil: new Date("2026-11-01T00:00:00Z") } });
  await db.dataSource.create({ data: { key: "talk", name: "見本のトーク", kind: "talk", itemRule: "talk_date", titlePattern: "Talk", classification: "public" } });
  await talkMonths(db);
  await moreMaterials(db);
  await db.asset.create({ data: { id: "mihonblog3", kind: "text", title: "坂井新奈ブログ「冬の手袋」", classification: "public", canonicalDate: day(18), mentionsNina: true } });
  await db.assetEntity.create({ data: { assetId: "mihonblog3", entityId: "taghakken" } });
  await db.discoveryDraftAttempt.create({ data: { assetId: "mihonblog3", attempts: 3, lastError: "AI の返事が読めませんでした" } });
  // 長いブログ。下のほうでクリップを作っても、位置が動かないかを見る (after-save.mjs)。一覧から開けるように収集元も置く
  await db.dataSource.create({ data: { key: "blog", name: "見本のブログ", kind: "blog", itemRule: "blog_url", publisherPattern: "坂井新奈", classification: "public" } });
  await db.asset.create({ data: { id: "nagaiblog", kind: "text", sourceType: "web", title: "坂井新奈ブログ「長い一日」", classification: "public", canonicalDate: day(8) } });
  const long = Array.from({ length: 120 }, (_, i) => `長い段落 ${i + 1} です。スマホでもパソコンでも、何画面ぶんも下へ送れるように書いた作り物の文です。`).join("\n\n");
  await db.assetText.create({ data: { assetId: "nagaiblog", textType: "body", content: long, normalizedContent: normalizeText(long) } });
  await db.assetEntity.create({ data: { assetId: "nagaiblog", entityId: NINA, roleLabel: "author" } });
  await db.sourceRecord.create({ data: { assetId: "nagaiblog", sourceKind: "url", title: "長い一日", url: `${BLOG}8`, publisher: "坂井新奈", publishedAt: day(8) } });
  // 見返す画面 (/look-back)。写真の入ったブログ・短いブログ・ほかのメンバーのブログ・観点・読んだ記録
  await db.clipViewpoint.createMany({ data: [["material", "記事の素材"], ["vpmeigen", "名言"], ["vpjiten", "辞典の言葉"], ["vpsnap", "スナップ"]].map(([id, name], sortOrder) => ({ id, name, sortOrder })) });
  await db.entity.create({ data: { id: "entmember", type: "person", canonicalName: "見本メンバー", normalizedName: "見本メンバー", generation: 5, reading: "みほんめんばー" } });
  const lookBack = [
    { id: "yomublog1", title: "風の強い日", d: 1, by: NINA, content: `こんにちは。\n\n{{IMG:mihonphoto1}}\n風の強い日は、帽子を押さえて歩きます。\n坂道の上から、海が少しだけ見えました。\n\n{{IMG:mihonphoto2}}\n帰りにパンを買いました。まだ温かかったです。\n\n今日も読んでくれて、ありがとうございます。\n` },
    { id: "yomublog2", title: "短いお知らせ", d: 2, by: NINA, content: "短いお知らせです。\nあしたも書きます。" },
    { id: "yomublog3", title: "ノートの最後のページに、今年うれしかったことを順番に書いてみたら思っていたより長くなった日", d: 3, by: NINA, content: Array.from({ length: 40 }, (_, i) => `ノートの ${i + 1} 行目です。うれしかったことを、忘れないうちに書いておきます。`).join("\n\n") },
    { id: "yomublog4", title: "いっしょに作ったお弁当", d: 4, by: "entmember", content: `きょうはお弁当の話です。\n\n${Array.from({ length: 14 }, (_, i) => `お弁当の ${i + 1} 段目には、たまごやきを入れました。`).join("\n")}\n\n坂井新奈ちゃんといっしょに食べました。\n坂井新奈ちゃんは、たまごやきを最後まで残していました。\n\nまた作ります。` },
  ];
  for (const b of lookBack) {
    await db.asset.create({ data: { id: b.id, kind: "text", sourceType: "web", title: b.title, classification: "public", canonicalDate: day(b.d), mentionsNina: b.by !== NINA } });
    await db.assetText.create({ data: { assetId: b.id, textType: "body", content: b.content, normalizedContent: normalizeText(b.content) } });
    await db.assetEntity.create({ data: { assetId: b.id, entityId: b.by, roleLabel: "author" } });
    await db.sourceRecord.create({ data: { assetId: b.id, sourceKind: "url", title: b.title, url: `${BLOG}7${b.d}`, publisher: "坂井新奈", publishedAt: day(b.d) } });
  }
  await changedBlog(db, `${BLOG}79`);
  await db.readingMark.createMany({ data: [{ userId: "admin", shelf: "blog", itemKey: "yomublog1", lastReadAt: day(20), updatedAt: day(20) }, { userId: "member", shelf: "blog", itemKey: "yomublog2", lastReadAt: day(21), updatedAt: day(21) }] });
  await db.materialClipStatus.create({ data: { dataSourceKey: "blog", itemKey: "asset:yomublog1", done: true, included: true, updatedById: "admin" } });
  await db.clipViewpointMark.create({ data: { viewpointId: "vpmeigen", dataSourceKey: "blog", itemKey: "asset:yomublog2", markedById: "admin" } });
  // 動画を見ながらのクリップ (/watch・/lives/mihonlive2/watch)。見た・途中・時刻つきのクリップ・観点の印
  await db.dataSource.create({ data: { key: "official_ch", name: "見本の公式チャンネル", kind: "youtube", itemRule: "source_url", publisherPattern: "日向坂46公式チャンネル", classification: "public" } });
  const seen = (userId: string, itemKey: string, d: number, position = 0) => ({ userId, shelf: "video", itemKey, position, lastReadAt: position ? null : day(d), updatedAt: day(d) });
  await db.readingMark.createMany({ data: [seen("admin", "bangumi399", 20), seen("admin", "bangumi398", 21, 754), seen("member", "bangumi399", 20), seen("admin", "mihonvideo3", 19)] });
  await db.clipViewpointMark.create({ data: { viewpointId: "vpmeigen", dataSourceKey: "official_ch", itemKey: "asset:bangumi399", classification: "internal", markedById: "admin" } });
  await db.dossierItem.createMany({ data: [
    { assetId: "bangumi399", mediaStartSec: 520, mediaEndSec: 550, note: "見本の企画で帽子をかぶる所" },
    { assetId: "bangumi399", mediaStartSec: 1475, note: "" },
    { assetId: "mihonvideo2", mediaStartSec: 14, mediaEndSec: 20, note: "最初の曲の振り付け" },
  ].map((c, i) => ({ dossierId: "clips", kind: "asset_ref" as const, caption: "", createdById: "admin", sortOrder: 900 + i, ...c })) });
  // クリップのメモを本文の上に出す所と、付いてくる右の欄 (clip-memo.mjs)。重なり・メモなし・長いメモ・右の欄が画面より長い
  await db.asset.create({ data: { id: "memoblog", kind: "text", sourceType: "web", title: "坂井新奈ブログ「メモのある日」", classification: "public", canonicalDate: day(7) } });
  const memoText = Array.from({ length: 60 }, (_, i) => `メモの段落 ${i + 1} です。クリップの色に乗せたとき、メモが読めるかを確かめるための作り物の文です。`).join("\n\n");
  await db.assetText.create({ data: { assetId: "memoblog", textType: "body", content: memoText, normalizedContent: normalizeText(memoText) } });
  // 前後の素材のリンクも出す (右の欄が押し上げられないかを見る)
  await db.assetEntity.create({ data: { assetId: "memoblog", entityId: NINA, roleLabel: "author" } });
  const memo = (id: string, from: string, to: string, note: string) => {
    const start = memoText.indexOf(from, memoText.indexOf("メモの段落 2 です")), end = memoText.indexOf(to, start) + to.length;
    return { dossierId: "clips", createdById: "admin", id, assetId: "memoblog", note, excerpt: memoText.slice(start, end), excerptType: "body" as const, excerptStart: start, excerptEnd: end };
  };
  await db.dossierItem.createMany({
    data: [
      memo("memo1", "メモの段落 2 です", "メモが読めるか", "2 段落目のメモ"),
      memo("memo2", "乗せたとき、メモが読めるか", "作り物の文", "重なったところのメモ"),
      memo("memo3", "メモの段落 4 です", "メモの段落 4 です", ""),
      memo("memo4", "メモの段落 5 です", "メモの段落 5 です", Array.from({ length: 12 }, (_, i) => `長いメモの ${i + 1} 行目。折り返しても読めるように、少し長めに書いておく。`).join("\n")),
      ...Array.from({ length: 12 }, (_, i) => memo(`memo${i + 5}`, `メモの段落 ${30 + i} です`, `メモの段落 ${30 + i} です`, `${30 + i} 段落目のメモ`)),
    ],
  });
  // 記事に引用済みの所の下線。名言の記事 (公開中) は 3 段落目と、クリップと重なる 40 段落目。下書きは 6 段落目と、本文に無い言葉
  const quoteOf = (n: number, mark = "") => `>${mark}メモの段落 ${n} です。  \n>クリップの色に乗せたとき、メモが読めるかを確かめるための作り物の文です。${mark && "{/q}"}`;
  await db.article.createMany({ data: [
    { id: "a_meigen", shortId: "meigen1", path: "quote/meigen1.md", title: "ブログ「メモのある日」", type: "quote", dirty: false, githubSha: blobSha("old"), publishedAt: day(18), date: day(7), body: `坂井新奈ブログでの名言を紹介する。\n\n${quoteOf(3, "{q}")}\n\n${quoteOf(40)}\n` },
    { id: "a_meigen2", shortId: "meigen2", path: "quote/meigen2.md", title: "見本の名言の下書き", type: "quote", draft: true, dirty: false, date: day(7), body: `下書き。\n\n${quoteOf(6)}\n\n> 本文には見つからない、作り物の言葉です。\n` },
    // 名言集に載せる所を選ぶ画面 (/quotes): 空の引用行・行末の空白 2 つ・絵文字・改行の調整・句点の無い行
    { id: "a_meigen3", shortId: "mihonq3", path: "quote/mihonq3.md", title: "ブログ「見本の遠足」", type: "quote", draft: true, dirty: false, date: day(8), body: [
      "坂井新奈ブログでの名言を紹介する。", "",
      ">きょうは見本の遠足でした！！👨‍👩‍👧🎒 朝はすこし寒かったけれど、歩いているうちにぽかぽかしてきました。  ", ">大きな木の下で食べたおにぎりが、いちばんおいしかったです🍙", ">",
      ">道に迷っても、だれかと笑っていれば", ">それはもう、ちゃんと遠足なんだと思います。", ">", ">来年もまた行きたいな🌱", "",
      "> つづけることは、{nobr}すこしずつ{/nobr}好きになることだと思う。", "",
    ].join("\n") },
    { id: "a_meigen4", shortId: "mihonq4", path: "quote/mihonq4.md", title: "見本の雑誌『つくりもの』より", type: "quote", draft: true, dirty: false, date: day(9), body: "見本の雑誌での名言を紹介する。\n\n>これは雑誌の引用の見本です。書いてあることに意味はありません。\n" },
  ] });
  await db.articleSource.createMany({ data: ["a_meigen", "a_meigen2"].map((articleId) => ({ articleId, assetId: "memoblog", status: "applied" as const, sourceNo: 1, label: "見本", classification: "public" as const })) });
  await db.$disconnect();
}

/**
 * 素材の一覧で中身を読む画面用の企画 2 つ。kikaku_sozai = 種類をひととおり、kikaku_ooi = 40 件 (ミーグリ・ライブの量)。
 * 検索・ギャラリーの件数を変えないよう、「見本」の語と顔の検出は付けない
 */
async function seedMaterials(db: PrismaClient) {
  const at = (d: number, h: number, m: number) => new Date(Date.UTC(2026, 10, d, h - 9, m));
  const talk = (id: string, date: Date, label: string, body: string | null, image?: number) => ({ id, date, title: `坂井新奈トーク 2026.11.${label}`, body, image });
  const long = "長いトークの表示を確かめるための文です。改行も入ります。\n".repeat(14);
  const talks = [
    talk("sozaitalk1", at(10, 19, 13), "10 19:13", "短い文のトークです。全文がそのまま読めます。"),
    talk("sozaitalk2", at(10, 22, 13), "10 22:13", "画像に付いた文です。", 31),
    talk("sozaitalk3", at(10, 22, 14), "10 22:14", null, 32),
    talk("sozaitalk4", at(10, 22, 20), "10 22:20", long),
    talk("sozaitalk5", at(11, 0, 25), "11 0:25", "日付が変わったあとの文です。"),
    ...Array.from({ length: 40 }, (_, i) => talk(`sozaimany${i + 1}`, at(12 + Math.floor(i / 10), 10 + (i % 10), 5), `${12 + Math.floor(i / 10)} ${10 + (i % 10)}:05`, i % 3 === 0 ? null : i % 3 === 1 ? `${i + 1} 番目の短い文です。` : long, i % 3 === 0 ? 40 + i : undefined)),
  ];
  const others = [
    { id: "sozaiblog1", kind: "text" as const, title: "坂井新奈ブログ「帽子の色」", type: "body" as const, body: "ひとつ目の段落です。\n赤い帽子を選びました。\n次の日は青い帽子にしました。\n" + "続きの段落です。\n".repeat(30) },
    { id: "sozaiblog2", kind: "text" as const, title: "坂井新奈ブログ「川べり」", type: "body" as const, body: "{{IMG:sozaitalk2}}川べりを歩いた日の書き出しです。\n" + "書き出しの続きです。\n".repeat(30) },
    { id: "sozaivoice1", kind: "audio" as const, title: "坂井新奈トーク 2026.11.13 8:00", type: "transcript" as const, body: "音声の文字起こしの文です。" },
    { id: "sozaiphoto1", kind: "image" as const, title: "雑誌の 1 ページ", type: "ocr" as const, body: "画像から読み取った文字です。", image: 33 },
    { id: "sozaisecret", kind: "text" as const, title: "機密の文", type: "body" as const, body: "機密の本文です。", classification: "confidential" as const },
  ];
  await db.asset.createMany({
    data: [
      ...talks.map((t) => ({ id: t.id, kind: t.image ? ("image" as const) : ("text" as const), title: t.title, canonicalDate: t.date, thumbnailUrl: t.image ? img(t.image) : null })),
      ...others.map((o) => ({ id: o.id, kind: o.kind, title: o.title, canonicalDate: at(13, 8, 0), thumbnailUrl: "image" in o ? img(o.image!) : null, classification: "classification" in o ? o.classification : ("internal" as const), description: o.id === "sozaiphoto1" ? "写真の説明の文です。" : "" })),
    ].map((a) => ({ status: "organized" as const, createdById: "admin", updatedById: "admin", ...a })),
  });
  await db.assetText.createMany({
    data: [...talks.flatMap((t) => (t.body ? [{ assetId: t.id, textType: "message_body" as const, content: t.body }] : [])), ...others.map((o) => ({ assetId: o.id, textType: o.type, content: o.body }))].map((t) => ({ ...t, normalizedContent: normalizeText(t.content) })),
  });
  await db.sourceRecord.createMany({
    data: [
      ...talks.map((t) => ({ assetId: t.id, sourceKind: "other" as const, title: "Talk" })),
      { assetId: "sozaivoice1", sourceKind: "other", title: "Talk" },
      ...["sozaiblog1", "sozaiblog2"].map((assetId, i) => ({ assetId, sourceKind: "url" as const, title: assetId, url: `${BLOG}${i + 5}` })),
    ],
  });
  await db.repoCollection.create({ data: { id: "sozairepo", name: "レポ", groups: [], query: "" } });
  await db.repoTweet.create({
    data: {
      collectionId: "sozairepo", tweetId: "1000000000000000001", authorName: "レポの人", authorUsername: "repo_sample", text: "レポの文です。手を振ってもらえました。", url: "https://x.com/repo_sample/status/1000000000000000001", tweetedAt: at(12, 20, 0), status: "keep",
      media: { create: [{ mediaKey: "m1", remoteUrl: img(34) }] },
    },
  });
  await db.repoTweet.create({
    data: { collectionId: "sozairepo", tweetId: "1000000000000000002", authorName: "長いレポの人", authorUsername: "repo_long", text: "長いレポの表示を確かめるための文です。\n".repeat(12), url: "https://x.com/repo_long/status/1000000000000000002", tweetedAt: at(12, 21, 0) },
  });
  // ミーグリ (11/1 から 10 日) の素材候補に、文・画像のトークを出す
  await db.assetEntity.createMany({ data: talks.slice(0, 5).map((t) => ({ assetId: t.id, entityId: NINA })) });
  for (const id of ["kikaku_sozai", "kikaku_ooi"]) {
    await db.dossier.create({ data: { id, ownerId: "admin", title: `見本の企画 (${id === "kikaku_sozai" ? "素材の種類" : "素材 40 件"})`, articleTemplate: "quote_situational", viewMode: "clearance", editMode: "clearance" } });
  }
  const dossierId = "kikaku_sozai";
  await db.dossierItem.createMany({
    data: [
      ...["sozaitalk1", "sozaitalk2", "sozaitalk3", "sozaitalk4", "sozaitalk5"].map((assetId) => ({ dossierId, assetId })),
      { dossierId, assetId: "sozaiblog1", excerpt: "赤い帽子を選びました。", excerptType: "body" as const },
      { dossierId, assetId: "sozaiblog1", excerpt: "次の日は青い帽子にしました。", excerptType: "body" as const, note: "色の話のメモ" },
      { dossierId, assetId: "sozaiblog2" },
      { dossierId, assetId: "mihonvideo1" },
      { dossierId, assetId: "sozaivoice1" },
      { dossierId, assetId: "sozaiphoto1" },
      { dossierId, assetId: "sozaisecret" },
      { dossierId, kind: "external_link" as const, externalUrl: "https://x.com/repo_sample/status/1000000000000000001" },
      { dossierId, kind: "external_link" as const, externalUrl: "https://example.com/shop/hat", caption: "帽子の店", note: "店のページのメモ" },
    ].map((i, sortOrder) => ({ ...i, sortOrder })),
  });
  await db.dossierItem.createMany({ data: Array.from({ length: 40 }, (_, i) => ({ dossierId: "kikaku_ooi", assetId: `sozaimany${i + 1}`, sortOrder: i })) });
  await db.dossierWatchNote.create({ data: { dossierId, assetId: "mihonvideo1", sec: 754, note: "ココアの場面のメモ", createdById: "admin" } });
}

/**
 * 見返す画面のトーク。2026 年 8 月 (300 件ほど・写真の多い日・声・動画) と 9 月、ほかのメンバーの 8 月。
 * 文は全部作り物。検索の件数が変わらないように「見本」とは書かない
 */
async function talkMonths(db: PrismaClient) {
  const LINES = ["朝から窓を開けています", "台所でスープをあたためました", "新しいくつをおろしました", "ねむくなってきました", "花屋さんの前を通りました\n名前を聞いたのに、家に着くころには忘れてしまいました", "ノートの新しいページに、今日の空の色を書きました。うすい水色と書いて、少し考えて、白に近い水色と直しました。", "次は紙に書いてもらおうと思います", "おやすみなさい"];
  type Talk = { id: string; by: string; name: string; at: Date; kind: "text" | "image" | "video" | "audio"; body: string | null; mention?: boolean; drive?: boolean; transcript?: string };
  const member = "小花ひより"; // 実在しない人
  await db.entity.create({ data: { id: "entohana", type: "person", canonicalName: member, normalizedName: member, generation: 5, reading: "おばなひより" } });
  const list: Talk[] = [];
  const put = (m: number, d: number, minute: number, over: Partial<Talk>) => {
    const at = new Date(Date.UTC(2026, m - 1, d, -9, minute));
    list.push({ id: `tk${m}_${d}_${minute}${over.by === "entohana" ? "m" : ""}`, by: NINA, name: "坂井新奈", at, kind: "text", body: null, ...over });
  };
  for (let d = 1; d <= 31; d++) {
    if (d === 18) continue; // 1 件も無い日
    for (let i = 0; i < 9; i++) put(8, d, 480 + i * 83 + (d % 7), { body: `${LINES[(d + i) % LINES.length]}` });
    if (d % 3 === 1) put(8, d, 500, { kind: "image", body: d % 2 ? "窓から見えた空です" : null });
    if (d % 6 === 2) put(8, d, 700, { kind: "video" });
    if (d % 10 === 3) put(8, d, 900, { kind: "audio", transcript: "声の文字起こしです。帰り道に小さな花屋さんの前を通りました。" });
    if (d % 4 === 0) put(8, d, 610, { by: "entohana", name: member, body: "坂井新奈ちゃんといっしょに、お弁当を食べました", mention: true });
  }
  for (let i = 0; i < 14; i++) put(8, 15, 1240 + i, { kind: "image" }); // 写真の多い日
  for (const d of [1, 2, 5]) for (let i = 0; i < 6; i++) put(9, d, 540 + i * 90, { body: `9 月の ${i + 1} 通目です` });
  for (let d = 1; d <= 5; d++) for (let i = 0; i < 4; i++) put(8, d, 600 + i * 50, { by: "entohana", name: member, body: `お弁当の ${i + 1} 段目です` });
  put(8, 2, 1000, { by: "entohana", name: member, kind: "video", drive: true });
  put(8, 2, 1010, { by: "entohana", name: member, kind: "audio", drive: true });

  const title = (t: Talk) => {
    const j = new Date(t.at.getTime() + 9 * 3600_000);
    return `${t.name}トーク ${j.getUTCFullYear()}.${j.getUTCMonth() + 1}.${j.getUTCDate()} ${j.getUTCHours()}:${String(j.getUTCMinutes()).padStart(2, "0")}`;
  };
  await db.asset.createMany({
    data: list.map((t, i) => ({
      id: t.id, kind: t.kind, title: title(t), canonicalDate: t.at, classification: "internal" as const, mentionsNina: !!t.mention,
      thumbnailUrl: t.kind === "image" || t.kind === "video" ? img(100 + (i % 60)) : null,
      ...(t.kind === "video" || t.kind === "audio" ? (t.drive ? { storageProvider: "gdrive" as const, storageKey: `mihon-${t.id}` } : { playbackKey: `talks/mihon/${t.id}.mp4`, durationSec: t.kind === "video" ? 40 : null }) : {}),
    })),
  });
  await db.assetText.createMany({
    data: list.flatMap((t) => [
      ...(t.body ? [{ assetId: t.id, textType: "message_body" as const, content: t.body, normalizedContent: t.body }] : []),
      ...(t.transcript ? [{ assetId: t.id, textType: "transcript" as const, content: t.transcript, normalizedContent: t.transcript }] : []),
    ]),
  });
  await db.sourceRecord.createMany({ data: list.map((t) => ({ assetId: t.id, sourceKind: "other" as const, title: "Talk" })) });
  await db.assetEntity.createMany({ data: list.map((t) => ({ assetId: t.id, entityId: t.by, roleLabel: "author" })) });
  // member は 8/1〜8/4 を読み終え、8/5 の途中。8/1 は「記事の素材」が済み
  const read = (d: number, position = 0) => ({ userId: "member", shelf: "talk", itemKey: `nina:2026-08-0${d}`, position, lastReadAt: position ? null : day(d), updatedAt: day(d) });
  await db.readingMark.createMany({ data: [read(1), read(2), read(3), read(4), read(5, 60 * (480 + 3 * 83 + 5) + 1)] });
  await db.materialClipStatus.create({ data: { dataSourceKey: "talk", itemKey: "2026-08-01", done: true, included: true, updatedById: "admin" } });
}

/**
 * 見返す画面の「ほか」と TikTok。雑誌 4 冊 (誌面 6 枚と本文・写真だけ・中身なし・済み)、ラジオ 2 回 (1 回は録音なし)、ストーリーズ 2 人、TikTok 3 本 (1 本は新奈と関係なし)。
 * ほかの確認の件数が変わらないように、題に「見本」を入れない
 */
async function moreMaterials(db: PrismaClient) {
  const source = (key: string, name: string, kind: "magazine" | "radio" | "sns", publisherPattern: string | null) =>
    db.dataSource.create({ data: { key, name, kind, itemRule: key === "radio" ? "manual" : "source_url", publisherPattern, classification: "public" } });
  await source("magazine", "雑誌", "magazine", "つくりもの誌%");
  await source("radio", "ラジオ", "radio", null);
  await source("instagram", "Instagram", "sns", "Instagram%");
  await source("tiktok", "TikTok", "sns", "TikTok%");
  const asset = (id: string, kind: "text" | "image" | "video" | "audio", title: string, canonicalDate: Date, from: { url: string; publisher: string }, more: Record<string, unknown> = {}) =>
    db.asset.create({ data: { id, kind, title, canonicalDate, classification: "internal", sourceRecords: { create: { sourceKind: "url", title, ...from } }, ...more } });
  const text = (assetId: string, textType: "body" | "ocr", content: string) => db.assetText.create({ data: { assetId, textType, content, normalizedContent: normalizeText(content) } });
  const issues = [["zasshi1", "つくりもの誌 冬の号", 20, 0], ["zasshi2", "つくりもの誌 秋の号、題がとても長くて二行に折り返すところを確かめるためのもの", 12, 6], ["zasshi3", "つくりもの誌 夏の号", 8, 2], ["zasshi4", "つくりもの誌 春の号", 2, 0]] as const;
  for (const [id, title, d, pages] of issues) {
    const from = { url: `https://example.com/zasshi/${id}`, publisher: "つくりもの誌 編集部" };
    await asset(id, "text", title, day(d), from, { mentionsNina: true });
    for (let i = 0; i < pages; i++) await asset(`${id}p${i}`, "image", `${title} ${i === pages - 1 ? "表紙" : `p.${String(i + 10).padStart(3, "0")}`}`, day(d), from, { thumbnailUrl: img(40 + i) });
  }
  await text("zasshi2", "body", "冬のしたくについて聞きました。\n朝は早く起きて、窓を開けるところから始めます。\n好きな季節は秋で、坂井新奈は散歩をしながら写真を撮ることが増えたそうです。\n最後に、来年の目標を紙に書いてもらいました。");
  await text("zasshi2p1", "ocr", "このページの写真から読み取った文字です。\n毛糸の色を 3 つ選ぶ企画。");
  await db.materialClipStatus.create({ data: { dataSourceKey: "magazine", itemKey: "asset:zasshi4", done: true, included: true, classification: "internal", updatedById: "admin" } });
  await db.dossierItem.create({ data: { dossierId: "clips", kind: "asset_ref", assetId: "zasshi2p0", caption: "", note: "窓辺の写真", createdById: "admin", sortOrder: 950 } });
  await db.article.create({ data: { id: "a_radio", shortId: "radioi1", path: "list/radio.md", title: "ラジオ出演一覧", type: "item", dirty: false, githubSha: blobSha("radio"), publishedAt: day(18), date: day(18), body: "| # | 放送日 | 番組名 | 出演メンバー | 関連リンク |\n|---|---|---|---|---|\n| 2 | 2026/11/16 | つくりものの夜のラジオ | 坂井新奈 |  |\n| 1 | 2026/11/05 | つくりものの朝のラジオ | 坂井新奈 |  |\n" } });
  await asset("houso1", "audio", "つくりものの夜のラジオ", day(16), { url: "https://example.com/radio/1", publisher: "つくりもの放送" }, { playbackKey: "talks/mihon/houso1.mp4" });
  for (const [i, handle] of ["hinatazaka46", "mihon.story"].entries())
    for (let n = 0; n < 4; n++) await asset(`story${i}${n}`, n === 2 ? "video" : "image", `${handle} story 2026/11/${10 + n} 20:0${n}`, day(10 + n), { url: `https://www.instagram.com/stories/${handle}/`, publisher: `Instagram (${handle})` }, { mentionsNina: n === 0, thumbnailUrl: img(50 + n), ...(n === 2 ? { playbackKey: `talks/mihon/story${i}.mp4`, durationSec: 15 } : {}) });
  for (const n of [1, 2, 3]) await asset(`tiktok${n}`, "video", n === 3 ? "新奈の出ない短い動画" : `踊ってみた短い動画 ${n}`, day(10 + n), { url: `https://www.tiktok.com/@mihon/video/${n}`, publisher: "TikTok" }, { mentionsNina: n !== 3, thumbnailUrl: img(60 + n), storageProvider: "gdrive", storageKey: `tiktok${n}`, playbackKey: `videos/mihon/tiktok${n}.mp4`, durationSec: 30 + n });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
