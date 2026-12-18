import { redirect } from "next/navigation";

/**
 * 企画の詳細は作業台 (`/studio/[dossierId]`) に吸収した。古いリンク・ブックマークを転送する。
 * アイテムの並べ替え・メモ・場所候補・共有設定は `/studio/[dossierId]/materials`、
 * 作業台を編集できない人も作業台がそこへ送る
 */
export default async function DossierDetailRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/studio/${id}`);
}
