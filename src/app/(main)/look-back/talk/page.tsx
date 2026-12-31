import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listTalkDays, listTalkWriters } from "@/lib/domain/look-back-talks";
import { parseTalkFilter } from "@/lib/look-back/talks";
import { todayJst } from "@/lib/utils";
import { LookBackLinks } from "../links";
import { LookBackTabs } from "../look-back-tabs";
import { TalkList } from "./talk-list";

export const metadata = { title: "トークを見返す" };

/** トークの月の一覧 (docs/look-back-design.md)。日ごとの数と印だけを出す。中身は読む画面で 1 か月分ずつ引く */
export default async function LookBackTalkPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, sp] = await Promise.all([auth(), searchParams]);
  if (!session?.user) notFound();
  const user = session.user;
  const { who } = parseTalkFilter(sp);
  const [rows, writers, viewpoints] = await Promise.all([listTalkDays(user, who), listTalkWriters(user.clearance), listViewpoints(user.clearance)]);
  const current = await currentViewpoint(viewpoints);
  return (
    <div className="measure-page tap-scope">
      <LookBackTabs current="talk" />
      {/* 人を替えると中身がまるごと替わるので、絞り込みの控えも作り直す */}
      <TalkList
        key={who}
        rows={rows}
        writers={writers}
        initial={parseTalkFilter({ ...sp, vp: current ?? undefined, at: undefined })}
        viewpoints={viewpoints}
        current={current}
        now={Date.now()}
        canEditViewpoints={user.role === "admin"}
      />
      <div className="mt-10">
        <LookBackLinks
          items={[
            { href: "/progress/materials/talk", name: "日ごとのトーク", note: "今までの画面。全メンバーのトークを 1 日ずつ開けます" },
            { href: `/progress/materials/talk/${todayJst()}`, name: "今日のトーク", note: "今日届いた分だけを開きます" },
          ]}
        />
      </div>
    </div>
  );
}
