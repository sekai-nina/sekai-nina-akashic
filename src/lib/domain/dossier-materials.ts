/**
 * ドシエの中身を記事の組み立ての入力 (`ArticleAssetInput` など) に揃える (#170)。
 *
 * ミーグリ記事の組み立て (`meetgreet-article.ts`、#109) から、器に依らない部分を切り出したもの。
 * ドシエのアイテムを「アセット (抜粋つき)」「X のレポ」「TikTok」「サムネ」に振り分け、
 * **公開リポジトリに載せてよい機密レベル (`MAX_ARTICLE_CLEARANCE`) を超えるものを落とす**。
 *
 * `loadDossierForArticle` は呼び出し側の `withSession` の中 (`tx`) で動く (ドシエは所有者判定が要る)。
 * `shapeDossierMaterials` は純粋関数。
 */

import type { ClearanceLevel, PlaceCertainty, Prisma, TextType } from "@prisma/client";
import type { PlaceVisitCertainty } from "@/lib/article-workflow/templates/types";
import { withSession, type TransactionClient } from "@/lib/db";
import { storedExclusions, withoutSkippedItems } from "./material-skip";
import { resolveCandidateLocation } from "./place-candidate-location";
import { getR2PublicUrl } from "@/lib/r2";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { toJstDateOnly } from "@/lib/utils";
import { accessibleClassifications } from "@/lib/classification";
import { MAX_ARTICLE_CLEARANCE, MAX_EXTERNAL_AI_CLEARANCE } from "@/lib/meetgreet/config";
import { normalizeTweetUrl, type ArticleAssetInput } from "@/lib/article-workflow/render";
import type { DossierLink, DossierPlace } from "@/lib/article-workflow/templates/types";

/** 本文に載せてよい機密レベル */
export const PUBLISHABLE = new Set<string>(accessibleClassifications(MAX_ARTICLE_CLEARANCE));
/** 外部の AI に渡してよい機密レベル (本文全文を送るので、本文に載る上限とは別に見る) */
export const EXTERNAL_AI_OK = new Set<string>(accessibleClassifications(MAX_EXTERNAL_AI_CLEARANCE));

/** `loadDossierForArticle` が返すドシエ (組み立てに要る列だけ) */
export interface DossierForMaterials {
  id: string;
  title: string;
  classification: string;
  updatedAt: Date;
  itemCount: number;
  items: {
    kind: "asset_ref" | "external_link" | "external_image";
    caption: string;
    excerpt: string;
    /** アイテムのメモ。雑誌など本文の無い素材は、人が読んで要約したものがここにある (#275) */
    note: string;
    externalUrl: string | null;
    externalImageKey: string | null;
    asset: {
      id: string;
      kind: ArticleAssetInput["kind"];
      title: string;
      canonicalDate: Date | null;
      classification: string;
      sourceRecords: { sourceKind: string; title: string; url: string | null; publishedAt: Date | null }[];
      /** `withTexts` のときだけ (AI に渡す本文と人物) */
      texts?: { textType: TextType; content: string }[];
      /**
       * 紐づくエンティティ。いつも坂井新奈の行 (あれば #261 の「出ている」。おでかけ記事の関連メディアを分ける) を、
       * `withTexts` のときは人物 (AI に渡す) も一緒に引く
       */
      entities: { entityId: string; entity?: { canonicalName: string; type: string } }[];
      ninaAbsent?: boolean;
    } | null;
  }[];
  /** 場所候補 (ドシエの並び順)。おでかけ記事の `locations` になる */
  placeCandidates: {
    name: string;
    placeId: string | null;
    latitude: number | null;
    longitude: number | null;
    address: string | null;
    googleMapsUrl: string | null;
    note: string;
    certainty: PlaceCertainty;
    certaintyNote: string;
    /**
     * 昇格先の聖地。RLS で見えなければ null (= 上位機密。記事にも AI にも出さない)。
     * アセットから入れた候補は座標・住所を持たないので、こちらの値を使う
     */
    place: {
      classification: string;
      latitude: number;
      longitude: number;
      address: string | null;
      googleMapsUrl: string | null;
      entity: { canonicalName: string };
    } | null;
  }[];
  /**
   * `withTexts` のときだけ。ドシエに**画像しか入っていないブログ**の本文アセット (同じ URL の text)。
   * 人はブログを読んで書くので、画像だけ選んであっても本文を AI に渡す。ドシエのアイテムでは
   * ないので抜粋は無い。RLS と機密の上限は普通のアイテムと同じに効く
   */
  extraTextAssets?: NonNullable<DossierForMaterials["items"][number]["asset"]>[];
}

const ASSET_SELECT = {
  id: true,
  kind: true,
  title: true,
  canonicalDate: true,
  classification: true,
  sourceRecords: {
    select: { sourceKind: true, title: true, url: true, publishedAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 1,
  },
  // 坂井新奈が出ているか。**`_count: { entities: { where } }` にしない。** Prisma が新奈の AssetEntity
  // (本番 8,000 行超) を全部 GROUP BY してから JOIN する SQL を出し、RLS (親 Asset の区分) を 1 行ずつ当てるので、
  // アイテム 4 件の企画でも 0.8〜7.6 秒かかり、混んでいると withSession の 15 秒を超えて作業台の出典が読めなかった
  // (2026-12-26)。こう書けば assetId で絞った行だけを読む
  entities: { where: { entityId: NINA_ENTITY_ID }, select: { entityId: true } },
  ninaAbsent: true,
} satisfies Prisma.AssetSelect;

/**
 * AI に渡す本文の種類と優先順。ブログは body、トークは message_body、番組は transcript か description。
 * 同じアセットに複数あれば先のものを使う (`pickText`)
 */
const TEXT_TYPES_FOR_AI: TextType[] = ["body", "message_body", "transcript", "description"];

/** AI に渡す本文と人物 */
const ASSET_SELECT_WITH_TEXTS = {
  ...ASSET_SELECT,
  texts: {
    where: { textType: { in: TEXT_TYPES_FOR_AI } },
    select: { textType: true, content: true },
    orderBy: { createdAt: "asc" },
  },
  // 人物 (AI に渡す) と、坂井新奈が出ているかを 1 本で引く (`entities` は 1 つしか書けないので ASSET_SELECT のものを広げる)
  entities: {
    where: { OR: [{ entityId: NINA_ENTITY_ID }, { entity: { type: "person" } }] },
    select: { entityId: true, entity: { select: { canonicalName: true, type: true } } },
  },
} satisfies Prisma.AssetSelect;

function pickText(texts: { textType: TextType; content: string }[] | undefined): string | null {
  if (!texts) return null;
  for (const type of TEXT_TYPES_FOR_AI) {
    const hit = texts.find((t) => t.textType === type && t.content.trim());
    // ブログ本文の画像の位置印 `{{IMG:<assetId>}}` は AI には雑音なので落とす
    if (hit) return hit.content.replace(/\{\{IMG:[A-Za-z0-9_-]+\}\}/g, "");
  }
  return null;
}

/** ブログの URL か (本人 / 他メンバー / ひなたぼっこ日記) */
function isBlogUrl(url: string | null | undefined): boolean {
  return !!url && /hinatazaka46\.com\/s\/official\/diary\//.test(url);
}

function dossierSelect<A extends Prisma.AssetSelect>(asset: A) {
  return {
    id: true,
    title: true,
    updatedAt: true,
    classification: true,
    articleExclusions: true,
    meetGreet: { select: { articleExclusions: true } },
    live: { select: { articleExclusions: true } },
    _count: { select: { items: true, articles: true } },
    items: {
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        kind: true,
        caption: true,
        excerpt: true,
        note: true,
        externalUrl: true,
        externalImageKey: true,
        asset: { select: asset },
      },
    },
    placeCandidates: {
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        name: true,
        placeId: true,
        latitude: true,
        longitude: true,
        address: true,
        googleMapsUrl: true,
        note: true,
        certainty: true,
        certaintyNote: true,
        place: {
          select: {
            classification: true,
            latitude: true,
            longitude: true,
            address: true,
            googleMapsUrl: true,
            entity: { select: { canonicalName: true } },
          },
        },
      },
    },
  } satisfies Prisma.DossierSelect;
}

/**
 * ドシエとアイテムを読む。見えなければ null (権限か削除。呼び出し側が入力エラーにする)。
 * `withTexts` は本文を AI が書くテンプレートのときだけ (本文全文と人物エンティティを一緒に引く)
 */
export async function loadDossierForArticle(
  tx: TransactionClient,
  dossierId: string,
  options: {
    /** 本文全文と人物を読む (AI に書かせるとき) */
    withTexts?: boolean;
    /**
     * 画像しか入っていないブログの本文アセットを出典の宛先として足す (本文を AI が書くテンプレート)。
     * **保存時も同じにする** (プレビューと出典がずれないように)。本文は `withTexts` のときだけ読む
     */
    withExtraBlogTexts?: boolean;
    /**
     * 作業台で「入れない」にしたアイテムを外す (記事を組み立てる・AI に渡すとき)。ブログ本文を足すより先に外すので、
     * 外した画像のブログ本文も付いてこない。記事がまだ無い企画では外さない (戻す所が画面に無い)
     */
    withoutSkipped?: boolean;
  } = {}
): Promise<DossierForMaterials | null> {
  // select を条件で組むと Prisma の型推論が崩れるので、2 本に分けて書く
  const dossier = options.withTexts
    ? await tx.dossier.findUnique({ where: { id: dossierId }, select: dossierSelect(ASSET_SELECT_WITH_TEXTS) })
    : await tx.dossier.findUnique({ where: { id: dossierId }, select: dossierSelect(ASSET_SELECT) });
  if (!dossier) return null;
  const { _count, articleExclusions, meetGreet, live, items: allItems, ...head } = dossier;
  const skipping = options.withoutSkipped && _count.articles > 0;
  const { items, assetIds: skippedAssets } = withoutSkippedItems(
    allItems,
    skipping ? storedExclusions({ articleExclusions, meetGreet, live }) : []
  );
  const rest = { ...head, items };
  if (!options.withExtraBlogTexts) return { ...rest, itemCount: _count.items };

  // 画像しか入っていないブログの本文を同じ URL の text アセットから引く。RLS 下なので見えない分は
  // 落ち、機密の上限は where にも入れる (読めても外に出せないものをメモリに載せない)
  const urlsWithText = new Set<string>();
  const urlsWithoutText = new Set<string>();
  for (const item of items) {
    const a = item.asset;
    const url = a?.sourceRecords[0]?.url;
    if (!a || !url || !isBlogUrl(url)) continue;
    if (a.kind === "text") urlsWithText.add(url);
    else urlsWithoutText.add(url);
  }
  const missing = [...urlsWithoutText].filter((u) => !urlsWithText.has(u));
  if (missing.length === 0) return { ...rest, itemCount: _count.items, extraTextAssets: [] };

  const where = {
    kind: "text" as const,
    classification: { in: [...EXTERNAL_AI_OK] as ClearanceLevel[] },
    sourceRecords: { some: { url: { in: missing } } },
    // 画像は残して本文だけ「入れない」にしたブログ
    ...(skippedAssets.length > 0 ? { id: { notIn: skippedAssets } } : {}),
  };
  const found = options.withTexts
    ? await tx.asset.findMany({ where, select: ASSET_SELECT_WITH_TEXTS, orderBy: { createdAt: "asc" } })
    : await tx.asset.findMany({ where, select: ASSET_SELECT, orderBy: { createdAt: "asc" } });
  // 同じ URL に本文アセットが複数あれば古い 1 件だけ (出典の宛先と AI に渡す本文を 1 つに)
  const byUrl = new Map<string, (typeof found)[number]>();
  for (const a of found) {
    const url = a.sourceRecords[0]?.url;
    if (url && !byUrl.has(url)) byUrl.set(url, a);
  }
  return { ...rest, itemCount: _count.items, extraTextAssets: [...byUrl.values()] };
}

export interface DossierMaterials {
  /** asset_ref のアイテム。同じアセットは抜粋をまとめて 1 件 */
  assets: ArticleAssetInput[];
  /** external_link の X の URL (ドシエの並び順) */
  reports: string[];
  /** external_link の TikTok の URL (**未解決**。短縮 URL のことがある) */
  tiktoks: string[];
  /** external_link のうち TikTok 以外 (X も含む。ドシエの並び順)。物の記事の購入リンクになる */
  links: DossierLink[];
  /** caption「サムネ」の external_image */
  dossierThumb: string | null;
  /** 先頭の external_image (キャプションを問わない)。物の記事のサムネの代わりになる */
  firstImage: string | null;
  /** 場所候補 (おでかけ記事の `locations`) */
  places: DossierPlace[];
  /**
   * 聖地に昇格済みの場所候補の Place ID (ドシエの並び順・重複なし)。**非公開の聖地も含む。**
   * 記事の ArticlePlace になる (#283)。frontmatter に出すかは push が Place の classification で決める。
   * 名前・座標は持たない (AI にも本文にも渡さない)
   */
  linkedPlaceIds: string[];
  /** `linkedPlaceIds` の聖地ごとの、候補に付けた確度・理由 (#333)。記事を作ると訪問に引き継ぐ */
  placeCertainties: Record<string, PlaceVisitCertainty>;
  /** 機密レベルで落としたアセットの数 */
  droppedByClearance: number;
}

type LoadedAsset = NonNullable<DossierForMaterials["items"][number]["asset"]>;

/** 読んだアセットを組み立ての入力に (`texts` があるとき = AI のテンプレートは本文・人物も付ける) */
function toAssetInput(a: LoadedAsset, item: { excerpt?: string; caption?: string; note?: string }): ArticleAssetInput {
  const src = a.sourceRecords[0];
  return {
    id: a.id,
    kind: a.kind,
    title: a.title,
    // UTC で切ると JST 0〜9 時のものが前日に落ちる
    canonicalDate: toJstDateOnly(a.canonicalDate),
    // 並べ替えは時刻まで見る (日付だけだと同じ日のトークが同着になる)
    sortAt: a.canonicalDate ? a.canonicalDate.toISOString() : null,
    source: src
      ? { kind: src.sourceKind, title: src.title, url: src.url, publishedAt: toJstDateOnly(src.publishedAt) }
      : null,
    excerpts: item.excerpt ? [item.excerpt] : [],
    ...(a.entities.some((e) => e.entityId === NINA_ENTITY_ID) && !a.ninaAbsent ? { ninaAppears: true } : {}),
    ...(a.texts !== undefined
      ? {
          text: pickText(a.texts),
          caption: item.caption || undefined,
          notes: item.note?.trim() ? [item.note.trim()] : [],
          people: a.entities.flatMap((e) => (e.entity?.type === "person" ? [e.entity.canonicalName] : [])),
        }
      : {}),
  };
}

/** ドシエのアイテムを組み立ての入力に振り分ける (純粋関数) */
/**
 * 購入リンクにする URL。入力は検証されていないので、後ろの書き添えは落とし、URL でない行は使わない
 * (本文のカードに書くので、壊れた URL が記事の生成を止めたり公開されたりしないように)。
 * `href` は `"` などをエスケープするので、カードの 1 行にそのまま書ける
 */
export function linkUrl(raw: string): string | null {
  const token = raw.split(/\s+/)[0];
  if (!URL.canParse(token)) return null;
  const url = new URL(token);
  return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
}

export function shapeDossierMaterials(dossier: DossierForMaterials): DossierMaterials {
  // アセットを 1 件にまとめる (同じアセットが抜粋ごとに複数 item になる)
  const assets = new Map<string, ArticleAssetInput>();
  const dropped = new Set<string>();
  const reports: string[] = [];
  const tiktoks: string[] = [];
  let dossierThumb: string | null = null;
  let firstImage: string | null = null;
  const links: DossierLink[] = [];

  /**
   * 本文に載せてよいか。AI に渡す経路 (`texts` を読んでいる) は外部に出す上限も見る。
   * 今はどちらも internal で同じだが、片方だけ上げたときに AI の側が黙って追随しないように
   */
  const allowed = (a: LoadedAsset) =>
    PUBLISHABLE.has(a.classification) && (a.texts === undefined || EXTERNAL_AI_OK.has(a.classification));

  for (const item of dossier.items) {
    if (item.kind === "external_image") {
      if (item.externalImageKey) {
        firstImage ??= getR2PublicUrl(item.externalImageKey);
        if (item.caption === "サムネ") dossierThumb = getR2PublicUrl(item.externalImageKey);
      }
      continue;
    }
    if (item.kind === "external_link") {
      // caption ではなくホストで振り分ける
      for (const raw of (item.externalUrl ?? "").split("\n")) {
        const u = raw.trim();
        if (!u) continue;
        if (u.includes("tiktok.com")) {
          tiktoks.push(u);
          continue;
        }
        if (/(?:x|twitter)\.com\//.test(u)) reports.push(u);
        const url = linkUrl(u);
        if (url && !links.some((l) => l.url === url)) links.push({ url, caption: item.caption });
      }
      continue;
    }
    const a = item.asset;
    if (!a) continue;
    // 本文は公開リポジトリに載るので、上位機密のアセットは載せない
    if (!allowed(a)) {
      dropped.add(a.id);
      continue;
    }
    const existing = assets.get(a.id);
    if (existing) {
      if (item.excerpt) existing.excerpts.push(item.excerpt);
      if (existing.notes && item.note?.trim()) existing.notes.push(item.note.trim());
      continue;
    }
    assets.set(a.id, toAssetInput(a, item));
  }

  // 画像しか入っていないブログの本文 (AI のテンプレートだけ)。ブログのグループに合流して出典の宛先になる。
  // 人が入れたアイテムではないので、落としても `droppedByClearance` には数えない
  for (const a of dossier.extraTextAssets ?? []) {
    if (assets.has(a.id) || !allowed(a)) continue;
    assets.set(a.id, { ...toAssetInput(a, {}), supplement: true });
  }

  return {
    assets: [...assets.values()],
    reports,
    tiktoks,
    links,
    dossierThumb,
    firstImage,
    places: dossier.placeCandidates.flatMap((p) => {
      // 昇格済みの候補は聖地 (Place) の機密で判定する。見えない (RLS) / 本文に載せられない聖地の名前・座標を
      // 公開記事や AI に出さない。座標へのフォールバックもしない (同じ場所なので)
      if (p.placeId && (!p.place || !PUBLISHABLE.has(p.place.classification))) return [];
      // 名前は画面と同じく聖地のエンティティ名を優先 (候補の name が空のまま昇格したものがある)
      const location = resolveCandidateLocation(p);
      const name = location.name.trim();
      if (!name) return [];
      return [
        {
          name,
          placeId: p.placeId,
          lat: location.latitude,
          lng: location.longitude,
          address: location.address,
          googleMapsUrl: location.googleMapsUrl,
          note: p.note,
        },
      ];
    }),
    // 見えない (RLS で place が null) 聖地は紐づけられない
    linkedPlaceIds: [
      ...new Set(dossier.placeCandidates.flatMap((p) => (p.placeId && p.place ? [p.placeId] : []))),
    ],
    // 候補の確度・理由は、記事を作るとその訪問 (ArticlePlace) に引き継ぐ (#333)。同じ聖地の候補が
    // 複数あれば並びの先頭 (`linkPlaceToDossierArticles` と同じ)
    placeCertainties: dossier.placeCandidates.reduce<Record<string, PlaceVisitCertainty>>((acc, p) => {
      if (p.placeId && p.place && !(p.placeId in acc)) acc[p.placeId] = { certainty: p.certainty, certaintyNote: p.certaintyNote };
      return acc;
    }, {}),
    droppedByClearance: dropped.size,
  };
}

/**
 * TikTok の短縮 URL (vt.tiktok.com/...) を `/video/<id>` 入りの実 URL に解決する。
 * サイトの埋め込みは video ID を要るので、短縮のままだと埋め込みにならない
 * (generate.py の resolve_tiktok と同じ)。解決できなければ null。
 */
export async function resolveTiktokUrl(url: string): Promise<string | null> {
  if (url.includes("/video/")) return url.split("?")[0];
  try {
    const res = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const final = res.url;
    return final.includes("/video/") ? final.split("?")[0] : null;
  } catch {
    // **解決できなければ載せない。** 短縮 URL のままでは埋め込みにならず、
    // video ID が無いので次回の追記でも「既にある」と判定できず重複する
    return null;
  }
}

/** TikTok の URL をまとめて解決する。解決できなかったものは落とす (次回うまくいけば入る) */
export async function resolveTiktoks(urls: string[]): Promise<string[]> {
  const resolved = await Promise.all(urls.map((u) => resolveTiktokUrl(u)));
  return resolved.filter((u): u is string => u !== null);
}

/**
 * X レポ収集の採用 (keep) の URL。`RepoTweet` は自前の機密を持たず収集の機密に従うので、
 * 収集が本文に載せてよい上限を超えていれば空
 */
export async function loadKeptReports(tx: TransactionClient, repoCollectionId: string | null): Promise<string[]> {
  if (!repoCollectionId) return [];
  const collection = await tx.repoCollection.findUnique({ where: { id: repoCollectionId }, select: { classification: true } });
  if (collection && !PUBLISHABLE.has(collection.classification)) return [];
  const keeps = await tx.repoTweet.findMany({
    where: { collectionId: repoCollectionId, status: "keep" },
    orderBy: [{ tweetedAt: "asc" }, { id: "asc" }],
    select: { url: true },
  });
  return keeps.map((t) => t.url);
}

/** 企画に入れた X の URL を先に、採用したレポを後ろに。同じポストは 1 つ (企画の中の重複はそのまま) */
export function mergeReports(fromDossier: string[], keeps: string[]): string[] {
  const reports = [...fromDossier];
  const seen = new Set(reports.map(normalizeTweetUrl));
  for (const url of keeps) {
    const n = normalizeTweetUrl(url);
    if (seen.has(n)) continue;
    seen.add(n);
    reports.push(url);
  }
  return reports;
}

/**
 * 器 (MeetGreet / Live) の素材をまとめて用意する: ドシエ (機密の入口チェック込み)・X レポ収集の keep・
 * TikTok の解決。レポはドシエの `external_link` を先に、keep を後ろに足す (既存記事の並びを壊さず、
 * 判定済みのぶんだけ増える形)。`RepoTweet` は自前の機密を持たず収集の機密に従うので、収集が上限を
 * 超えていれば keep は落とす。
 *
 * 入力エラーは `inputError` で器ごとの型に (REST が 400 にできるように)
 */
export async function loadContainerMaterials(
  user: { id: string; role: string; clearance: string },
  input: { dossierId: string; repoCollectionId: string | null; includeKeeps: boolean },
  inputError: (message: string) => Error
): Promise<{
  dossier: { id: string; updatedAt: string; itemCount: number };
  materials: DossierMaterials;
  tiktoks: string[];
  reports: string[];
}> {
  const data = await withSession(user, async (tx) => {
    const dossier = await loadDossierForArticle(tx, input.dossierId, { withoutSkipped: true });
    // ドシエが見えないのは権限の話なので、呼び出し側が 400 にできる形で投げる
    if (!dossier) throw inputError("企画が見つかりません (権限がないか削除されています)");
    if (!PUBLISHABLE.has(dossier.classification)) {
      throw inputError(`企画が ${dossier.classification} なので記事にできません (サムネや外部リンクが公開リポジトリに載るため)`);
    }
    const keeps = input.includeKeeps ? await loadKeptReports(tx, input.repoCollectionId) : [];
    return { dossier, keeps };
  });

  const materials = shapeDossierMaterials(data.dossier);
  // TikTok は埋め込みに video ID が要るので、短縮 URL をここで解決しておく
  const tiktoks = await resolveTiktoks(materials.tiktoks);

  const reports = mergeReports(materials.reports, data.keeps);

  return {
    dossier: { id: data.dossier.id, updatedAt: data.dossier.updatedAt.toISOString(), itemCount: data.dossier.itemCount },
    materials,
    tiktoks,
    reports,
  };
}
