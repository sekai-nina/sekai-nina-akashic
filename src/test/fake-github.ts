import { gitBlobSha } from "@/lib/github/blob";

/** 公開リポジトリの偽物。ファイルの中身と、コミットの記録だけを持つ */
export const github = {
  files: new Map<string, string>(),
  commits: [] as { message: string; paths: string[] }[],
  pending: null as { path: string; content: string }[] | null,
  /** tree を読ませた直後に 1 回だけ動かす (確かめてからコミットするまでの間の変更を作る) */
  onTree: null as (() => Promise<void>) | null,
  treeReads: 0,
};
export const resetGithub = () => Object.assign(github, { files: new Map(), commits: [], pending: null, onTree: null, treeReads: 0 });

export async function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const u = new URL(String(url));
  if (u.host !== "api.github.com") throw new Error(`テストから外へつなごうとしました: ${u.host}`);
  const path = u.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, never>) : {};
  if (method === "GET" && path.startsWith("/branches/")) return Response.json({ commit: { sha: `c${github.commits.length}`, commit: { tree: { sha: "t" } } } });
  if (method === "GET" && path.startsWith("/git/trees/")) {
    github.treeReads++;
    const tree = [...github.files].map(([p, c]) => ({ path: p, type: "blob", sha: gitBlobSha(c) }));
    const hook = github.onTree;
    github.onTree = null;
    await hook?.();
    return Response.json({ truncated: false, tree });
  }
  if (method === "GET" && path.startsWith("/git/blobs/")) {
    const text = [...github.files.values()].find((c) => gitBlobSha(c) === path.split("/").pop());
    return text === undefined ? Response.json({ message: "Not Found" }, { status: 404 }) : Response.json({ content: Buffer.from(text).toString("base64") });
  }
  if (method === "POST" && path === "/git/trees") {
    github.pending = body.tree;
    return Response.json({ sha: "t2" });
  }
  if (method === "POST" && path === "/git/commits") {
    github.commits.push({ message: body.message, paths: github.pending!.map((f) => f.path) });
    return Response.json({ sha: `c${github.commits.length}`, html_url: "https://example.com/commit" });
  }
  if (method === "PATCH") {
    for (const f of github.pending!) github.files.set(f.path, f.content);
    return Response.json({});
  }
  throw new Error(`知らない GitHub の呼び出し: ${method} ${path}`);
}
