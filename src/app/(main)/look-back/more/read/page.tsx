import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { getMoreItem, listMoreRows } from "@/lib/domain/look-back-more";
import { moreKind } from "@/lib/look-back/more";
import { MoreReader } from "./more-reader";

export const metadata = { title: "見返す" };

/** 雑誌 1 冊・ラジオ 1 回・Instagram 1 件ずつ見る (docs/look-back-design.md)。前後には画面を移らずに動き、URL だけ替わる */
export default async function ReadMorePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, sp] = await Promise.all([auth(), searchParams]);
  const kind = moreKind(sp.kind);
  if (!session?.user || !kind || typeof sp.key !== "string") notFound();
  const user = session.user;
  const [item, { [kind.key]: rows = [] }, viewpoints] = await Promise.all([getMoreItem(user, kind.key, sp.key), listMoreRows(user, [kind.key]), listViewpoints(user.clearance)]);
  if (!item) notFound();
  return (
    <MoreReader
      key={kind.key}
      kind={kind}
      item={item}
      rows={rows}
      viewpoints={viewpoints}
      current={await currentViewpoint(viewpoints)}
      canClip={user.role !== "viewer"}
      canEditViewpoints={user.role === "admin"}
    />
  );
}
