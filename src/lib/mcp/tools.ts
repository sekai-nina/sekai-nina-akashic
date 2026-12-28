import * as z from "zod";
import { $Enums } from "@prisma/client";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ApiKeyUser } from "@/lib/api-auth";
import { withClearance } from "@/lib/db";
import { isClassificationDowngrade } from "@/lib/classification";
import { invalidateAssets, invalidateDossiers, invalidatePlaces } from "@/lib/cache";
import { parseDateOnly } from "@/lib/domain/coverage";
import { getAsset, getAssetClassification, updateAsset } from "@/lib/domain/assets";
import { getFaceSummary } from "@/lib/domain/faces";
import { intakeAsset } from "@/lib/domain/asset-intake";
import { NinaAuthorConflictError, setNinaAppearance } from "@/lib/domain/nina-appearance";
import { createClip } from "@/lib/domain/clips";
import { ClipAssetNotFoundError, ClipInputError } from "@/lib/clips/errors";
import { NINA_APPEARANCES } from "@/lib/nina";
import { listEntities, searchEntities } from "@/lib/domain/entities";
import { createPlace, getPlaceById, listPlaces, updatePlace } from "@/lib/domain/places";
import { search, type SearchQuery } from "@/lib/search";
import {
  normalizeText,
  describeEnum,
  ASSET_STATUS_LABELS,
  ENTITY_TYPE_LABELS,
  PLACE_KIND_LABELS,
} from "@/lib/utils";
import { resolveGoogleMapsUrl } from "@/lib/places/resolve-google-maps-url";
import { ASSET_DRAFT_FIELDS, DATE_ONLY, createdAssetPayload, prepareAssetDraft, rejectAboveClearance } from "./asset-input";
import { logMcpToolCall } from "./audit";
import { entityResolutionHint, resolveEntityNames } from "./entity-resolution";
import { assetUrl, toAssetDetail, toEntitySummary, toPlaceSummary, toSearchItem } from "./format";
import { fail, ok, toToolError } from "./result";
import { registerArticleReadTools, registerArticleWriteTools } from "./tools-articles";
import { registerUploadTools } from "./tools-upload";
import { registerImportImageTools } from "./tools-import-images";
import { DiscordMemoInputSchema, isAllowedDiscordMemoChannel, parseDiscordMemoInput, toDiscordMemoAsset } from "./discord-memo";

// ============================================================
// 共通ヘルパー
// ============================================================

const DEFAULT_PER_PAGE = 20;
/** 検索は 1 件あたりのスニペットが大きいので上限を低めにする */
const MAX_SEARCH_PER_PAGE = 50;
/** エンティティは 1 件が小さいので多めに返せる */
const MAX_ENTITY_PER_PAGE = 100;
/** クリップのメモ・引用の上限 (POST /api/v1/clips と同じ) */
const MAX_CLIP_TEXT_LENGTH = 10000;

/**
 * 機密レベルの引き下げを拒否する。問題なければ null。
 *
 * assertClearance は上位を付ける操作しか止めないので、restricted -> public のような
 * 引き下げは素通りする。MCP は LLM がツールを呼ぶ経路で、プロンプトインジェクション
 * 1 回で機密アセットを公開扱いに落とせてしまうため、既存レコードの再分類は
 * 「引き上げのみ」に制限する。引き下げは画面から人間が行う。
 */
function rejectClassificationDowngrade(
  current: string,
  requested: string | undefined
) {
  if (!requested) return null;
  if (!isClassificationDowngrade(current, requested)) return null;
  return fail(
    `機密レベルの引き下げ (${current} -> ${requested}) は MCP からは行えません。` +
      `引き上げのみ可能です。引き下げが必要なら画面から操作してください。`
  );
}

/** Google Maps URL の解決失敗を、原因ごとの文言に落とす */
function failResolveUrl(
  error: "invalid_url" | "unsupported_host" | "no_coordinates",
  googleMapsUrl: string,
  expanded?: string
) {
  if (error === "invalid_url") {
    return fail("googleMapsUrl が URL として解釈できません。", { googleMapsUrl });
  }
  if (error === "unsupported_host") {
    return fail(
      "Google Maps 以外の URL は受け付けません。maps.google.com / google.com/maps / maps.app.goo.gl の URL を渡してください。",
      { googleMapsUrl, ...(expanded && expanded !== googleMapsUrl ? { expanded } : {}) }
    );
  }
  return fail(
    "URL から緯度経度を取り出せませんでした。latitude / longitude を直接指定してください。",
    { ...(expanded ? { expanded } : {}) }
  );
}

function hasWrite(user: ApiKeyUser): boolean {
  return user.permissions.includes("write");
}

// ============================================================
// ツール登録
// ============================================================

export interface ToolContext {
  user: ApiKeyUser;
  baseUrl: string;
}

/**
 * MCP サーバーにツールを登録する。
 *
 * ハンドラは毎リクエスト新しい McpServer に対して呼ばれるので、キーの
 * permissions を見て登録するツール自体を変えられる。write を持たないキーには
 * 書き込みツールを **そもそも見せない** (tools/list に出さない)。
 */
export function registerAkashicTools(server: McpServer, ctx: ToolContext) {
  registerReadTools(server, ctx);
  registerArticleReadTools(server, ctx);
  if (hasWrite(ctx.user)) {
    registerWriteTools(server, ctx);
    registerArticleWriteTools(server, ctx);
    registerUploadTools(server, ctx);
    registerImportImageTools(server, ctx);
  }
}

// ------------------------------------------------------------
// 読み取り
// ------------------------------------------------------------

function registerReadTools(server: McpServer, { user, baseUrl }: ToolContext) {
  server.registerTool(
    "akashic_search",
    {
      title: "アセット検索",
      description:
        "Akashic のアセット (画像・動画・ブログ本文・トークなど) を全文検索する。" +
        "本文・タイトル・OCR・書き起こしが対象。返る id は akashic_get_asset / akashic_update_asset にそのまま渡せる。",
      inputSchema: z.object({
        q: z
          .string()
          .describe(
            "検索語。**空白では分割されない**（「坂井新奈 渋谷」は 1 つの語として扱われる）。" +
              "複数語を OR 検索したいときは「坂井新奈/渋谷」のようにスラッシュで区切る。" +
              "URL を渡すとその URL に一致するアセットを探す。"
          ),
        target: z
          .enum(["all", "assets", "texts"])
          .optional()
          .describe("既定は all。texts にすると本文のみを検索する"),
        kinds: z
          .array(z.enum($Enums.AssetKind))
          .optional()
          .describe("アセット種別で絞る (複数指定は OR)"),
        status: z.enum($Enums.AssetStatus).optional(),
        trustLevel: z.enum($Enums.TrustLevel).optional(),
        sourceType: z.enum($Enums.SourceType).optional(),
        entityNames: z
          .array(z.string())
          .optional()
          .describe("この名前のエンティティ (人物・タグ・聖地) が紐づくアセットに絞る"),
        entityMatch: z
          .enum(["any", "all"])
          .optional()
          .describe("entityNames の結合方法。既定は any (いずれかを含む)"),
        appearing: z
          .array(z.string())
          .optional()
          .describe(
            "顔認識でこの人物 (メンバー) が写っている画像に絞る。複数指定すると全員が同じ画像に写っているものだけ (「坂井新奈と X が一緒に写っている」)。" +
              "entityNames と違い、ブログの書き手などのタグでは当たらない。顔認識は画像とトークの動画が対象 (それ以外の動画・本文は当たらない)"
          ),
        dateFrom: DATE_ONLY.optional().describe("公開日/放送日の下限 (JST)"),
        dateTo: DATE_ONLY.optional().describe("公開日/放送日の上限 (JST)"),
        ninaAppearance: z
          .enum(NINA_APPEARANCES)
          .optional()
          .describe(
            "坂井新奈が出ているかで絞る。appears = 出ている (坂井新奈が紐づく) / absent = 確認して出ていない / " +
              "unchecked = まだ誰も確認していない。出演一覧を更新するときは kinds・entityNames・日付と組み合わせて unchecked を出す"
          ),
        page: z.number().int().min(1).optional(),
        perPage: z.number().int().min(1).max(MAX_SEARCH_PER_PAGE).optional().describe(`既定 ${DEFAULT_PER_PAGE}、最大 ${MAX_SEARCH_PER_PAGE}`),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      let entityIds: string[] | undefined;
      let appearingIds: string[] | undefined;
      let hint: string | undefined;

      if (args.entityNames && args.entityNames.length > 0) {
        const resolution = await resolveEntityNames(args.entityNames, {
          clearance: user.clearance,
        });
        hint = entityResolutionHint(resolution);
        entityIds = resolution.resolved.map((e) => e.id);

        if (entityIds.length === 0) {
          // 名前が 1 つも解決できていない状態で絞り込みを外すと、
          // 「絞ったつもりの結果」を返してしまうので空で返す。
          // 空白のみの名前は resolveEntityNames が捨てるため hint が出ない。理由なしの 0 件を避ける
          return ok({
            total: 0,
            page: args.page ?? 1,
            perPage: args.perPage ?? 20,
            items: [],
            hint:
              hint ??
              "entityNames に有効な名前がありません。空文字や空白のみの要素を除いて指定し直してください。",
          });
        }
      }

      if (args.appearing && args.appearing.length > 0) {
        const resolution = await resolveEntityNames(args.appearing, { clearance: user.clearance });
        // 顔認識は人物だけ。同名のタグがあって曖昧なときは人物の候補を採る
        const persons = [
          ...resolution.resolved.filter((e) => e.type === "person"),
          ...resolution.ambiguous.flatMap((a) => a.candidates.filter((c) => c.type === "person").slice(0, 1)),
        ];
        const notPersons = [
          ...resolution.unresolved,
          ...resolution.resolved.filter((e) => e.type !== "person").map((e) => e.inputName),
          ...resolution.ambiguous.filter((a) => !a.candidates.some((c) => c.type === "person")).map((a) => a.inputName),
        ];
        appearingIds = [...new Set(persons.map((e) => e.id))];
        // 1 人でも解決できなければ「全員が写っている」は成り立たないので、絞り込みを外さずに空で返す
        if (notPersons.length > 0 || appearingIds.length === 0) {
          return ok({
            total: 0,
            page: args.page ?? 1,
            perPage: args.perPage ?? 20,
            items: [],
            hint:
              notPersons.length > 0
                ? `appearing の「${notPersons.join("」「")}」に一致するメンバーがいません。akashic_list_entities (type: person) で名前を確かめてください。`
                : "appearing に有効な人物名がありません。",
          });
        }
      }

      const query: SearchQuery = {
        q: args.q,
        target: args.target ?? "all",
        kinds: args.kinds,
        status: args.status,
        trustLevel: args.trustLevel,
        sourceType: args.sourceType,
        entityIds,
        entityMatch: args.entityMatch,
        appearingIds,
        dateFrom: args.dateFrom ? parseDateOnly(args.dateFrom) ?? undefined : undefined,
        dateTo: args.dateTo ? parseDateOnly(args.dateTo) ?? undefined : undefined,
        ninaAppearance: args.ninaAppearance,
        page: args.page ?? 1,
        perPage: args.perPage ?? 20,
      };

      try {
        const result = await search(query, user.clearance);

        return ok({
          total: result.total,
          page: result.page,
          perPage: result.perPage,
          items: result.items.map((item) => toSearchItem(item, baseUrl)),
          ...(hint ? { hint } : {}),
        });
      } catch (err) {
        return toToolError(err, "検索に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_get_asset",
    {
      title: "アセット詳細取得",
      description:
        "アセット 1 件の詳細を取得する。本文 (テキスト)、紐づくエンティティ、出典レコードを含む。" +
        "画像に顔認識の結果があれば faces に写っている人物を返す (ブログ本文・トークは子の画像の分を appearingInChildren にまとめる)。" +
        "entities の role は写っているとは限らない (author = 書き手) ので、写っている人は faces を見る。" +
        "本文が長い場合は先頭 4000 文字までに切り詰められる。",
      inputSchema: z.object({
        id: z.string().describe("アセット ID (akashic_search が返す id)"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const [asset, faces] = await Promise.all([getAsset(id, user.clearance), getFaceSummary(user.clearance, id)]);
      if (!asset) {
        return fail(
          "アセットが見つかりません。ID が誤っているか、クリアランスが足りず参照できません。",
          { id }
        );
      }
      return ok(toAssetDetail(asset, baseUrl, faces));
    }
  );

  server.registerTool(
    "akashic_list_entities",
    {
      title: "エンティティ検索",
      description:
        "人物 (メンバー)・聖地・タグ・番組などのエンティティを検索する。" +
        "アセット登録時に entityNames へ渡す正式名称を確かめるときに使う。",
      inputSchema: z.object({
        q: z
          .string()
          .optional()
          .describe(
            "部分一致で絞る。省略すると全体をページングして返す。" +
              "q を指定した場合はページングが効かず、上位 perPage 件までを返す (総件数は分からない)"
          ),
        type: z
          .enum($Enums.EntityType)
          .optional()
          .describe(describeEnum(ENTITY_TYPE_LABELS)),
        page: z.number().int().min(1).optional().describe("q 省略時のみ有効"),
        perPage: z.number().int().min(1).max(MAX_ENTITY_PER_PAGE).optional().describe(`既定 ${DEFAULT_PER_PAGE}、最大 ${MAX_ENTITY_PER_PAGE}`),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ q, type, page, perPage }) => {
      const limit = perPage ?? DEFAULT_PER_PAGE;

      if (q && q.trim()) {
        // searchEntities は総件数を数えないので total は返さない (打ち切り後の件数を
        // total と称すると、AI が「これで全部」と誤認する)
        const items = await searchEntities(
          q.trim(),
          type,
          limit,
          user.clearance
        );
        return ok({
          returned: items.length,
          perPage: limit,
          hasMore: items.length === limit,
          items: items.map(toEntitySummary),
        });
      }

      const result = await listEntities(
        type,
        page ?? 1,
        limit,
        user.clearance
      );
      return ok({
        total: result.total,
        page: page ?? 1,
        perPage: limit,
        items: result.items.map(toEntitySummary),
      });
    }
  );

  server.registerTool(
    "akashic_list_places",
    {
      title: "聖地一覧",
      description:
        "登録済みの聖地 (ロケ地・訪問先) を一覧する。緯度経度・住所・Google Maps URL を含む。" +
        "同じ場所を二重登録しないよう、akashic_create_place の前に必ず確認する。",
      inputSchema: z.object({
        q: z.string().optional().describe("聖地名の部分一致で絞る"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ q }) => {
      const places = await listPlaces(user.clearance);
      const needle = q?.trim() ? normalizeText(q.trim()) : null;
      const filtered = needle
        ? places.filter((p) => normalizeText(p.entity.canonicalName).includes(needle))
        : places;

      return ok({
        total: filtered.length,
        items: filtered.map((p) => toPlaceSummary(p, baseUrl)),
      });
    }
  );
}

// ------------------------------------------------------------
// 書き込み
// ------------------------------------------------------------

function registerWriteTools(server: McpServer, { user, baseUrl }: ToolContext) {
  server.registerTool(
    "akashic_import_discord_memo",
    {
      title: "Discordメモの投稿の登録",
      description:
        "「新奈メモ」または「フィールドワーク」の投稿そのものを、人に頼まれたときだけ" +
        "Akashic の inbox アセットとして登録する。発言は akashic_create_clip、場所は akashic_create_place で残すのが基本で、" +
        "投稿自体を記録として残したいときだけ使う。" +
        "添付ファイルは扱わず、本文・投稿者・投稿時刻・元メッセージURLだけを保存する。" +
        "同じDiscordメッセージは重複登録せず、既存のアセットを返す。",
      inputSchema: DiscordMemoInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (rawArgs) => {
      const args = parseDiscordMemoInput(rawArgs);
      if (!isAllowedDiscordMemoChannel(args)) {
        return fail("このDiscordチャンネルからのメモ取り込みは許可されていません。");
      }
      const classification = args.classification ?? "internal";
      const above = rejectAboveClearance(user, classification);
      if (above) return above;

      const findExisting = () =>
        withClearance(user.clearance, (tx) =>
          tx.asset.findUnique({
            where: {
              discordGuildId_discordChannelId_discordMessageId: {
                discordGuildId: args.guildId,
                discordChannelId: args.channelId,
                discordMessageId: args.messageId,
              },
            },
            select: { id: true, title: true, kind: true, status: true, classification: true },
          })
        );

      const existing = await findExisting();
      if (existing) {
        return ok({ ...createdAssetPayload(existing, null, baseUrl), created: false, duplicate: true });
      }

      try {
        const asset = await intakeAsset(toDiscordMemoAsset(args), user.id, user.clearance);

        await logMcpToolCall({
          user,
          tool: "import_discord_memo",
          targetType: "Asset",
          targetId: asset.id,
          args: { channel: args.channel, messageId: args.messageId, classification },
        });

        return ok({ ...createdAssetPayload(asset, null, baseUrl), created: true, duplicate: false });
      } catch (err) {
        // findUnique → create の間に同じ投稿を別の承諾処理が登録した場合も、
        // 閲覧可能なら既存行を返す。見えない場合は存在を明かさない。
        if (err instanceof Error && err.message.includes("Unique constraint failed")) {
          const concurrent = await findExisting();
          if (concurrent) {
            return ok({ ...createdAssetPayload(concurrent, null, baseUrl), created: false, duplicate: true });
          }
          return fail("Discordメモを登録できませんでした。");
        }
        return toToolError(err, "Discordメモの登録に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_create_asset",
    {
      title: "アセットの下書き登録",
      description:
        "アセットを新規登録する。status は必ず inbox になり、人間が /inbox で仕分けする前提の下書きとして入る。" +
        "エンティティは名前で指定でき、既存に一致したものだけが紐づく " +
        "(一致しない名前は unresolvedEntities として返る)。" +
        "画像・動画などファイル本体を Drive に上げて登録するときは akashic_begin_upload を使う。",
      inputSchema: z.object({
        kind: z.enum($Enums.AssetKind).describe("アセット種別。Discord のテキスト投稿なら text"),
        ...ASSET_DRAFT_FIELDS,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      const prepared = await prepareAssetDraft(args, user);
      if ("error" in prepared) return prepared.error;
      const { data, resolution } = prepared.draft;

      try {
        const asset = await intakeAsset({ ...data, kind: args.kind }, user.id, user.clearance);

        await logMcpToolCall({
          user,
          tool: "create_asset",
          targetType: "Asset",
          targetId: asset.id,
          args: { kind: args.kind, title: args.title, sourceType: data.sourceType },
        });

        return ok(createdAssetPayload(asset, resolution, baseUrl));
      } catch (err) {
        return toToolError(err, "アセットの作成に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_update_asset",
    {
      title: "アセット更新",
      description:
        "既存アセットのメタデータ・ステータス・本文を更新する。" +
        "本文は upsertTexts で textType 単位に上書きする (指定しない textType は残る)。" +
        "エンティティは追加のみで、既存の紐づけは外れない。",
      inputSchema: z.object({
        id: z.string().describe("アセット ID"),
        title: z.string().optional(),
        description: z.string().optional(),
        status: z
          .enum($Enums.AssetStatus)
          .optional()
          .describe(describeEnum(ASSET_STATUS_LABELS)),
        trustLevel: z.enum($Enums.TrustLevel).optional(),
        canonicalDate: DATE_ONLY.optional().describe("公開日・放送日 (JST)"),
        classification: z
          .enum($Enums.ClearanceLevel)
          .optional()
          .describe(
            "機密レベル。**引き上げのみ可能**で、現在より低い値を指定するとエラーになる " +
              "(引き下げは画面から人間が行う)。自分のクリアランスより上も指定できない"
          ),
        upsertTexts: z
          .array(
            z.object({
              textType: z.enum($Enums.TextType),
              content: z.string(),
              language: z.string().optional(),
            })
          )
          .optional()
          .describe("指定した textType のテキストを置き換える。他の textType は保持される"),
        entityNames: z.array(z.string()).optional().describe("追加で紐づけたいエンティティ名"),
        createMissingEntities: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => {
      if (args.classification) {
        const above = rejectAboveClearance(user, args.classification);
      if (above) return above;
      }

      // 存在チェックだけなので本文まで引かない。直後に updateAsset が
      // リレーション込みで取り直すため、フル取得だと本文を 2 回転送することになる
      const existing = await getAssetClassification(args.id, user.clearance);
      if (!existing) {
        return fail(
          "アセットが見つかりません。ID が誤っているか、クリアランスが足りず参照できません。",
          { id: args.id }
        );
      }

      const downgradeA = rejectClassificationDowngrade(
        existing.classification,
        args.classification
      );
      if (downgradeA) return downgradeA;

      const resolution = args.entityNames?.length
        ? await resolveEntityNames(args.entityNames, {
            createMissing: args.createMissingEntities,
            clearance: user.clearance,
          })
        : null;

      try {
        const asset = await updateAsset(
          args.id,
          {
            title: args.title,
            description: args.description,
            status: args.status,
            trustLevel: args.trustLevel,
            canonicalDate: args.canonicalDate ? parseDateOnly(args.canonicalDate) : undefined,
            classification: args.classification,
            upsertTexts: args.upsertTexts?.map((t) => ({
              textType: t.textType,
              content: t.content,
              language: t.language,
            })),
            entities: resolution?.resolved.map((e) => ({ entityId: e.id })),
          },
          user.id,
          user.clearance
        );

        invalidateAssets();

        await logMcpToolCall({
          user,
          tool: "update_asset",
          targetType: "Asset",
          targetId: args.id,
          args: {
            updatedFields: Object.keys(args)
              .filter((k) => k !== "id")
              .join(","),
          },
        });

        const hint = resolution ? entityResolutionHint(resolution) : undefined;

        return ok({
          ...toAssetDetail(asset, baseUrl),
          ...(resolution?.created.length ? { createdEntities: resolution.created } : {}),
          ...(resolution?.unresolved.length ? { unresolvedEntities: resolution.unresolved } : {}),
          ...(resolution?.ambiguous.length ? { ambiguousEntities: resolution.ambiguous } : {}),
          ...(hint ? { hint } : {}),
        });
      } catch (err) {
        return toToolError(err, "アセットの更新に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_set_nina_appearance",
    {
      title: "坂井新奈の出演の記録",
      description:
        "アセット (番組・動画など) に坂井新奈が出ているかを記録する。" +
        "appears = 出ている (坂井新奈「出演」を紐づける) / absent = 見て確認したが出ていない / unchecked = 未確認に戻す。" +
        "実際に確認した結果だけを記録し、推測で absent にしない。坂井新奈が著者 (author) のアセットは unchecked にできない (写っていなければ absent にできる)。",
      inputSchema: z.object({
        id: z.string().describe("アセット ID"),
        status: z.enum(NINA_APPEARANCES),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ id, status }) => {
      try {
        const result = await setNinaAppearance(id, status, user.id, user.clearance);
        if (!result) {
          return fail(
            "アセットが見つかりません。ID が誤っているか、クリアランスが足りず参照できません。",
            { id }
          );
        }
        invalidateAssets();
        await logMcpToolCall({ user, tool: "set_nina_appearance", targetType: "Asset", targetId: id, args: { status } });
        return ok({ id, ninaAppearance: result, url: assetUrl(baseUrl, id) });
      } catch (err) {
        if (err instanceof NinaAuthorConflictError) return fail(err.message, { id });
        return toToolError(err, "出演の記録に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_create_clip",
    {
      title: "クリップの作成",
      description:
        "アセットの一節 (発言の引用など) をクリップとして残す。画面の「クリップ」と同じもの。" +
        "excerpt は本文からの引用 (原文ママ)、note はその背景や補足のメモ。どちらか一方は必須。" +
        "引用の位置は本文から探し、見つからなければ文字列だけ保存する (located: false。動画など本文の無いアセットはこちらになる)。" +
        "同じアセットに何度でも作れるので、作る前に重複していないか確かめる。" +
        "クリップは internal のプールに入るので、excerpt・note に internal より上のアセットの内容を書かない。",
      inputSchema: z.object({
        assetId: z.string().min(1).max(100).describe("アセット ID"),
        excerpt: z.string().max(MAX_CLIP_TEXT_LENGTH).optional().describe("本文からの引用 (原文ママ)"),
        note: z.string().max(MAX_CLIP_TEXT_LENGTH).optional().describe("背景・補足のメモ"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ assetId, excerpt, note }) => {
      // 画面と REST (/api/v1/clips) と同じく viewer は弾く
      if (user.role !== "admin" && user.role !== "member") {
        return fail("クリップを作る権限がありません。");
      }
      try {
        const item = await createClip(user, { assetId, excerpt, note, auditMetadata: { apiKeyId: user.apiKeyId, via: "mcp" } });
        invalidateDossiers();
        await logMcpToolCall({ user, tool: "create_clip", targetType: "DossierItem", targetId: item.id, args: { assetId } });
        return ok({ id: item.id, assetId, located: item.excerptStart != null, url: assetUrl(baseUrl, assetId) });
      } catch (err) {
        if (err instanceof ClipAssetNotFoundError) {
          return fail("アセットが見つかりません。ID が誤っているか、クリアランスが足りず参照できません。", { assetId });
        }
        if (err instanceof ClipInputError) return fail(err.message, { assetId });
        return toToolError(err, "クリップの作成に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_create_place",
    {
      title: "聖地登録",
      description:
        "聖地 (ロケ地・訪問先) を新規登録する。googleMapsUrl を渡せば短縮 URL を展開して緯度経度と地点名を取り出す。" +
        "緯度経度を直接渡してもよい。登録前に akashic_list_places で重複を確認すること。",
      inputSchema: z.object({
        googleMapsUrl: z
          .string()
          .url()
          .optional()
          .describe("Google Maps の URL。maps.app.goo.gl の短縮 URL も可"),
        name: z
          .string()
          .optional()
          .describe("聖地名。省略時は googleMapsUrl から取れた地点名を使う"),
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
        address: z.string().optional(),
        description: z.string().optional().describe("何の聖地かの説明 (出演回・エピソード等)"),
        aliases: z.array(z.string()).optional().describe("別名・通称"),
        kind: z
          .enum($Enums.PlaceKind)
          .optional()
          .describe(
            "聖地の種類 (公開サイトの地図でピンのアイコンになる): " + describeEnum(PLACE_KIND_LABELS)
          ),
        area: z
          .string()
          .optional()
          .describe(
            "聖地マップのエリア名 (例: 東京 / 横浜・川崎 / 名古屋)。akashic_list_places で既存のエリア名を確認し、同じ表記を使う"
          ),
        classification: z
          .enum($Enums.ClearanceLevel)
          .optional()
          .describe("既定は internal。自分のクリアランスより上は指定できない"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      const classification = (args.classification ?? "internal");
      const above = rejectAboveClearance(user, classification);
      if (above) return above;

      let latitude = args.latitude;
      let longitude = args.longitude;
      let name = args.name?.trim();
      let googleMapsUrl = args.googleMapsUrl;

      if (args.googleMapsUrl && (latitude == null || longitude == null || !name)) {
        const resolved = await resolveGoogleMapsUrl(args.googleMapsUrl);
        if (!resolved.ok) {
          // 座標が別途渡っていれば no_coordinates は許容する (URL は出典として保存するだけ)
          const coordsGivenDirectly = latitude != null && longitude != null;
          if (resolved.error !== "no_coordinates" || !coordsGivenDirectly) {
            return failResolveUrl(resolved.error, args.googleMapsUrl, resolved.expanded);
          }
        } else {
          latitude = latitude ?? resolved.lat;
          longitude = longitude ?? resolved.lng;
          if (!name && resolved.name) name = resolved.name;
          googleMapsUrl = resolved.googleMapsUrl;
        }
      }

      if (!name) {
        return fail("聖地名が決まりません。name を指定してください。");
      }
      if (latitude == null || longitude == null) {
        return fail("緯度経度が決まりません。googleMapsUrl か latitude / longitude を指定してください。");
      }

      // Place.entityId は unique なので、同名エンティティに既に Place があると作成が失敗する。
      // Place は RLS 対象なので withClearance を通す (素の prisma だと無言で 0 行になり、
      // 重複チェックをすり抜けて Prisma の一意制約エラーになる)。
      const existingPlace = await withClearance(user.clearance, (tx) =>
        tx.place.findFirst({
          where: { entity: { type: "place", canonicalName: name } },
          select: { id: true },
        })
      );
      if (existingPlace) {
        return fail("同名の聖地が既に登録されています。akashic_update_place で更新してください。", {
          existingPlaceId: existingPlace.id,
          name,
        });
      }

      try {
        const place = await createPlace(
          {
            canonicalName: name,
            latitude,
            longitude,
            googleMapsUrl,
            address: args.address,
            description: args.description,
            aliases: args.aliases,
            kind: args.kind,
            area: args.area,
            classification,
          },
          user.clearance
        );

        invalidatePlaces();

        await logMcpToolCall({
          user,
          tool: "create_place",
          targetType: "Place",
          targetId: place.id,
          args: { name, latitude, longitude },
        });

        return ok(toPlaceSummary(place, baseUrl));
      } catch (err) {
        return toToolError(err, "聖地の登録に失敗しました。");
      }
    }
  );

  server.registerTool(
    "akashic_update_place",
    {
      title: "聖地更新",
      description:
        "登録済みの聖地を更新する。googleMapsUrl だけ渡した場合は、そこから緯度経度を取り直して更新する。",
      inputSchema: z.object({
        id: z.string().describe("聖地 ID (akashic_list_places が返す id)"),
        name: z.string().optional(),
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
        googleMapsUrl: z.string().url().optional(),
        address: z.string().optional(),
        description: z.string().optional(),
        kind: z
          .enum($Enums.PlaceKind)
          .nullable()
          .optional()
          .describe(
            "聖地の種類 (公開サイトの地図でピンのアイコンになる): " +
              describeEnum(PLACE_KIND_LABELS) +
              "。null で未設定に戻す"
          ),
        area: z
          .string()
          .nullable()
          .optional()
          .describe("聖地マップのエリア名。既存のエリア名と同じ表記を使う。null で未設定に戻す"),
        classification: z
          .enum($Enums.ClearanceLevel)
          .optional()
          .describe(
            "機密レベル。**引き上げのみ可能**で、現在より低い値を指定するとエラーになる " +
              "(引き下げは画面から人間が行う)。自分のクリアランスより上も指定できない"
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => {
      if (args.classification) {
        const above = rejectAboveClearance(user, args.classification);
      if (above) return above;
      }

      const existing = await getPlaceById(args.id, user.clearance);
      if (!existing) {
        return fail(
          "聖地が見つかりません。ID が誤っているか、クリアランスが足りず参照できません。",
          { id: args.id }
        );
      }

      const downgradeP = rejectClassificationDowngrade(
        existing.classification,
        args.classification
      );
      if (downgradeP) return downgradeP;

      let latitude = args.latitude;
      let longitude = args.longitude;
      let googleMapsUrl = args.googleMapsUrl;

      if (args.googleMapsUrl && (latitude == null || longitude == null)) {
        const resolved = await resolveGoogleMapsUrl(args.googleMapsUrl);
        if (!resolved.ok) {
          // ここで素通しすると URL だけ新しい場所に差し替わり、座標が古いまま残る
          return failResolveUrl(resolved.error, args.googleMapsUrl, resolved.expanded);
        }
        latitude = latitude ?? resolved.lat;
        longitude = longitude ?? resolved.lng;
        googleMapsUrl = resolved.googleMapsUrl;
      }

      try {
        const place = await updatePlace(
          args.id,
          {
            canonicalName: args.name,
            latitude,
            longitude,
            googleMapsUrl,
            address: args.address,
            description: args.description,
            kind: args.kind,
            area: args.area,
            classification: args.classification,
          },
          user.clearance
        );

        invalidatePlaces();

        await logMcpToolCall({
          user,
          tool: "update_place",
          targetType: "Place",
          targetId: args.id,
          args: {
            updatedFields: Object.keys(args)
              .filter((k) => k !== "id")
              .join(","),
          },
        });

        return ok({ ...toPlaceSummary(place, baseUrl), ...(place.takedown ? { takedown: place.takedown } : {}) });
      } catch (err) {
        return toToolError(err, "聖地の更新に失敗しました。");
      }
    }
  );
}
