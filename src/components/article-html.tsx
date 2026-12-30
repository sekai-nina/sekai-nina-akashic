"use client";

import { useEffect, useMemo, useRef, type ComponentProps } from "react";

declare global {
  interface Window {
    /** X の widgets.js が生やす */
    twttr?: { widgets?: { load: (el?: HTMLElement) => void } };
  }
}

const TWITTER_WIDGETS_SRC = "https://platform.twitter.com/widgets.js";

/**
 * 記事の本文の HTML (`renderArticleBody` の出力) を、X の投稿を埋め込みにして出す。
 * 詳細ページとプレビューの両方で使う。`<script async>` を素で置くと、画面を移ってきたときに X が描き直さない。
 *
 * X が描けなかった投稿 (読み込みの失敗・消えた投稿) は、元の blockquote の「X の投稿を見る」がそのまま残る。
 */
export function ArticleHtml({ html, ...rest }: { html: string } & Omit<ComponentProps<"div">, "ref" | "children" | "dangerouslySetInnerHTML">) {
  const ref = useRef<HTMLDivElement>(null);
  // React 19 は、中の文字が同じでもオブジェクトが替わると innerHTML を入れ直す。親が描き直すたびに埋め込みが消えるので、使い回す
  const inner = useMemo(() => ({ __html: html }), [html]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !html.includes('class="twitter-tweet"')) return;
    if (window.twttr?.widgets) {
      window.twttr.widgets.load(el);
      return;
    }
    // 読み込み中にもう一度来ても script を重ねない
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${TWITTER_WIDGETS_SRC}"]`);
    const script = existing ?? document.createElement("script");
    const onLoad = () => window.twttr?.widgets?.load(el);
    script.addEventListener("load", onLoad);
    if (!existing) {
      script.src = TWITTER_WIDGETS_SRC;
      script.async = true;
      script.charset = "utf-8";
      // 失敗した script を残すと、次にプレビューを開いても読み直さない
      script.addEventListener("error", () => script.remove());
      document.body.appendChild(script);
    }
    return () => script.removeEventListener("load", onLoad);
  }, [html]);

  return <div ref={ref} {...rest} dangerouslySetInnerHTML={inner} />;
}
