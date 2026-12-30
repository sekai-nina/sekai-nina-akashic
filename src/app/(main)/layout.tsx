import { Suspense } from "react";
import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { Sidebar } from "@/components/sidebar";
import { getCachedClipCount } from "@/lib/cache";
import type { ClearanceLevel } from "@prisma/client";
import { FitanPane } from "@/components/fitan/pane";
import { canUseFitan, isFitanEnabled } from "@/lib/fitan/config";
import { NavigationProgress } from "@/components/navigation-progress";
import { ScrollKeeper } from "@/components/scroll-keeper";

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

  // ふぃたんのペーン (docs/fitan-pane-design.md)。使える人の画面にだけ出す
  const fitan = isFitanEnabled() && canUseFitan(session.user);

  return (
    <div className="flex h-dvh flex-col">
      <Suspense>
        <NavigationProgress />
        <ScrollKeeper />
      </Suspense>
      <Sidebar user={session.user} clipCount={clipCount} fitan={fitan} />
      <div className="flex min-h-0 flex-1">
      {/* relative: sr-only などの absolute 要素の基準を main にする。無いと main のスクロールを
          抜けて body まで伸び、サイドバーごと動く余白のスクロールができる */}
      {/* overscroll-contain: 端まで来たスクロールを画面全体に渡さない (引っ張って再読み込みが出ない)。
          page-scroll / page-frame: スマホで画面の中身が指で横に動かないようにする (globals.css・docs/mobile-width.md)。
          mt はモバイルの固定ヘッダーの高さ (ノッチの分を足す)。下のタブの分は中の pb-24 で空ける */}
      <main className="page-scroll relative min-w-0 flex-1 overflow-auto overscroll-contain pl-[env(safe-area-inset-left)] md:pl-0 pr-[env(safe-area-inset-right)]">
        <div data-page-frame className="page-frame relative px-4 pt-6 pb-28 md:px-6 md:pt-9 md:pb-16">{children}</div>
      </main>
      {fitan && <FitanPane role={session.user.role} />}
      </div>
    </div>
  );
}
