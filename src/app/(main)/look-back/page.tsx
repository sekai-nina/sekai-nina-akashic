import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listBlogRows } from "@/lib/domain/look-back-blogs";
import { listTalkDays, listTalkWriters } from "@/lib/domain/look-back-talks";
import { lastMark } from "@/lib/domain/reading-marks";
import { arrange, DEFAULT_FILTER, NINA_BLOGS, parseFilter, type BlogRow } from "@/lib/look-back/blogs";
import { MENTION_TALKS, NINA_TALKS, parseTalkMarkKey } from "@/lib/look-back/talks";
import { LookBackHome, type LastTalk } from "./look-back-home";
import { LookBackTabs } from "./look-back-tabs";
import type { LastRead } from "./read-store";

export const metadata = { title: "見返す" };

/** 見返すの入口 (docs/look-back-design.md)。続きから・どこまで済んだか */
export default async function LookBackPage() {
  const session = await auth();
  if (!session?.user) notFound();
  const user = session.user;
  const [viewpoints, talks, lastVideo, lastTalk, { last, first }] = await Promise.all([
    listViewpoints(user.clearance),
    listTalkDays(user, NINA_TALKS),
    lastMark(user, "video"),
    lastMark(user, "talk").then(async (mark): Promise<LastTalk | null> => {
      const key = mark && parseTalkMarkKey(mark.itemKey);
      if (!key) return null;
      if (key.who === NINA_TALKS) return { who: key.who, name: "", via: mark.via, rows: null };
      const [rows, people] = await Promise.all([listTalkDays(user, key.who), key.who === MENTION_TALKS ? [] : listTalkWriters(user.clearance)]);
      return { who: key.who, name: people.find((w) => w.id === key.who)?.name ?? "", via: mark.via, rows };
    }),
    lastMark(user, "blog").then(async (mark): Promise<{ last: LastRead | null; first: BlogRow | null }> => {
      const start = async () => ({ last: null, first: arrange(await listBlogRows(user, NINA_BLOGS), DEFAULT_FILTER)[0] ?? null });
      if (!mark) return start();
      const filter = parseFilter(Object.fromEntries(new URLSearchParams(mark.via)));
      const rows = await listBlogRows(user, filter.who);
      // 印を外して元の並びから抜けていたら、その人の全部の並びで続ける (読む画面と同じ)
      const list = [filter, { ...DEFAULT_FILTER, who: filter.who }].map((f) => arrange(rows, f)).find((l) => l.some((r) => r.id === mark.itemKey)) ?? [];
      const i = list.findIndex((r) => r.id === mark.itemKey);
      if (i < 0) return start(); // 見えなくなった・消えた
      const next = list[i + 1];
      return { first: null, last: { id: mark.itemKey, title: list[i].title, position: mark.position, via: mark.via, at: mark.at, next: next ? { id: next.id, title: next.title } : null } };
    }),
  ]);
  return (
    <div className="measure-page tap-scope">
      <LookBackTabs current="home" />
      <LookBackHome first={first && { id: first.id, title: first.title }} last={last} talks={talks} lastTalk={lastTalk} lastVideo={lastVideo} viewpoints={viewpoints} current={await currentViewpoint(viewpoints)} canEditViewpoints={user.role === "admin"} userId={user.id} />
    </div>
  );
}
