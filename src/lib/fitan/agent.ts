import type Anthropic from "@anthropic-ai/sdk";
import { MAX_INPUT_BOUND, MAX_MODEL_CALLS, RUN_DEADLINE_MS } from "./config";
import { callCostMicroUsd, HIDDEN_INPUT_TOKENS, RUN_LIMIT_MICRO_USD, worstCallCostMicroUsd } from "./cost";
import { ModelCallError, type CallModel, type ModelReply } from "./model";
import { hideMarks } from "./refs";
import { isWriteTool, runTool, type ToolSession } from "./tools";

/**
 * 頼み 1 回分の、AI と道具のやり取り。DB には自分では触らない (道具と呼び出し側が短い処理で触る)。
 * **AI の返事を待つ間、DB の接続は持っていない。**
 */
export interface AgentInput {
  system: string;
  tools: Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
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
}

const bytes = (v: unknown) => Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v), "utf8");

export async function runAgent(a: AgentInput): Promise<AgentResult> {
  const startedAt = Date.now();
  const limit = a.limitMicroUsd ?? RUN_LIMIT_MICRO_USD;
  const deadline = startedAt + (a.deadlineMs ?? RUN_DEADLINE_MS);
  const messages = [...a.messages];
  const r: AgentResult = { status: "failed", text: "", error: null, spentMicroUsd: 0, modelCalls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, firstTextMs: null };
  /** 次に送る文のトークン数の上限。実際の数がこれを超えることは無い */
  let bound = bytes(a.system) + bytes(a.tools) + bytes(messages) + HIDDEN_INPUT_TOKENS;
  let retried = false;

  const end = (status: AgentResult["status"], error: string | null = null) => {
    r.status = status;
    r.error = error;
    return r;
  };

  while (true) {
    if (await a.isStopRequested()) return end("stopped");
    if (Date.now() >= deadline) return end("failed", "時間がかかりすぎたので止めました。分けて頼んでください");
    const worst = worstCallCostMicroUsd(bound);
    if (bound > MAX_INPUT_BOUND || r.modelCalls >= MAX_MODEL_CALLS || r.spentMicroUsd + worst > limit) {
      return end("failed", "1 回の頼みで使える分を使い切りました。分けて頼んでください");
    }
    // 次の回が残っていない・送れる量が残り少ないときは、道具なしで今ある材料から答えさせる
    const finalAnswer = r.modelCalls === MAX_MODEL_CALLS - 1 || r.spentMicroUsd + 2 * worst > limit || bound > MAX_INPUT_BOUND * 0.8;

    let shown = "";
    let raw = "";
    let reply: ModelReply;
    r.modelCalls++;
    const abort = new AbortController();
    let stopped = false;
    const poll = setInterval(() => {
      if (Date.now() >= deadline) abort.abort();
      a.isStopRequested().then(
        (stop) => {
          if (!stop) return;
          stopped = true;
          abort.abort();
        },
        () => {}, // 聞けなくても、次の節目でまた聞く
      );
    }, a.pollMs ?? 3_000);
    try {
      reply = await a.callModel(
        { system: a.system, tools: a.tools, messages, finalAnswer },
        {
          signal: abort.signal,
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
      if (stopped) return end("stopped");
      if (Date.now() >= deadline) return end("failed", "時間がかかりすぎたので止めました。分けて頼んでください");
      if (err.retryable && !retried) {
        retried = true;
        await new Promise((res) => setTimeout(res, a.retryWaitMs ?? 1_500));
        continue;
      }
      return end("failed", err.message);
    } finally {
      clearInterval(poll);
    }

    const u = reply.usage;
    const actualInput = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    r.spentMicroUsd += callCostMicroUsd(u);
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
    const results = await runTools(a, uses);
    messages.push({ role: "assistant", content: reply.content as Anthropic.ContentBlockParam[] });
    messages.push({ role: "user", content: results });
    bound = actualInput + u.output_tokens + bytes(results) + HIDDEN_INPUT_TOKENS;
  }
}

/** 読むだけの道具は同時に、変更は順に 1 つずつ。結果は頼まれた順で 1 つにまとめて返す */
async function runTools(a: AgentInput, uses: Anthropic.ToolUseBlock[]): Promise<Anthropic.ToolResultBlockParam[]> {
  const run = async (u: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> => {
    const out = await runTool(a.session, u.name, u.input);
    return { type: "tool_result", tool_use_id: u.id, content: out.content, ...(out.isError ? { is_error: true } : {}) };
  };
  const reads = new Map(await Promise.all(uses.filter((u) => !isWriteTool(u.name)).map(async (u) => [u.id, await run(u)] as const)));
  const results: Anthropic.ToolResultBlockParam[] = [];
  for (const u of uses) results.push(reads.get(u.id) ?? (await run(u)));
  return results;
}
