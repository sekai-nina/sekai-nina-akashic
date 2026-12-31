import { LookBackLinks } from "../links";
import { LookBackTabs } from "../look-back-tabs";

export const metadata = { title: "ほかの素材を見返す" };

const material = (key: string, name: string, note: string) => ({ href: `/progress/materials/${key}`, name, note });

/** 専用の画面が無い素材。今の一覧への入口 (docs/look-back-design.md) */
export default function LookBackMorePage() {
  return (
    <div className="measure-page">
      <LookBackTabs current="more" />
      <LookBackLinks
        items={[
          material("magazine", "雑誌", "号ごとの一覧から、誌面と本文を開きます"),
          material("radio", "ラジオ", "放送日ごとの一覧です"),
          material("instagram", "Instagram", "投稿の一覧です"),
          material("tiktok", "TikTok", "動画の一覧です"),
          material("x_official", "X 公式", "公式アカウントの投稿の一覧です"),
          { href: "/gallery", name: "写真", note: "ギャラリーで写真と短い動画を見ます" },
          { href: "/video-scenes", name: "動画の場面", note: "動画の中の新奈の場面を探します" },
        ]}
      />
    </div>
  );
}
