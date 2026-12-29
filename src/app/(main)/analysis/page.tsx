import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { getCachedEntityList } from "@/lib/cache";
import { AnalysisClient } from "./analysis-client";
import type { ClearanceLevel } from "@prisma/client";

export default async function AnalysisPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | undefined }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const params = await searchParams;

  const allEntities = await getCachedEntityList(
    session.user.clearance as ClearanceLevel
  );
  const entities = allEntities.map((e) => ({
    id: e.id,
    type: e.type,
    canonicalName: e.canonicalName,
  }));

  const ninaEntity = entities.find(
    (e) => e.type === "person" && e.canonicalName === "坂井新奈"
  );

  return (
    <div className="max-w-5xl mx-auto">
      <h1 className="max-md:sr-only text-2xl font-bold text-slate-900 mb-6">テキスト分析</h1>
      <AnalysisClient
        entities={entities}
        defaultPersonId={ninaEntity?.id}
        initialParams={params}
      />
    </div>
  );
}
