import type Anthropic from "@anthropic-ai/sdk";
import { RUN_DEADLINE_MS, RUN_WRAP_UP_MS, TIERS, type Tier } from "./config";
import { callCostMicroUsd, HIDDEN_INPUT_TOKENS, RUN_LIMIT_MICRO_USD, worstCallCostMicroUsd } from "./cost";
import { ModelCallError, type CallModel, type ModelReply } from "./model";
import { hideMarks } from "./refs";
import { PROPOSE_TOOL, SWITCH_TOOL } from "./studio";
import { isWriteTool, PROPOSE_STEP, runTool, type ToolSession } from "./tools";
import { WEB_TOOL, type WebGuard } from "./web";
import { WEB_TIMEOUT_MS } from "./web-search";

/**
 * 頼み 1 回分の、AI と道具のやり取り。DB には自分では触らない (道具と呼び出し側が短い処理で触る)。
 * **AI の返事を待つ間、DB の接続は持っていない。**
 */
export interface AgentInput {
  tier: Tier;
  system: string;
  tools: Anthropic.Tool[];
  /** `open_tools` で話ごとの道具が増えたあとの、道具の全部 */
  moreTools?(): Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
  /** `messages` のトークン数の上限が分かっているとき (続きから) */
  bound?: number;
  session: ToolSession;
  callModel: CallModel;
  isStopRequested(): Promise<boolean>;
  onText(delta: string): void;
  /** 出しかけた文を消す (道具を使う前の独り言だった) */
  onClear(): void;
  /** テスト用 */
  limitMicroUsd?: number;
  pollMs?: number;
  deadlineMs?: number;
  wrapUpMs?: number;
  retryWaitMs?: number;
}

export interface AgentResult {
  status: "done" | "stopped" | "failed";
  /** 最後の返事 (印を含む生の文) */
  text: string;
  error: string | null;
  spentMicroUsd: number;
  modelCalls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  firstTextMs: number | null;
  /** 時間か額の上限で止まったとき、続きから始めるためのやり取り */
  resume: { messages: Anthropic.MessageParam[]; bound: number } | null;
  /** 本文でなく操作の頼みだった。操作の道具で、同じ頼みをやり直す (service.ts) */
  handoff: boolean;
}

/**
 * 送る文のトークン数の上の見積もり。英数字・記号は 1 文字 1 トークン、ほかの文字は 2 と数える
 * (実際は英語で 4 文字に 1、日本語で 1 文字に 1 前後なので、少なく数えることは無い。絵文字は JS の 1 文字が 2 つ分で 4)
 */
export function tokenBound(v: unknown): number {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  let n = s.length;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x7e) n++;
  return n;
}

const WRAP_UP =
  "(Akashic からの知らせ) この頼みで使える時間か額が残り少ないので、もう調べられません。今ある材料で propose_edits を呼んでください。足りなかったことは reply に書いてください";
/** 軽い頼みの最後の回。道具を止めるだけだと、何も書かずに終わることがある (2026-12-27 に本番で 1 回) */
const LAST_ANSWER = "(Akashic からの知らせ) もう調べられません。今までに分かったことで、頼んだ人への返事を書いてください。分からなかったことは、そう書いてください";
const TOO_LONG = "時間がかかりすぎたので、いったん止めました";
const TOO_MUCH = "1 回の頼みで使える分を使い切りました";

export async function runAgent(a: AgentInput): Promise<AgentResult> {
  const startedAt = Date.now();
  const spec = TIERS[a.tier];
  const writing = a.session.studio !== null;
  const limit = a.limitMicroUsd ?? RUN_LIMIT_MICRO_USD[a.tier];
  const deadline = startedAt + (a.deadlineMs ?? RUN_DEADLINE_MS);
  const messages = [...a.messages];
  let tools = a.tools;
  const r: AgentResult = { status: "failed", text: "", error: null, spentMicroUsd: 0, modelCalls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, firstTextMs: null, resume: null, handoff: false };
  /** 次に送る文のトークン数の上限。実際の数がこれを超えることは無い */
  let bound = a.bound ?? tokenBound(a.system) + tokenBound(a.tools) + tokenBound(messages) + HIDDEN_INPUT_TOKENS;
  let retried = false;
  /** ネット検索のために押さえている額 (4 つまで同時に動く) */
  let held = 0;
  const hold: WebGuard["hold"] = (microUsd) => {
    // 検索の結果を読んで答える 1 回の分は、残しておく
    const answer = worstCallCostMicroUsd(a.tier, Math.min(bound + 30_000, spec.maxInputBound));
    if (r.spentMicroUsd + held + microUsd + answer > limit) return null;
    held += microUsd;
    return (actual) => {
      held -= microUsd;
      r.spentMicroUsd += actual;
    };
  };

  /** 待っている間、「やめる」と時間切れを見張る */
  const watch = (until: number) => {
    const abort = new AbortController();
    const w = { signal: abort.signal, stopped: false, close: () => clearInterval(poll) };
    const poll = setInterval(() => {
      if (Date.now() >= until) abort.abort();
      a.isStopRequested().then(
        (stop) => {
          if (!stop) return;
          w.stopped = true;
          abort.abort();
        },
        () => {}, // 聞けなくても、次の節目でまた聞く
      );
    }, a.pollMs ?? 3_000);
    return w;
  };

  const end = (status: AgentResult["status"], error: string | null = null) => {
    r.status = status;
    r.error = error;
    return r;
  };
  /** 時間か額の上限。作業台なら続きから頼める */
  const cutOff = (why: string) => {
    if (writing) r.resume = { messages, bound };
    return end("failed", writing ? `${why}。「続きから頼む」で、調べた所から続けられます` : `${why}。分けて頼んでください`);
  };

  /** 最後の user の文の後ろに知らせを足す (やり直しの回は、もう足してある) */
  const tell = (note: string) => {
    const { content } = messages.at(-1)!;
    const blocks: Anthropic.ContentBlockParam[] = typeof content === "string" ? [{ type: "text", text: content }] : content;
    const last = blocks.at(-1);
    if (last?.type === "text" && last.text === note) return;
    messages[messages.length - 1] = { role: "user", content: [...blocks, { type: "text", text: note }] };
    bound += tokenBound(note);
  };

  while (true) {
    if (await a.isStopRequested()) return end("stopped");
    if (Date.now() >= deadline) return cutOff(TOO_LONG);
    const worst = worstCallCostMicroUsd(a.tier, bound);
    if (bound > spec.maxInputBound || r.modelCalls >= spec.maxModelCalls || r.spentMicroUsd + worst > limit) return cutOff(TOO_MUCH);
    // 次の回が残っていない・送れる量が残り少ないときは、今ある材料で終わらせる
    const nearEnd =
      r.modelCalls >= spec.maxModelCalls - (writing ? 3 : 1) || r.spentMicroUsd + 2 * worst > limit || bound > spec.maxInputBound * 0.8;
    // 作業台では道具 (提案) を使わないと出せないので、道具は残したまま、調べるのをやめさせる
    if (writing && !a.session.closed && r.modelCalls > 0 && (nearEnd || Date.now() - startedAt > (a.wrapUpMs ?? RUN_WRAP_UP_MS))) {
      a.session.closed = true;
      tell(WRAP_UP);
    }
    const finalAnswer = nearEnd && !writing;
    if (finalAnswer && Array.isArray(messages.at(-1)!.content)) tell(LAST_ANSWER);

    let shown = "";
    let raw = "";
    let reply: ModelReply;
    r.modelCalls++;
    const waiting = watch(deadline);
    try {
      reply = await a.callModel(
        { tier: a.tier, system: a.system, tools, messages, finalAnswer },
        {
          signal: waiting.signal,
          onToolStart(tool) {
            if (tool === PROPOSE_TOOL) a.session.onStep(PROPOSE_STEP);
          },
          onText(delta) {
            raw += delta;
            const visible = hideMarks(raw);
            if (visible.length <= shown.length) return;
            r.firstTextMs ??= Date.now() - startedAt;
            a.onText(visible.slice(shown.length));
            shown = visible;
          },
        },
      );
    } catch (e) {
      const err = e instanceof ModelCallError ? e : new ModelCallError("うまくいきませんでした", true, false);
      if (!(e instanceof ModelCallError)) console.error("[fitan] callModel", e);
      if (err.charged) r.spentMicroUsd += worst;
      r.text = raw;
      if (waiting.stopped) return end("stopped");
      if (Date.now() >= deadline) return cutOff(TOO_LONG);
      if (err.retryable && !retried) {
        retried = true;
        await new Promise((res) => setTimeout(res, a.retryWaitMs ?? 1_500));
        continue;
      }
      return end("failed", err.message);
    } finally {
      waiting.close();
    }

    const u = reply.usage;
    const actualInput = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    r.spentMicroUsd += callCostMicroUsd(spec.model, u);
    r.inputTokens += u.input_tokens + (u.cache_creation_input_tokens ?? 0);
    r.cachedTokens += u.cache_read_input_tokens ?? 0;
    r.outputTokens += u.output_tokens;

    const text = reply.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    if (reply.stopReason !== "tool_use") {
      r.text = text;
      if (reply.stopReason === "refusal") return end("failed", "この頼みには答えられませんでした");
      if (reply.stopReason === "max_tokens") return end(text.trim() ? "done" : "failed", text.trim() ? null : "返事が長くなりすぎました。分けて頼んでください");
      if (!text.trim()) return end("failed", "返事がありませんでした。もう一度頼んでください");
      return end("done");
    }

    if (shown) a.onClear();
    const uses = reply.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    // 何も調べていない最初の回だけ。続きからの頼みは本文のこと
    const untouched = a.bound === undefined && messages.length === a.messages.length;
    if (writing && untouched && r.spentMicroUsd + RUN_LIMIT_MICRO_USD.light <= limit && uses.some((u) => u.name === SWITCH_TOOL)) {
      r.handoff = true;
      return end("done");
    }
    const searching = watch(Math.min(deadline, Date.now() + WEB_TIMEOUT_MS));
    const opened = a.session.areas.size;
    const results = await runTools(a, uses, { hold, signal: searching.signal }).finally(searching.close);
    const proposed = a.session.studio?.result;
    if (proposed) {
      // 提案が出たら終わり。「出しました」と言わせるためだけにもう 1 回呼ばない
      r.text = proposed.reply;
      return end("done");
    }
    messages.push({ role: "assistant", content: reply.content as Anthropic.ContentBlockParam[] });
    messages.push({ role: "user", content: results });
    bound = actualInput + u.output_tokens + tokenBound(results) + HIDDEN_INPUT_TOKENS;
    if (a.moreTools && a.session.areas.size > opened) {
      const more = a.moreTools();
      bound += tokenBound(more) - tokenBound(tools);
      tools = more;
    }
  }
}

/** AI が一度に 10 件以上探すことがある。重い検索が DB の接続をふさぎ、ほかの画面が待たないようにする */
const MAX_PARALLEL_READS = 4;

/** 読むだけの道具は同時に (4 つまで)、変更は順に 1 つずつ。結果は頼まれた順で 1 つにまとめて返す */
async function runTools(a: AgentInput, uses: Anthropic.ToolUseBlock[], guard: WebGuard): Promise<Anthropic.ToolResultBlockParam[]> {
  const run = async (u: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> => {
    const out = await runTool(a.session, u.name, u.input, guard);
    return { type: "tool_result", tool_use_id: u.id, content: out.content, ...(out.isError ? { is_error: true } : {}) };
  };
  const reads = new Map<string, Anthropic.ToolResultBlockParam>();
  const queue = uses.filter((u) => u.name !== PROPOSE_TOOL && !isWriteTool(u.name));
  await Promise.all(
    Array.from({ length: Math.min(MAX_PARALLEL_READS, queue.length) }, async () => {
      for (let u = queue.shift(); u; u = queue.shift()) reads.set(u.id, await run(u));
    }),
  );
  // 同じ回に並べて呼んだ検索は、まだ結果を見ていないので「調べた後」に数えない
  if (a.session.web && uses.some((u) => reads.has(u.id) && u.name !== WEB_TOOL && !reads.get(u.id)!.is_error)) a.session.web.looked = true;
  const results: Anthropic.ToolResultBlockParam[] = [];
  for (const u of uses) results.push(reads.get(u.id) ?? (await run(u)));
  return results;
}
