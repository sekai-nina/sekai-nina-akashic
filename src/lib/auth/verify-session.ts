import type { SupabaseClient, User } from "@supabase/supabase-js";

/** 確かめ終わった JWT から取った、ログイン中の人 */
export interface VerifiedSession {
  userId: string;
  email: string;
  /** 二段階認証まで済んだセッションか */
  mfa: boolean;
}

/** 認証サーバーの返事を待つ上限。過ぎたら通さない */
const VERIFY_TIMEOUT_MS = 5_000;

/**
 * Cookie のセッションを確かめて返す。確かめられなければ null (通さない)。
 *
 * `getClaims()` は公開鍵で JWT の署名と期限を手元で確かめる。鍵は 10 分ごとに取り直すだけなので、
 * 毎回の問い合わせは無い (共通鍵の JWT だけは、認証サーバーに聞く)。
 *
 * **`getSession()` が返す値 (`session.user` や期限) と、引数なしの `getAuthenticatorAssuranceLevel()` は
 * Cookie の中身そのままなので、判断に使わない。**
 */
export async function getVerifiedSession(supabase: SupabaseClient): Promise<VerifiedSession | null> {
  try {
    // 期限が近ければここで更新される。更新の途中で打ち切ると新しい Cookie を失うので、時間は切らない
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return null;

    const { data: verified, error } = await withTimeout(supabase.auth.getClaims(token));
    if (error) throw error;
    const claims = verified?.claims;
    if (!claims?.sub || !claims.email) return null;
    return { userId: claims.sub, email: claims.email, mfa: claims.aal === "aal2" };
  } catch (e) {
    // 期限切れ・JWT の形違いなどは、SDK が error で返さずに投げる
    console.warn("[auth] セッションを確かめられない:", e instanceof Error ? `${e.name}: ${e.message}` : "unknown");
    return null;
  }
}

/** 認証サーバーに聞いた本人の情報 (因子を含む)。届かなければ null */
export async function fetchAuthUser(supabase: SupabaseClient): Promise<User | null> {
  try {
    return (await withTimeout(supabase.auth.getUser())).data.user;
  } catch {
    return null;
  }
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("認証サーバーの返事が無い")), VERIFY_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
