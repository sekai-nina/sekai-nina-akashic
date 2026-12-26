import Anthropic from "@anthropic-ai/sdk";
import { MODEL_TIMEOUT_MS, TIERS, type Tier } from "./config";
import type { CallUsage } from "./cost";

/** AI を 1 回呼ぶ所。テストでは台本どおりに返す偽物に差し替える */
export interface ModelRequest {
  tier: Tier;
  system: string;
  tools: Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
  /** 道具を使わせず、答えさせる */
  finalAnswer: boolean;
}

export interface ModelReply {
  content: Anthropic.ContentBlock[];
  stopReason: string | null;
  usage: CallUsage;
}

export type CallModel = (req: ModelRequest, opts: { signal: AbortSignal; onText(delta: string): void; onToolStart?(tool: string): void }) => Promise<ModelReply>;

/** `charged` = 途中まで動いていて、料金がかかったかもしれない (台帳では最大額で数える) */
export class ModelCallError extends Error {
  constructor(message: string, readonly charged: boolean, readonly retryable: boolean) {
    super(message);
  }
}

export const callClaude: CallModel = async (req, { signal, onText, onToolStart }) => {
  const spec = TIERS[req.tier];
  // 自動のやり直しは切る。SDK の中で何回呼んだかが見えず、費用を数え漏らすため
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: MODEL_TIMEOUT_MS });
  let started = false;
  try {
    const stream = client.messages.stream(
      {
        model: spec.model,
        max_tokens: spec.maxOutputTokens,
        // 道具と指示は毎回同じなので、別の会話でも使い回せるように区切りを置く (下の cache_control は会話の終わりにだけ付く)
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        tools: req.tools,
        tool_choice: { type: req.finalAnswer ? "none" : "auto" },
        messages: req.messages,
        thinking: { type: "adaptive" },
        output_config: { effort: spec.effort },
        cache_control: { type: "ephemeral" },
      },
      { signal },
    );
    stream.on("streamEvent", (e) => {
      started = true;
      if (e.type === "content_block_start" && e.content_block.type === "tool_use") onToolStart?.(e.content_block.name);
    });
    stream.on("text", onText);
    const m = await stream.finalMessage();
    return { content: m.content, stopReason: m.stop_reason, usage: m.usage };
  } catch (e) {
    if (e instanceof Anthropic.APIError && typeof e.status === "number" && !started) {
      // HTTP のエラーで返った回は生成していないので、料金はかからない
      console.error("[fitan] Anthropic error", e.status, e.type);
      const retryable = e.status === 429 || e.status >= 500;
      throw new ModelCallError(retryable ? "AI が混み合っています。少し待ってからもう一度頼んでください" : "AI を呼べませんでした", false, retryable);
    }
    if (signal.aborted) throw new ModelCallError("止めました", true, false);
    console.error("[fitan] Anthropic stream", e instanceof Error ? e.name : e);
    throw new ModelCallError("AI の返事が途中で切れました。もう一度頼んでください", true, false);
  }
};
