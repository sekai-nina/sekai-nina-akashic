import * as z from "zod";
import { classificationFilter } from "@/lib/classification";
import { prismaInternal } from "@/lib/db";
import { SiteRebuildNotConfiguredError, triggerSiteRebuild } from "@/lib/site/rebuild";
import { defineOp, OpError, type CardDraft, type CardResult } from "./define";
import { WRITERS } from "./write";

/** 公開サイトは、Akashic の中身を組み直しのときにだけ読む */
export const SITE_NOTE = "サイトには、次にサイトが作り直されたときに出ます。すぐ出すなら「サイトを更新して」と頼むか、「今日の発見」の画面の「サイトを再ビルド」を押してください。";
export const SITE_GONE = "サイトからは、次にサイトが作り直されたときに消えます。すぐ消すなら「サイトを更新して」と頼んでください。";
export const SITE_LINK = [{ label: "「サイトを再ビルド」の画面へ", href: "/discoveries" }];

export const rebuildSiteOp = defineOp({
  name: "site.rebuild",
  tool: "prepare_site_rebuild",
  label: "公開サイトを作り直す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["rebuild"],
  notWhileWriting: true,
  step: "サイトの更新を確かめています",
  description: "公開サイトを作り直す (再ビルド) 確認カードを出す。確定した今日の発見・記念日・辞典など、Akashic で変えたことをすぐサイトに出したいと頼まれたときだけ使う。記事を送るのは prepare_push。お知らせは作り直さなくても数分で出る。",
  input: z.object({}),
  async prepare(ctx): Promise<CardDraft> {
    if (!process.env.SITE_DEPLOY_HOOK_URL) throw new OpError(new SiteRebuildNotConfiguredError().message);
    const [discoveries, words] = await Promise.all([
      prismaInternal.discovery.count({ where: { reviewedAt: { not: null }, rejectedAt: null, asset: classificationFilter(ctx.user.clearance) } }),
      prismaInternal.dictionaryEntry.count({ where: { published: true } }),
    ]);
    return {
      title: "公開サイトを作り直しますか？",
      button: "サイトを更新する",
      rows: [
        { label: "サイトに出るもの", lines: ["いま Akashic でサイトに出すことになっているもの全部", `確定した今日の発見 ${discoveries} 件・辞典 ${words} 語・記念日など`], strong: true },
        { label: "出ないもの", lines: ["push していない記事の変更"] },
      ],
      note: "数分かかります。「元に戻す」はありません。",
      href: null,
      // 数が変わっても、出すものは「いまの全部」で同じ
      state: {},
    };
  },
  async execute(ctx): Promise<CardResult> {
    await triggerSiteRebuild();
    await prismaInternal.auditLog.create({ data: { actorId: ctx.user.id, action: "site.rebuild", targetType: "Site", targetId: "sekai-nina-site", metadata: { via: "fitan" } } });
    return { title: "サイトの作り直しを頼みました", rows: [], note: "数分で変わります。終わったかどうかは、サイトを開いて確かめてください。", href: null };
  },
});
