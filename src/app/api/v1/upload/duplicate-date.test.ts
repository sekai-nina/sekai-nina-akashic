import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ findFirst: vi.fn(), updateAsset: vi.fn() }));
vi.mock("@/lib/api-auth", () => ({ requireApiAuth: async () => ({ id: "bot", clearance: "restricted", apiKeyId: "k" }) }));
vi.mock("@/lib/db", () => ({ prismaInternal: { asset: { findFirst: m.findFirst } }, withClearance: vi.fn() }));
vi.mock("@/lib/domain/assets", () => ({ updateAsset: m.updateAsset, createAsset: vi.fn() }));
vi.mock("@/lib/domain/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/drive", () => ({ isDriveEnabled: () => false }));
vi.mock("@/lib/thumbnails", () => ({ generateAndUploadThumbnails: vi.fn() }));

import { POST as upload } from "./route";
import { POST as complete } from "./complete/route";
import { POST as initiate } from "./initiate/route";

const FIRST = new Date("2026-07-21T03:09:26Z");
const LATER = "2026-07-22T00:40:45Z";
const json = (body: unknown) => new Request("http://x/", { method: "POST", body: JSON.stringify(body) });
const sourceRecords = [{ sourceKind: "other", title: "2 回目", publishedAt: LATER }];
const file = { filename: "a.jpg", mimeType: "image/jpeg", sha256: "abc" };

/** 3 つの受け口とも、同じ画像がもう一度来たときの扱いは同じ */
describe.each([
  ["/upload", () => {
    const f = new FormData();
    f.set("file", new File(["x"], "a.jpg", { type: "image/jpeg" }));
    f.set("canonicalDate", LATER);
    f.set("sourceRecords", JSON.stringify(sourceRecords));
    return upload(new Request("http://x/", { method: "POST", body: f }));
  }],
  ["/upload/complete", () => complete(json({ ...file, driveFileId: "d", fileSize: 1, canonicalDate: LATER, sourceRecords }))],
  ["/upload/initiate", () => initiate(json({ ...file, metadata: { canonicalDate: LATER, sourceRecords } }))],
] as const)("%s に同じ画像がもう一度来たとき", (_, send) => {
  beforeEach(() => vi.clearAllMocks());

  it("素材の日付は最初のまま。2 回目の日付は取り込み元に残る", async () => {
    m.findFirst.mockResolvedValue({ id: "a", title: "見本トーク 2026.7.21 12:09", classification: "internal", canonicalDate: FIRST });
    expect(await (await send()).json()).toMatchObject({ duplicate: true, existingId: "a" });
    const data = m.updateAsset.mock.calls[0][1];
    expect(data).not.toHaveProperty("canonicalDate");
    expect(data.sourceRecords).toEqual([{ ...sourceRecords[0], publishedAt: new Date(LATER) }]);
  });

  it("日付の無い素材には入れる", async () => {
    m.findFirst.mockResolvedValue({ id: "a", title: "", classification: "internal", canonicalDate: null });
    await send();
    expect(m.updateAsset.mock.calls[0][1].canonicalDate).toEqual(new Date(LATER));
  });
});
