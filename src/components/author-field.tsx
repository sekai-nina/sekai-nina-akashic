"use client";

import { useState } from "react";
import { AUTHOR_MAX, authorError, cleanAuthor, type ArticleAuthor } from "@/lib/articles/author";
import { ARTICLE_AUTHOR_LABELS } from "@/lib/utils";

/** 「新しい名前を書く」の値。名前は前後の空白を落とすので、重ならない */
const NEW = " new";

/** コラムの「著者」の欄。これまでの著者から選ぶか、新しい名前を書く。空は「なし」 */
export function AuthorField({
  value,
  onChange,
  options,
  disabled,
  labelClassName,
  inputClassName,
}: {
  value: string;
  /** null は「変えない」(新しい名前の欄が空の間。選んだだけで、いまの著者を消さない) */
  onChange(name: string | null): void;
  options: readonly ArticleAuthor[];
  disabled?: boolean;
  labelClassName?: string;
  inputClassName?: string;
}) {
  /** 新しい名前の欄に書いている文。null は、欄を開いていない */
  const [draft, setDraft] = useState<string | null>(null);
  const name = cleanAuthor(draft ?? value);
  const known = options.find((a) => a.name === name);
  // 控えから戻した名前など、一覧に無いものは書く欄に出す
  const isNew = draft !== null || (!!name && !known);
  const error = authorError(name);
  return (
    <div>
      <label htmlFor="author" className={labelClassName}>
        著者
      </label>
      <select
        id="author"
        value={isNew ? NEW : name}
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v === NEW ? "" : null);
          onChange(v === NEW ? null : v);
        }}
        disabled={disabled}
        aria-describedby="author-note"
        className={inputClassName}
      >
        <option value="">なし</option>
        {options.map((a) => (
          <option key={a.name} value={a.name}>
            {a.name}
          </option>
        ))}
        <option value={NEW}>新しい名前を書く</option>
      </select>
      {isNew && (
        <input
          type="text"
          value={draft ?? value}
          onChange={(e) => {
            setDraft(e.target.value);
            onChange(cleanAuthor(e.target.value) ? e.target.value : null);
          }}
          onKeyDown={(e) => {
            // 欄で Enter を押しても記事を保存しない
            if (e.key === "Enter") e.preventDefault();
          }}
          disabled={disabled}
          aria-label="新しい著者の名前"
          aria-invalid={!!error}
          placeholder={`名前（${AUTHOR_MAX} 字まで）`}
          className={`${inputClassName ?? ""} mt-2`}
        />
      )}
      <p id="author-note" className="mt-1 text-xs text-slate-500">
        {error ? <span className="text-red-600">{error}</span> : !name ? (isNew ? ARTICLE_AUTHOR_LABELS.writeName : ARTICLE_AUTHOR_LABELS.none) : known?.icon ? ARTICLE_AUTHOR_LABELS.withIcon : ARTICLE_AUTHOR_LABELS.withoutIcon}
      </p>
    </div>
  );
}
