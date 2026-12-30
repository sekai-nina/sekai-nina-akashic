import type { AssetDossierMembership } from "@/lib/domain/dossiers";
import { ASSET_KIND_LABELS, cn } from "@/lib/utils";

/** 種類は文字の色だけで分ける (公開サイトの記事の種別と同じ) */
export function KindLabel({ kind, className }: { kind: string; className?: string }) {
  return <span className={cn("kind", `kind-${kind}`, className)}>{ASSET_KIND_LABELS[kind] ?? kind}</span>;
}

/** 企画・クリップに入っている数。写真の並びでは画像に重ねる (overlay) */
export function MembershipBadges({ membership, overlay }: { membership?: AssetDossierMembership; overlay?: boolean }) {
  if (!membership) return null;
  const { dossiers, clipCount } = membership;
  if (dossiers.length === 0 && clipCount === 0) return null;
  const base = overlay
    ? "whitespace-nowrap rounded-full bg-white/95 px-2 py-0.5 text-xs font-semibold text-teal-700 shadow-sm"
    : "text-xs font-semibold text-teal-700";
  return (
    <>
      {dossiers.length > 0 && (
        <span className={base} title={`入っている企画: ${dossiers.map((d) => d.title).join("、")}`}>
          企画 {dossiers.length}
        </span>
      )}
      {clipCount > 0 && (
        <span className={base} title={`クリップ ${clipCount} 件`}>
          クリップ {clipCount}
        </span>
      )}
    </>
  );
}
