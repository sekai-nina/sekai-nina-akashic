import { prismaInternal } from "@/lib/db";
import { accessibleClassifications } from "@/lib/classification";
import { auth } from "@/lib/auth";
import { getCachedEntityById } from "@/lib/cache";
import { addEntityAlias, removeEntityAlias, updateEntityTagGroup } from "@/lib/actions";
import { searchMentions } from "@/lib/domain/mentions";
import { ENTITY_TYPE_LABELS, ASSET_KIND_LABELS, TAG_GROUP_LABELS, formatDate } from "@/lib/utils";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { SubmitButton } from "@/components/submit-button";
import { LoadingLink } from "@/components/loading-link";
import { CsvDownloadButton } from "./csv-download-button";
import type { ClearanceLevel } from "@prisma/client";
import { PageBackLink } from "@/components/page-back-link";

const TEXT_TYPE_LABELS: Record<string, string> = {
  title: "タイトル",
  body: "本文",
  description: "説明",
  message_body: "メッセージ",
  ocr: "OCR",
  transcript: "文字起こし",
  note: "メモ",
  extracted: "抽出テキスト",
};

const typeColors: Record<string, string> = {
  person: "bg-purple-100 text-purple-800",
  place: "bg-green-100 text-green-800",
  source: "bg-orange-100 text-orange-800",
  event: "bg-white text-slate-700 ring-1 ring-inset ring-slate-300",
  tag: "bg-slate-100 text-slate-700",
};

export default async function EntityDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ showMentions?: string; excludeLinked?: string }>;
}) {
  const { id } = await params;
  const { showMentions, excludeLinked } = await searchParams;
  // Default to excluding linked assets (opt-out with excludeLinked=0)
  const isExcludeLinked = excludeLinked !== "0";
  const session = await auth();
  // middleware がログインへ飛ばすが、レンダリングはそれと競合して走る。
  // ガードしないと未認証リクエストのたびにサーバー側で例外になる
  if (!session?.user) notFound();
  const userClearance = session.user.clearance as ClearanceLevel;

  // 3 つは互いに依存しないので並べて引く。見えないエンティティなら結果を捨てて 404 にする
  const [entity, linkedAssets, mentions] = await Promise.all([
    getCachedEntityById(id, userClearance),
    // 紐づく新しいアセット 20 件。RLS 越しだと紐づき全件 (坂井新奈は 8,000 件) に RLS を当ててから並べるので
    // 本番で 2.5〜4 秒かかっていた (2026-12-26)。RLS をバイパスし、親 Asset の区分で明示的に絞る
    // (AssetEntity・Asset の RLS は親 Asset の区分 ≦ クリアランスだけなので、見える行は同じ)。
    // (entityId, createdAt) の索引を新しい順にたどり、見える 20 件で止まる
    prismaInternal.assetEntity.findMany({
      where: { entityId: id, asset: { classification: { in: accessibleClassifications(userClearance) } } },
      include: {
        asset: {
          select: { id: true, title: true, kind: true, canonicalDate: true, createdAt: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
    // Search mentions if requested (with classification filtering)
    showMentions === "1" ? searchMentions(id, { excludeLinked: isExcludeLinked, clearance: userClearance }) : null,
  ]);

  if (!entity) notFound();

  const aliases = (entity.aliases as string[]) || [];

  const addAliasAction = addEntityAlias.bind(null, id);
  const color = typeColors[entity.type] ?? "bg-slate-100 text-slate-700";

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Header */}
      <div>
        <div className="flex items-center gap-2 text-sm text-slate-400 mb-2">
          <PageBackLink href="/entities" className="flex items-center gap-1 hover:text-slate-600">
            <ArrowLeft size={14} />
            エンティティ一覧
          </PageBackLink>
        </div>
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-slate-900">{entity.canonicalName}</h1>
          <span className={`inline-flex items-center px-2.5 py-0.5 rounded text-xs font-medium ${color}`}>
            {ENTITY_TYPE_LABELS[entity.type] ?? entity.type}
          </span>
        </div>
        {entity.description && (
          <p className="text-sm text-slate-500 mt-1">{entity.description}</p>
        )}
        <p className="text-xs text-slate-400 mt-1">
          紐づきアセット: {entity._count.assets} 件
        </p>
      </div>

      {/* Tag group */}
      {entity.type === "tag" && (
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-slate-700 mb-1">タグの区分</h2>
          <p className="text-xs text-slate-400 mb-3">
            ゲームのカード名タグは検索画面で一般タグとは別のプルダウンに分かれる
          </p>
          <form action={updateEntityTagGroup.bind(null, id)} className="flex gap-2">
            <select
              name="tagGroup"
              defaultValue={entity.tagGroup ?? ""}
              className="border border-slate-300 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">一般</option>
              {Object.entries(TAG_GROUP_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <SubmitButton className="bg-slate-700 text-white px-3 py-1.5 rounded-full text-sm hover:bg-slate-800 transition-colors">
              保存
            </SubmitButton>
          </form>
        </div>
      )}

      {/* Aliases management */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h2 className="text-sm font-semibold text-slate-700 mb-3">エイリアス（別名）</h2>
        {aliases.length === 0 ? (
          <p className="text-sm text-slate-400 mb-3">エイリアスなし</p>
        ) : (
          <div className="flex flex-wrap gap-2 mb-4">
            {aliases.map((alias) => {
              const removeAction = removeEntityAlias.bind(null, id, alias);
              return (
                <form key={alias} action={removeAction} className="inline-flex">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm bg-slate-100 text-slate-700">
                    {alias}
                    <SubmitButton
                      className="text-slate-400 hover:text-red-500 transition-colors"
                      title="削除"
                    >
                      &times;
                    </SubmitButton>
                  </span>
                </form>
              );
            })}
          </div>
        )}
        <form action={addAliasAction} className="flex gap-2">
          <input
            type="text"
            name="alias"
            required
            placeholder="別名を入力（例: にーな、Nina）"
            className="flex-1 border border-slate-300 rounded px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <SubmitButton className="bg-slate-700 text-white px-3 py-1.5 rounded-full text-sm hover:bg-slate-800 transition-colors">
            追加
          </SubmitButton>
        </form>
      </div>

      {/* Linked assets */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-slate-700">紐づきアセット</h2>
          <Link
            href={`/search?entityIds=${id}&view=list`}
            className="text-xs text-slate-500 hover:text-slate-700"
          >
            検索で全件表示 →
          </Link>
        </div>
        {linkedAssets.length === 0 ? (
          <p className="text-sm text-slate-400">なし</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {linkedAssets.map((ae) => (
              <Link
                key={ae.asset.id}
                href={`/assets/${ae.asset.id}`}
                className="flex items-center gap-3 py-2 hover:bg-slate-50 transition-colors -mx-2 px-2 rounded-lg"
              >
                <span className="flex-1 text-sm text-slate-900 truncate">
                  {ae.asset.title || "(無題)"}
                </span>
                <span className="shrink-0 text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded">
                  {ASSET_KIND_LABELS[ae.asset.kind] ?? ae.asset.kind}
                </span>
                <span className="shrink-0 text-xs text-slate-400">
                  {formatDate(ae.asset.canonicalDate ?? ae.asset.createdAt)}
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>

      {/* Mention search */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-slate-700">言及検索</h2>
          <div className="flex gap-2">
            {mentions && (
              <CsvDownloadButton
                href={`/api/entities/${id}/mentions${isExcludeLinked ? "" : "?excludeLinked=0"}`}
              />
            )}
            {showMentions !== "1" ? (
              <LoadingLink
                href={`/entities/${id}?showMentions=1${isExcludeLinked ? "" : "&excludeLinked=0"}`}
                className="text-xs bg-blue-600 text-white px-3 py-1 rounded-full hover:bg-blue-700 transition-colors"
              >
                言及を検索
              </LoadingLink>
            ) : (
              <Link
                href={`/entities/${id}`}
                className="text-xs border border-slate-300 text-slate-600 px-3 py-1 rounded-full hover:bg-slate-50 transition-colors"
              >
                閉じる
              </Link>
            )}
          </div>
        </div>
        <p className="text-xs text-slate-400 mb-3">
          正規名「{entity.canonicalName}」{aliases.length > 0 ? `＋エイリアス（${aliases.join("、")}）` : ""}をテキスト本文から横断検索します
        </p>
        <div className="flex items-center gap-4 mb-3">
          <LoadingLink
            href={`/entities/${id}?showMentions=1${isExcludeLinked ? "&excludeLinked=0" : ""}`}
            className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border transition-colors ${
              isExcludeLinked
                ? "bg-blue-50 border-blue-300 text-blue-700"
                : "border-slate-300 text-slate-500 hover:bg-slate-50"
            }`}
          >
            <span className={`inline-block w-3.5 h-3.5 rounded border text-center leading-3.5 text-[0.72rem] ${
              isExcludeLinked ? "bg-blue-600 border-blue-600 text-white" : "border-slate-400"
            }`}>
              {isExcludeLinked ? "✓" : ""}
            </span>
            本人紐づきアセットを除外
          </LoadingLink>
        </div>

        {mentions && (
          <>
            <p className="text-sm text-slate-500 mb-3">{mentions.length} 件の言及</p>
            {mentions.length === 0 ? (
              <p className="text-sm text-slate-400">言及が見つかりませんでした</p>
            ) : (
              <div className="-mx-2 divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
                {mentions.map((m, i) => (
                  <Link
                    key={`${m.textId}-${i}`}
                    href={`/assets/${m.assetId}`}
                    className="block py-3 hover:bg-slate-50 transition-colors px-2 rounded"
                  >
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="text-sm font-medium text-slate-900">
                        {m.assetTitle || "(無題)"}
                      </span>
                      <span className="text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded">
                        {ASSET_KIND_LABELS[m.assetKind] ?? m.assetKind}
                      </span>
                      <span className="text-xs bg-teal-100 text-teal-700 px-2 py-0.5 rounded">
                        {TEXT_TYPE_LABELS[m.textType] ?? m.textType}
                      </span>
                      {m.matchedAliases.map((alias) => (
                        <span key={alias} className="text-xs text-blue-600">
                          「{alias}」
                        </span>
                      ))}
                      {m.canonicalDate && (
                        <span className="text-xs text-slate-400">
                          {formatDate(m.canonicalDate)}
                        </span>
                      )}
                    </div>
                    {m.linkedEntities && (
                      <p className="text-xs text-amber-600 mb-0.5">
                        関連: {m.linkedEntities}
                      </p>
                    )}
                    <p className="text-xs text-slate-500 line-clamp-2">{m.block}</p>
                  </Link>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
