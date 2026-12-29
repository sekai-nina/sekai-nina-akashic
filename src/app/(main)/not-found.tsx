import Link from "next/link";

export default function NotFound() {
  return (
    <div className="empty">
      <h1 className="text-lg font-bold text-slate-900">見つかりませんでした</h1>
      <p className="mt-2">消されたか、アドレスが違うか、見る権限がありません</p>
      <Link href="/search" className="btn mt-6">
        検索へ
      </Link>
    </div>
  );
}
