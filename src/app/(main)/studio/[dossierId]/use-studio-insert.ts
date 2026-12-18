"use client";

import { useState, useTransition } from "react";
import { addAssetToArticleAction } from "@/app/(main)/articles/actions";
import { useStudio } from "../studio-context";
import { pickMaterialSource, type MaterialSourceRef } from "./material-source";

export interface InsertableAsset {
  /** 押したボタンの見分け (読み込み中の表示に使う) */
  key: string;
  assetId: string;
  label: string;
  excerpt?: string;
  excerptType?: string | null;
  excerptStart?: number | null;
  excerptEnd?: number | null;
}

/**
 * アセットを本文のカーソル位置に ^[n] で入れる (素材・検索・クリップの欄で共通)。
 * - 同じアセットの番号つきの出典があれば、その ^[n] を入れる
 * - 番号の無い未反映の出典があれば、番号を付けて入れる (#490。保存で反映済み)
 * - 無ければ未反映の出典を作り (`addAssetToArticleAction`。企画にも写る #337)、番号を付けて入れる
 */
export function useStudioInsert(articleId: string | null, sources: MaterialSourceRef[]) {
  const studio = useStudio();
  const editor = studio?.editor ?? null;
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const canInsert = !!articleId && !!editor && !editor.saving && !editor.merging && pendingKey === null;

  function insert(asset: InsertableAsset) {
    const api = studio?.apiRef.current;
    if (!api || !articleId) return;
    setError(null);
    const source = pickMaterialSource({ asset: { id: asset.assetId }, excerpt: asset.excerpt ?? "" }, sources);
    if (source?.sourceNo != null) {
      api.insertAtCursor(`^[${source.sourceNo}]`);
      studio?.setActiveNo(source.sourceNo);
      studio?.showPane("body");
      return;
    }
    if (source) {
      api.numberSource(source.id);
      studio?.showPane("body");
      return;
    }
    setPendingKey(asset.key);
    startTransition(async () => {
      try {
        const created = await addAssetToArticleAction(articleId, asset.assetId, {
          label: asset.label,
          excerpt: asset.excerpt || undefined,
          excerptType: asset.excerptType ?? undefined,
          excerptStart: asset.excerptStart ?? undefined,
          excerptEnd: asset.excerptEnd ?? undefined,
        });
        studio?.apiRef.current?.numberSource(created.id);
        studio?.showPane("body");
      } catch (e) {
        setError(e instanceof Error ? e.message : "出典にできませんでした");
      } finally {
        setPendingKey(null);
      }
    });
  }

  return { insert, canInsert, pendingKey, error };
}
