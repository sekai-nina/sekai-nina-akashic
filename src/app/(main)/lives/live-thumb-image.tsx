"use client";

import { useState } from "react";
import type { LiveThumbView } from "@/lib/live/thumbs";
import { cn } from "@/lib/utils";

/** ライブの絵 (docs/live-thumbs.md)。URL は期限つきなので `next/image` を通さない。読めなければ無地のまま残す */
export function LiveThumbImage({ thumb, className }: { thumb: LiveThumbView; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (broken === thumb.url) return <span className={className} aria-hidden />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={thumb.url} alt="" loading="lazy" decoding="async" onError={() => setBroken(thumb.url)} className={cn(className, "object-cover")} style={{ objectPosition: `50% ${thumb.focusY * 100}%` }} />
  );
}
