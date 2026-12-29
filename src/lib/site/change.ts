import type { ClearanceLevel } from "@prisma/client";

/** 直したことで、公開サイトに載る (show) / 公開サイトから消える (hide)。再ビルドの案内に使う */
export type SiteChange = "show" | "hide";

/** 保存して移った先の `?site=` を読む */
export function siteChangeOf(param: string | string[] | undefined): SiteChange | null {
  return param === "show" || param === "hide" ? param : null;
}

/** 公開サイトが読む鍵 (一般) に見えるか。限定・極秘はサイトに出ない */
export function isOnSiteLevel(level: ClearanceLevel): boolean {
  return level === "public" || level === "internal";
}

/** 公開範囲がこう変わったとき、サイトはどうなるか (null = もともと出ておらず、これからも出ない) */
export function siteChangeBetween(before: boolean, after: boolean): SiteChange | null {
  return after ? "show" : before ? "hide" : null;
}
