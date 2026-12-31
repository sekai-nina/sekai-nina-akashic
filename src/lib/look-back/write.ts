export type WriteResult = { ok: true; id?: string; ids?: string[]; clipGroupId?: string | null; located?: boolean } | { ok: false; error: string };

export type Write =
  | { kind: "clip"; assetId: string; note: string; excerpt: string; excerptType: string; excerptStart: number; excerptEnd: number }
  | { kind: "messages"; assetIds: string[]; note: string }
  | { kind: "unclip"; ids: string[] }
  | { kind: "mark"; sourceKey: string; itemKey: string; done: boolean; viewpointId: string }
  | { kind: "viewpoint"; id: string | null }
  | { kind: "mentions"; on: boolean };

/** 読みながらの保存。画面の描き直しは返らないので、変わった所は画面の側で直す (理由は api/look-back/write) */
export async function write(body: Write): Promise<WriteResult> {
  try {
    const res = await fetch("/api/look-back/write", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return (await res.json()) as WriteResult;
  } catch {
    return { ok: false, error: "保存に失敗しました。もう一度押してください" };
  }
}
