/**
 * Vercel の Fast Origin Transfer (関数が返した転送量) を 1 日ごとに見張る。
 *
 * 2026-11 に、顔認識ワーカーが元ファイルを Vercel 経由で取り続けて 280 GB・約 $76 かかった。
 * 請求を見るまで誰も気づけなかったので、前の日 (JST) の合計が上限を超えたら `/status` を error にし、
 * Discord に流す (通知は `/api/cron/status` の仕組みのまま)。
 *
 * 取得は Vercel の Observability の API (`vercel metrics` と同じ `POST /v2/observability/query`)。
 * 認証は `VERCEL_API_TOKEN` (このチームだけに絞ったトークン)、対象は `VERCEL_TEAM_ID` / `VERCEL_PROJECT_ID`。
 */

export const VERCEL_TRANSFER_METRIC = "vercel.function_invocation.fot_total_bytes";
/** 1 日の合計がこれを超えたら error。ふだんは 0.1〜0.2 GB/日 (2026-12 の直したあと) */
export const VERCEL_TRANSFER_DAILY_LIMIT_BYTES = 1_000_000_000;
const VALUE_KEY = "vercel_function_invocation_fot_total_bytes_sum";
const JST_OFFSET_MS = 9 * 3_600_000;
/** 返す経路の数の上限 (期間全体で多い順。超えた分は落ちる)。2026-12 で 1 日に約 100 経路、101 番目より後は合わせても 1 MB 未満 */
export const VERCEL_TRANSFER_ROUTE_LIMIT = 200;

export type TransferRow = { route: string; bytes: number };

/** `now` の前の日 (JST の 0 時から 24 時) */
export function previousJstDay(now: Date): { start: Date; end: Date; label: string } {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  const todayJstMidnightUtc = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - JST_OFFSET_MS;
  const start = new Date(todayJstMidnightUtc - 86_400_000);
  const label = new Date(start.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
  return { start, end: new Date(todayJstMidnightUtc), label };
}

/** API の応答を経路ごとの合計にまとめる (時間の区切りをまたいだ行も足す)。多い順 */
export function sumByRoute(data: unknown): TransferRow[] {
  const totals = new Map<string, number>();
  for (const row of Array.isArray(data) ? data : []) {
    if (!row || typeof row !== "object") continue;
    const { route, [VALUE_KEY]: value } = row as Record<string, unknown>;
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const key = typeof route === "string" && route ? route : "(不明)";
    totals.set(key, (totals.get(key) ?? 0) + value);
  }
  return [...totals].map(([route, bytes]) => ({ route, bytes })).sort((a, b) => b.bytes - a.bytes);
}

export function formatGB(bytes: number): string {
  return `${(bytes / 1e9).toFixed(bytes >= 10e9 ? 0 : 2)} GB`;
}

/** 上限を超えたかと、`/status` に出す 1 行 (多い経路 3 つ) */
export function judgeTransfer(rows: TransferRow[], label: string, limitBytes = VERCEL_TRANSFER_DAILY_LIMIT_BYTES) {
  const total = rows.reduce((sum, r) => sum + r.bytes, 0);
  const top = rows.slice(0, 3).map((r) => `${r.route} ${formatGB(r.bytes)}`).join(" / ");
  const over = total > limitBytes;
  const head = `${label} の転送 ${formatGB(total)}${over ? ` (上限 ${formatGB(limitBytes)} 超え)` : ""}`;
  return { over, total, message: top ? `${head}: ${top}` : head };
}

export function vercelTransferConfig() {
  const token = process.env.VERCEL_API_TOKEN?.trim();
  const teamId = process.env.VERCEL_TEAM_ID?.trim();
  const projectId = process.env.VERCEL_PROJECT_ID?.trim();
  return token && teamId && projectId ? { token, teamId, projectId } : null;
}

/**
 * Observability の問い合わせ。区切りは 1 時間にして、呼ぶ側で足し合わせる。
 * `{ days: 1 }` にすると区切りが UTC の 0 時にそろえられ、JST の 1 日 (UTC 15 時〜15 時) を頼んでも
 * UTC の 2 日分が丸ごと返ってくる (2026-12-16 の 1.08 GB が 3.09 GB と出て、前の日の分を数え直していた)
 */
export function transferQueryBody(config: { teamId: string; projectId: string }, start: Date, end: Date) {
  return {
    scope: { type: "project", ownerId: config.teamId, projectIds: [config.projectId] },
    metric: VERCEL_TRANSFER_METRIC,
    aggregation: "sum",
    groupBy: ["route"],
    startTime: start.toISOString(),
    endTime: end.toISOString(),
    granularity: { hours: 1 },
    limit: VERCEL_TRANSFER_ROUTE_LIMIT,
    orderBy: VALUE_KEY,
  };
}

export async function fetchTransferByRoute(
  config: { token: string; teamId: string; projectId: string },
  start: Date,
  end: Date,
): Promise<TransferRow[]> {
  const res = await fetch(`https://api.vercel.com/v2/observability/query?teamId=${encodeURIComponent(config.teamId)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(transferQueryBody(config, start, end)),
    signal: AbortSignal.timeout(60_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Vercel の API が ${res.status} を返しました`);
  const body = (await res.json()) as { data?: unknown };
  return sumByRoute(body.data);
}
