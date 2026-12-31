import type Anthropic from "@anthropic-ai/sdk";
import { withSession } from "@/lib/db";
import { recordUsage } from "@/lib/costs/usage";
import { pageTitleFor } from "@/lib/nav";
import { TITLED_KINDS, type MapUse, type Seen, type SeenPage } from "@/lib/ops/define";
import type { Pointed } from "@/lib/ops/picked";
import { MAX_MAP_SEARCHES, spotAsk } from "@/lib/ops/places";
import { toJstDateOnly } from "@/lib/utils";
import { areasFor, MAX_AREAS } from "./areas";
import { runAgent, tokenBound, type AgentInput, type AgentResult } from "./agent";
import { canSearchWeb, FITAN_FEATURE, MAX_WEB_SEARCHES, RUN_DEADLINE_MS, TIERS, toAiUser, type FitanUser, type Tier } from "./config";
import { RUN_LIMIT_MICRO_USD } from "./cost";
import { aboutPlace, allowedIntents, isAbout, isAnswer, intentsForWriting, isWriting, namesOperation, webWish, type Topic } from "./intents";
import { readBudget, settleRun } from "./ledger";
import { callClaude, type CallModel } from "./model";
import { newDesk } from "./place-card";
import { isForEditor, latestProposals, type ProposalSet } from "./proposal";
import { buildResumeNote, buildTools, buildUserTurn, RELAY_PROMPT, STUDIO_PROMPT, SYSTEM_PROMPT } from "./prompt";
import type { SavedPhotos } from "./relay-photos";
import { RELAY_CHOICE_SCREEN, RELAY_SCREEN, type RelayGuard, type RelayLine } from "./relay-rules";
import { parseReply, type Ref } from "./refs";
import { readScreen } from "./screen";
import { needsShape } from "./shape";
import { loadShape, type StudioSession } from "./studio";
import { finishRun, isStopRequested, saveSteps, startRun, type StartedRun } from "./store";
import type { FoundCard, OperationStatus, StreamEvent, Viewing } from "./types";
import { formatTime } from "@/lib/video/watch";
import { newWebSession } from "./web";
import { searchWeb, WEB_MODEL, type SearchWeb } from "./web-search";
import { WEB_SEARCH_MODEL } from "@/lib/costs/pricing";

export interface AskInput {
  threadId: string | null;
  text: string;
  viewing: Viewing | null;
  path: string;
  /** 時間切れで止まった頼みを、続きから */
  resumeRunId?: string | null;
  /** Discord からの頼み (relay.ts)。画面からは来ない */
  relay?: RelayAsk;
}

export interface RelayAsk extends RelayGuard {
  runId: string;
  /** 選択肢を押した文か (本人の書いた言葉ではない) */
  chosen: boolean;
  context: RelayLine[];
  /** 付いていた写真を素材に登録する。頼みを受け付けてから呼ぶ (同じ発言が 2 回届いても、登録は 1 回) */
  attach: (() => Promise<SavedPhotos>) | null;
  /** 付いている写真を取り込まなかったわけ (AI が頼んだ人に伝える) */
  photoNote: string | null;
  /** 返信先のカードの中身に出した番号 */
  numbered: { no: number; assetId: string; title: string }[];
}

/**
 * 頼みを受け付ける。ここで断られる (上限・混雑) ときは FitanBusyError。
 * 受け付けたら、返す `run` を呼び出し側が最後まで待つ (画面が閉じても続ける)。
 */
export async function ask(user: FitanUser, input: AskInput, deps: { callModel?: CallModel; searchWeb?: SearchWeb } = {}) {
  const aiUser = toAiUser(user);
  const screen = await readScreen(aiUser, input.viewing);
  const { relay } = input;
  const page = relay ? (relay.chosen ? RELAY_CHOICE_SCREEN : RELAY_SCREEN) : pageTitleFor(input.path, user.role).title;
  const started = await startRun(user, {
    threadId: input.threadId,
    text: input.text,
    viewing: screen.label,
    screen: page,
    resumeRunId: screen.studio ? input.resumeRunId : null,
    ...(relay ? { runId: relay.runId, createThread: true } : {}),
    tier(history, resume): Tier {
      if (resume) return resume.tier;
      // Discord から本文を渡すのは、下書きを頼まれたときだけ
      return screen.studio && (relay || isWriting(input.text, previousAsk(history))) ? "write" : "light";
    },
  });
  const { threadId, runId, history, tier, resume } = started;
  const receivedAt = Date.now();
  const photos = (await relay?.attach?.()) ?? null;
  if (relay) {
    for (const p of photos?.assets ?? []) relay.marked.add(p.id);
    for (const a of [...relay.numbered.map((n) => ({ id: n.assetId, title: n.title })), ...(photos?.assets ?? [])]) {
      if (!screen.seen.assets.has(a.id)) screen.seen.assets.set(a.id, { title: a.title, meta: "" });
    }
    screen.data = {
      ...screen.data,
      ...(relay.numbered.length ? { numbered: relay.numbered } : {}),
      ...(photos ? { attachedPhotos: photos.assets, ...(photos.failed ? { photoNote: `写真 ${photos.failed} 枚は取り込めなかった` } : {}) } : relay.photoNote ? { photoNote: relay.photoNote } : {}),
    };
  }
  const writing = tier !== "light";
  const studio = writing ? screen.studio! : null;
  const nextNo = Math.max(0, ...started.proposals.flatMap((s) => s.items.map((p) => p.n))) + 1;
  const mine = screen.studio ? latestProposals(started.proposals.filter((s) => isForEditor(s, screen.studio!))) : [];
  const desk = screen.studio ? newDesk(screen.studio, nextNo, mine.filter((p) => p.state === "open")) : null;
  if (studio) {
    if (!resume && (!studio.lines.length || needsShape(input.text))) Object.assign(studio, await loadShape(studio));
    studio.nextNo = nextNo;
    studio.previous = mine;
  }
  const fromWeb = started.seen.web.size > 0;
  const openedBefore = { ...started.seen, opened: new Set(started.seen.opened) };
  const seen = mergeInto(started.seen, screen.seen);

  async function run(emit: (e: StreamEvent) => void): Promise<void> {
    emit({ t: "start", threadId, runId, viewing: screen.label });
    const startedAt = Date.now();
    const steps: string[] = [];
    // 答えは待たせず、返したあとに待つ。待たずに終えると、書き込みが次の仕事に重なる
    const saves: Promise<void>[] = [];
    const step = (label: string) => {
      if (steps.at(-1) === label) return;
      steps.push(label);
      emit({ t: "step", label });
      saves.push(saveSteps(user, runId, [...steps]).catch((e: unknown) => console.error("[fitan] 途中経過を残せませんでした", e)));
    };
    step(screen.label ? "見ているものを読んでいます" : "考えています");

    const lastReply = history.at(-1)?.role === "assistant" ? history.at(-1)! : null;
    const prev = previousAsk(history);
    // ネットのページの文が AI の返事に混ざった会話では、変えてよい操作を AI の返事から引き継がない (頼んだ人の文だけを見る)
    // Discord では、AI の返事が本人にまだ見えていないこともある
    const prevSaid = prev && (fromWeb || relay) ? { ...prev, assistantText: "" } : prev;
    const allowed = allowedIntents(input.text, prevSaid);
    // 登録でなく、聖地を直す・つなぐ頼みで候補が割れたときは、選ぶだけのボタンにする
    const registering = !allowed.has("edit") || allowed.has("add");
    const before = (resume?.messages ?? []).flatMap((m) => (typeof m.content === "string" ? [] : m.content.flatMap((b) => (b.type === "tool_use" ? [b.name] : []))));
    const web = relay || !canSearchWeb(user) ? null : newWebSession(deps.searchWeb ?? searchWeb, MAX_WEB_SEARCHES[tier], webWish(resume ? (prev?.userText ?? history.findLast((m) => m.role === "user")?.text ?? "") : input.text, prev), before);
    const userTurn = (studio: StudioSession | null): Anthropic.MessageParam => ({
      role: "user",
      content: buildUserTurn({ text: input.text, screen: screen.data, page, today: toJstDateOnly(new Date())!, shownBefore: lastReply?.found ?? [], cards: started.cards, studio, openedBefore, discord: relay?.context }),
    });
    const messages: Anthropic.MessageParam[] = resume
      ? withNote(resume.messages, buildResumeNote(resume.body, screen.data, studio?.body ?? ""))
      : [
          ...toTurns(history),
          userTurn(studio),
        ];
    const shown: OperationStatus[] = [];
    const maps: MapUse = { left: MAX_MAP_SEARCHES, used: 0, open: [] };
    const place = input.viewing?.kind === "place" || aboutPlace(input.text, prevSaid) || namesPlace(input.text, seen);
    const viewed = input.viewing?.kind;
    const pointed: Pointed = {
      assets: new Set([...(viewed === "asset" || viewed === "assets" || viewed === "clips" ? screen.seen.assets.keys() : []), ...(relay?.marked ?? [])]),
      listed: new Set(screen.seen.assets.keys()),
      dossiers: new Set(screen.seen.dossiers.keys()),
      articles: new Set(screen.seen.articles.keys()),
      shown: new Map((lastReply?.found ?? []).flatMap((f) => (f.type === "asset" ? [[f.id, seen.assets.get(f.id)] as const] : []))),
      searched: false,
    };
    /** 使った分。操作の回に渡したら 2 つになる */
    const used: { tier: Tier; result: AgentResult }[] = [];
    // ミーグリ・ライブの画面か、その企画を開いているなら、「この回」がその話だと分かる
    const here = new Set<Topic>([...(screen.seen.meetGreets.size ? (["meetgreet"] as const) : []), ...(screen.seen.lives.size ? (["live"] as const) : [])]);
    const areas = new Set([...new Set([...here, ...areasFor(input.text, prevSaid, input.path)])].slice(0, MAX_AREAS));
    const runAs = async (tier: Tier, studio: StudioSession | null, messages: Anthropic.MessageParam[], limits: Pick<AgentInput, "limitMicroUsd" | "deadlineMs"> = {}) => {
      const r = await runAgent({
        ...limits,
        tier,
        system: studio ? `${SYSTEM_PROMPT}\n\n${STUDIO_PROMPT}` : relay ? `${SYSTEM_PROMPT}\n\n${RELAY_PROMPT}` : SYSTEM_PROMPT,
        tools: buildTools(user.role, !!studio, areas, relay?.decides ?? null),
        moreTools: () => buildTools(user.role, !!studio, areas, relay?.decides ?? null),
        messages,
        // 足した知らせの分だけ増やす (前の回の実際の数に基づく)
        ...(resume ? { bound: resume.bound + tokenBound((messages.at(-1)!.content as Anthropic.ContentBlockParam[]).at(-1)) } : {}),
        session: {
          user: aiUser,
          runId,
          seen,
          // 書く回から渡ってきた頼みは、操作の対象を言っているときだけ広げる (「3 行目を消して」で企画の素材を外さない)
          allowed: writing && (studio || !(place || namesOperation(input.text))) ? intentsForWriting(input.text, allowed) : allowed,
          request: input.text,
          said: prev && isAnswer(input.text, prev) ? `${input.text}\n${prev.userText}` : input.text,
          about: (topic) => here.has(topic) || (topic === "place" ? place : isAbout(topic, input.text, prevSaid, input.path)),
          areas,
          changed: 0,
          cards: 0,
          unsavedArticle: screen.unsavedArticle ?? null,
          editing: [screen.unsavedArticle, input.path.match(EDITING_PATH)?.[1]].filter((id) => !!id) as string[],
          desk,
          onScreen: input.viewing?.kind === "article" || input.viewing?.kind === "studio" ? [...screen.seen.articles.keys()] : [],
          pointed,
          maps,
          studio,
          web,
          relay: relay ?? null,
          closed: false,
          onStep: step,
          onOperation: (card) => {
            shown.push(card.status);
            emit({ t: "op", card });
          },
        },
        callModel: deps.callModel ?? callClaude,
        isStopRequested: () => isStopRequested(user, runId),
        onText: (delta) => emit({ t: "text", delta }),
        onClear: () => emit({ t: "clear" }),
      });
      used.push({ tier, result: r });
      return r;
    };
    let result: AgentResult;
    try {
      // 写真を登録した時間も、300 秒の中に数える
      result = await runAs(tier, studio, messages, { deadlineMs: RUN_DEADLINE_MS - (startedAt - receivedAt) });
      if (result.handoff) {
        const first = result.spentMicroUsd;
        const next = await runAs("light", null, [...messages.slice(0, -1), userTurn(null)], { deadlineMs: RUN_DEADLINE_MS - (Date.now() - receivedAt) });
        const sum = (k: "modelCalls" | "inputTokens" | "cachedTokens" | "outputTokens") => used.reduce((n, u) => n + u.result[k], 0);
        result = { ...next, spentMicroUsd: first + next.spentMicroUsd, modelCalls: sum("modelCalls"), inputTokens: sum("inputTokens"), cachedTokens: sum("cachedTokens"), outputTokens: sum("outputTokens") };
      }
    } catch (e) {
      // ここに来るのは DB の失敗など。いくら使ったか分からないので、押さえた額を全部使ったことにする
      console.error("[fitan] run", e);
      result = { status: "failed", text: "", error: "うまくいきませんでした。もう一度頼んでください", spentMicroUsd: RUN_LIMIT_MICRO_USD[tier], modelCalls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, firstTextMs: null, resume: null, handoff: false };
    }

    const reply = parseReply(result.text);
    const proposals = studio?.result?.set ?? desk?.proposals() ?? null;
    const found = withWebPages(withSpots(toFoundCards(reply.refs, seen, registering), maps.open, seen, registering), web?.found ?? [], seen, proposals);
    // 画面に出した候補は、次の頼みで「2 つ目」のように選べる
    found.filter((f) => f.type === "spot").forEach((f, i) => (seen.spots.get(f.id)!.offered = i + 1));
    const onlyCards = shown.length > 0 && shown.every((s) => s === "confirm");
    const text = (onlyCards ? honest(reply.text) : reply.text) || (result.status === "done" ? (found.length ? "見つかりました" : "") : "");
    const resumeNext = result.resume && studio ? { ...result.resume, tier, body: studio.body } : null;
    const budget = await withSession(user, async (tx) => {
      await settleRun(tx, runId, result.spentMicroUsd);
      await finishRun(tx, user, { ...result, runId, threadId, text, found, choices: reply.choices, steps, seen, proposals, resume: resumeNext, relay: relay ? { guides: [...relay.guides.values()], photos: photos && { saved: photos.assets.length, failed: photos.failed } } : null });
      return readBudget(tx);
    });
    emit({ t: "done", status: result.status, text, found, choices: reply.choices, error: result.error, budget, ...(proposals ? { proposals } : {}), ...(resumeNext ? { resumable: true } : {}) });
    for (const { tier, result: r } of used) {
      if (r.modelCalls === 0) continue;
      await recordUsage({
        provider: "anthropic", model: TIERS[tier].model, feature: FITAN_FEATURE,
        inputTokens: r.inputTokens, cachedInputTokens: r.cachedTokens, outputTokens: r.outputTokens, requests: r.modelCalls,
      }).catch((e: unknown) => console.error("[fitan] /costs に申告できませんでした", e));
    }
    if (web && web.usage.calls > 0) {
      const u = web.usage;
      await Promise.all([
        recordUsage({ provider: "anthropic", model: WEB_MODEL, feature: FITAN_FEATURE, inputTokens: u.inputTokens, cachedInputTokens: u.cachedTokens, outputTokens: u.outputTokens, requests: u.calls }),
        recordUsage({ provider: "anthropic", model: WEB_SEARCH_MODEL, feature: FITAN_FEATURE, inputTokens: u.searches, requests: u.searches }),
      ]).catch((e: unknown) => console.error("[fitan] /costs に申告できませんでした", e));
    }
    await Promise.all(saves);
    console.log(
      `[fitan] run ${runId} ${used.map((u) => u.tier).join(">") || tier} ${result.status} proposals=${proposals?.items.length ?? 0} ms=${Date.now() - startedAt} calls=${result.modelCalls} in=${result.inputTokens} cached=${result.cachedTokens} out=${result.outputTokens} maps=${maps.used} web=${web?.usage.searches ?? 0} webIn=${web?.usage.inputTokens ?? 0} webOut=${web?.usage.outputTokens ?? 0} usd=${(result.spentMicroUsd / 1e6).toFixed(5)} firstTextMs=${result.firstTextMs}`,
    );
  }

  return { threadId, runId, run };
}

/** この会話で見せた聖地・地図の候補を、名前で呼んでいるか (「スカイアリーナも記事に入れて」) */
export function namesPlace(text: string, seen: Seen): boolean {
  const flat = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const t = flat(text);
  return [...[...seen.places.values()].map((p) => p.title), ...[...seen.spots.values()].map((s) => s.name)].map(flat).some((n) => n.length >= 3 && t.includes(n));
}

/** 記事の編集画面。開いた時の聖地の一覧を持ったままなので、外から変えない */
const EDITING_PATH = /^\/articles\/([\w-]+)\/edit/;

const ASK_TO_PRESS = "確認カードを出しました。中身を見て、よければボタンを押してください。押すまで何も変わりません。";
const CLAIMS_DONE = /(?:公開|push|プッシュ|反映|更新|変更|削除|登録|追加|確認済みに|非公開に|取り下げ|公開状態に)\s*を?(?:いた)?しました|(?:隠し|取り消し|戻し|消し|送り|出し|下げ|外し|付け|入れ|直し|載せ)ました(?!か)|完了/i;

/** 確認カードを出しただけの回に、もう済んだように書いた返事は出さない (押すまで何も変わっていない) */
export function honest(text: string): string {
  const rest = text.replace(/(?:確認の?)?カードを[^。\n]{0,12}(?:出し|表示し|用意し|作り)ました/g, "");
  return text && !CLAIMS_DONE.test(rest) ? text : ASK_TO_PRESS;
}

/** 直前の頼みと、その返事 (途中で落ちた回なら null) */
function previousAsk(history: StartedRun["history"]) {
  const lastUser = history.findLast((m) => m.role === "user");
  const reply = history.at(-1);
  return lastUser && reply?.role === "assistant"
    ? {
        userText: lastUser.text,
        assistantText: reply.text,
        choices: [...reply.choices, ...reply.found.flatMap((f) => f.ask?.text ?? [])],
        picking: reply.found.some((f) => f.type === "spot"),
      }
    : null;
}

/** 最後の user の文の後ろに知らせを足す。前のやり取りは書き換えない (考えた分の印が使えなくなる) */
function withNote(messages: Anthropic.MessageParam[], note: string): Anthropic.MessageParam[] {
  const last = messages.at(-1)!;
  const content = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content;
  return [...messages.slice(0, -1), { role: "user", content: [...content, { type: "text", text: note }] }];
}

/** 前のやり取りを、必ず user から始まる交互の並びにする (途中で落ちた回には返事が無い) */
export function toTurns(history: { role: "user" | "assistant"; text: string }[]): { role: "user" | "assistant"; content: string }[] {
  const out: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of history) {
    if (out.length === 0 && m.role === "assistant") continue;
    if (out.at(-1)?.role === m.role) {
      if (m.role === "assistant") continue;
      out.push({ role: "assistant", content: "(途中で止まりました)" });
    }
    out.push({ role: m.role, content: m.text.slice(0, 1_500) || "(返事なし)" });
  }
  if (out.at(-1)?.role === "user") out.push({ role: "assistant", content: "(途中で止まりました)" });
  return out;
}

function mergeInto(a: Seen, b: Seen): Seen {
  // 時刻は動画ごとに足し合わせる (前に見せた時刻を消さない)
  for (const [id, at] of b.moments) a.moments.set(id, new Map([...(a.moments.get(id) ?? []), ...at]));
  for (const key of ["assets", ...TITLED_KINDS, "places", "spots"] as const) {
    // 見ているものを後ろに置く (残す数を絞るときに、新しいほうが残るように)
    for (const [id, v] of b[key] as Map<string, never>) (a[key] as Map<string, never>).set(id, v);
  }
  for (const id of b.opened) a.opened.add(id);
  for (const [id, page] of b.web) a.web.set(id, page);
  return a;
}

const webCard = (id: string, p: SeenPage): FoundCard => ({ type: "web", id, title: p.title, meta: new URL(p.url).host, href: p.url });
const MAX_WEB_CARDS = 4;
const MAX_SPOT_CARDS = 6;

const placeCard = (id: string, seen: Seen): FoundCard[] => {
  const p = seen.places.get(id);
  return p ? [{ type: "place", id, title: p.title, meta: p.meta, href: `/places/${id}` }] : [];
};

/** 地図の候補。もう登録があれば、登録済みの聖地のカードにする */
function spotCard(id: string, seen: Seen, registering: boolean): FoundCard[] {
  const s = seen.spots.get(id);
  if (!s) return [];
  if (s.registered) return placeCard(s.registered, seen);
  return [{ type: "spot", id, title: s.name, meta: s.address, href: s.url, ask: spotAsk(s, registering) }];
}

/** 候補が 1 つに決まらなかったのに、AI が候補を見せなかったら、地図の結果を添える */
export function withSpots(found: FoundCard[], open: readonly string[], seen: Seen, registering = true): FoundCard[] {
  if (!open.length || found.some((f) => f.type === "spot")) return found;
  return [...found, ...open.slice(0, MAX_SPOT_CARDS).flatMap((id) => spotCard(id, seen, registering))];
}

/** ネットで調べたのに、AI が返事にも案にもページを付けなかったら、見つけたページを添える */
export function withWebPages(found: FoundCard[], pages: readonly string[], seen: Seen, proposals: ProposalSet | null): FoundCard[] {
  if (!pages.length || found.some((f) => f.type === "web") || proposals?.items.some((p) => p.sources.some((s) => s.webId))) return found;
  return [...found, ...pages.slice(0, MAX_WEB_CARDS).map((id) => webCard(id, seen.web.get(id)!))];
}

/** 返事の印をカードにする。サーバーが見せていない ID は捨てる */
export function toFoundCards(refs: Ref[], seen: Seen, registering = true): FoundCard[] {
  return refs.flatMap((r): FoundCard[] => {
    if (r.type === "dossier") {
      const d = seen.dossiers.get(r.id);
      return d ? [{ type: "dossier", id: r.id, title: d.title, meta: "企画", href: `/studio/${r.id}` }] : [];
    }
    if (r.type === "article") {
      const a = seen.articles.get(r.id);
      return a ? [{ type: "article", id: r.id, title: a.title, meta: "記事", href: `/articles/${r.id}` }] : [];
    }
    if (r.type === "web") {
      const page = seen.web.get(r.id);
      return page ? [webCard(r.id, page)] : [];
    }
    if (r.type === "place") return placeCard(r.id, seen);
    if (r.type === "spot") return spotCard(r.id, seen, registering);
    const a = seen.assets.get(r.id);
    if (!a) return [];
    const url = r.sec === null ? undefined : seen.moments.get(r.id)?.get(r.sec);
    return [{ type: "asset", id: r.id, title: a.title, meta: a.meta, href: `/assets/${r.id}`, ...(url ? { play: { label: `${formatTime(r.sec!)} から見る`, href: url, sec: r.sec! } } : {}) }];
  });
}
