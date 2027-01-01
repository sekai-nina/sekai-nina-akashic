import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { withClearance } from "@/lib/db";
import { SOURCE_LISTS } from "@/lib/look-back/source-lists";

/** 旧アイテムチェック画面へのリンクは、見返す画面の一覧へ引き継ぐ。 */
export default async function LegacyCoverageItemsPage({
  params,
}: {
  params: Promise<{ sourceKey: string }>;
}) {
  const session = await auth();
  if (!session?.user) notFound();
  const { sourceKey } = await params;
  const source = await withClearance(session.user.clearance, (tx) =>
    tx.dataSource.findUnique({ where: { key: sourceKey }, select: { key: true } })
  );
  if (!source) notFound();
  redirect(SOURCE_LISTS[source.key] ?? "/coverage");
}
