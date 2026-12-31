"use server";

import { cookies } from "next/headers";
import { refresh } from "next/cache";
import { requireRole, requireUser } from "@/lib/auth/require-role";
import { createViewpoint, updateViewpoint, ViewpointInputError, VIEWPOINT_COOKIE } from "@/lib/domain/clip-viewpoints";

export type ViewpointResult = { ok: true; id?: string } | { ok: false; error: string };

/** Safari は画面から置いた Cookie を 7 日で消すので、サーバーが置く。置くと、今の画面の描き直しが返る */
async function remember(id: string | null) {
  const jar = await cookies();
  if (id) jar.set(VIEWPOINT_COOKIE, id, { path: "/", maxAge: 31_536_000, httpOnly: true, sameSite: "lax" });
  else jar.delete(VIEWPOINT_COOKIE);
}

async function guard(run: () => Promise<string | void>): Promise<ViewpointResult> {
  try {
    const id = await run();
    return id ? { ok: true, id } : { ok: true };
  } catch (e) {
    if (e instanceof ViewpointInputError) return { ok: false, error: e.message };
    throw e;
  }
}

/** 今の観点を選ぶ (null = 観点なし)。この端末だけ */
export async function chooseViewpointAction(id: string | null): Promise<void> {
  await requireUser();
  await remember(typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : null);
}

/** 足した観点は、そのまま今の観点にする */
export async function createViewpointAction(name: string): Promise<ViewpointResult> {
  const user = await requireRole(["admin"]);
  return guard(async () => {
    const { id } = await createViewpoint(user, String(name));
    await remember(id);
    return id;
  });
}

export async function renameViewpointAction(id: string, name: string): Promise<ViewpointResult> {
  const user = await requireRole(["admin"]);
  return guard(async () => {
    await updateViewpoint(user, String(id), { name: String(name) });
    refresh();
  });
}

/** 使わなくする・また使う。付けた印は残る */
export async function archiveViewpointAction(id: string, archived: boolean): Promise<ViewpointResult> {
  const user = await requireRole(["admin"]);
  return guard(async () => {
    await updateViewpoint(user, String(id), { archived: archived === true });
    refresh();
  });
}
