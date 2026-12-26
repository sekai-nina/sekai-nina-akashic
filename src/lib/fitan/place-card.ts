import { withSession } from "@/lib/db";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { PLACE_CHAPTER, placeCardInsert, type CardPlace, type PlaceCardPlan } from "@/lib/article-workflow/place-cards";
import { loadDossierForArticle, shapeDossierMaterials } from "@/lib/domain/dossier-materials";
import type { Desk, OpUser } from "@/lib/ops/define";
import type { Proposal, ProposalSet } from "./proposal";
import type { StudioSession } from "./studio";

/**
 * 作業台で聖地を企画・記事につないだあと、**地図のカードが記事のどこに出るか**を決める所。
 *
 * - おでかけの記事がまだ無い: 保存のときに自動で入る。入る章を返事で伝える
 * - 記事がある (または、カードが自動で入らない形): カードを入れる案を、サーバーが作って出す。入れるのは人
 */
export interface DeskSession extends Desk {
  body: string;
  template: StudioSession["template"];
  articleId: string | null;
  /** 前に出して、まだ決めていない案 */
  waiting: readonly Proposal[];
  /** もうカードのことを決めた聖地 */
  placed: Set<string>;
  cards: Proposal[];
  nextNo: number;
  proposals(): ProposalSet | null;
}

export function newDesk(s: StudioSession, nextNo: number, waiting: readonly Proposal[]): DeskSession {
  const desk: DeskSession = {
    dossierId: s.dossierId, article: s.article, articleId: s.articleId, body: s.body, template: s.template, waiting, placed: new Set(), cards: [], nextNo,
    proposals: () => (desk.cards.length ? { dossierId: desk.dossierId, articleId: desk.articleId, items: desk.cards } : null),
  };
  return desk;
}

/** 開いている企画・記事につないだ (つなぐカードを出した) 聖地なら、カードのことを AI に伝える文を返す */
export async function deskCard(user: OpUser, desk: DeskSession, op: string, input: unknown, result: unknown): Promise<string | null> {
  if (op !== "place.link" && op !== "place.create") return null;
  const to = input as { placeId?: string; articleId?: string; dossierId?: string };
  const out = result as { placeId?: string; notLinked?: string[]; cardShown?: boolean };
  const placeId = op === "place.link" ? to.placeId : out.placeId;
  const here = to.dossierId === desk.dossierId || (!!desk.article && to.articleId === desk.article.shortId);
  if (!placeId || !here || out.notLinked?.length || desk.placed.has(placeId)) return null;
  desk.placed.add(placeId);
  // つなぐのは済んでいるので、ここで失敗しても頼みは失敗にしない
  const found = await loadPlaces(user, desk.dossierId, placeId).catch((e: unknown) => {
    console.error("[fitan] カードの置き場所を決められませんでした", e);
    return null;
  });
  if (!found) return null;

  const { plan, insert } = placeCardInsert(desk.body, found.places, found.target);
  if (plan.where === "body") return "地図のカードは、もう本文にある";
  if (plan.where === "none") return "地図を開ける場所の情報が無いので、カードは入らない";
  if (plan.where === "map") return "本文に地図の埋め込みがあるので、カードは入れない";
  if (!desk.article && desk.template === "outing") {
    if (!desk.body.trim()) return "本文がまだ空。本文を書いて保存すると、この場所の話が出る章の下に、地図のカードが自動で入る";
    return `記事を保存するとき、地図のカードが${placeOf(plan)}自動で入る (案内の「場所」にも出る)`;
  }
  if (!desk.body.trim()) return "本文がまだ空なので、カードは入れていない。本文ができてから「この聖地を記事に追加して」と頼むと、カードを入れる案が出る";
  const old = desk.waiting.find((p) => p.text.split("\n").includes(`place_id: ${placeId}`));
  if (old) return `地図のカードを入れる案は、前に出してある (${old.n} 番)。その案の「本文に入れる」を押して保存すると、記事に出る`;
  if (!insert) return null;
  const heading = `## ${PLACE_CHAPTER}\n\n`;
  const chapter = insert.text.startsWith(heading) && desk.cards.find((c) => c.text.startsWith(heading));
  // 「場所」の章を作る案は 1 つにまとめる (見出しが 2 つ入らないように)
  if (chapter) chapter.text += `\n\n${insert.text.slice(heading.length)}`;
  else
    desk.cards.push({
      n: desk.nextNo++, kind: "insert", line: insert.line, original: "", anchor: insert.anchor, text: insert.text, sources: [], check: null, copies: [], state: "open",
    });
  const then = "案の「本文に入れる」を押して本文を保存すると、記事に出る";
  return `地図のカードを${placeOf(plan)}入れる案を、画面に出した。まだ本文には入っていない。${out.cardShown ? `先に確認カードの「つなぐ」を押し、そのあと${then}` : then}`;
}

function placeOf(plan: PlaceCardPlan): string {
  if (plan.where === "chapter") return `「${plan.heading}」の章の下に`;
  if (plan.where === "own") return "「場所」の章に (どの章の話か、本文の名前からは決められないため)";
  return "本文の最後に";
}

async function loadPlaces(user: OpUser, dossierId: string, placeId: string): Promise<{ places: CardPlace[]; target: CardPlace } | null> {
  return withSession(user, async (tx) => {
    const dossier = await loadDossierForArticle(tx, dossierId);
    const p = await tx.place.findUnique({
      where: { id: placeId },
      select: { id: true, latitude: true, longitude: true, address: true, googleMapsUrl: true, classification: true, entity: { select: { canonicalName: true } } },
    });
    if (!dossier || !p || !isPublishablePlace(p)) return null;
    const places: CardPlace[] = shapeDossierMaterials(dossier).places;
    const target = places.find((x) => x.placeId === placeId) ?? { name: p.entity.canonicalName, placeId, lat: p.latitude, lng: p.longitude, address: p.address, googleMapsUrl: p.googleMapsUrl };
    return { places, target };
  });
}
