import * as z from "zod";
import { $Enums } from "@prisma/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { API_APPLY_MAX_CLASSIFICATION } from "@/lib/articles/apply";
import { ArticleCreateSchema } from "@/lib/articles/create";
import { ArticleEditPatchSchema, UpdatedAtSchema, hasPatchFields, parseUpdatedAt } from "@/lib/articles/patch";
import { ArticleSourceAddSchema } from "@/lib/articles/source";
import { toArticleDetail, toArticleSourceDetail, toArticleSummary } from "@/lib/domain/article-api";
import {
  addArticleSource,
  applyArticleSource,
  createArticle,
  getArticleByShortId,
  listArticles,
  patchArticle,
} from "@/lib/domain/articles";
import { ARTICLE_TYPE_LABELS, describeEnum } from "@/lib/utils";
import { logMcpToolCall } from "./audit";
import { fail, ok, toToolError } from "./result";
import type { ToolContext } from "./tools";

/**
 * 記事 (世界新奈) の MCP ツール。REST `/api/v1/articles` と同じ domain 関数・同じ検証スキーマを使う。
 *
 * 想定する使い方は「pending の紐づけを見て、抜粋を本文に反映し、applied にする」:
 *   1. akashic_list_articles { hasPending: true } で対象を探す
 *   2. akashic_get_article で本文と sources (pending の excerpt) を読む
 *   3. akashic_apply_article_source で先に脚注番号を採る (公開判断。internal 以下のみ)
 *   4. 返った sourceNo で本文に ^[n] を書き、akashic_update_article { body, updatedAt } で保存する
 * 3 → 4 の順にするのは、途中で止まっても本文に宛先の無い脚注が残らないようにするため。
 * 記事を起こすところから任せるときは、先に akashic_create_article (draft で作られる) を挟む。
 * 紐づけ (pending) がまだ無ければ、2 の前に akashic_add_article_source でアセットを紐づける。
 *
 * 記事ページは cookie 依存の動的描画でサーバ側キャッシュが無く、ここからはブラウザの Router Cache も
 * 消せないので revalidate はしない (Server Action 側だけ)。監査ログは domain が `article.*` を書き、
 * ここでは `mcp.<tool>` を 1 本足す (規約)。
 */

const DEFAULT_PER_PAGE = 20;
const MAX_PER_PAGE = 100;

const UPDATED_AT = UpdatedAtSchema.describe(
  "akashic_get_article / akashic_list_articles が返した updatedAt (ISO 8601)。一致しなければ衝突エラー",
);

const CONFLICT_MESSAGE =
  "記事が読んだ後に更新されています。返した updatedAt (現在の値) で再実行するか、akashic_get_article で読み直してください。";

export function registerArticleReadTools(server: McpServer, { user }: ToolContext) {
  server.registerTool(
    "akashic_list_articles",
    {
      title: "記事一覧",
      description:
        "公開サイト (世界新奈) の記事を一覧する。hasPending: true で「本文に未反映の紐づけ (pending) がある記事」だけに絞れる。" +
        "返る shortId は akashic_get_article / akashic_update_article にそのまま渡せる。",
      inputSchema: z.object({
        q: z.string().optional().describe("タイトル・本文の部分一致"),
        type: z.enum($Enums.ArticleType).optional().describe(describeEnum(ARTICLE_TYPE_LABELS)),
        hasPending: z.boolean().optional().describe("true で未反映の紐づけがある記事だけ"),
        dirty: z.boolean().optional().describe("true で未 push (GitHub と差分がある) の記事だけ"),
        includeDraft: z.boolean().optional().describe("既定 true。false で下書きを除く"),
        page: z.number().int().min(1).optional(),
        perPage: z.number().int().min(1).max(MAX_PER_PAGE).optional().describe(`既定 ${DEFAULT_PER_PAGE}`),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const result = await listArticles({
        clearance: user.clearance,
        page: args.page,
        perPage: args.perPage ?? DEFAULT_PER_PAGE,
        type: args.type,
        q: args.q,
        includeDraft: args.includeDraft !== false,
        onlyPending: args.hasPending === true,
        pendingMaxClassification: API_APPLY_MAX_CLASSIFICATION,
        onlyDirty: args.dirty === true,
      });
      return ok({
        items: result.items.map(toArticleSummary),
        total: result.total,
        page: result.page,
        perPage: result.perPage,
      });
    }
  );

  server.registerTool(
    "akashic_get_article",
    {
      title: "記事の取得",
      description:
        "記事 1 本の本文・frontmatter・出典 (sources) を返す。sources の status=pending の行が「本文に未反映の紐づけ」で、" +
        "excerpt に根拠の抜粋が入っている。updatedAt は更新・反映の楽観ロックに使う。",
      inputSchema: z.object({ shortId: z.string().describe("記事の shortId") }),
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const article = await getArticleByShortId(args.shortId, user.clearance);
      if (!article) return fail("記事が見つかりません。", { shortId: args.shortId });
      return ok(toArticleDetail(article));
    }
  );
}

export function registerArticleWriteTools(server: McpServer, { user }: ToolContext) {
  server.registerTool(
    "akashic_create_article",
    {
      title: "記事の作成",
      description:
        "記事を新規作成する。title と type が必須で、shortId と path (<type>/<title>.md) はサーバが採番する。" +
        "省略時は draft: true (公開サイトの記事ページに出ない。ファイル自体は次の push で公開リポジトリに載るので、"
        + "公開できない内容は本文に書かないこと)、publishedAt / articleUpdatedAt は今日 (JST)。" +
        "作った記事は「AI 書きたて (未確認)」になり、人が画面で確認済みにするまで push 画面で選べない。" +
        "同じ path の記事があればエラーで既存の shortId を返すので、そちらを akashic_update_article で更新する。" +
        "出典は作成時には付かない (紐づけは画面から)。返った updatedAt を続く更新に渡す。",
      inputSchema: ArticleCreateSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        const result = await createArticle(args, { id: user.id, apiKeyId: user.apiKeyId });
        if (!result.ok) {
          switch (result.reason) {
            case "invalid":
              return fail("入力に誤りがあります。", { reason: result.reason, fieldErrors: result.errors });
            case "invalid_path":
              return fail(result.error, { reason: result.reason, fieldErrors: { title: result.error } });
            case "path_exists":
              return fail(
                `同じ path の記事が既にあります (${result.path}、タイトル「${result.existingTitle}」)。再試行せず、` +
                  "同じ題材ならその shortId を akashic_update_article で更新し、別の記事ならタイトルを変えてください。",
                {
                  reason: result.reason,
                  path: result.path,
                  shortId: result.existingShortId,
                  title: result.existingTitle,
                }
              );
            case "path_exists_upstream":
              return fail(
                `公開リポジトリに同じ path のファイル (${result.path}) がありますが、akashic にまだ取り込まれていません。` +
                  "このまま作ると取り込みが止まるので作成しません。別のタイトルにするか、人に取り込み (cli:import-articles) を依頼してください。",
                { reason: result.reason, path: result.path }
              );
          }
        }

        const article = result.article;
        await logMcpToolCall({
          user,
          tool: "create_article",
          targetType: "Article",
          targetId: article.shortId,
          args: { path: article.path, title: article.title, type: article.type },
        });
        return ok({
          ...toArticleDetail(article),
          hint:
            `作成しました (draft=${article.draft})。本文を直すときは akashic_update_article に ` +
            `updatedAt=${article.updatedAt.toISOString()} を渡してください。出典の紐づけと draft の解除は人が画面で行います。`,
        });
      } catch (err) {
        return toToolError(err, "記事の作成に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_update_article",
    {
      title: "記事の更新",
      description:
        "記事の本文・frontmatter を部分更新する。渡した項目だけ変わる (null で消す)。" +
        "更新すると次の push で公開リポジトリに出る。updatedAt は必ず直前に読んだ値を渡すこと。" +
        "本文に脚注を足すときは、先に akashic_apply_article_source で番号を採ってから ^[n] を書く。",
      inputSchema: ArticleEditPatchSchema.extend({
        shortId: z.string().describe("記事の shortId"),
        updatedAt: UPDATED_AT,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ shortId, updatedAt, ...patch }) => {
      const expected = parseUpdatedAt(updatedAt);
      if (!expected) return fail("updatedAt が日時として解釈できません (ISO 8601 で指定してください)。", { updatedAt });
      if (!hasPatchFields(patch)) return fail("更新する項目がありません。");

      try {
        const result = await patchArticle(shortId, expected, patch, { id: user.id, apiKeyId: user.apiKeyId });
        if (!result.ok) {
          switch (result.reason) {
            case "not_found":
              return fail("記事が見つかりません。", { shortId, reason: result.reason });
            case "invalid":
              return fail("入力に誤りがあります。", { reason: result.reason, fieldErrors: result.errors });
            case "conflict":
              return fail(CONFLICT_MESSAGE, { reason: result.reason, updatedAt: result.currentUpdatedAt });
          }
        }

        if (result.changed.length) {
          await logMcpToolCall({
            user,
            tool: "update_article",
            targetType: "Article",
            targetId: shortId,
            args: { changed: result.changed.join(",") },
          });
        }
        return ok({ shortId, changed: result.changed, updatedAt: result.updatedAt });
      } catch (err) {
        return toToolError(err, "記事の更新に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_add_article_source",
    {
      title: "記事に出典を紐づける",
      description:
        "アセット (と抜粋) を記事に pending で紐づける。公開はされない (公開は akashic_apply_article_source)。" +
        "同じアセットを抜粋ごとに何度でも紐づけられる (重複チェックなし)。" +
        `機密レベルが ${API_APPLY_MAX_CLASSIFICATION} より上のアセットは紐づけられない (画面から人間が行う)。` +
        "返る id を akashic_apply_article_source の sourceId に渡す。記事の updatedAt は変わらない。",
      inputSchema: ArticleSourceAddSchema.extend({ shortId: z.string().describe("記事の shortId") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ shortId, ...input }) => {
      try {
        const result = await addArticleSource(
          {
            ...input,
            shortId,
            maxClassification: API_APPLY_MAX_CLASSIFICATION,
            actor: { id: user.id, apiKeyId: user.apiKeyId },
          },
          user.clearance
        );
        if (!result.ok) {
          const detail = { shortId, assetId: input.assetId, reason: result.reason };
          switch (result.reason) {
            case "article_not_found":
              return fail("記事が見つかりません。shortId を akashic_list_articles で確認してください。", detail);
            case "asset_not_found":
              return fail("アセットが見つかりません (存在しないか、見える権限がありません)。", detail);
            case "above_limit":
              return fail(
                `機密レベルが ${API_APPLY_MAX_CLASSIFICATION} より上のアセットは MCP からは紐づけられません。画面から人間が操作してください。`,
                detail
              );
          }
        }

        await logMcpToolCall({
          user,
          tool: "add_article_source",
          targetType: "ArticleSource",
          targetId: result.source.id,
          args: { shortId, assetId: input.assetId },
        });

        return ok({
          shortId,
          ...toArticleSourceDetail(result.source),
          hint: "本文に反映するときは akashic_apply_article_source にこの id を渡して脚注番号を採ってから ^[n] を書いてください。",
        });
      } catch (err) {
        return toToolError(err, "紐づけに失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_apply_article_source",
    {
      title: "紐づけを反映済みにする",
      description:
        "pending の紐づけ (ArticleSource) を applied にし、脚注番号 sourceNo を採番して返す。" +
        "**公開を決める操作**: 次の push でこの出典の label / ref が公開リポジトリの frontmatter に載る。" +
        `機密レベルが ${API_APPLY_MAX_CLASSIFICATION} より上の出典はこのツールでは反映できない (画面から人間が行う)。` +
        "返った sourceNo で本文に ^[n] を書き、返った updatedAt を akashic_update_article に渡す。",
      inputSchema: z.object({
        shortId: z.string().describe("記事の shortId"),
        sourceId: z.string().describe("akashic_get_article の sources[].id (status=pending のもの)"),
        updatedAt: UPDATED_AT,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      const expected = parseUpdatedAt(args.updatedAt);
      if (!expected) return fail("updatedAt が日時として解釈できません (ISO 8601 で指定してください)。", { updatedAt: args.updatedAt });

      try {
        const result = await applyArticleSource(
          {
            shortId: args.shortId,
            sourceId: args.sourceId,
            expectedUpdatedAt: expected,
            maxClassification: API_APPLY_MAX_CLASSIFICATION,
            actor: { id: user.id, apiKeyId: user.apiKeyId },
          },
          user.clearance
        );
        if (!result.ok) {
          const detail = { shortId: args.shortId, sourceId: args.sourceId, reason: result.reason };
          switch (result.reason) {
            case "not_found":
              return fail(
                "記事か紐づけが見つかりません。sourceId が akashic_get_article の sources[].id か確認してください。",
                detail
              );
            case "not_pending":
              return fail("この紐づけは pending ではありません (既に反映済みか、取り込み由来の出典です)。再試行しないでください。", detail);
            case "asset_missing":
              return fail("紐づけ先のアセットが削除されているため反映できません。再試行しないでください。", detail);
            // この経路は番号を指定しないので起きない (型の網羅のため)
            case "number_taken":
              return fail("脚注番号が既存の出典と重なりました。akashic_get_article で読み直してください。", detail);
            case "above_limit":
              return fail(
                `機密レベルが ${API_APPLY_MAX_CLASSIFICATION} より上の出典は MCP からは反映できません。画面から人間が操作してください。`,
                detail
              );
            case "conflict":
              return fail(CONFLICT_MESSAGE, { ...detail, updatedAt: result.currentUpdatedAt });
          }
        }

        await logMcpToolCall({
          user,
          tool: "apply_article_source",
          targetType: "ArticleSource",
          targetId: args.sourceId,
          args: { shortId: args.shortId, sourceNo: result.sourceNo, previousClassification: result.previousClassification },
        });

        return ok({
          shortId: args.shortId,
          sourceId: args.sourceId,
          sourceNo: result.sourceNo,
          updatedAt: result.updatedAt,
          hint: `本文の該当箇所に ^[${result.sourceNo}] を書き、akashic_update_article に updatedAt=${result.updatedAt.toISOString()} を渡して保存してください。`,
        });
      } catch (err) {
        return toToolError(err, "紐づけの反映に失敗しました。");
      }
    }
  );
}
