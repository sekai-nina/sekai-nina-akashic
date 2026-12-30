/**
 * 白紙から書いた本文 (`/studio/new`) の最初の保存。企画を裏で作り、その中に記事 (非公開) を作る。
 *
 * 企画の ID は画面が書き始めに決めて控えと一緒に持つ。返事が届かずにもう一度保存しても、
 * 別のタブで同じ控えを戻しても、企画も記事も 2 つできない。**記事を作り始めるのは、企画を作れた 1 人だけ。**
 */

import { Prisma, type ArticleTemplate } from "@prisma/client";
import { canEditDossier } from "@/lib/auth/dossier-permissions";
import { withSession } from "@/lib/db";
import { getTemplate, selectableTemplates } from "@/lib/article-workflow/templates";
import { ARTICLE_TEMPLATE_LABELS } from "@/lib/utils";
import { WorkflowInputError, type ActingUser } from "./article-workflow";
import { createDossier, deleteDossier } from "./dossiers";
import { assertPlainDossier, getDossierForArticle, setDossierTemplate } from "./dossier-article";
import { saveArticle } from "./article-generate";

/** この間は、前の保存がまだ動いているかもしれない (記事を作るときに外のページの写真などを待つ) */
const IN_FLIGHT_MS = 90_000;
const STILL_SAVING = "前の保存がまだ終わっていません。1 分ほど待って、もう一度「保存」を押してください";

/** 書いた本文がそのまま記事になる種類 (機械が本文を組む種類は、企画の画面から作る) */
export function writableTemplates(): { key: ArticleTemplate; label: string }[] {
  const all = selectableTemplates().filter((t) => t.needsAi).map((t) => ({ key: t.key, label: ARTICLE_TEMPLATE_LABELS[t.key] }));
  return [...all.filter((t) => t.key === "column"), ...all.filter((t) => t.key !== "column")];
}

export interface StartArticleInput {
  /** 企画の ID (画面が決める) */
  id: string;
  template: ArticleTemplate;
  title: string;
  body: string;
}

export type StartArticleResult =
  | {
      ok: true;
      dossierId: string;
      shortId: string;
      /** 前の保存でもう記事ができていた。**今回の本文は書いていない** (そのあとの編集を消さないため) */
      existing: boolean;
    }
  | { ok: false; error: string };

export async function startArticle(user: ActingUser, input: StartArticleInput): Promise<StartArticleResult> {
  if (!getTemplate(input.template)?.needsAi) throw new WorkflowInputError("この種類は「新しい企画」から作ってください");

  let created = false;
  let dossier = await getDossierForArticle(user, input.id);
  if (!dossier) {
    try {
      await createDossier(user, { id: input.id, title: input.title });
      created = true;
    } catch (e) {
      // 同じ書きかけの保存が、ほぼ同時に 2 つ来た。先に作られたほうを使う
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    }
    dossier = await getDossierForArticle(user, input.id);
  }
  if (!dossier || !canEditDossier(user, dossier)) throw new WorkflowInputError("保存できませんでした。画面を読み直してください");

  const done = dossier.articles[0];
  if (done) return { ok: true, dossierId: dossier.id, shortId: done.shortId, existing: true };

  // 企画はあるのに記事が無い: 前の保存が動いている途中か、途中で落ちた。落ちたと見なせるまで待ってから、1 人だけが引き継ぐ
  if (!created) {
    assertPlainDossier(dossier);
    const taken = await withSession(user, (tx) =>
      tx.dossier.updateMany({
        where: { id: input.id, updatedAt: { lt: new Date(Date.now() - IN_FLIGHT_MS) } },
        data: { title: input.title },
      }),
    );
    if (taken.count === 0) return { ok: false, error: STILL_SAVING };
  }

  /** 記事ができなかったら、いま作った空の企画を残さない */
  const undo = async () => {
    if (!created) return;
    const left = await getDossierForArticle(user, input.id);
    if (left && left.articles.length === 0) await deleteDossier(user, input.id);
  };
  try {
    await setDossierTemplate(user, dossier, input.template);
    const res = await saveArticle(
      user,
      { kind: "dossier", dossier: { ...dossier, title: input.title, articleTemplate: input.template } },
      undefined,
      [],
      { body: input.body, tags: [], title: null, date: null, dateDisplay: null },
      { reviewed: true },
    );
    if (!res.ok) {
      await undo();
      return { ok: false, error: res.error };
    }
    return { ok: true, dossierId: dossier.id, shortId: res.shortId, existing: false };
  } catch (e) {
    await undo().catch((err) => console.error("[article-start] 空の企画を消せませんでした", input.id, err));
    throw e;
  }
}
