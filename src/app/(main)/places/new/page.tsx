import { auth } from "@/lib/auth";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { NewPlaceForm } from "./new-place-form";
import { listAreaHints } from "@/lib/domain/places";
import { accessibleClassifications } from "@/lib/classification";
import type { ClearanceLevel } from "@prisma/client";
import { PageBackLink } from "@/components/page-back-link";

export default async function NewPlacePage() {
  const session = await auth();
  if (!session?.user) notFound();
  if (!["admin", "member"].includes(session.user.role)) notFound();

  const areaHints = await listAreaHints(session.user.clearance);

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-6">
        <PageBackLink
          href="/places"
          className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700 mb-3"
        >
          <ArrowLeft className="h-4 w-4" />
          聖地一覧に戻る
        </PageBackLink>
        <h1 className="text-2xl font-bold text-slate-900">
          聖地を登録
        </h1>
      </div>

      <NewPlaceForm
        areaHints={areaHints}
        classifications={accessibleClassifications(session.user.clearance as ClearanceLevel)}
      />
    </div>
  );
}
