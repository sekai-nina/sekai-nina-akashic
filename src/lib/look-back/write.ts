export type WriteResult = { ok: true; id?: string; ids?: string[]; clipGroupId?: string | null; located?: boolean } | { ok: false; error: string };

/** 動画・音声の時刻 (元の動画の頭からの秒) */
interface Times { startSec: number | null; endSec: number | null }

export type Write =
  | { kind: "clip"; assetId: string; note: string; excerpt: string; excerptType: string; excerptStart: number; excerptEnd: number }
  | ({ kind: "messages"; assetIds: string[]; note: string } & Partial<Times>)
  | ({ kind: "media"; assetId: string; note: string } & Times)
  | ({ kind: "media-edit"; id: string; note: string } & Times)
  | { kind: "unclip"; ids: string[] }
  | { kind: "mark"; sourceKey: string; itemKey: string; done: boolean; viewpointId: string }
  | { kind: "mark-video"; assetId: string; done: boolean; viewpointId: string }
  | { kind: "viewpoint"; id: string | null }
  | { kind: "mentions"; on: boolean };

/** 読みながらの保存。画面の描き直しは返らないので、変わった所は画面の側で直す (理由は api/look-back/write) */
export function write(body: Write): Promise<WriteResult> {
  const sent = send(body);
  sending.add(sent);
  void sent.finally(() => sending.delete(sent));
  return sent;
}
const sending = new Set<Promise<WriteResult>>();
/** 送っている途中の保存が全部終わるまで待つ。数を取り直す前に呼ぶ */
export const writesDone = () => Promise.all(sending);

async function send(body: Write): Promise<WriteResult> {
  try {
    const res = await fetch("/api/look-back/write", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return (await res.json()) as WriteResult;
  } catch {
    return { ok: false, error: "保存に失敗しました。もう一度押してください" };
  }
}
