"use client";

import { useState } from "react";
import { toJstDateOnly } from "@/lib/utils";

export function CopySourceRef({
  assetId,
  title,
  canonicalDate,
}: {
  assetId: string;
  title: string;
  canonicalDate: string | null;
}) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    // 時刻を持つ日付 (トーク・ブログ) があるので JST で切る。UTC で切ると、朝 9 時前のものが前の日になる
    const date = canonicalDate && toJstDateOnly(new Date(canonicalDate));
    const dateLine = date ? `\n    date: ${date}` : "";
    const snippet = `  - id: _\n    ref: ${assetId}\n    label: ${title}${dateLine}`;

    navigator.clipboard.writeText(snippet).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <button
      onClick={handleCopy}
      className="chip"
    >
      {copied ? "コピー済み ✓" : "出典コピー"}
    </button>
  );
}
