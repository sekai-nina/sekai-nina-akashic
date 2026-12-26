import { requireFitanUser } from "@/lib/fitan/http";
import { getThreadView, listOperations } from "@/lib/fitan/store";

/** 直近の会話 (`?id=` でその会話)。`?records=1` なら自分がした変更の一覧 */
export async function GET(request: Request) {
  const user = await requireFitanUser(request);
  if (user instanceof Response) return user;
  const params = new URL(request.url).searchParams;
  const body = params.get("records") ? { operations: await listOperations(user) } : await getThreadView(user, params.get("id"));
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
