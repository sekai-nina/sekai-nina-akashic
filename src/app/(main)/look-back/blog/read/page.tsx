import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { getBlogBody, listBlogRows } from "@/lib/domain/look-back-blogs";
import { MENTION_BLOGS, NINA_BLOGS, parseFilter } from "@/lib/look-back/blogs";
import { Reader } from "./reader";

export const metadata = { title: "ブログを読む" };

/**
 * ブログを 1 本ずつ読む (docs/look-back-design.md)。前後には画面を移らずに動き、URL だけ替わる。
 * 番号を `[id]` にしないのは、クリップの保存で返る描き直しが、別の id の画面として中身を作り直してしまうため
 */
export default async function ReadBlogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, sp] = await Promise.all([auth(), searchParams]);
  if (!session?.user) notFound();
  const user = session.user;
  const id = typeof sp.id === "string" ? sp.id : "";
  const filter = parseFilter(sp);
  const [blog, rows, viewpoints] = await Promise.all([getBlogBody(user, id), listBlogRows(user, filter.who), listViewpoints(user.clearance)]);
  if (!blog) notFound();
  const who = filter.who === NINA_BLOGS ? "坂井新奈" : filter.who === MENTION_BLOGS ? "新奈の話が出るブログ" : (rows[0]?.by ?? "");
  return (
    <Reader
      blog={blog}
      rows={rows}
      filter={filter}
      who={who}
      viewpoints={viewpoints}
      current={await currentViewpoint(viewpoints)}
      canClip={user.role !== "viewer"}
      canEditViewpoints={user.role === "admin"}
    />
  );
}
