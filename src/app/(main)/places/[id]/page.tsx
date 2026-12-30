import { auth } from "@/lib/auth";
import { getPlaceById } from "@/lib/domain/places";
import { withClearance } from "@/lib/db";
import { updatePlaceAction, deletePlaceAction } from "@/lib/actions";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ExternalLink, Trash2 } from "lucide-react";
import { SubmitButton } from "@/components/submit-button";
import { ASSET_KIND_LABELS, PLACE_CERTAINTY_HINTS, PLACE_CERTAINTY_LABELS, PLACE_CLASSIFICATION_LABELS, PLACE_KIND_LABELS, formatDate } from "@/lib/utils";
import type { ClearanceLevel, PlaceKind } from "@prisma/client";
import { accessibleClassifications } from "@/lib/classification";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { listArticlesForPlace } from "@/lib/domain/article-places";
import { lastTakedown } from "@/lib/domain/place-takedown";
import { listDossiersForPlace } from "@/lib/domain/dossiers";
import { PlaceSaveForm } from "./place-save-form";
import { PlaceDetailMap } from "./place-detail-map";
import { listAreaHints } from "@/lib/domain/places";
import { PageBackLink } from "@/components/page-back-link";

export default async function PlaceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await auth();
  if (!session?.user) notFound();

  const { id } = await params;
  const place = await getPlaceById(id, session.user.clearance);
  if (!place) notFound();

  const canEdit = ["admin", "member"].includes(session.user.role);
  const published = isPublishablePlace(place);

  // 互いに依存しないので並べて引く (順に待つとページを開くのに 1 秒以上かかっていた)
  const [linkedAssets, linkedArticles, linkedDossiers, areaHints, takedown] = await Promise.all([
    // Get linked assets via AssetEntity
    withClearance(session.user.clearance, (tx) =>
      tx.assetEntity.findMany({
        where: { entityId: place.entityId },
        include: { asset: { select: { id: true, title: true, kind: true, canonicalDate: true, thumbnailUrl: true } } },
        orderBy: { createdAt: "desc" },
        take: 50,
      })
    ) as Promise<Array<{ id: string; createdAt: Date; asset: { id: string; title: string; kind: string; canonicalDate: Date | null; thumbnailUrl: string | null } }>>,
    listArticlesForPlace(place.id, session.user.clearance),
    listDossiersForPlace(session.user, place.id),
    canEdit ? listAreaHints(session.user.clearance) : Promise.resolve([]),
    published ? null : lastTakedown(place.id),
  ]);

  // 公開サイトの聖地マップに出るのは、公開中の記事につながっている聖地だけ
  const siteArticles = published ? linkedArticles.filter((a) => !a.draft && a.githubSha) : [];

  return (
    <div className="max-w-4xl mx-auto">
      {/* Header */}
      <div className="mb-6">
        <PageBackLink
          href="/places"
          className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700 mb-3"
        >
          <ArrowLeft className="h-4 w-4" />
          聖地一覧に戻る
        </PageBackLink>
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              {place.entity.canonicalName}
            </h1>
            {place.entity.description && (
              <p className="text-slate-600 mt-1">{place.entity.description}</p>
            )}
          </div>
          {place.googleMapsUrl && (
            <a
              href={place.googleMapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-green-700 bg-green-50 hover:bg-green-100 rounded-full transition-colors"
            >
              <ExternalLink className="h-4 w-4" />
              Google Maps
            </a>
          )}
        </div>
      </div>

      {takedown && <TakedownNotice {...takedown} />}

      {/* Map */}
      <div className="mb-6">
        <PlaceDetailMap
          lat={place.latitude}
          lng={place.longitude}
          label={place.entity.canonicalName}
        />
      </div>

      {/* Info */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <h3 className="text-xs font-medium text-slate-500 uppercase mb-2">座標</h3>
          <p className="text-sm text-slate-900 font-mono">
            {place.latitude.toFixed(6)}, {place.longitude.toFixed(6)}
          </p>
        </div>
        {place.address && (
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <h3 className="text-xs font-medium text-slate-500 uppercase mb-2">住所</h3>
            <p className="text-sm text-slate-900">{place.address}</p>
          </div>
        )}
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <h3 className="text-xs font-medium text-slate-500 uppercase mb-2">エリア</h3>
          <p className="text-sm text-slate-900">
            {place.area ?? <span className="text-slate-400">未設定</span>}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <h3 className="text-xs font-medium text-slate-500 uppercase mb-2">クリアランス</h3>
          <p className="text-sm text-slate-900">{PLACE_CLASSIFICATION_LABELS[place.classification]}</p>
          {!published && (
            <p className="text-xs text-amber-700 mt-1">
              公開サイトの聖地マップにも、記事の locations にも出ません。紐づけは akashic の中だけに残ります
            </p>
          )}
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <h3 className="text-xs font-medium text-slate-500 uppercase mb-2">種類</h3>
          <p className="text-sm text-slate-900">
            {place.kind ? PLACE_KIND_LABELS[place.kind] : <span className="text-slate-400">未設定</span>}
          </p>
        </div>
      </div>

      {/* Linked Articles (#283) */}
      <div className="mb-8">
        <h2 className="text-lg font-semibold text-slate-900 mb-3">紐付き記事 ({linkedArticles.length})</h2>
        {linkedArticles.length === 0 ? (
          <p className="text-sm text-slate-400">紐付き記事はまだありません（記事の編集画面で付けます）</p>
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
            {linkedArticles.map((a) => (
              <Link
                key={a.shortId}
                href={`/articles/${a.shortId}`}
                className="flex items-baseline gap-3 px-4 py-2.5 hover:bg-slate-50 transition-colors"
              >
                <span className="text-sm text-slate-900 truncate flex-1">{a.title || "(無題)"}</span>
                {a.draft && <span className="text-xs text-slate-400 shrink-0">下書き</span>}
                {a.certainty === "likely" && (
                  <span
                    className="text-[0.72rem] shrink-0 px-1.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300"
                    title={a.certaintyNote || PLACE_CERTAINTY_HINTS.likely}
                  >
                    {PLACE_CERTAINTY_LABELS.likely}
                  </span>
                )}
                <span className="text-xs text-slate-400 shrink-0">
                  {a.dateDisplay ?? (a.date ? formatDate(a.date) : "")}
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>

      {/* Linked Dossiers (場所候補に入っている企画) */}
      <div className="mb-8">
        <h2 className="text-lg font-semibold text-slate-900 mb-3">紐付き企画 ({linkedDossiers.length})</h2>
        {linkedDossiers.length === 0 ? (
          <p className="text-sm text-slate-400">この聖地を場所候補に入れている企画はありません</p>
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
            {linkedDossiers.map((d) => (
              <Link
                key={d.id}
                href={`/studio/${d.id}`}
                className="flex items-baseline gap-3 px-4 py-2.5 hover:bg-slate-50 transition-colors"
              >
                <span className="text-sm text-slate-900 truncate flex-1">{d.title || "(無題)"}</span>
                <span className="text-xs text-slate-400 shrink-0">{formatDate(d.updatedAt)}</span>
              </Link>
            ))}
          </div>
        )}
      </div>

      {/* Linked Assets */}
      <div className="mb-8">
        <h2 className="text-lg font-semibold text-slate-900 mb-3">
          紐付きアセット ({linkedAssets.length})
        </h2>
        {linkedAssets.length === 0 ? (
          <p className="text-sm text-slate-400">紐付きアセットはまだありません</p>
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
            {linkedAssets.map((ae) => (
              <Link
                key={ae.id}
                href={`/assets/${ae.asset.id}`}
                className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 transition-colors"
              >
                {ae.asset.thumbnailUrl && (
                  <img
                    src={ae.asset.thumbnailUrl}
                    alt=""
                    className="w-10 h-10 rounded object-cover shrink-0"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <span className="text-sm text-slate-900 truncate block">
                    {ae.asset.title || "(無題)"}
                  </span>
                  <span className="text-xs text-slate-400">
                    {ASSET_KIND_LABELS[ae.asset.kind] ?? ae.asset.kind}
                    {ae.asset.canonicalDate && ` / ${formatDate(ae.asset.canonicalDate)}`}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      {/* Edit Form */}
      {canEdit && (
        <div className="border border-slate-200 rounded-lg p-4 bg-white">
          <h2 className="text-lg font-semibold text-slate-900 mb-4">編集</h2>
          <PlaceSaveForm
            placeId={place.id}
            version={place.updatedAt.toISOString()}
            action={updatePlaceAction.bind(null, place.id)}
            onSite={siteArticles.length > 0}
            waitingPush={siteArticles.some((a) => a.dirty)}
          >
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">名前</label>
              <input
                type="text"
                name="name"
                defaultValue={place.entity.canonicalName}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">緯度</label>
                <input
                  type="number"
                  name="latitude"
                  step="any"
                  defaultValue={place.latitude}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">経度</label>
                <input
                  type="number"
                  name="longitude"
                  step="any"
                  defaultValue={place.longitude}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Google Maps URL</label>
              <input
                type="url"
                name="googleMapsUrl"
                defaultValue={place.googleMapsUrl ?? ""}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">住所</label>
              <input
                type="text"
                name="address"
                defaultValue={place.address ?? ""}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">エリア</label>
              <input
                type="text"
                name="area"
                list="place-area-hints"
                defaultValue={place.area ?? ""}
                placeholder="例: 東京 / 横浜・川崎 / 名古屋"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <datalist id="place-area-hints">
                {areaHints.map((h) => (
                  <option key={h.area} value={h.area}>{`${h.area}（${h.count}件）`}</option>
                ))}
              </datalist>
              <p className="text-xs text-slate-400 mt-1">公開サイトの聖地マップの絞り込みと、遠景でのまとまりに使う</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">種類</label>
              <select
                name="kind"
                key={place.kind ?? ""}
                defaultValue={place.kind ?? ""}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
              >
                <option value="">未設定（サイト側で名前から推定）</option>
                {(Object.keys(PLACE_KIND_LABELS) as PlaceKind[]).map((k) => (
                  <option key={k} value={k}>
                    {PLACE_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
              <p className="text-xs text-slate-400 mt-1">公開サイトの聖地マップでピンのアイコンと絞り込みに使う</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">クリアランス</label>
              <select
                name="classification"
                // 保存のあと React が欄を開いたときの値に戻すので、値が変わったら作り直す (戻った値で保存すると、限定が外れる)
                key={place.classification}
                defaultValue={place.classification}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
              >
                {accessibleClassifications(session.user.clearance as ClearanceLevel).map((c) => (
                  <option key={c} value={c}>
                    {PLACE_CLASSIFICATION_LABELS[c]}
                  </option>
                ))}
              </select>
              <p className="text-xs text-slate-400 mt-1">
                生活圏など公開サイトに出したくない場所は「限定」以上に。保存すると、サイトの地図と記事の地図のカードからもすぐ消えます（反映は数分）。記事・アセットとの紐づけは残ります。公開に戻したときは、記事を push すると出ます
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">説明</label>
              <textarea
                name="description"
                defaultValue={place.entity.description ?? ""}
                rows={3}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
            <SubmitButton
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-full"
              pendingText="保存中..."
            >
              保存
            </SubmitButton>
          </PlaceSaveForm>

          {/* Delete */}
          <div className="mt-6 pt-4 border-t border-slate-200">
            <form action={deletePlaceAction.bind(null, place.id)}>
              <SubmitButton
                className="px-4 py-2 text-sm font-medium text-red-600 border border-red-200 hover:bg-red-50 rounded-full"
                pendingText="削除中..."
              >
                <Trash2 className="h-4 w-4" />
                この聖地を削除
              </SubmitButton>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/** 限定の聖地を、最後にサイトから取り除いた結果 */
function TakedownNotice({ at, result }: NonNullable<Awaited<ReturnType<typeof lastTakedown>>>) {
  const failed = result.state === "failed";
  const titles = (list: string[] | undefined) => (list ?? []).map((t) => `「${t}」`).join("");
  const locates = failed ? "" : titles(result.locates);
  const mentions = failed ? "" : titles(result.mentions);
  return (
    <div className={`mb-6 rounded-lg border p-4 text-sm ${failed ? "border-red-200 bg-red-50 text-red-800" : "border-slate-200 bg-white text-slate-700"}`}>
      {result.state === "failed" && (
        <p>
          サイトからまだ消せていません（{formatDate(at)}）: {result.message}
          <br />
          下の「保存」を押すとやり直します。
        </p>
      )}
      {result.state === "removed" && (
        <p>
          サイトから消しました（{formatDate(at)}、記事 {result.articles.length} 本）。サイトに反映されるまで数分かかります。{" "}
          <a href={result.commitUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
            送った内容
          </a>
        </p>
      )}
      {result.state === "clean" && <p>サイトの地図とカードには載っていません（{formatDate(at)} に確認）。</p>}
      {locates && (
        <p className="mt-2 font-semibold text-red-700">
          どこにあるか分かるもの（地図の URL・住所・座標）が、記事の文章に残っています。記事を直してください: {locates}
        </p>
      )}
      {mentions && <p className="mt-2 text-xs text-slate-500">名前だけが文章に出てくる記事: {mentions}</p>}
    </div>
  );
}
