import { notFound } from "next/navigation";
import { PageBackLink } from "@/components/page-back-link";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listMoreRows } from "@/lib/domain/look-back-more";
import { moreKind } from "@/lib/look-back/more";
import { MoreList } from "./more-list";

export async function generateMetadata({ params }: { params: Promise<{ kind: string }> }) {
  return { title: `${moreKind((await params).kind)?.name ?? "ほか"}を見返す` };
}

/** 雑誌・ラジオ・Instagram・X 公式の全部 */
export default async function MoreKindPage({ params }: { params: Promise<{ kind: string }> }) {
  const [{ kind: key }, session] = await Promise.all([params, auth()]);
  const kind = moreKind(key);
  if (!session?.user || !kind) notFound();
  const user = session.user;
  const [{ [kind.key]: rows = [] }, viewpoints] = await Promise.all([listMoreRows(user, [kind.key]), listViewpoints(user.clearance)]);
  return (
    <div className="measure-page tap-scope">
      <PageBackLink href="/look-back/more" className="section-link mb-1">
        ← ほかの素材へ
      </PageBackLink>
      <div className="page-header">
        <h1>{kind.name}</h1>
      </div>
      <MoreList kind={kind} rows={rows} viewpoints={viewpoints} current={await currentViewpoint(viewpoints)} canMark={user.role !== "viewer"} canEditViewpoints={user.role === "admin"} />
    </div>
  );
}
