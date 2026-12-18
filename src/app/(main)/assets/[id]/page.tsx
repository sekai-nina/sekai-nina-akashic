import { withClearance, withSession } from "@/lib/db";
import { auth } from "@/lib/auth";
import { listDossiersContainingAsset, listEditableDossiers } from "@/lib/domain/dossiers";
import { listArticlesForPicker, listArticleReferencesForAsset } from "@/lib/domain/articles";
import { excerptOf, listClipsForAsset } from "@/lib/domain/clips";
import { AddToDossier } from "@/components/add-to-dossier";
import { AddToArticle } from "@/components/add-to-article";
import { SendToStudio } from "@/components/send-to-studio";
import { ClipButton } from "@/components/clip-dialog";
import { findMaterialClipProgressForAsset } from "@/lib/domain/material-clip-progress";
import { MaterialClipPanel } from "./material-clip-panel";
import { AssetReferencesPanel } from "./references-panel";
import {
  addEntityToAsset,
  addAssetText,
  addSourceRecord,
  addAssetRelation,
} from "@/lib/actions";
import {
  ASSET_KIND_LABELS,
  ASSET_STATUS_LABELS,
  TRUST_LEVEL_LABELS,
  ENTITY_TYPE_LABELS,
  RELATION_TYPE_LABELS,
  formatDate,
} from "@/lib/utils";
import { getAssetRelations, getAssetGraph } from "@/lib/domain/relations";
import { getClipMedia } from "@/lib/domain/nina-appearance";
import { transcribeBlockedReason } from "@/lib/domain/transcribe";
import { getOcrStates, ocrBlockedReason } from "@/lib/domain/ocr";
import { getNinaTerms } from "@/lib/domain/coverage-items";
import type { ClearanceLevel } from "@prisma/client";
import { SubmitButton } from "@/components/submit-button";
import { BackButton } from "@/components/back-button";
import { StatusWorkflow } from "./status-workflow";
import { NinaAppearancePanel } from "./nina-appearance-panel";
import { FacesPanel } from "./faces-panel";
import { getCachedEntityList } from "@/lib/cache";
import { listAssetFaces } from "@/lib/domain/face-review";
import { TranscribePanel } from "./transcribe-panel";
import { OcrPanel } from "./ocr-panel";
import { ninaAppearanceOf } from "@/lib/nina";
import { NinaHighlightBanner } from "./nina-highlight-banner";
import { CopySourceRef } from "./copy-source-ref";
import { AnniversaryLink } from "./anniversary-link";
import { listAnniversariesForAsset } from "@/lib/domain/anniversaries";
import { MeetGreetPreviewButton } from "./meetgreet-preview-button";
import { listPreviewTargets } from "@/lib/domain/meetgreet-preview";
import { ParentAssets, ChildAssets } from "./related-assets";
import { SubGraph } from "./sub-graph";
import { TextsSection, type TextRange } from "./texts-section";
import Link from "next/link";
import { notFound } from "next/navigation";
import { entityClearanceWhere } from "@/lib/domain/entities";
import { SCENE_LABELS } from "@/lib/video-scenes/labels";


function RichTextContent({
  content,
  embeddedImages,
}: {
  content: string;
  embeddedImages: Record<string, { thumbnailUrl: string | null; title: string }>;
}) {
  const parts = content.split(/(\{\{IMG:[a-zA-Z0-9_-]+\}\})/);
  return (
    <div className="text-sm text-slate-700 whitespace-pre-wrap">
      {parts.map((part, i) => {
        const match = part.match(/^\{\{IMG:([a-zA-Z0-9_-]+)\}\}$/);
        if (match) {
          const assetId = match[1];
          const img = embeddedImages[assetId];
          if (img?.thumbnailUrl) {
            return (
              <Link key={i} href={`/assets/${assetId}`} className="block my-2">
                <img
                  src={img.thumbnailUrl}
                  alt={img.title || ""}
                  className="max-w-full rounded-lg border border-slate-200 hover:opacity-90 transition-opacity"
                  loading="lazy"
                />
              </Link>
            );
          }
          return null;
        }
        return <span key={i}>{part}</span>;
      })}
    </div>
  );
}

const TEXT_TYPE_LABELS: Record<string, string> = {
  title: "タイトル",
  body: "本文",
  description: "説明",
  message_body: "メッセージ本文",
  ocr: "OCR",
  transcript: "文字起こし",
  note: "メモ",
  extracted: "抽出テキスト",
};

const SOURCE_KIND_LABELS: Record<string, string> = {
  url: "URL",
  discord_message: "Discordメッセージ",
  drive_file: "Driveファイル",
  manual: "手動",
  other: "その他",
};


/** 一致箇所数（表示用 N）。ハイライト描画と同じ語彙・大文字小文字無視で数える。 */
function countTermMatches(contents: string[], terms: string[]): number {
  if (terms.length === 0) return 0;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(escaped.join("|"), "gi");
  let n = 0;
  for (const c of contents) n += c.match(re)?.length ?? 0;
  return n;
}

export default async function AssetDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ hl?: string; dossier?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const session = await auth();
  // middleware がログインへ飛ばすが、レンダリングはそれと競合して走る。
  // ガードしないと未認証リクエストのたびにサーバー側で例外になる
  if (!session?.user) notFound();
  const userClearance = session.user.clearance as ClearanceLevel;

  // Single withClearance call for all read queries (avoids repeated transaction overhead)
  const pageData = await withClearance(userClearance, async (tx) => {
    const [a, relationsData, graphData] = await Promise.all([
      tx.asset.findUnique({
        where: { id },
        include: {
          texts: {
            orderBy: { createdAt: "asc" },
            include: {
              revisions: {
                orderBy: { version: "desc" },
                select: { id: true, version: true, content: true, fetchedAt: true },
              },
            },
          },
          entities: {
            where: { entity: entityClearanceWhere(userClearance) },
            include: { entity: true },
            orderBy: { createdAt: "asc" },
          },
          sourceRecords: { orderBy: { createdAt: "asc" } },
        },
      }),
      getAssetRelations(id, tx),
      getAssetGraph(id, 1, tx),
    ]);

    if (!a) return null;

    // Duplicates and embedded images in the same transaction
    const duplicatesPromise = a.sha256
      ? tx.asset.findMany({
          where: { sha256: a.sha256, id: { not: id } },
          select: { id: true, title: true },
        })
      : Promise.resolve([]);

    const imgPlaceholderRegex = /\{\{IMG:([a-zA-Z0-9_-]+)\}\}/g;
    const embeddedImageIds = new Set<string>();
    for (const text of a.texts) {
      for (const match of text.content.matchAll(imgPlaceholderRegex)) {
        if (!/^\d+$/.test(match[1])) {
          embeddedImageIds.add(match[1]);
        }
      }
    }
    const embeddedImagesPromise = embeddedImageIds.size > 0
      ? tx.asset.findMany({
          where: { id: { in: [...embeddedImageIds] } },
          select: { id: true, thumbnailUrl: true, title: true },
        })
      : Promise.resolve([]);

    const [dupes, embImgs] = await Promise.all([duplicatesPromise, embeddedImagesPromise]);

    // Prev/next navigation among the same person's blog/talk entries
    let prevAsset: { id: string; title: string; canonicalDate: Date | null } | null = null;
    let nextAsset: { id: string; title: string; canonicalDate: Date | null } | null = null;
    const isBlogOrTalk =
      a.kind === "text" && (a.sourceType === "web" || a.sourceType === "import");
    const personEntityId = isBlogOrTalk
      ? a.entities.find((ae) => ae.entity.type === "person")?.entityId
      : undefined;
    if (personEntityId && a.canonicalDate) {
      const navSelect = { id: true, title: true, canonicalDate: true } as const;
      const baseWhere = {
        kind: a.kind,
        sourceType: a.sourceType,
        entities: { some: { entityId: personEntityId } },
        id: { not: a.id },
        canonicalDate: { not: null },
      } as const;
      [prevAsset, nextAsset] = await Promise.all([
        tx.asset.findFirst({
          where: { ...baseWhere, canonicalDate: { lt: a.canonicalDate } },
          orderBy: { canonicalDate: "desc" },
          select: navSelect,
        }),
        tx.asset.findFirst({
          where: { ...baseWhere, canonicalDate: { gt: a.canonicalDate } },
          orderBy: { canonicalDate: "asc" },
          select: navSelect,
        }),
      ]);
    }

    return {
      asset: a,
      relations: relationsData,
      graph: graphData,
      duplicates: dupes,
      embeddedImageAssets: embImgs,
      prevAsset,
      nextAsset,
    };
  });

  if (!pageData) notFound();
  const { asset, relations, graph, duplicates, embeddedImageAssets, prevAsset, nextAsset } = pageData;

  // 言及ハイライト。本文が新奈に言及しているアセット (他メンバーのブログなど) は既定で付ける。
  // 本人が書いたもの (author) は名前が署名などに出るだけでうるさいので、?hl=nina のときだけ
  const authoredByNina = asset.entities.some((ae) => ae.roleLabel === "author" && ae.entity.type === "person" && ae.entity.canonicalName === "坂井新奈");
  const hlNina = sp.hl === "nina" || (sp.hl !== "off" && asset.mentionsNina && !authoredByNina);

  // 素材ごとのクリップ済と、必要な場合だけ言及ハイライトを取得する。
  const isEditor = ["admin", "member"].includes(session.user.role);
  const canClip = isEditor;
  // 以下はアセット本体が引けてから、互いに依存せずに引ける。順に待つと往復が 6 段重なって
  // 1 秒近くかかっていたので、まとめて並べる (別々のトランザクションなので本当に並列に走る)
  // 編集できるドシエ (ピッカー) と、このアセットを含むドシエ (見えるもの全部)。
  // ピッカーの「追加済み」は後者のうち編集できるもの
  const editableDossiersPromise = listEditableDossiers(session.user);
  // 子アセット (雑誌のページなど) の本文。親の画面で読んでクリップできるようにする (#405)。
  // 並びは parent_child の sortOrder 順 (子アセット一覧は種類で分けて並べるので、番号はそれと一致しないことがある)
  const childOwners = relations.asSource
    .filter((r) => r.relationType === "parent_child")
    .map((r, i) => ({ id: r.target.id, title: r.target.title, thumbnailUrl: r.target.thumbnailUrl, position: i + 1 }));
  const childIds = childOwners.map((c) => c.id);
  // `?dossier=` は抜粋の追加先 (/progress/blog の「記事を作る」から来たとき, #206)。編集できるドシエだけ
  const targetDossierPromise = editableDossiersPromise.then((ds) =>
    sp.dossier ? (ds.find((d) => d.id === sp.dossier) ?? null) : null
  );
  const [
    ninaTerms,
    materialItems,
    editableDossiers,
    containingDossiers,
    assetAnniversaries,
    previewTargets,
    targetDossier,
    targetExcerptCount,
    [pickerArticles, clips, articleRefs],
    childMedia,
    childOcr,
    childTexts,
    faces,
  ] = await Promise.all([
    hlNina ? getNinaTerms(userClearance) : Promise.resolve([] as string[]),
    findMaterialClipProgressForAsset(id, userClearance),
    editableDossiersPromise,
    listDossiersContainingAsset(session.user, id),
    // このアセットから作った記念日 (あれば「登録済み」として出す)
    listAnniversariesForAsset(id, session.user.clearance),
    // ブログ / トーク (text) なら、開催予定のミーグリへの予告コーデ入力を出す (#203)
    asset.kind === "text" ? listPreviewTargets(session.user, id) : Promise.resolve(null),
    targetDossierPromise,
    targetDossierPromise.then((target) =>
      target
        ? withSession(session.user, (tx) =>
            tx.dossierItem.count({ where: { dossierId: target.id, excerpt: { not: "" } } })
          )
        : 0
    ),
    // 記事の紐づけ先候補。Article は非保護なので withClearance を通さない。
    // クリップ (#41) と「記事での参照」もここで引く
    Promise.all([
      listArticlesForPicker(),
      listClipsForAsset(session.user, [id, ...childIds]),
      listArticleReferencesForAsset(id, userClearance),
    ]),
    // 子アセット (雑誌のページ・ブログ画像) の出演。一覧から付け外しする (#377)
    getClipMedia(userClearance, relations.asSource.map((r) => r.targetId)),
    // 子アセット (画像) の OCR の状態。まだのものを選んで OCR する (#379)
    getOcrStates(userClearance, relations.asSource.map((r) => r.targetId)),
    childIds.length > 0
      ? withClearance(userClearance, (tx) =>
          tx.assetText.findMany({
            where: { assetId: { in: childIds } },
            orderBy: { createdAt: "asc" },
            select: { id: true, assetId: true, textType: true, content: true },
          })
        )
      : Promise.resolve([]),
    // 顔認識の顔 (#409)
    asset.kind === "image" || asset.kind === "video" ? listAssetFaces(userClearance, id) : Promise.resolve([]),
  ]);
  // 顔を直すときのメンバーの選択肢 (期のある人物。卒業生を含む)
  const faceMembers =
    faces.length > 0
      ? (await getCachedEntityList(userClearance as ClearanceLevel))
          .filter((e) => e.type === "person" && e.generation != null)
          .sort((a, b) => (a.generation ?? 0) - (b.generation ?? 0) || (a.reading ?? a.canonicalName).localeCompare(b.reading ?? b.canonicalName, "ja"))
          .map((e) => ({ id: e.id, name: e.canonicalName, generation: e.generation as number }))
      : [];
  const highlightCount = hlNina
    ? countTermMatches(
        // 子アセットの本文の欄 (#405) にも色を付けるので、件数にも含める
        [...asset.texts.map((t) => t.content), ...childTexts.map((t) => t.content)],
        ninaTerms
      )
    : 0;
  const containingIds = new Set(containingDossiers.map((d) => d.id));
  const dossierIdsContaining = editableDossiers.filter((d) => containingIds.has(d.id)).map((d) => d.id);

  // クリップ済みの範囲を本文上に色付けする。DossierItem は textType しか持たないので、
  // 同じ type のテキストのうち抜粋と実際に一致するものに当てる (本文が編集されて
  // 一致しなくなったものは出さず、「位置未確定」扱いにする)
  // 子アセットのクリップは、その子の本文に当てる (#405)
  const clipTexts = [
    ...asset.texts.map((t) => ({ id: t.id, assetId: asset.id, textType: t.textType, content: t.content })),
    ...childTexts,
  ];
  const clipRanges: Record<string, TextRange[]> = {};
  const locatedClipIds = new Set<string>();
  for (const c of clips) {
    const { excerptStart: start, excerptEnd: end, excerptType } = c;
    if (start == null || end == null || !excerptType) continue;
    const text = clipTexts.find(
      (t) => t.assetId === c.assetId && t.textType === excerptType && excerptOf(t.content, start, end) === c.excerpt
    );
    if (!text) continue;
    (clipRanges[text.id] ??= []).push({ id: c.id, start, end });
    locatedClipIds.add(c.id);
  }

  // 子アセットの本文を、子アセット一覧の順に並べる (同じ子のテキストは登録順のまま)
  const childOwnerById = new Map(childOwners.map((o) => [o.id, o]));
  const childTextsOrdered = childTexts
    .map((t) => ({ ...t, owner: childOwnerById.get(t.assetId)! }))
    .sort((a, b) => a.owner.position - b.owner.position);

  const isImage = asset.kind === "image";
  let previewUrl = asset.thumbnailUrl;
  if (isImage && !previewUrl) {
    if (asset.storageProvider === "gdrive" && asset.storageKey) {
      previewUrl = `/api/drive-image/${asset.storageKey}`;
    } else {
      previewUrl = asset.storageUrl;
    }
  }

  const embeddedImages: Record<string, { thumbnailUrl: string | null; title: string }> = {};
  for (const img of embeddedImageAssets) {
    embeddedImages[img.id] = { thumbnailUrl: img.thumbnailUrl, title: img.title };
  }

  const totalRelations = relations.asSource.length + relations.asTarget.length;

  return (
    <div className="max-w-6xl mx-auto">
      {targetDossier && (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-900">
          <span>
            本文を範囲選択して「<span className="font-semibold">{targetDossier.title}</span>」に抜粋を追加
          </span>
          <span className="tabular-nums text-indigo-700">抜粋 {targetExcerptCount}</span>
          <span className="ml-auto flex items-center gap-2">
            <Link href={`/dossiers/${targetDossier.id}`} className="underline underline-offset-2 hover:text-indigo-700">
              企画
            </Link>
            <Link
              href={`/dossiers/${targetDossier.id}/article`}
              className="inline-flex items-center h-7 px-2.5 rounded-md bg-indigo-600 text-white hover:bg-indigo-700"
            >
              記事にする →
            </Link>
          </span>
        </div>
      )}
      {asset.kind === "video" && asset.storageProvider === "gdrive" && asset.storageKey && (
        <Link href={`/video-scenes/${asset.id}`} className="mb-4 block rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm font-medium text-sky-800">
          {SCENE_LABELS.title} → 元動画・スクショ・切り抜きから選ぶ
        </Link>
      )}
      {(prevAsset || nextAsset) && (
        <nav className="mb-3 flex items-stretch gap-2 text-xs">
          {prevAsset ? (
            <Link
              href={`/assets/${prevAsset.id}`}
              className="flex-1 min-w-0 flex items-center gap-2 bg-white border border-slate-200 hover:border-indigo-300 rounded-lg px-3 py-2 transition-colors"
            >
              <span className="text-slate-400 shrink-0">←</span>
              <div className="min-w-0">
                <div className="text-[10px] text-slate-400">
                  前: {prevAsset.canonicalDate ? formatDate(prevAsset.canonicalDate) : ""}
                </div>
                <div className="truncate text-slate-700">{prevAsset.title || "(無題)"}</div>
              </div>
            </Link>
          ) : (
            <div className="flex-1" />
          )}
          {nextAsset ? (
            <Link
              href={`/assets/${nextAsset.id}`}
              className="flex-1 min-w-0 flex items-center gap-2 bg-white border border-slate-200 hover:border-indigo-300 rounded-lg px-3 py-2 text-right transition-colors"
            >
              <div className="min-w-0 ml-auto">
                <div className="text-[10px] text-slate-400">
                  次: {nextAsset.canonicalDate ? formatDate(nextAsset.canonicalDate) : ""}
                </div>
                <div className="truncate text-slate-700">{nextAsset.title || "(無題)"}</div>
              </div>
              <span className="text-slate-400 shrink-0">→</span>
            </Link>
          ) : (
            <div className="flex-1" />
          )}
        </nav>
      )}

      {/* ===== Header (full width) ===== */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <div className="mb-2"><BackButton /></div>
          <h1 className="text-2xl font-bold text-slate-900 break-words">{asset.title || "(無題)"}</h1>
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            <span className="inline-flex items-center px-2.5 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-700">
              {ASSET_KIND_LABELS[asset.kind] ?? asset.kind}
            </span>
            <span className={`inline-flex items-center px-2.5 py-0.5 rounded text-xs font-medium ${{
              inbox: "bg-yellow-100 text-yellow-800",
              triaging: "bg-blue-100 text-blue-800",
              organized: "bg-green-100 text-green-800",
              archived: "bg-slate-100 text-slate-600",
            }[asset.status] ?? "bg-slate-100 text-slate-600"}`}>
              {ASSET_STATUS_LABELS[asset.status] ?? asset.status}
            </span>
            <span className="text-xs text-slate-400">登録: {formatDate(asset.createdAt)}</span>
            {asset.canonicalDate && (
              <span className="text-xs text-slate-400">日付: {formatDate(asset.canonicalDate)}</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 items-center sm:shrink-0 sm:flex-nowrap">
          <AddToDossier
            assetId={asset.id}
            dossiers={editableDossiers}
            defaultCaption={asset.title || ""}
            alreadyAdded={dossierIdsContaining}
            // 追加済みは初回だけ state に取り込むので、パネルや抜粋から増減したら作り直す
            key={dossierIdsContaining.join(",")}
            allowRemove
            variant="button"
          />
          <AddToArticle
            assetId={asset.id}
            articles={pickerArticles}
            defaultLabel={asset.title || ""}
            variant="button"
          />
          {canClip && <ClipButton assetId={asset.id} hasTexts={asset.texts.length > 0} />}
          {/* 最後に開いた記事の作業台 (/studio) の企画へ素材として送る。編集できる人だけ */}
          {isEditor && <SendToStudio assetId={asset.id} caption={asset.title || ""} variant="button" />}
          <CopySourceRef
            assetId={asset.id}
            title={asset.title || "(無題)"}
            canonicalDate={asset.canonicalDate?.toISOString() ?? null}
          />
          <AnniversaryLink assetId={asset.id} existing={assetAnniversaries} />
          {previewTargets && <MeetGreetPreviewButton assetId={asset.id} targets={previewTargets} />}
          <Link
            href={`/assets/${id}/edit`}
            className="border border-slate-300 text-slate-700 px-3 py-1.5 rounded text-sm hover:bg-slate-50 transition-colors"
          >
            編集
          </Link>
        </div>
      </div>

      {/* 言及ハイライトバナー（?hl=nina）: 件数表示＋最初の <mark> へスクロール */}
      {hlNina && <NinaHighlightBanner count={highlightCount} />}

      {/* Duplicate warning */}
      {duplicates.length > 0 && (
        <div className="mt-4 bg-yellow-50 border border-yellow-300 rounded-lg p-3 text-sm text-yellow-800">
          <strong>重複の可能性:</strong> 同じファイルが他のアセットにも存在します。
          {duplicates.map((d) => (
            <span key={d.id}>{" "}
              <Link href={`/assets/${d.id}`} className="underline hover:text-yellow-900">{d.title || "(無題)"}</Link>
            </span>
          ))}
        </div>
      )}

      {/* ===== Two-column body ===== */}
      <div className="mt-6 grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* === Left column (2/3) === */}
        <div className="lg:col-span-2 space-y-6">

          {/* Hero image preview */}
          {previewUrl && (
            <div className="relative bg-slate-50 border border-slate-200 rounded-xl p-6 flex justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewUrl}
                alt={asset.title || "プレビュー"}
                className="max-h-[560px] max-w-full object-contain rounded-lg"
              />
              {asset.storageUrl && (
                <a
                  href={asset.storageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="absolute bottom-3 right-3 text-xs bg-white/80 backdrop-blur text-slate-600 px-2.5 py-1 rounded-md hover:bg-white transition-colors border border-slate-200"
                >
                  オリジナルを開く →
                </a>
              )}
            </div>
          )}

          {/* Texts */}
          {asset.texts.length > 0 && (
            <>
              <TextsSection
                assetId={asset.id}
                assetTitle={asset.title || "(無題)"}
                texts={asset.texts.map((t) => ({ id: t.id, textType: t.textType, content: t.content }))}
                embeddedImages={embeddedImages}
                editableDossiers={editableDossiers}
                articles={pickerArticles}
                canClip={canClip}
                clipRanges={clipRanges}
                highlightTerms={hlNina ? ninaTerms : []}
                targetDossier={targetDossier}
                revisions={Object.fromEntries(
                  asset.texts
                    .filter((t) => t.revisions.length > 1)
                    .map((t) => [t.id, t.revisions.map((r) => ({ ...r, fetchedAt: r.fetchedAt.toISOString() }))])
                )}
              />
              <div className="bg-white border border-slate-200 rounded-lg p-5 mt-4">
                <details className="border border-slate-200 rounded p-3">
                  <summary className="text-sm text-slate-600 cursor-pointer hover:text-slate-800">テキストを追加</summary>
                  <form action={addAssetText.bind(null, id)} className="mt-3 space-y-3">
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">テキストタイプ</label>
                      <select name="textType" className="border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                        {Object.entries(TEXT_TYPE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">内容 <span className="text-red-500">*</span></label>
                      <textarea name="content" rows={4} required className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                    <SubmitButton className="bg-teal-600 text-white px-3 py-1 rounded text-sm hover:bg-teal-700 transition-colors">追加</SubmitButton>
                  </form>
                </details>
              </div>
            </>
          )}

          {/* 子アセットの本文 (#405): 雑誌などは OCR が子 (ページ) 側にあるので、親から読んで
              そのままクリップ・引用できるようにする。宛先は選択したテキストの子アセット */}
          {childTextsOrdered.length > 0 && (
            <TextsSection
              assetId={asset.id}
              assetTitle={asset.title || "(無題)"}
              heading={`子アセットの本文 (${new Set(childTextsOrdered.map((t) => t.assetId)).size})`}
              texts={childTextsOrdered.map((t) => ({
                id: t.id,
                textType: t.textType,
                content: t.content,
                owner: t.owner,
              }))}
              embeddedImages={{}}
              editableDossiers={editableDossiers}
              articles={pickerArticles}
              canClip={canClip}
              clipRanges={clipRanges}
              highlightTerms={hlNina ? ninaTerms : []}
              targetDossier={targetDossier}
            />
          )}

          {/* Relations + Graph */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">
              リレーション
              {totalRelations > 0 && <span className="text-slate-400 font-normal ml-1 normal-case">({totalRelations})</span>}
            </h2>

            {/* Parent assets (inline) */}
            {relations.asTarget.length > 0 && (
              <div className="mb-4">
                <p className="text-xs text-slate-400 mb-2">親アセット</p>
                <ParentAssets
                  relations={relations.asTarget.map((r) => ({
                    id: r.id, relationType: r.relationType, sortOrder: r.sortOrder, asset: r.source,
                  }))}
                  currentAssetId={id}
                  embedded
                />
              </div>
            )}

            {/* Child assets (inline) */}
            {relations.asSource.length > 0 && (
              <div className="mb-4">
                <p className="text-xs text-slate-400 mb-2">子・関連アセット</p>
                <ChildAssets
                  relations={relations.asSource.map((r) => ({
                    id: r.id, relationType: r.relationType, sortOrder: r.sortOrder, asset: r.target,
                  }))}
                  currentAssetId={id}
                  ninaStates={Object.fromEntries(
                    [...childMedia].map(([childId, m]) => [childId, { appearance: m.appearance, author: m.author }])
                  )}
                  ocrStates={Object.fromEntries(childOcr)}
                  editable={isEditor}
                  embedded
                />
              </div>
            )}

            {totalRelations === 0 && (
              <p className="text-sm text-slate-400 mb-3">リレーションなし</p>
            )}

            {/* Subgraph */}
            {graph.nodes.length > 1 && (
              <div className="mt-3 pt-3 border-t border-slate-100">
                <SubGraph
                  nodes={graph.nodes.map((n) => ({
                    id: n.id, label: n.title, kind: n.kind, thumbnailUrl: n.thumbnailUrl, isCurrent: n.id === id,
                  }))}
                  edges={graph.edges.map((e) => ({ from: e.source, to: e.target, relationType: e.relationType }))}
                />
                <div className="mt-2 text-right">
                  <Link href="/graph" className="text-xs text-blue-600 hover:text-blue-800 hover:underline">全体グラフで見る →</Link>
                </div>
              </div>
            )}

            <details className="border border-slate-200 rounded p-3 mt-3">
              <summary className="text-sm text-slate-600 cursor-pointer hover:text-slate-800">リレーションを追加</summary>
              <form action={addAssetRelation.bind(null, id)} className="mt-3 flex flex-wrap gap-3 items-end">
                <div className="flex-1 min-w-[200px]">
                  <label className="block text-xs text-slate-500 mb-1">対象アセットID <span className="text-red-500">*</span></label>
                  <input type="text" name="targetId" required className="w-full border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono" placeholder="cuid..." />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">種別</label>
                  <select name="relationType" className="border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                    {Object.entries(RELATION_TYPE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </div>
                <SubmitButton className="bg-blue-600 text-white px-3 py-1 rounded text-sm hover:bg-blue-700 transition-colors">追加</SubmitButton>
              </form>
            </details>
          </div>

          {/* Source Records */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">出典記録</h2>
            {asset.sourceRecords.length === 0 ? (
              <p className="text-sm text-slate-400 mb-3">出典記録なし</p>
            ) : (
              <ul className="space-y-3 mb-4">
                {asset.sourceRecords.map((src) => (
                  <li key={src.id} className="border border-slate-100 rounded-lg p-3 text-sm">
                    <div className="mb-1">
                      <span className="text-xs font-medium bg-orange-100 text-orange-700 px-2 py-0.5 rounded">
                        {SOURCE_KIND_LABELS[src.sourceKind] ?? src.sourceKind}
                      </span>
                    </div>
                    <p className="font-medium text-slate-800">{src.title || "(タイトルなし)"}</p>
                    {src.url && (
                      <a href={src.url} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 hover:underline break-all">{src.url}</a>
                    )}
                    <div className="text-xs text-slate-400 mt-1 flex gap-3">
                      {src.publisher && <span>{src.publisher}</span>}
                      {src.publishedAt && <span>{formatDate(src.publishedAt, true)}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <details className="border border-slate-200 rounded p-3">
              <summary className="text-sm text-slate-600 cursor-pointer hover:text-slate-800">出典を追加</summary>
              <form action={addSourceRecord.bind(null, id)} className="mt-3 space-y-3">
                <div className="flex flex-wrap gap-3">
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">種別</label>
                    <select name="sourceKind" className="border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                      {Object.entries(SOURCE_KIND_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </div>
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-xs text-slate-500 mb-1">タイトル</label>
                    <input type="text" name="sourceTitle" className="w-full border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">URL</label>
                  <input type="url" name="sourceUrl" className="w-full border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" placeholder="https://..." />
                </div>
                <div className="flex flex-wrap gap-3">
                  <div className="flex-1 min-w-[140px]">
                    <label className="block text-xs text-slate-500 mb-1">発行者</label>
                    <input type="text" name="publisher" className="w-full border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">発行日</label>
                    <input type="date" name="publishedAt" className="border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                </div>
                <SubmitButton className="bg-orange-600 text-white px-3 py-1 rounded text-sm hover:bg-orange-700 transition-colors">追加</SubmitButton>
              </form>
            </details>
          </div>

          {/* Add text form (when no texts exist) */}
          {asset.texts.length === 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">テキスト</h2>
              <p className="text-sm text-slate-400 mb-3">テキストなし</p>
              <details className="border border-slate-200 rounded p-3">
                <summary className="text-sm text-slate-600 cursor-pointer hover:text-slate-800">テキストを追加</summary>
                <form action={addAssetText.bind(null, id)} className="mt-3 space-y-3">
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">テキストタイプ</label>
                    <select name="textType" className="border border-slate-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                      {Object.entries(TEXT_TYPE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">内容 <span className="text-red-500">*</span></label>
                    <textarea name="content" rows={4} required className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <SubmitButton className="bg-teal-600 text-white px-3 py-1 rounded text-sm hover:bg-teal-700 transition-colors">追加</SubmitButton>
                </form>
              </details>
            </div>
          )}
        </div>

        {/* === Right column (sidebar 1/3) === */}
        <div className="space-y-5">

          {/* Status */}
          <StatusWorkflow assetId={id} initialStatus={asset.status} />
          <NinaAppearancePanel assetId={asset.id} initial={ninaAppearanceOf(asset)} editable={isEditor} />
          {faces.length > 0 && (
            <FacesPanel
              assetId={asset.kind === "video" && asset.storageProvider === "gdrive" && asset.storageKey ? asset.id : undefined}
              faces={faces}
              imageUrl={asset.thumbnailUrl}
              members={faceMembers}
              editable={isEditor}
            />
          )}
          {isEditor && (asset.kind === "audio" || asset.kind === "video") && (
            <TranscribePanel
              assetId={asset.id}
              transcribedAt={asset.transcribedAt}
              transcribeError={asset.transcribeError}
              hasTranscript={asset.texts.some((t) => t.textType === "transcript")}
              blockedReason={transcribeBlockedReason(asset)}
            />
          )}
          {isEditor && asset.kind === "image" && (
            <OcrPanel
              assetId={asset.id}
              ocrAt={asset.ocrAt}
              ocrError={asset.ocrError}
              ocrRequestedAt={asset.ocrRequestedAt}
              hasOcr={asset.texts.some((t) => t.textType === "ocr")}
              blockedReason={ocrBlockedReason(asset)}
            />
          )}

          {/* 記事での参照 + 含まれているドシエ + クリップ (#41): 「ここはもう記事に書いた / 取ってある」を見せる */}
          <MaterialClipPanel items={materialItems} editable={isEditor} />
          {(articleRefs.length > 0 || containingDossiers.length > 0 || clips.length > 0) && (
            <AssetReferencesPanel
              assetId={asset.id}
              references={articleRefs}
              dossiers={containingDossiers.map((d) => ({
                id: d.id,
                title: d.title,
                itemCount: d.itemCount,
                canRemove: dossierIdsContaining.includes(d.id),
              }))}
              clips={clips.map((c) => ({
                id: c.id,
                // 子アセットのクリップ (#405) はどの子のものかを出す
                owner: c.assetId === asset.id ? null : (childOwnerById.get(c.assetId!) ?? null),
                note: c.note,
                excerpt: c.excerpt,
                located: locatedClipIds.has(c.id),
                createdAt: c.createdAt.toISOString(),
                createdBy: c.createdBy?.name ?? null,
              }))}
              canEdit={canClip}
            />
          )}

          {/* Metadata */}
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">メタデータ</h2>
            <dl className="space-y-2.5 text-sm">
              <div>
                <dt className="text-xs text-slate-400">信頼度</dt>
                <dd className="text-slate-800 font-medium">{TRUST_LEVEL_LABELS[asset.trustLevel] ?? asset.trustLevel}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">ソース種別</dt>
                <dd className="text-slate-800">{asset.sourceType}</dd>
              </div>
              {asset.storageProvider && asset.storageProvider !== "local_none" && (
                <div>
                  <dt className="text-xs text-slate-400">プロバイダー</dt>
                  <dd className="text-slate-800">{asset.storageProvider}</dd>
                </div>
              )}
              {asset.originalFilename && (
                <div>
                  <dt className="text-xs text-slate-400">ファイル名</dt>
                  <dd className="text-slate-800 truncate">{asset.originalFilename}</dd>
                </div>
              )}
              {asset.mimeType && (
                <div>
                  <dt className="text-xs text-slate-400">MIMEタイプ</dt>
                  <dd className="text-slate-800">{asset.mimeType}</dd>
                </div>
              )}
              {asset.fileSize != null && (
                <div>
                  <dt className="text-xs text-slate-400">サイズ</dt>
                  <dd className="text-slate-800">{asset.fileSize.toLocaleString()} bytes</dd>
                </div>
              )}
              {asset.sha256 && (
                <div>
                  <dt className="text-xs text-slate-400">SHA256</dt>
                  <dd className="text-slate-800 font-mono text-[10px] break-all leading-relaxed">{asset.sha256}</dd>
                </div>
              )}
            </dl>
            {asset.description && (
              <div className="mt-3 pt-3 border-t border-slate-100">
                <p className="text-xs text-slate-400 mb-1">説明</p>
                <p className="text-sm text-slate-700 whitespace-pre-wrap">{asset.description}</p>
              </div>
            )}
            {!isImage && asset.storageUrl && (
              <div className="mt-3 pt-3 border-t border-slate-100">
                <a href={asset.storageUrl} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-600 hover:text-blue-800 underline break-all">
                  ファイルを開く →
                </a>
              </div>
            )}
          </div>

          {/* Entities */}
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">エンティティ</h2>
            {asset.entities.length === 0 ? (
              <p className="text-sm text-slate-400 mb-3">エンティティなし</p>
            ) : (
              <ul className="space-y-2 mb-3">
                {asset.entities.map((ae) => (
                  <li key={ae.entityId} className="flex items-center gap-2 text-sm">
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-100 text-purple-800">
                      {ENTITY_TYPE_LABELS[ae.entity.type] ?? ae.entity.type}
                    </span>
                    <span className="text-slate-800 font-medium text-xs">{ae.entity.canonicalName}</span>
                    {ae.roleLabel && <span className="text-slate-400 text-[10px]">({ae.roleLabel})</span>}
                  </li>
                ))}
              </ul>
            )}
            <details className="border border-slate-200 rounded p-2.5">
              <summary className="text-xs text-slate-600 cursor-pointer hover:text-slate-800">エンティティを追加</summary>
              <form action={addEntityToAsset.bind(null, id)} className="mt-2 space-y-2">
                <div className="flex gap-2">
                  <select name="entityType" className="border border-slate-300 rounded px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500">
                    {Object.entries(ENTITY_TYPE_LABELS)
                      .filter(([v]) => v !== "place")
                      .map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  <input type="text" name="canonicalName" required className="flex-1 min-w-0 border border-slate-300 rounded px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500" placeholder="正規名" />
                </div>
                <div className="flex gap-2 items-center">
                  <input type="text" name="roleLabel" className="flex-1 border border-slate-300 rounded px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500" placeholder="役割ラベル" />
                  <SubmitButton className="bg-purple-600 text-white px-2.5 py-1 rounded text-xs hover:bg-purple-700 transition-colors">追加</SubmitButton>
                </div>
              </form>
            </details>
          </div>

        </div>
      </div>
    </div>
  );
}
