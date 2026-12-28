/**
 * Sekai Nina Archive の 0 章 (その年の AI が 1 年を日本語 314 文字・英語 314 words にまとめる) の材料を、
 * 1 つの Markdown にまとめる。sekai-nina-site#9
 *
 * オーナーの決定で、材料は **その年の Akashic の情報すべて** (有料のトーク・機密の場所を含む)。
 * そのため API では出さず、この CLI が prismaInternal で読む。公開の API (`/api/v1/archive`) とは別物。
 * ただし年表・はじめての行は、出典がトークなら本文を書かず日付と「(トーク)」だけ (オーナーの決定。名言の章と同じ)。
 *
 * Usage:
 *   pnpm cli:archive-corpus --year 2026                       # 大きさだけ出す (章ごとの文字数と、おおよそのトークン数)。ファイルは書かない
 *   pnpm cli:archive-corpus --year 2026 --out <path>          # Markdown を書き出す
 *     --until <ISO 8601>   締めの時刻 (例 2027-03-13T23:45:00+09:00)。省くと期間の終わりまで
 *
 * 要るもの: DIRECT_URL。書き出すファイルには有料・機密の文が入るので、使い終わったら消す
 * (sekai はディスクの空きが少ない)
 */
import { writeFileSync } from "fs";
import { Prisma } from "@prisma/client";
import { prismaInternal } from "@/lib/db";
import { ARCHIVE_VOLUMES, archiveRange, jstDay, type ArchiveRange } from "@/lib/archive/config";
import { redactTalkItem, TALK_SOURCE_TYPE } from "@/lib/archive/talk";
import { readSenses } from "@/lib/dictionary/senses";
import { NINA_ENTITY_ID } from "@/lib/nina";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const IS_NINA = Prisma.sql`EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."assetId" = a.id AND ae."entityId" = ${NINA_ENTITY_ID})`;
/** 本人のブログ (dictionary-corpus.ts と同じ。メンバー全員のブログが /diary/detail/ なので人物で絞る) */
const BLOG_WHERE = Prisma.sql`a.kind = 'text'
  AND EXISTS (SELECT 1 FROM "SourceRecord" s WHERE s."assetId" = a.id AND s.url LIKE '%/diary/detail/%')`;

interface Section {
  title: string;
  body: string;
}

const day = (d: Date | null) => (d ? jstDay(d) : "日付不明");
/** 改行や連続する空白を詰める (材料を小さくするため。文の中身は変えない) */
const squeeze = (s: string) => s.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();

async function blogs(r: ArchiveRange): Promise<Section> {
  const rows = await prismaInternal.$queryRaw<{ at: Date | null; title: string; content: string }[]>`
    SELECT a."canonicalDate" AS at, a.title, t.content
    FROM "Asset" a JOIN "AssetText" t ON t."assetId" = a.id AND t."textType" = 'body'
    WHERE ${BLOG_WHERE} AND ${IS_NINA}
      AND a."canonicalDate" >= ${r.start} AND a."canonicalDate" < ${r.end}
    ORDER BY a."canonicalDate"`;
  return { title: `ブログ (${rows.length} 本)`, body: rows.map((x) => `### ${day(x.at)} ${x.title}\n\n${squeeze(x.content)}`).join("\n\n") };
}

async function talks(r: ArchiveRange): Promise<Section> {
  // title には PGroonga 索引があるので `(title || '')` で素の LIKE に落とす (dictionary-corpus.ts と同じ)
  const rows = await prismaInternal.$queryRaw<{ at: Date | null; tt: string; content: string }[]>`
    SELECT a."canonicalDate" AS at, t."textType"::text AS tt, t.content
    FROM "Asset" a JOIN "AssetText" t ON t."assetId" = a.id AND t."textType" IN ('message_body', 'transcript')
    WHERE (a.title || '') LIKE '坂井新奈トーク 20%'
      AND a."canonicalDate" >= ${r.start} AND a."canonicalDate" < ${r.end}
    ORDER BY a."canonicalDate"`;
  const lines: string[] = [];
  let lastDay = "";
  for (const x of rows) {
    const d = day(x.at);
    if (d !== lastDay) {
      lines.push(`\n### ${d}`);
      lastDay = d;
    }
    lines.push(`- ${x.tt === "transcript" ? "(音声) " : ""}${squeeze(x.content).replace(/\n+/g, " / ")}`);
  }
  return { title: `トーク (${rows.length} 件)`, body: lines.join("\n").trim() };
}

async function articles(r: ArchiveRange): Promise<Section> {
  const rows = await prismaInternal.article.findMany({
    where: { date: { gte: r.start, lt: r.end } },
    orderBy: { date: "asc" },
    select: { date: true, title: true, body: true, type: true },
  });
  return {
    title: `世界新奈の記事 (${rows.length} 本)`,
    body: rows.map((a) => `### ${day(a.date)} ${a.title}${a.type ? ` (${a.type})` : ""}\n\n${squeeze(a.body)}`).join("\n\n"),
  };
}

async function events(r: ArchiveRange): Promise<Section> {
  const [lives, meetgreets, assets] = await Promise.all([
    prismaInternal.live.findMany({
      where: { performances: { some: { date: { gte: r.startDay, lte: r.endDay } } } },
      select: {
        name: true,
        performances: {
          where: { date: { gte: r.startDay, lte: r.endDay } },
          orderBy: [{ date: "asc" }, { sortOrder: "asc" }],
          select: {
            date: true,
            venue: true,
            setlist: { where: { participated: true }, orderBy: { position: "asc" }, select: { center: true, song: { select: { title: true } } } },
          },
        },
      },
    }),
    prismaInternal.meetGreet.findMany({
      where: { date: { gte: r.startDay, lte: r.endDay } },
      orderBy: { date: "asc" },
      select: { date: true, format: true, single: true, label: true, venue: true },
    }),
    // 本人が付いたアセットの見出し (ブログ・トーク以外の出来事: 番組・雑誌・ラジオ・配信など)
    prismaInternal.$queryRaw<{ at: Date | null; kind: string; title: string }[]>`
      SELECT a."canonicalDate" AS at, a.kind::text AS kind, a.title
      FROM "Asset" a
      WHERE ${IS_NINA} AND a.kind <> 'image'
        AND a."canonicalDate" >= ${r.start} AND a."canonicalDate" < ${r.end}
        AND NOT (${BLOG_WHERE})
        AND (a.title || '') NOT LIKE '坂井新奈トーク 20%'
      ORDER BY a."canonicalDate"`,
  ]);
  const liveLines = lives
    .sort((a, b) => a.performances[0].date.localeCompare(b.performances[0].date))
    .map((l) =>
      [
        `- ${l.name}`,
        ...l.performances.map(
          (p) => `  - ${p.date} ${p.venue}: ${p.setlist.map((s) => `${s.song.title}${s.center ? "(センター)" : ""}`).join("、") || "セットリスト未登録"}`,
        ),
      ].join("\n"),
    );
  const mgLines = meetgreets.map((m) => `- ${m.date} ${m.format} ${[m.single, m.label, m.venue].filter(Boolean).join(" ")}`);
  const assetLines = assets.map((a) => `- ${day(a.at)} [${a.kind}] ${a.title}`);
  return {
    title: "出来事",
    body: [`### ライブ (${lives.length} 本)`, ...liveLines, `\n### ミーグリ (${meetgreets.length} 回)`, ...mgLines, `\n### 坂井新奈が出ているもの (${assets.length} 件)`, ...assetLines].join("\n"),
  };
}

async function places(r: ArchiveRange): Promise<Section> {
  const rows = await prismaInternal.articlePlace.findMany({
    where: { article: { date: { gte: r.start, lt: r.end } } },
    orderBy: { article: { date: "asc" } },
    select: { article: { select: { date: true, title: true } }, place: { select: { area: true, entity: { select: { canonicalName: true } } } } },
  });
  return {
    title: `訪れた場所 (${rows.length} 件)`,
    body: rows.map((x) => `- ${day(x.article.date)} ${x.place.entity.canonicalName}${x.place.area ? ` (${x.place.area})` : ""}: ${x.article.title}`).join("\n"),
  };
}

/** hideTalk: トーク (有料) の行は本文を空にし、日付と「トーク」だけ書く (年表・はじめて。src/lib/archive/talk.ts) */
async function curated(title: string, dossierId: string, opts: { hideTalk?: boolean } = {}): Promise<Section> {
  const rows = await prismaInternal.dossierItem.findMany({
    where: { dossierId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { caption: true, note: true, excerpt: true, externalUrl: true, asset: { select: { title: true, canonicalDate: true, sourceType: true } } },
  });
  const items = rows.map((i) => {
    const item = { ...i, asset: i.asset ? { ...i.asset, sourceType: String(i.asset.sourceType), url: null } : null };
    return opts.hideTalk ? redactTalkItem(item) : item;
  });
  return {
    title: `${title} (人が選んだもの ${items.length} 件)`,
    body: items
      .map((i) => {
        const head = i.asset ? `${day(i.asset.canonicalDate)} ${opts.hideTalk && i.asset.sourceType === TALK_SOURCE_TYPE ? "(トーク)" : i.asset.title}` : (i.externalUrl ?? "");
        return `- ${head}${i.caption ? ` / ${i.caption}` : ""}${i.excerpt ? `\n  「${squeeze(i.excerpt)}」` : ""}${i.note ? `\n  メモ: ${squeeze(i.note)}` : ""}`;
      })
      .join("\n"),
  };
}

async function newWords(r: ArchiveRange): Promise<Section> {
  const rows = await prismaInternal.dictionaryEntry.findMany({
    where: { createdAt: { gte: r.start, lt: r.end } },
    orderBy: { createdAt: "asc" },
    select: { headword: true, reading: true, meaning: true, moreSenses: true },
  });
  return { title: `坂井新奈辞典に足した語 (${rows.length} 語)`, body: rows.map((w) => `- ${w.headword}${w.reading ? ` (${w.reading})` : ""}: ${[w.meaning, ...readSenses(w.moreSenses).map((s) => s.text)].map(squeeze).filter(Boolean).join(" / ") || "(意味は未記入)"}`).join("\n") };
}

async function main() {
  if (!process.env.DIRECT_URL?.trim()) {
    throw new Error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
  }
  const volume = ARCHIVE_VOLUMES[Number(arg("--year"))];
  if (!volume) throw new Error(`--year は ${Object.keys(ARCHIVE_VOLUMES).join(", ")} のどれか`);
  const untilArg = arg("--until");
  const until = untilArg ? new Date(untilArg) : undefined;
  if (until && isNaN(until.getTime())) throw new Error("--until は ISO 8601 の日時");
  const out = arg("--out");
  const r = archiveRange(volume, until);

  const sections = await Promise.all([
    curated("年表", volume.dossiers.timeline, { hideTalk: true }),
    events(r),
    blogs(r),
    talks(r),
    articles(r),
    curated("名言", volume.dossiers.quotes),
    curated("はじめて", volume.dossiers.firsts, { hideTalk: true }),
    newWords(r),
    places(r),
  ]);
  const header = `# 坂井新奈の 1 年 (${volume.from}〜${jstDay(new Date(r.end.getTime() - 1))}、締め ${r.end.toISOString()})`;
  const doc = [header, ...sections.map((s) => `## ${s.title}\n\n${s.body}`)].join("\n\n") + "\n";

  // トークン数は AI ごとに数え方が違うので、文字数からの目安だけ出す (日本語は 1 文字 ≒ 0.7〜1.2 トークン)
  console.log(`期間 ${r.start.toISOString()} 〜 ${r.end.toISOString()}`);
  for (const s of sections) console.log(`${String(s.body.length).padStart(9)} 字  ${s.title}`);
  console.log(`${String(doc.length).padStart(9)} 字  合計 (目安 ${Math.round(doc.length * 0.7).toLocaleString()}〜${Math.round(doc.length * 1.2).toLocaleString()} トークン)`);
  console.log(`${String(Buffer.byteLength(doc)).padStart(9)} bytes`);
  if (out) {
    writeFileSync(out, doc);
    console.log(`書き出した: ${out}`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
