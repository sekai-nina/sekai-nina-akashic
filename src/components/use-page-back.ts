"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { backAction, popToPath, pushPath, replacePath, type BackStack } from "@/lib/back-stack";
import { confirmLeave } from "@/lib/leave-guard";
import { pageTitleFor } from "@/lib/nav";
import { markReturn } from "@/lib/scroll-memory";

const KEY = "akashic:back-stack";
let memory: BackStack = { paths: [], at: -1 };

/** 再読み込みしても続くように、このタブにだけ控える */
function read(): BackStack {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (Array.isArray(saved?.paths) && typeof saved.at === "number") return saved;
  } catch {
    // 控えが使えないときは、この読み込みの分だけで決める
  }
  return memory;
}

function write(stack: BackStack) {
  memory = stack;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(stack));
  } catch {
    // 同上
  }
}

/** ページを読み込んだとき。よそのリンクや URL の直接の入力で開いたら、前の控えは直前の画面ではないので捨てる */
function onLoad() {
  const type = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
  if (type === "back_forward") write(popToPath(read(), location.pathname));
  else if (type !== "reload" && !document.referrer.startsWith(`${location.origin}/`)) write({ paths: [], at: -1 });
}

let loaded = false;

/** 画面を移らずに URL だけ替える (動画の画面で別の回に切り替えたときなど)。「戻る」は、切り替える前と同じ所へ行く */
export function replaceUrl(href: string): void {
  write(replacePath(read(), href.split(/[?#]/)[0]));
  window.history.replaceState(null, "", href);
}

/** スマホの上の帯の「戻る」。行き先の決まりは `src/lib/back-stack.ts` */
export function usePageBack(parent: string, role: string): () => void {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    const onPop = () => write(popToPath(read(), location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!loaded) onLoad();
    loaded = true;
    write(pushPath(read(), pathname));
  }, [pathname]);

  return () => {
    if (!confirmLeave()) return;
    const pageBack = document.querySelector("main [data-page-back]")?.getAttribute("href") ?? null;
    const action = backAction(read(), { pageBack, parent, isList: (p) => !pageTitleFor(p, role).nested });
    if (action.kind === "history") return router.back();
    write(replacePath(read(), action.href.split(/[?#]/)[0]));
    markReturn(action.href);
    router.replace(action.href);
  };
}
