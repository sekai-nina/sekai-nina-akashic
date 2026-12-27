import type Anthropic from "@anthropic-ai/sdk";
import { OPS } from "@/lib/ops";
import { topicsOf } from "@/lib/ops/define";
import { aboutPlace, isAbout, topicLabel, type Previous, type Topic } from "./intents";

/**
 * 話ごとの道具 (docs/fitan-pane-design.md の 16)。
 *
 * 道具を全部いつも渡すと、選び違えと費用が増える。よく使うものだけをいつも渡し、ミーグリ・曲・レポなどの道具は
 * **その話のときだけ**足す。足す時は 2 つ:
 *
 * 1. 開いている画面か、頼みの文 (と直前の頼み) がその話 → 初めから足す (AI を余分に呼ばない)
 * 2. 言葉では分からなかった → AI が `open_tools` で開く
 *
 * 足すのは見せる道具だけ。変えてよいかは、これまでどおり頼みの文で確かめる (`tools.ts`)。
 */
export const AREAS: readonly Topic[] = [...new Set(OPS.flatMap((o) => (o.tool ? topicsOf(o.area) : [])))];

/** 1 回の頼みで渡す話の数。全部を開くと、AI に渡す文が上限の大半を占める */
export const MAX_AREAS = 6;

export const OPEN_TOOL = "open_tools";

const isTopic = (t: Topic, text: string, prev: Previous | null, path: string) => (t === "place" ? path.startsWith("/places") || aboutPlace(text, prev) : isAbout(t, text, prev, path));

/** 初めから足す話。「参加にして」のように続きの頼みには語が出ないので、直前の頼みの文も見る */
export function areasFor(text: string, prev: Previous | null, path: string): Topic[] {
  const now = AREAS.filter((t) => isTopic(t, text, prev, path));
  const before = prev ? AREAS.filter((t) => !now.includes(t) && isTopic(t, prev.userText, null, "")) : [];
  // 開いている画面の話は落とさない
  const here = now.filter((t) => isTopic(t, "", null, path));
  // 前の頼みの分で埋めない。言葉で分からなかった話を open_tools で開く場所を残す
  const mine = [...new Set([...here, ...now])].slice(0, MAX_AREAS);
  return [...mine, ...before.slice(0, Math.max(0, MAX_AREAS - 2 - mine.length))];
}

/** いつも渡す。中身は毎回同じ (キャッシュが効くように) */
export function openTool(): Anthropic.Tool {
  return {
    name: OPEN_TOOL,
    description: `いま渡されていない道具を開く。頼みが次の話なのに、その道具が見当たらないときだけ、1 回呼ぶ: ${AREAS.map((t) => `${t}=${topicLabel(t)}`).join("、")}。開くと、次の回からその話の道具が使える。`,
    input_schema: { type: "object", properties: { area: { type: "string", enum: [...AREAS] } }, required: ["area"], additionalProperties: false },
  };
}

export const isArea = (v: unknown): v is Topic => AREAS.includes(v as Topic);
