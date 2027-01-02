import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { requireApiAuth } from "@/lib/api-auth";
import { addBlogVersion, BlogVersionInputError, setBlogGone, type BlogVersionInput } from "@/lib/domain/blog-versions";

const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const MAX_IMAGES = 200;
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });

/** 時差まで書いた日時。違えば null */
const dateOf = (v: unknown): Date | null => {
  const d = typeof v === "string" && ISO_DATETIME_RE.test(v) ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/**
 * 公開後に変わった公式ブログの、新しい版を送る (docs/api.md)。
 * body: { fetchedAt, content, images: [{ assetId, url, etag?, updatedAt? }] } か、ブログごと消えた・戻った { fetchedAt, gone: boolean }
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiAuth(request, "write");
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return bad("Invalid JSON body");

  const fetchedAt = dateOf(body.fetchedAt);
  if (!fetchedAt) return bad("fetchedAt must be an ISO 8601 datetime with offset");
  if (body.gone !== undefined) {
    if (typeof body.gone !== "boolean") return bad("gone must be a boolean");
    const result = await setBlogGone(id, body.gone ? fetchedAt : null, auth.clearance);
    return result ? NextResponse.json({ status: body.gone ? "gone" : "back", ...result }) : NextResponse.json({ error: "Blog not found" }, { status: 404 });
  }
  if (typeof body.content !== "string" || !body.content.trim()) return bad("content is required");
  const images = parseImages(body.images);
  if (!images) return bad("images must be [{ assetId, url, etag?, updatedAt? }]");

  try {
    const result = await addBlogVersion({ assetId: id, content: body.content, fetchedAt, images }, auth.clearance);
    if (!result) return NextResponse.json({ error: "Blog not found" }, { status: 404 });
    return NextResponse.json(result, { status: result.status === "unchanged" ? 200 : 201 });
  } catch (e) {
    if (e instanceof BlogVersionInputError) return bad(e.message);
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return NextResponse.json({ error: "Conflicting revision, retry" }, { status: 409 });
    throw e;
  }
}

function parseImages(value: unknown): BlogVersionInput["images"] | null {
  if (!Array.isArray(value) || value.length > MAX_IMAGES) return null;
  const out: BlogVersionInput["images"] = [];
  for (const v of value as Record<string, unknown>[]) {
    const { assetId, url, etag, updatedAt } = v ?? {};
    if (typeof assetId !== "string" || !assetId || typeof url !== "string" || !/^https:\/\//.test(url)) return null;
    if (etag !== undefined && typeof etag !== "string") return null;
    const at = updatedAt === undefined ? undefined : dateOf(updatedAt);
    if (at === null) return null;
    out.push({ assetId, url, ...(etag ? { etag } : {}), ...(at ? { updatedAt: at.toISOString() } : {}) });
  }
  return out;
}
