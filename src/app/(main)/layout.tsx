import { Suspense } from "react";
import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { Sidebar } from "@/components/sidebar";
import { getCachedClipCount } from "@/lib/cache";
import type { ClearanceLevel } from "@prisma/client";
import { NavigationProgress } from "@/components/navigation-progress";
import { QuickCreateModal } from "@/components/quick-create-modal";

export default async function MainLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  // サイドバーの「クリップ」バッジ (#41)。30 秒キャッシュなので毎ページの往復にはならない。
  // 失敗してもページは出す
  const clipCount = await getCachedClipCount(session.user.clearance as ClearanceLevel).catch((e: unknown) => {
    console.error("クリップ件数の取得に失敗:", e);
    return 0;
  });

  return (
    <div className="flex h-dvh">
      <Suspense>
        <NavigationProgress />
      </Suspense>
      <Sidebar user={session.user} clipCount={clipCount} />
      {/* relative: sr-only などの absolute 要素の基準を main にする。無いと main のスクロールを
          抜けて body まで伸び、サイドバーごと動く余白のスクロールができる */}
      {/* overscroll-contain: 端まで来たスクロールを画面全体に渡さない (引っ張って再読み込みが出ない)。
          mt はモバイルの固定ヘッダーの高さ (ノッチの分を足す) */}
      <main className="relative flex-1 overflow-auto overscroll-contain mt-[calc(3rem+env(safe-area-inset-top))] md:mt-0 pl-[env(safe-area-inset-left)] md:pl-0 pr-[env(safe-area-inset-right)]">
        <div className="px-4 pt-2 pb-24 md:px-6 md:pt-6 md:pb-6">{children}</div>
      </main>
      <QuickCreateModal variant="fab" />
    </div>
  );
}
