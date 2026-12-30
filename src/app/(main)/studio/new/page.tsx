import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { writableTemplates } from "@/lib/domain/article-start";
import { WriteNew } from "./write-new";
import "@/app/(main)/articles/article-content.css";
import "katex/dist/katex.min.css";

export const metadata = { title: "記事を書く" };

/** 白紙から記事を書く。最初の保存で、企画と記事 (非公開) を裏で作る (`docs/article-studio-design.md`) */
export default async function NewArticlePage() {
  const session = await auth();
  if (!session?.user || session.user.role === "viewer") notFound();
  return <WriteNew templates={writableTemplates()} canPublish={session.user.role === "admin"} />;
}
