"use client";

import { useState, useTransition } from "react";
import { addAssetToArticleAction } from "@/app/(main)/articles/actions";
import { useStudio } from "../studio-context";
import { pickMaterialSource, type MaterialSourceRef } from "./material-source";
import type { SectionSpec } from "@/lib/articles/section-insert";

export interface InsertableAsset {
  /** 押したボタンの見分け (読み込み中の表示に使う) */
  key: string;
  assetId: string;
  label: string;
  excerpt?: string;
  excerptType?: string | null;
  excerptStart?: number | null;
  excerptEnd?: number | null;
  /** 出典の URL (動画は時刻なし。時刻は本文の `^[n@27:39]` が持つ)。新しく出典を作るときだけ使う */
  url?: string;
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
  // 記事がまだ無ければ、最初の保存で記事を作るエディタ (`studio-draft.tsx`) に頼む
  const unsaved = !articleId && !!editor?.unsaved;
  const canInsert = (!!articleId || unsaved) && !!editor && !editor.saving && !editor.merging && pendingKey === null;

  /** 記事がまだ無いエディタに出典の脚注を入れる。入れたら番号を返す */
  function citeUnsaved(asset: InsertableAsset, make: (sourceNo: number) => string, stay = false): number | null {
    const no = studio?.unsavedRef.current?.cite({ assetId: asset.assetId, label: asset.label, url: asset.url }, make) ?? null;
    if (no == null) {
      setError("本文に入れられませんでした。本文の欄を開いてからもう一度押してください");
      return null;
    }
    setError(null);
    studio?.setActiveNo(no);
    if (!stay) studio?.showPane("body");
    return no;
  }

  function insert(asset: InsertableAsset) {
    if (unsaved) {
      citeUnsaved(asset, (no) => `^[${no}]`);
      return;
    }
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

  /**
   * 出典の番号を決めてから、本文の決まった章に 1 かたまりを入れる (感想の引用など)。
   * 番号の付け方は `insert` と同じ (無ければ未反映の出典を作る)。`makeBlock` に番号を渡して中身を作る
   */
  function insertBlock(asset: InsertableAsset, section: SectionSpec, makeBlock: (sourceNo: number) => string) {
    const api = studio?.apiRef.current;
    if (!api || !articleId) return;
    setError(null);
    const put = (sourceNo: number) => {
      studio?.apiRef.current?.insertInSection(section, makeBlock(sourceNo));
      studio?.setActiveNo(sourceNo);
      studio?.showPane("body");
    };
    const source = pickMaterialSource({ asset: { id: asset.assetId }, excerpt: asset.excerpt ?? "" }, sources);
    if (source?.sourceNo != null) return put(source.sourceNo);
    if (source) return put(api.sourceNoFor(source.id));
    setPendingKey(asset.key);
    startTransition(async () => {
      try {
        const created = await addAssetToArticleAction(articleId, asset.assetId, { label: asset.label });
        const no = studio?.apiRef.current?.sourceNoFor(created.id);
        if (no != null) put(no);
      } catch (e) {
        setError(e instanceof Error ? e.message : "出典にできませんでした");
      } finally {
        setPendingKey(null);
      }
    });
  }

  /**
   * 動画の場面を本文に入れる (「メモ」タブ)。出典は動画 1 本につき 1 つ (抜粋は問わない) を使い回し、
   * 無ければ時刻なしの URL で作る。`make` に番号を渡して中身 (`^[n@27:39]`・引用など) を作り、入れたら `done` に番号を渡す
   */
  function insertScene(
    asset: InsertableAsset,
    make: (sourceNo: number) => string,
    done?: (sourceNo: number) => void,
    /** `stay`: スマホで本文の欄へ移らない (見返しながら続けて入れる。知らせだけ出す) */
    opts: { stay?: boolean } = {}
  ) {
    if (unsaved) {
      const no = citeUnsaved(asset, make, opts.stay);
      if (no != null) done?.(no);
      return;
    }
    const api = studio?.apiRef.current;
    if (!api || !articleId) return;
    setError(null);
    const put = (sourceNo: number) => {
      studio?.apiRef.current?.insertAtCursor(make(sourceNo));
      studio?.setActiveNo(sourceNo);
      if (!opts.stay) studio?.showPane("body");
      done?.(sourceNo);
    };
    const source = pickMaterialSource({ asset: { id: asset.assetId }, excerpt: "" }, sources);
    if (source?.sourceNo != null) return put(source.sourceNo);
    if (source) return put(api.sourceNoFor(source.id));
    setPendingKey(asset.key);
    startTransition(async () => {
      try {
        const created = await addAssetToArticleAction(articleId, asset.assetId, { label: asset.label, url: asset.url });
        const no = studio?.apiRef.current?.sourceNoFor(created.id);
        if (no != null) put(no);
      } catch (e) {
        setError(e instanceof Error ? e.message : "出典にできませんでした");
      } finally {
        setPendingKey(null);
      }
    });
  }

  /** 出典の要らないかたまり (レポの埋め込みなど) を章に入れる */
  function insertPlain(section: SectionSpec, block: string) {
    const api = studio?.apiRef.current;
    if (!api) return;
    api.insertInSection(section, block);
    studio?.showPane("body");
  }

  return {
    insert,
    insertBlock,
    insertScene,
    insertPlain,
    canInsert,
    /** 章に入れる・出典の要らない差し込み (感想の引用・レポなど) は、記事ができてから */
    canInsertBlock: canInsert && !!articleId,
    /** 記事がまだ無い (最初の保存で作る) */
    unsaved,
    pendingKey,
    error,
  };
}
