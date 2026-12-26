import * as z from "zod";
import { deny, requireFitanUser } from "@/lib/fitan/http";
import { saveProposalState } from "@/lib/fitan/store";

const Body = z.object({
  runId: z.string().min(1).max(64),
  n: z.number().int().min(1),
  state: z.enum(["open", "inserted", "skipped"]),
  /** 本文に入れた文 (番号を直した後) */
  applied: z.string().max(4_000).nullish(),
});

/** 提案のカードの印 (本文に入れた・入れない・戻した) を覚える。**本文も記事も変えない** */
export async function POST(request: Request) {
  const user = await requireFitanUser(request);
  if (user instanceof Response) return user;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return deny(400, { code: "input", error: "提案の印を残せませんでした" });
  const { runId, n, state, applied } = body.data;
  const ok = await saveProposalState(user, { runId, n, state, applied: applied ?? null });
  return ok ? Response.json({ ok }) : deny(404, { code: "input", error: "その提案は見つかりません" });
}
