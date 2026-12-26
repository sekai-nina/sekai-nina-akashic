import { guideFacts } from "@/lib/article-workflow/shape-facts";
import type { GuideFacts } from "@/lib/article-workflow/shape-guide";
import { withSession } from "@/lib/db";
import type { ActingUser } from "./article-workflow";
import type { DossierArticleWorkflow } from "./dossier-article-workflow";
import { loadDossierForArticle, loadKeptReports, mergeReports, shapeDossierMaterials } from "./dossier-materials";

/** 案内の灰色の行に出す値を、この企画の実際の素材から用意する。記事を作るときと同じ読み方をする。何も書かない */
export async function loadGuideFacts(user: ActingUser, workflow: DossierArticleWorkflow): Promise<GuideFacts | null> {
  const { target, dossier, template } = workflow;
  const container = target?.kind === "meetgreet" ? target.meetGreet : target?.kind === "live" ? target.live : null;
  const loaded = await withSession(user, async (tx) => {
    const row = await loadDossierForArticle(tx, dossier.id);
    return row && { row, keeps: await loadKeptReports(tx, container?.repoCollectionId ?? null) };
  });
  if (!loaded) return null;
  const materials = shapeDossierMaterials(loaded.row);
  return guideFacts({
    template,
    itemCount: loaded.row.itemCount,
    placeCount: loaded.row.placeCandidates.length,
    materials,
    reports: mergeReports(materials.reports, loaded.keeps),
    hasSketch: !!container?.sketchKey,
    target:
      target?.kind === "meetgreet"
        ? { kind: "meetgreet", date: target.meetGreet.date, format: target.meetGreet.format }
        : target?.kind === "live"
          ? { kind: "live", name: target.live.name, performances: target.live.performances }
          : null,
  });
}
