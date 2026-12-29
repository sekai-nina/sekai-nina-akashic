import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Sekai Nina Akashic",
  description: "内部向けアーカイブ・検索システム",
  icons: {
    icon: [
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  manifest: "/site.webmanifest",
  // ホーム画面に追加したとき、ブラウザの枠なしのアプリとして開く
  appleWebApp: { capable: true, title: "Akashic", statusBarStyle: "default" },
  // 日付や件数の数字を電話番号のリンクにしない
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // ノッチ・ホームバーの下まで描き、余白は env(safe-area-inset-*) で取る
  viewportFit: "cover",
  // キーボードが出たら画面の高さを縮める (Android。入力欄がキーボードに隠れない)
  interactiveWidget: "resizes-content",
  themeColor: "#f8f7f4",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ja">
      <body className="bg-slate-50 font-sans leading-relaxed text-slate-900 antialiased">{children}</body>
    </html>
  );
}
