import { cache } from "react";
import { unstable_cache } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getVerifiedSession } from "@/lib/auth/verify-session";
import { prisma } from "./db";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
  clearance: string;
  avatarUrl: string | null;
}

export interface Session {
  user: SessionUser;
}

/** ユーザーの権限を変えたら、この控えを捨てる (`updateTag`)。時間切れだけだと、次の 1 回は古い権限が返る */
export const AUTH_USER_TAG = "auth-user";

/** Cache user DB lookup for 5 minutes to avoid a DB round-trip on every navigation */
const getCachedUser = unstable_cache(
  async (email: string) => {
    const user = await prisma.user.findUnique({
      where: { email },
    });
    if (!user) return null;
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      clearance: user.clearance,
      avatarUrl: user.avatarUrl,
    };
  },
  ["auth-user"],
  { revalidate: 300, tags: [AUTH_USER_TAG] }
);

/**
 * ログイン中の人。ログインしていない・確かめられない・二段階認証が済んでいないときは null。
 *
 * middleware を通らない入口 (matcher から外したパス・ほかのパスに送られた Server Action) もあるので、
 * middleware に任せず、JWT も二段階認証もここで毎回確かめる。
 * React.cache で包んであり、layout と page が呼んでも 1 回の描画で 1 度だけ動く。
 */
export const auth = cache(async (): Promise<Session | null> => {
  const session = await getVerifiedSession(await createClient());
  if (!session?.mfa) return null;

  const user = await getCachedUser(session.email);
  if (!user) return null;

  return { user };
});
