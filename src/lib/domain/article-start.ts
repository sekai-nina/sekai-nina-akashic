/**
 * 白紙から書いた本文 (`/studio/new`) の最初の保存。企画を裏で作り、その中に記事 (非公開) を作る。
 *
 * 企画の ID は画面が書き始めに決めて控えと一緒に持つ。返事が届かずにもう一度保存しても、
 * 別のタブで同じ控えを戻しても、企画も記事も 2 つできない
 */

import { Prisma, type ArticleTemplate } from "@prisma/client";
import { canEditDossier } from "@/lib/auth/dossier-permissions";
import { prisma } from "@/lib/db";
import { getTemplate, selectableTemplates } from "@/lib/article-workflow/templates";
import { ARTICLE_TEMPLATE_LABELS } from "@/lib/utils";
import { WorkflowInputError, type ActingUser } from "./article-workflow";
import { createDossier, deleteDossier, updateDossier } from "./dossiers";
import { getDossierForArticle, setDossierTemplate } from "./dossier-article";
import { saveArticle } from "./article-generate";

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
      updatedAt: string;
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
  if (done) {
    const { updatedAt } = await prisma.article.findUniqueOrThrow({ where: { id: done.id }, select: { updatedAt: true } });
    return { ok: true, dossierId: dossier.id, shortId: done.shortId, existing: true, updatedAt: updatedAt.toISOString() };
  }

  /** 記事ができなかったら、いま作った空の企画を残さない */
  const undo = async () => {
    if (!created) return;
    const left = await getDossierForArticle(user, input.id);
    if (left && left.articles.length === 0) await deleteDossier(user, input.id);
  };
  try {
    if (dossier.title !== input.title) await updateDossier(user, dossier.id, { title: input.title });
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
    const { updatedAt } = await prisma.article.findUniqueOrThrow({ where: { shortId: res.shortId }, select: { updatedAt: true } });
    return { ok: true, dossierId: dossier.id, shortId: res.shortId, existing: false, updatedAt: updatedAt.toISOString() };
  } catch (e) {
    await undo().catch((err) => console.error("[article-start] 空の企画を消せませんでした", input.id, err));
    throw e;
  }
}
