"use client";

import { useState, type ReactNode } from "react";

/** スマホでは、あまり使わない操作を「ほかの操作」の中にしまう (PC はそのまま並べる) */
export function MoreActions({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {!open && (
        <button type="button" className="chip md:hidden" onClick={() => setOpen(true)}>
          ほかの操作
        </button>
      )}
      <div className={open ? "contents" : "hidden md:contents"}>{children}</div>
    </>
  );
}
