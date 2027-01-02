import Link from "next/link";
import type { ClearanceLevel } from "@prisma/client";
import { ArrowLeft, FileText, Hammer, MapPin } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getDossierPage } from "@/lib/domain/dossiers";
import { canEditDossier, canManageDossier } from "@/lib/auth/dossier-permissions";
import { accessibleClassifications } from "@/lib/classification";
import { ARTICLE_WORKFLOW_LABELS as L, formatDate } from "@/lib/utils";
import { getR2PublicUrl } from "@/lib/r2";
import { deriveAssetPlaceSuggestions, toDossierRows } from "@/lib/domain/dossier-view";
import { toVisibleCandidate } from "@/lib/domain/place-candidate-location";
import { DossierItemRow } from "@/app/(main)/dossiers/[id]/item-row";
import { DossierHeader } from "@/app/(main)/dossiers/[id]/dossier-header";
import { ReplacedNote } from "@/components/replaced-photo";
import { ExternalLinkForm } from "@/app/(main)/dossiers/[id]/external-link-form";
import { PlaceCandidateList } from "@/app/(main)/dossiers/[id]/place-candidate-list";
import { ExternalImageForm } from "@/app/(main)/dossiers/[id]/external-image-form";

interface DossierDetailProps {
  params: Promise<{ dossierId: string }>;
}

/**
 * 企画の素材の整理 (旧 `/dossiers/[id]`)。アイテムの並べ替え・メモ・削除、外部リンク・画像、場所候補、
 * 企画の名前・共有設定・削除はここで行う。記事を書くのは作業台 (`/studio/[dossierId]`)。
 * 作業台を編集できない人 (閲覧だけ) も、企画の中身はここで見る。
 */
export default async function DossierDetailPage({ params }: DossierDetailProps) {
  const { dossierId: id } = await params;
  const session = await auth();
  if (!session?.user) notFound();

  // 画像・動画に坂井新奈が出ているか (#261)。おでかけ記事の関連メディアを分ける印で、付け外しは admin / member
  const canMarkNina = session.user.role === "admin" || session.user.role === "member";
  // 種類・本体・出演を 1 本のトランザクションで読む (DB が混んでいても接続待ちが重ならない)
  const page = await getDossierPage(session.user, id, { withNinaMedia: canMarkNina });
  if (!page) notFound();
  // クリップのプールは専用画面で扱う (#41)。ここで開くと削除・共有設定のボタンが出てしまう
  if (page.kind === "clips") redirect("/clips");
  const { dossier, ninaMedia, replaced } = page;

  const editable = canEditDossier(session.user, dossier);
  const manageable = canManageDossier(session.user, dossier);
  // 記事の入口は種類によらず共通。見えない器は記事画面側で拒否する。
  const canMakeArticle = dossier.kind === "general";
  const placeSuggestions = deriveAssetPlaceSuggestions(dossier.items, dossier.placeCandidates);
  const rows = toDossierRows(dossier.items);

  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex items-center gap-3 text-xs">
        <Link href="/studio" className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-600">
          <ArrowLeft size={14} /> 作業台の一覧へ
        </Link>
        {canMakeArticle && editable && (
          <Link href={`/studio/${dossier.id}`} className="inline-flex items-center gap-1 text-indigo-700 hover:underline">
            <Hammer size={14} /> この企画の作業台へ戻る
          </Link>
        )}
      </div>

      <DossierHeader
        dossier={{
          id: dossier.id,
          title: dossier.title,
          summary: dossier.summary,
          classification: dossier.classification,
          viewMode: dossier.viewMode,
          editMode: dossier.editMode,
          owner: dossier.owner,
        }}
        editable={editable}
        manageable={manageable}
      />

      {(dossier.articles.length > 0 || canMakeArticle) && (
      <div className="mt-3 flex items-center justify-end gap-3 flex-wrap">
        {dossier.articles.length > 0 && (
          <p className="mr-auto text-xs text-slate-600 flex items-center gap-1.5 flex-wrap">
            <FileText className="h-3.5 w-3.5 text-indigo-600" />
            この企画からの記事:
            {dossier.articles.map((a) => (
              <Link key={a.shortId} href={`/articles/${a.shortId}`} className="text-indigo-700 hover:underline">
                {a.title || a.path}
              </Link>
            ))}
          </p>
        )}
        {canMakeArticle && editable && (
          <Link
            href={`/studio/${dossier.id}`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            <Hammer className="h-3.5 w-3.5" />
            {L.openStudio}
          </Link>
        )}
        {canMakeArticle && !editable && (
          <Link
            href={`/dossiers/${dossier.id}/article`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800"
          >
            <FileText className="h-3.5 w-3.5" />
            {dossier.articles.length > 0 ? L.appendArticle : L.makeArticle}
          </Link>
        )}
      </div>
      )}

      <section className="mt-6">
        <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2 flex items-center gap-1">
          <MapPin className="h-3.5 w-3.5" /> 場所候補
        </h2>
        <PlaceCandidateList
          dossierId={dossier.id}
          candidates={dossier.placeCandidates.map(toVisibleCandidate)}
          suggestions={placeSuggestions}
          hasArticles={dossier.articles.length > 0}
          editable={editable}
          classifications={
            // 公開範囲を変えられるのは admin / member だけ (promotePlaceCandidate と同じ判定)
            session.user.role === "admin" || session.user.role === "member"
              ? accessibleClassifications(session.user.clearance as ClearanceLevel)
              : []
          }
        />
      </section>

      <section className="mt-6">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">アイテム ({dossier.items.length})</h2>
          {editable && (
            <div className="flex items-center gap-3">
              <ExternalLinkForm dossierId={dossier.id} />
              <ExternalImageForm dossierId={dossier.id} />
            </div>
          )}
        </div>

        {dossier.items.length === 0 ? (
          <div className="bg-white border border-dashed border-slate-300 rounded-lg p-6 text-center">
            <p className="text-sm text-slate-500">
              アイテムはまだありません。検索結果やアセット詳細から追加できます。
            </p>
            <Link href="/search" className="mt-2 inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline">
              検索ページへ →
            </Link>
          </div>
        ) : (
          <ul className="space-y-3">
            {rows.map(({ item, body, talk }, idx) => (
              <li key={item.id}>
                <DossierItemRow
                  dossierId={dossier.id}
                  item={
                    item.kind === "external_image"
                      ? {
                          ...item,
                          externalImageUrl: item.externalImageKey
                            ? getR2PublicUrl(item.externalImageKey)
                            : null,
                          externalImageThumbnailUrl: item.externalImageThumbKey
                            ? getR2PublicUrl(item.externalImageThumbKey)
                            : null,
                        }
                      : item
                  }
                  body={body}
                  talk={talk}
                  editable={editable}
                  isFirst={idx === 0}
                  isLast={idx === dossier.items.length - 1}
                  orderedIds={dossier.items.map((i) => i.id)}
                  indexInList={idx}
                  ninaAppearance={item.asset ? ninaMedia.get(item.asset.id) : undefined}
                />
                {item.asset && replaced.has(item.asset.id) && <ReplacedNote now={replaced.get(item.asset.id)!} className="mt-1 px-1" />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="mt-8 text-[0.72rem] text-slate-400">
        最終更新 {formatDate(dossier.updatedAt, true)}
      </p>
    </div>
  );
}
