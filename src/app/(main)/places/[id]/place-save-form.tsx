"use client";

import Link from "next/link";
import { useState } from "react";
import { DraftForm } from "@/components/kept-draft/use-form-draft";
import { RebuildPanel } from "../../discoveries/rebuild-panel";

/**
 * 聖地の編集フォームと、保存したあとの再ビルドの案内。欄はサーバーが描いたものをそのまま包む。
 * 案内は、いまサイトに載っている聖地 (`onSite`) にだけ出す。限定にして保存したときは、自動ですぐ消えるので出さない
 */
export function PlaceSaveForm({
  placeId,
  version,
  action,
  onSite,
  waitingPush,
  children,
}: {
  placeId: string;
  /** 保存済みの版 (updatedAt) */
  version: string;
  action: (formData: FormData) => Promise<void>;
  onSite: boolean;
  /** つながる記事に push 待ちがある。名前や、公開に戻した聖地は push しないと載らず、push すればサイトも作り直される */
  waitingPush: boolean;
  children: React.ReactNode;
}) {
  const [saved, setSaved] = useState(false);
  return (
    <DraftForm
      name={`place:${placeId}`}
      version={version}
      action={async (formData) => {
        await action(formData);
        setSaved(true);
      }}
      className="space-y-4"
    >
      {children}
      {onSite && waitingPush && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          この聖地の記事に push 待ちがあります。
          <Link href="/articles/push" className="text-blue-600 hover:underline">
            記事の push
          </Link>
          で送るとサイトも作り直されます (再ビルドは要りません)
        </p>
      )}
      {onSite && !waitingPush && (
        <>
          <RebuildPanel
            change={saved ? "show" : null}
            onRequested={() => setSaved(false)}
            what="サイトに載っている聖地です。住所・位置・Google Maps URL・エリア・種類・説明の直し"
          />
          <p className="text-xs text-slate-500">名前と、記事の中の地図のカードは、再ビルドではなく記事の push で変わります。</p>
        </>
      )}
    </DraftForm>
  );
}
