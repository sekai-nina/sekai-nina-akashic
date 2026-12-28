"use server";

import { revalidatePath } from "next/cache";
import { renderSVG } from "uqr";
import { requireRole } from "@/lib/auth/require-role";
import { finishOtp, resumeRemote, startOtp, stopRemote } from "@/lib/fitan/remote-store";
import { OpError } from "@/lib/ops/define";

/**
 * Discord からの公開・削除の設定。どれも、二段階認証でログインした admin が自分の分だけを変える
 * (`requireRole` → `auth()` が JWT と二段階認証を毎回確かめる)。
 */
const PATH = "/admin/discord";

export type StartResult = { qr: string; secret: string; uri: string } | { error: string };

/** QR と秘密は、この返事で 1 回だけ渡す */
export async function startOtpAction(): Promise<StartResult> {
  const user = await requireRole(["admin"]);
  try {
    const { uri, secret } = await startOtp(user);
    return { qr: `data:image/svg+xml,${encodeURIComponent(renderSVG(uri, { border: 2 }))}`, secret: secret.replace(/(.{4})(?=.)/g, "$1 "), uri };
  } catch (e) {
    if (e instanceof OpError) return { error: e.message };
    throw e;
  }
}

export async function finishOtpAction(code: string): Promise<{ error: string | null }> {
  const user = await requireRole(["admin"]);
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return { error: "6 桁の数字を入れてください" };
  try {
    await finishOtp(user, code);
  } catch (e) {
    if (e instanceof OpError) return { error: e.message };
    throw e;
  }
  revalidatePath(PATH);
  return { error: null };
}

export async function stopAction(): Promise<void> {
  await stopRemote(await requireRole(["admin"]), "screen");
  revalidatePath(PATH);
}

export async function resumeAction(): Promise<void> {
  await resumeRemote(await requireRole(["admin"]));
  revalidatePath(PATH);
}
