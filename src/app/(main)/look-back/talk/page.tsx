import { todayJst } from "@/lib/utils";
import { LookBackLinks } from "../links";
import { LookBackTabs } from "../look-back-tabs";

export const metadata = { title: "トークを見返す" };

/** トークは今の画面 (日ごとのトーク) への入口だけ。読む画面は次の段で作る (docs/look-back-design.md) */
export default function LookBackTalkPage() {
  return (
    <div className="measure-page">
      <LookBackTabs current="talk" />
      <LookBackLinks
        items={[
          { href: "/progress/materials/talk", name: "日ごとのトーク", note: "日付の一覧から 1 日を開いて、続けて読んでクリップできます" },
          { href: `/progress/materials/talk/${todayJst()}`, name: "今日のトーク", note: "今日届いた分だけを開きます" },
        ]}
      />
    </div>
  );
}
