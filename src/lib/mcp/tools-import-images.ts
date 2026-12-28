import { Prisma, type $Enums } from "@prisma/client";
import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ApiKeyUser } from "@/lib/api-auth";
import { mapWithConcurrency } from "@/lib/async";
import { isClassificationDowngrade } from "@/lib/classification";
import { withClearance } from "@/lib/db";
import { logAudit } from "@/lib/domain/audit";
import { isDriveEnabled } from "@/lib/drive";
import { ASSET_DRAFT_FIELDS, entityResolutionPayload, prepareAssetDraft } from "./asset-input";
import { logMcpToolCall } from "./audit";
import { assetUrl } from "./format";
import { toHeaderSafeUrl } from "./image-import";
import { fail, ok, toToolError } from "./result";
import { storeImageFromUrl } from "./store-image";
import type { ToolContext } from "./tools";

/**
 * 画像 URL をサーバーが取りに行ってアセットにする MCP ツール (#385)。
 *
 * akashic_begin_upload / complete_upload は「手元で curl を叩ける」エージェント向けで、
 * シェルを持たないふぃたんには使えない。こちらは URL を渡すだけで、取得 → Drive → アセット登録 →
 * サムネイル → 親アセットの子としてつなぐ、までをその場で終わらせて 1 枚ずつの成否を返す。
 *
 * - URL は https の公開 URL ならどこでも取る。内部向けアドレスは safeFetch が拒む (SSRF)
 * - 中身は sharp で画像として読めるものだけ通す (エラーページの HTML を画像として残さない)
 * - sha256 が既存と一致したら作らずに既存を子としてつなぐ (既存の中身は書き換えない)
 */

/** 1 回で受ける枚数。MCP の関数は 300 秒で切れる (route の maxDuration) ので抑える */
const MAX_IMAGES = 20;
/** 同時に取りに行く枚数 */
const CONCURRENCY = 4;
/**
 * これを過ぎたら新しい画像に取りかからず skipped で返す。300 秒で切られると結果が 1 枚も返らないので、
 * 取りかかり中の 1 枚 (取得 30 秒 + Drive・登録・サムネイル) が終わる余裕を残す
 */
const START_DEADLINE_MS = 200_000;

type LinkOutcome = "linked" | "already_linked" | "cycle";

type ImageResult = { index: number; imageUrl: string; position?: number } & (
  | { status: "created"; id: string; title: string; url: string; link?: LinkOutcome | "link_failed" }
  | { status: "duplicate"; id: string; title: string; url: string; link?: LinkOutcome | "link_failed" }
  | { status: "duplicate_hidden" }
  | { status: "failed"; error: string }
  | { status: "skipped" }
);

/**
 * 親の子につなぐ。既につながっていれば何もしない。
 * 監査ログは domain の createAssetRelation と同じ action で残す (あちらは既存なら投げるので使わない)
 */
async function linkChild(
  user: ApiKeyUser,
  parentId: string,
  childId: string,
  sortOrder: number,
  imageUrl: string
): Promise<LinkOutcome> {
  if (parentId === childId) return "cycle";
  const key = { sourceId: parentId, targetId: childId, relationType: "parent_child" as const };
  const outcome = await withClearance(user.clearance, async (tx) => {
    const existing = await tx.assetRelation.findUnique({ where: { sourceId_targetId_relationType: key } });
    if (existing) return { kind: "already_linked" as const };
    // 逆向き (子が親の親) なら循環になるのでつながない (createAssetRelation と同じく 1 段だけ見る)
    const reverse = await tx.assetRelation.findUnique({
      where: {
        sourceId_targetId_relationType: { sourceId: childId, targetId: parentId, relationType: "parent_child" },
      },
    });
    if (reverse) return { kind: "cycle" as const };
    try {
      const relation = await tx.assetRelation.create({
        data: { ...key, sortOrder, metadata: { source: "mcp_import_images", url: imageUrl } },
      });
      return { kind: "linked" as const, relationId: relation.id };
    } catch (err) {
      // 並行する呼び出しが先につないだ
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        return { kind: "already_linked" as const };
      }
      throw err;
    }
  });
  if (outcome.kind === "linked") {
    await logAudit({
      actorId: user.id,
      action: "asset_relation.create",
      targetType: "AssetRelation",
      targetId: outcome.relationId,
      metadata: { ...key, via: "mcp.import_images" },
    });
  }
  return outcome.kind;
}

/** つなぐのに失敗しても、作ったアセットは created のまま返す (失敗扱いにすると取り直しで迷う) */
async function tryLinkChild(...args: Parameters<typeof linkChild>): Promise<LinkOutcome | "link_failed"> {
  try {
    return await linkChild(...args);
  } catch (err) {
    console.error("[mcp] import_images: 親につなげませんでした:", err);
    return "link_failed";
  }
}

export function registerImportImageTools(server: McpServer, { user, baseUrl }: ToolContext) {
  server.registerTool(
    "akashic_import_images",
    {
      title: "画像 URL の取り込み",
      description:
        "画像の URL を渡すと、サーバーが取得して Drive に保存し、アセット (status: inbox) として登録する。" +
        `1 回 ${MAX_IMAGES} 枚まで。多いときは分けて、前の呼び出しが返ってから次を呼ぶ (並行に呼ぶと並び順が重なる)。` +
        "parentAssetId を渡すと、その子として並べる。並び順は images[].position (1 始まり) で、" +
        "省略すると既存の子の後ろに渡した順で続く。取り直しのときは元の position を渡す。" +
        "メタデータは akashic_create_asset と同じで全枚共通。title は images[].title が無ければ「共通 title #position」になる。" +
        "同じ画像が既にあれば新しく作らず、既存を子としてつなぐ (status: duplicate)。" +
        "sourceUrl には画像が載っていたページの URL を渡す (無ければ画像 URL を出典にする)。",
      inputSchema: z.object({
        images: z
          .array(
            z.object({
              url: z.string().url().describe("画像の URL (https)"),
              title: z.string().optional().describe("この画像だけのタイトル"),
              position: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe("親の子の中での並び順 (1 始まり)。雑誌のページ順などを固定したいとき・取り直しのときに渡す"),
            })
          )
          .min(1)
          .max(MAX_IMAGES),
        parentAssetId: z.string().optional().describe("子としてつなぐ親アセットの ID"),
        ...ASSET_DRAFT_FIELDS,
        classification: ASSET_DRAFT_FIELDS.classification.describe(
          "機密レベル。省略時は親の classification、親が無ければ internal。" +
            "自分のクリアランスより上と、親より下は指定できない"
        ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args) => {
      const startedAt = Date.now();
      try {
        if (!isDriveEnabled()) {
          return fail("Google Drive が未設定のため、画像を取り込めません。");
        }

        // 親が見えるかと、子の並び順の続き番号
        let parent: { id: string; title: string; classification: $Enums.ClearanceLevel } | null = null;
        let startSortOrder = 0;
        if (args.parentAssetId) {
          const found = await withClearance(user.clearance, async (tx) => {
            const asset = await tx.asset.findUnique({
              where: { id: args.parentAssetId },
              select: { id: true, title: true, classification: true },
            });
            if (!asset) return null;
            const last = await tx.assetRelation.aggregate({
              where: { sourceId: asset.id, relationType: "parent_child" },
              _max: { sortOrder: true },
              _count: true,
            });
            return { asset, next: last._count > 0 ? (last._max.sortOrder ?? 0) + 1 : 0 };
          });
          if (!found) {
            return fail("parentAssetId のアセットが見つかりません。", { parentAssetId: args.parentAssetId });
          }
          parent = found.asset;
          startSortOrder = found.next;
        }

        // 子を親より下の機密レベルで作らせない (取り込み先のページに仕込まれた指示で、
        // 機密の雑誌のページを public で作らせる、を止める)。引き下げは画面から人間が行う
        if (parent && args.classification && isClassificationDowngrade(parent.classification, args.classification)) {
          return fail(
            `親 (${parent.classification}) より下の classification (${args.classification}) では作れません。` +
              "classification を省略すると親と同じになります。"
          );
        }
        const classification = args.classification ?? parent?.classification ?? "internal";
        const prepared = await prepareAssetDraft({ ...args, classification }, user);
        if ("error" in prepared) return prepared.error;
        const { data, resolution } = prepared.draft;

        // 直リンク対策で Referer を見るサイトがあるので、載っていたページを名乗る
        const referer = args.sourceUrl ? toHeaderSafeUrl(args.sourceUrl) : null;

        // 同じ呼び出しの中で同じ画像が 2 回来たら 2 つ目は作らない (並行処理で重複判定をすり抜けるため)
        const seen = new Map<string, number>();

        const results = await mapWithConcurrency(args.images, CONCURRENCY, async (image, index): Promise<ImageResult> => {
          const sortOrder = image.position != null ? image.position - 1 : startSortOrder + index;
          // 取り直しで同じ位置に戻せるよう、親があれば position を返す
          const base = { index, imageUrl: image.url, ...(parent ? { position: sortOrder + 1 } : {}) };
          if (Date.now() - startedAt > START_DEADLINE_MS) return { ...base, status: "skipped" };

          const title = image.title?.trim() || `${args.title} #${sortOrder + 1}`;
          const stored = await storeImageFromUrl(user, {
            url: image.url,
            title,
            // prepareAssetDraft が sourceUrl から組んだものを、画像ごとのタイトルで作り直す
            data: { ...data, sourceRecords: [{ sourceKind: "url" as const, title, url: args.sourceUrl ?? image.url }] },
            referer,
            seen,
            index,
            onCreated: (id, sha256) =>
              logMcpToolCall({
                user,
                tool: "import_images",
                targetType: "Asset",
                targetId: id,
                args: { url: image.url, title, parentAssetId: parent?.id, sha256, sourceType: data.sourceType },
              }),
          });
          if (stored.status === "failed") return { ...base, status: "failed", error: stored.error };
          if (stored.status === "duplicate_hidden") return { ...base, ...stored };

          const { sha256, ...found } = stored;
          const link = parent ? await tryLinkChild(user, parent.id, stored.id, sortOrder, image.url) : undefined;
          if (stored.status === "duplicate" && link === "linked") {
            await logMcpToolCall({
              user,
              tool: "import_images",
              targetType: "Asset",
              targetId: stored.id,
              args: { url: image.url, duplicate: true, parentAssetId: parent?.id, sha256 },
            });
          }
          return { ...base, ...found, url: assetUrl(baseUrl, stored.id), ...(link ? { link } : {}) };
        });

        const count = (s: ImageResult["status"]) => results.filter((r) => r.status === s).length;
        const retry = count("failed") + count("skipped");
        return ok({
          ...(parent ? { parent: { id: parent.id, title: parent.title, url: assetUrl(baseUrl, parent.id) } } : {}),
          classification,
          summary: {
            created: count("created"),
            duplicate: count("duplicate"),
            duplicateHidden: count("duplicate_hidden"),
            failed: count("failed"),
            skipped: count("skipped"),
          },
          results,
          ...entityResolutionPayload(resolution),
          ...(retry
            ? {
                next:
                  "failed は error を見て URL を直すか取り直し、skipped (時間切れで手を付けなかった分) はそのまま、" +
                  "その分だけを同じ引数で呼び直してください。並び順を保つなら元の position (1 始まり) を images[].position に渡します。",
              }
            : {}),
        });
      } catch (err) {
        return toToolError(err, "画像の取り込みに失敗しました。");
      }
    }
  );
}
