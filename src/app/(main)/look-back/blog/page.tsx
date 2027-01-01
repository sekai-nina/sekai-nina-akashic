import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listBlogRows, listBlogWriters } from "@/lib/domain/look-back-blogs";
import { parseFilter } from "@/lib/look-back/blogs";
import { LookBackTabs } from "../look-back-tabs";
import { BlogList } from "./blog-list";

export const metadata = { title: "ブログを見返す" };

/** ブログの一覧 (docs/look-back-design.md)。題と印だけを出す。本文は読む画面で 1 本ずつ引く */
export default async function LookBackBlogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, sp] = await Promise.all([auth(), searchParams]);
  if (!session?.user) notFound();
  const user = session.user;
  const { who } = parseFilter(sp);
  const [rows, writers, viewpoints] = await Promise.all([listBlogRows(user, who), listBlogWriters(user.clearance), listViewpoints(user.clearance)]);
  const current = await currentViewpoint(viewpoints);
  const filter = parseFilter({ ...sp, vp: current ?? undefined, at: undefined });
  return (
    <div className="measure-page tap-scope">
      <LookBackTabs current="blog" />
      {/* 人を替えると中身がまるごと替わるので、絞り込みの控えも作り直す */}
      <BlogList key={who} rows={rows} writers={writers} initial={filter} viewpoints={viewpoints} current={current} now={Date.now()} canMark={user.role !== "viewer"} canEditViewpoints={user.role === "admin"} />
    </div>
  );
}
