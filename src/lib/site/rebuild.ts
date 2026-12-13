/**
 * 公開サイト (sekai-nina-site, Cloudflare Pages) のビルドを頼む。
 *
 * サイトは Akashic の API (今日の発見など) をビルドのときにだけ読むので、Akashic で直してもビルドするまで出ない。
 * 確認ページの「サイトを再ビルド」から呼ぶ。Cloudflare Pages の Deploy hook (本番ブランチ) に POST するだけで、
 * ビルドの結果は待たない (数分かかる)。URL は秘密 (知っていれば誰でもビルドを走らせられる) なので環境変数に置く
 */

/** Deploy hook が未設定 */
export class SiteRebuildNotConfiguredError extends Error {
  constructor() {
    super("サイトの Deploy hook (SITE_DEPLOY_HOOK_URL) が未設定です");
  }
}

export async function triggerSiteRebuild(): Promise<void> {
  const url = process.env.SITE_DEPLOY_HOOK_URL;
  if (!url) throw new SiteRebuildNotConfiguredError();
  const res = await fetch(url, { method: "POST", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`サイトのビルドを頼めませんでした (HTTP ${res.status})`);
}
