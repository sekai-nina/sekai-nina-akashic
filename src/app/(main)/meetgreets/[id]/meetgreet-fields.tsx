import type { getMeetGreet } from "@/lib/domain/meetgreets";
import { isOnSiteLevel } from "@/lib/site/change";
import { todayJst } from "@/lib/utils";
import type { PreviewSource } from "./preview-form";
import { SiteFields } from "./site-fields";

/** 開催情報の欄 (準備画面と作業台で同じもの)。公開サイトに出ている回かをここで決める */
export function MeetGreetFields({
  mg,
  sources,
  role,
  created = false,
}: {
  mg: NonNullable<Awaited<ReturnType<typeof getMeetGreet>>>;
  sources: PreviewSource[];
  role: string;
  /** 作った直後に開いた */
  created?: boolean;
}) {
  const upcoming = mg.date >= todayJst();
  // 公開サイトは、次回以降の回をそのまま並べ、過ぎた回は公開中の記事に会場・盤などを添える
  const onSite = !isOnSiteLevel(mg.classification)
    ? null
    : upcoming
      ? "upcoming"
      : mg.article?.githubSha && !mg.article.draft
        ? "past"
        : null;
  return (
    <SiteFields
      meta={{
        id: mg.id,
        single: mg.single,
        label: mg.label,
        venue: mg.venue,
        edition: mg.edition,
        pairMember: mg.pairMember,
        isReal: mg.format === "real",
      }}
      outfit={mg.previewOutfit}
      sources={sources}
      upcoming={upcoming}
      onSite={onSite}
      created={created}
      canEdit={["admin", "member"].includes(role)}
    />
  );
}
