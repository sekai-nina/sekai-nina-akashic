import { redirect } from "next/navigation";

/** 企画一覧は作業台の一覧 (`/studio`) になった。古いリンク・ブックマークを転送する */
export default async function DossiersPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const { filter } = await searchParams;
  redirect(filter ? `/studio?filter=${encodeURIComponent(filter)}` : "/studio");
}
