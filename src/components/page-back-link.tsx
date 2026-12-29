import Link from "next/link";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * 本文の上の「← 〇〇へ」。スマホでは上の帯に「戻る」があるので出さない。
 * 帯の「戻る」はこのリンクの行き先を読む (`use-page-back.ts`) ので、画面に 1 つだけ、いつも置く
 */
export function PageBackLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link {...props} data-page-back="" className={cn(className, "max-md:hidden!")} />;
}
