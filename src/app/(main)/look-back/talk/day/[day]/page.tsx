import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { isTalkDayKey, type TalkDayScope } from "@/lib/clip-progress/talk-day";
import { getTalkDay } from "@/lib/domain/talk-day";
import { talkDayHref } from "@/lib/look-back/talks";
import { TALK_DAY_LABELS as L, cn } from "@/lib/utils";
import { LookBackTabs } from "../../../look-back-tabs";
import { TalkDayBoard } from "./talk-day-board";

const WEEKDAYS = "日月火水木金土";

/** その日の全メンバーのトークを見て、まとめてクリップする。「クリップし切った」は「記事の素材」の観点の印 */
export default async function TalkDayPage({ params, searchParams }: {
  params: Promise<{ day: string }>;
  searchParams: Promise<{ scope?: string }>;
}) {
  const { day } = await params;
  const session = await auth();
  if (!session?.user) notFound();
  const scope: TalkDayScope = (await searchParams).scope === "all" ? "all" : "focus";
  const talk = await getTalkDay(session.user, day, scope);
  if (!talk) {
    if (!isTalkDayKey(day)) notFound();
    // 「今日のトーク」は、その日の 1 件目が届く前にも開ける
    return (
      <div className="measure-page">
        <LookBackTabs current="talk" />
        <p className="py-8 text-sm text-slate-500">{L.noTalk}</p>
        <Link className="section-link" href="/look-back/talk">{L.back}</Link>
      </div>
    );
  }

  const dayHref = (d: string) => `${talkDayHref(d)}${scope === "all" ? "?scope=all" : ""}`;
  const [, month, date] = day.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
  return (
    <div className="measure-page">
      <LookBackTabs current="talk" />
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <Link className="text-slate-500 hover:text-slate-800" href="/look-back/talk">{L.back}</Link>
          <nav className="flex items-center gap-3">
            {talk.olderDay ? <Link className="text-indigo-700 hover:underline" href={dayHref(talk.olderDay)}>{L.previousDay}</Link> : <span />}
            <h2 className="font-semibold">{month}月{date}日 ({weekday})</h2>
            {talk.newerDay ? <Link className="text-indigo-700 hover:underline" href={dayHref(talk.newerDay)}>{L.nextDay}</Link> : <span />}
          </nav>
        </div>
        <nav className="flex gap-4 text-sm" aria-label={L.scopeNav}>
          {(["focus", "all"] as const).map((s) => (
            <Link key={s} href={`${talkDayHref(day)}${s === "all" ? "?scope=all" : ""}`}
              className={cn(s === scope ? "font-semibold underline" : "text-slate-500 hover:text-slate-800")}>
              {s === "all" ? `${L.scopeAll} (${talk.totalCount})` : `${L.scopeFocus} (${talk.focusCount})`}
            </Link>
          ))}
        </nav>
        <TalkDayBoard key={`${day}-${scope}`} talk={talk} editable={["admin", "member"].includes(session.user.role)} />
      </div>
    </div>
  );
}
