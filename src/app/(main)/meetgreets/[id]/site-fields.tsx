"use client";

import { useState } from "react";
import type { SiteChange } from "@/lib/site/change";
import { RebuildPanel } from "../../discoveries/rebuild-panel";
import { MetaForm, type MetaFormProps } from "./meta-form";
import { PreviewForm, type PreviewSource } from "./preview-form";

/**
 * 公開サイトに出る欄 (会場・盤・ペア・予告コーデ) と、保存したあとの再ビルドの案内。
 * `onSite`: upcoming = 次回以降の回として出る / past = 公開中の記事に会場・盤などが添えられる / null = 出ない
 */
export function SiteFields({
  meta,
  outfit,
  sources,
  upcoming,
  onSite,
  created,
  canEdit,
}: {
  meta: Omit<MetaFormProps, "onSite" | "onSaved">;
  outfit: string;
  sources: PreviewSource[];
  upcoming: boolean;
  onSite: "upcoming" | "past" | null;
  /** 作った直後に開いた */
  created: boolean;
  canEdit: boolean;
}) {
  const [change, setChange] = useState<SiteChange | null>(created && onSite === "upcoming" ? "show" : null);
  const kind = meta.isReal ? "会場" : "盤・ペアの相手";
  return (
    <>
      <MetaForm {...meta} onSite={onSite} onSaved={() => setChange("show")} />
      <PreviewForm id={meta.id} outfit={outfit} sources={sources} upcoming={upcoming} onSaved={() => onSite === "upcoming" && setChange("show")} />
      {canEdit && onSite && (
        <div className="mt-3">
          <RebuildPanel
            change={change}
            onRequested={() => setChange(null)}
            what={onSite === "upcoming" ? `この回の日程・${kind}・予告コーデ` : `この回の${kind}の直し`}
          />
        </div>
      )}
    </>
  );
}
