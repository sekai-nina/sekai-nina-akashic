import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { getTalkMonth, listTalkDays, listTalkWriters, MENTIONS_COOKIE } from "@/lib/domain/look-back-talks";
import { isYm, MENTION_TALKS, NINA_TALKS, parseTalkFilter } from "@/lib/look-back/talks";
import { TalkReader } from "./talk-reader";

export const metadata = { title: "トークを読む" };

/** トークを 1 か月分ずつ、上から続けて読む (docs/look-back-design.md) */
export default async function ReadTalkPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, sp, jar] = await Promise.all([auth(), searchParams, cookies()]);
  if (!session?.user) notFound();
  const user = session.user;
  const ym = typeof sp.ym === "string" ? sp.ym : "";
  if (!isYm(ym)) notFound();
  const filter = parseTalkFilter(sp);
  const { who } = filter;
  const [rows, messages, viewpoints, writers] = await Promise.all([
    listTalkDays(user, who),
    getTalkMonth(user, who, ym),
    listViewpoints(user.clearance),
    who === NINA_TALKS || who === MENTION_TALKS ? [] : listTalkWriters(user.clearance),
  ]);
  if (messages.length === 0) notFound();
  return (
    <TalkReader
      key={`${who} ${ym}`}
      ym={ym}
      name={who === NINA_TALKS ? "" : who === MENTION_TALKS ? "新奈の話が出るトーク" : (writers.find((w) => w.id === who)?.name ?? "")}
      rows={rows}
      messages={messages}
      filter={filter}
      wanted={typeof sp.day === "string" ? sp.day : ""}
      withMentions={jar.get(MENTIONS_COOKIE)?.value !== "0"}
      viewpoints={viewpoints}
      current={await currentViewpoint(viewpoints)}
      canClip={user.role !== "viewer"}
      canEditViewpoints={user.role === "admin"}
    />
  );
}
