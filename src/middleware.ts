import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { fetchAuthUser, getVerifiedSession } from "@/lib/auth/verify-session";

const MFA_EXEMPT_PREFIXES = ["/login", "/invite/", "/mfa/", "/api/auth/"];

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // JWT の署名を確かめる。期限切れなら更新され、新しい Cookie が上の setAll に渡る
  const session = await getVerifiedSession(supabase);

  const pathname = request.nextUrl.pathname;
  const isMfaExempt = MFA_EXEMPT_PREFIXES.some((p) => pathname.startsWith(p));

  // 二段階認証が済んでいない人を、その画面へ送る。ログインしていない人はそのまま通し、auth() が止める
  // (二段階認証の有無も auth() がもう一度見る)。
  // API キー認証の経路は matcher から外してあるのでここには来ない
  if (session && !session.mfa && !isMfaExempt) {
    // 登録済みかは認証サーバーに聞く (この途中の人だけ)。分からなければ verify へ。未登録なら画面が setup へ送る
    const user = await fetchAuthUser(supabase);
    const enrolled = !user || user.factors?.some((f) => f.status === "verified");
    const redirect = NextResponse.redirect(new URL(enrolled ? "/mfa/verify" : "/mfa/setup", request.url));
    // 更新した Cookie を転送の応答にも載せる。落とすと、使用済みの refresh token だけがブラウザーに残る
    supabaseResponse.cookies.getAll().forEach((c) => redirect.cookies.set(c));
    return redirect;
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    // API キー認証の経路 (/api/v1/, /api/mcp) と Vercel Cron (/api/cron/) は Cookie を持たないので
    // middleware を通す意味がない。matcher から外して Supabase クライアントの生成ごと省く。
    // MCP は 1 セッションで initialize → tools/list → tools/call と何往復もするので効く。
    "/((?!api/v1/|api/mcp|api/cron/|_next/static|_next/image|favicon.ico|icon.jpg|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
