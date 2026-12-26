import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { createAdminClient } from "@/lib/supabase/admin";
import { getInvitationByToken } from "@/lib/domain/invitations";
import { registerInvitedUser } from "@/lib/domain/users";

export async function POST(request: Request) {
  const body = await request.json();
  const { token, email, password, name } = body;

  if (!token || !email || !password || !name) {
    return NextResponse.json({ error: "必須項目が不足しています" }, { status: 400 });
  }

  if (password.length < 8) {
    return NextResponse.json({ error: "パスワードは8文字以上必要です" }, { status: 400 });
  }

  // Validate invitation
  const invitation = await getInvitationByToken(token);
  if (!invitation) {
    return NextResponse.json({ error: "招待が無効です" }, { status: 400 });
  }

  // If invitation is restricted to a specific email, verify it matches
  if (invitation.email && invitation.email !== email) {
    return NextResponse.json({ error: "このメールアドレスでは招待を使用できません" }, { status: 400 });
  }

  // Check if user already exists
  const existingUser = await prisma.user.findUnique({ where: { email } });
  if (existingUser) {
    return NextResponse.json({ error: "このメールアドレスは既に登録されています" }, { status: 400 });
  }

  // Create user in Supabase Auth
  const supabase = createAdminClient();
  const { data: created, error: authError } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (authError) {
    return NextResponse.json({ error: `登録に失敗しました: ${authError.message}` }, { status: 500 });
  }

  // 招待の使用・ユーザーの作成・記録を 1 つのトランザクションで行う。できなければログインも消す
  let user;
  try {
    user = await registerInvitedUser(token, { email, name });
  } catch {
    await supabase.auth.admin.deleteUser(created.user.id);
    return NextResponse.json({ error: "登録に失敗しました" }, { status: 500 });
  }
  if (!user) {
    // 別のリクエストが先に招待を使った
    await supabase.auth.admin.deleteUser(created.user.id);
    return NextResponse.json({ error: "招待は既に使用されています" }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
