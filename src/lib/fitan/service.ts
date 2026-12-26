import type Anthropic from "@anthropic-ai/sdk";
import { withSession } from "@/lib/db";
import { recordUsage } from "@/lib/costs/usage";
import { pageTitleFor } from "@/lib/nav";
import type { Seen } from "@/lib/ops/define";
import { toJstDateOnly } from "@/lib/utils";
import { runAgent, tokenBound, type AgentResult } from "./agent";
import { FITAN_FEATURE, TIERS, toAiUser, type FitanUser, type Tier } from "./config";
import { RUN_LIMIT_MICRO_USD } from "./cost";
import { allowedIntents, intentsForWriting, isWriting } from "./intents";
import { readBudget, settleRun } from "./ledger";
import { callClaude, type CallModel } from "./model";
import { isForEditor, latestProposals } from "./proposal";
import { buildResumeNote, buildTools, buildUserTurn, STUDIO_PROMPT, SYSTEM_PROMPT } from "./prompt";
import { parseReply, type Ref } from "./refs";
import { readScreen } from "./screen";
import { needsShape } from "./shape";
import { loadShape } from "./studio";
import { finishRun, isStopRequested, saveSteps, startRun, type StartedRun } from "./store";
import type { FoundCard, OperationStatus, StreamEvent, Viewing } from "./types";
import { formatTime } from "@/lib/video/watch";

export interface AskInput {
  threadId: string | null;
  text: string;
  viewing: Viewing | null;
  path: string;
  /** 時間切れで止まった頼みを、続きから */
  resumeRunId?: string | null;
}

/**
 * 頼みを受け付ける。ここで断られる (上限・混雑) ときは FitanBusyError。
 * 受け付けたら、返す `run` を呼び出し側が最後まで待つ (画面が閉じても続ける)。
 */
export async function ask(user: FitanUser, input: AskInput, deps: { callModel?: CallModel } = {}) {
  const aiUser = toAiUser(user);
  const screen = await readScreen(aiUser, input.viewing);
  const page = pageTitleFor(input.path, user.role).title;
  const started = await startRun(user, {
    threadId: input.threadId,
    text: input.text,
    viewing: screen.label,
    screen: page,
    resumeRunId: screen.studio ? input.resumeRunId : null,
    tier(history, resume): Tier {
      if (resume) return resume.tier;
      return screen.studio && isWriting(input.text, previousAsk(history)) ? "write" : "light";
    },
  });
  const { threadId, runId, history, tier, resume } = started;
  const writing = tier !== "light";
  const studio = writing ? screen.studio! : null;
  if (studio) {
    if (!resume && (!studio.lines.length || needsShape(input.text))) studio.rules = await loadShape(studio.template);
    studio.nextNo = Math.max(0, ...started.proposals.flatMap((s) => s.items.map((p) => p.n))) + 1;
    studio.previous = latestProposals(started.proposals.filter((s) => isForEditor(s, studio)));
  }
  const openedBefore = { ...started.seen, opened: new Set(started.seen.opened) };
  const seen = mergeInto(started.seen, screen.seen);

  async function run(emit: (e: StreamEvent) => void): Promise<void> {
    emit({ t: "start", threadId, runId, viewing: screen.label });
    const startedAt = Date.now();
    const steps: string[] = [];
    const step = (label: string) => {
      if (steps.at(-1) === label) return;
      steps.push(label);
      emit({ t: "step", label });
      saveSteps(user, runId, [...steps]).catch((e: unknown) => console.error("[fitan] 途中経過を残せませんでした", e));
    };
    step(screen.label ? "見ているものを読んでいます" : "考えています");

    const lastReply = history.at(-1)?.role === "assistant" ? history.at(-1)! : null;
    const allowed = allowedIntents(input.text, previousAsk(history));
    const messages: Anthropic.MessageParam[] = resume
      ? withNote(resume.messages, buildResumeNote(resume.body, screen.data, studio?.body ?? ""))
      : [
          ...toTurns(history),
          { role: "user", content: buildUserTurn({ text: input.text, screen: screen.data, page, today: toJstDateOnly(new Date())!, shownBefore: lastReply?.found ?? [], cards: started.cards, studio, openedBefore }) },
        ];
    const shown: OperationStatus[] = [];
    let result: AgentResult;
    try {
      result = await runAgent({
        tier,
        system: writing ? `${SYSTEM_PROMPT}\n\n${STUDIO_PROMPT}` : SYSTEM_PROMPT,
        tools: buildTools(user.role, writing),
        messages,
        // 足した知らせの分だけ増やす (前の回の実際の数に基づく)
        ...(resume ? { bound: resume.bound + tokenBound((messages.at(-1)!.content as Anthropic.ContentBlockParam[]).at(-1)) } : {}),
        session: {
          user: aiUser,
          runId,
          seen,
          allowed: studio ? intentsForWriting(input.text, allowed) : allowed,
          request: input.text,
          changed: 0,
          cards: 0,
          unsavedArticle: screen.unsavedArticle ?? null,
          studio,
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
    } catch (e) {
      // ここに来るのは DB の失敗など。いくら使ったか分からないので、押さえた額を全部使ったことにする
      console.error("[fitan] run", e);
      result = { status: "failed", text: "", error: "うまくいきませんでした。もう一度頼んでください", spentMicroUsd: RUN_LIMIT_MICRO_USD[tier], modelCalls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, firstTextMs: null, resume: null };
    }

    const reply = parseReply(result.text);
    const found = toFoundCards(reply.refs, seen);
    const onlyCards = shown.length > 0 && shown.every((s) => s === "confirm");
    const text = (onlyCards ? honest(reply.text) : reply.text) || (result.status === "done" ? (found.length ? "見つかりました" : "") : "");
    const proposals = studio?.result?.set ?? null;
    const resumeNext = result.resume && studio ? { ...result.resume, tier, body: studio.body } : null;
    const budget = await withSession(user, async (tx) => {
      await settleRun(tx, runId, result.spentMicroUsd);
      await finishRun(tx, user, { ...result, runId, threadId, text, found, choices: reply.choices, steps, seen, proposals, resume: resumeNext });
      return readBudget(tx);
    });
    emit({ t: "done", status: result.status, text, found, choices: reply.choices, error: result.error, budget, ...(proposals ? { proposals } : {}), ...(resumeNext ? { resumable: true } : {}) });
    if (result.modelCalls > 0) {
      await recordUsage({
        provider: "anthropic", model: TIERS[tier].model, feature: FITAN_FEATURE,
        inputTokens: result.inputTokens, cachedInputTokens: result.cachedTokens, outputTokens: result.outputTokens, requests: result.modelCalls,
      }).catch((e: unknown) => console.error("[fitan] /costs に申告できませんでした", e));
    }
    console.log(
      `[fitan] run ${runId} ${tier} ${result.status} proposals=${proposals?.items.length ?? 0} ms=${Date.now() - startedAt} calls=${result.modelCalls} in=${result.inputTokens} cached=${result.cachedTokens} out=${result.outputTokens} usd=${(result.spentMicroUsd / 1e6).toFixed(5)} firstTextMs=${result.firstTextMs}`,
    );
  }

  return { threadId, runId, run };
}

const ASK_TO_PRESS = "確認カードを出しました。中身を見て、よければボタンを押してください。押すまで何も変わりません。";
const CLAIMS_DONE = /(?:公開|push|プッシュ|反映|更新|変更|削除|登録|追加|非公開に|取り下げ|公開状態に)\s*を?(?:いた)?しました|(?:隠し|消し|送り|出し|下げ|外し|付け|入れ|直し|載せ)ました(?!か)|完了/i;

/** 確認カードを出しただけの回に、もう済んだように書いた返事は出さない (押すまで何も変わっていない) */
export function honest(text: string): string {
  const rest = text.replace(/(?:確認の?)?カードを[^。\n]{0,12}(?:出し|表示し|用意し|作り)ました/g, "");
  return text && !CLAIMS_DONE.test(rest) ? text : ASK_TO_PRESS;
}

/** 直前の頼みと、その返事 (途中で落ちた回なら null) */
function previousAsk(history: StartedRun["history"]) {
  const lastUser = history.findLast((m) => m.role === "user");
  const reply = history.at(-1);
  return lastUser && reply?.role === "assistant" ? { userText: lastUser.text, assistantText: reply.text, choices: reply.choices } : null;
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
  for (const key of ["assets", "dossiers", "articles", "words", "moments"] as const) {
    // 見ているものを後ろに置く (残す数を絞るときに、新しいほうが残るように)
    for (const [id, v] of b[key] as Map<string, never>) (a[key] as Map<string, never>).set(id, v);
  }
  for (const id of b.opened) a.opened.add(id);
  return a;
}

/** 返事の印をカードにする。サーバーが見せていない ID は捨てる */
export function toFoundCards(refs: Ref[], seen: Seen): FoundCard[] {
  return refs.flatMap((r): FoundCard[] => {
    if (r.type === "dossier") {
      const d = seen.dossiers.get(r.id);
      return d ? [{ type: "dossier", id: r.id, title: d.title, meta: "企画", href: `/studio/${r.id}` }] : [];
    }
    if (r.type === "article") {
      const a = seen.articles.get(r.id);
      return a ? [{ type: "article", id: r.id, title: a.title, meta: "記事", href: `/articles/${r.id}` }] : [];
    }
    const a = seen.assets.get(r.id);
    if (!a) return [];
    const url = r.sec === null ? undefined : seen.moments.get(r.id)?.get(r.sec);
    return [{ type: "asset", id: r.id, title: a.title, meta: a.meta, href: `/assets/${r.id}`, ...(url ? { play: { label: `${formatTime(r.sec!)} から見る`, href: url } } : {}) }];
  });
}
