import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { COVERAGE, type FileCoverage } from "./coverage";
import { DECIDES, GUIDED, guideFor, HELD, isRelayOp } from "@/lib/fitan/relay-ops";
import { OPS } from ".";

// DB には触らない (CI には接続先が無い)
vi.mock("@/lib/db", () => ({}));

/**
 * 書き込む画面の操作 (Server Action) と API が、全部 `coverage.ts` で分けてあることを確かめる。
 * ここで落ちたら、新しい操作をふぃたんにどう扱わせるかを `coverage.ts` に 1 行足す。
 */
const SRC = join(__dirname, "../..");
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const hasUseServer = (statements: readonly ts.Statement[]) => {
  for (const s of statements) {
    if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) return false;
    if (s.expression.text === "use server") return true;
  }
  return false;
};

/** ファイルから外に出る名前。`export *` は中身が分からないので `*` で返し、表に書けずに落ちるようにする */
function exportedNames(file: ts.SourceFile): string[] {
  const names: string[] = [];
  for (const s of file.statements) {
    if (ts.isExportDeclaration(s)) {
      if (s.isTypeOnly) continue;
      if (!s.exportClause || !ts.isNamedExports(s.exportClause)) names.push("*");
      else names.push(...s.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text));
      continue;
    }
    if (ts.isExportAssignment(s)) names.push("default");
    if (!ts.canHaveModifiers(s) || !ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(s)) names.push(s.name?.text ?? "default");
    if (ts.isVariableStatement(s)) names.push(...s.declarationList.declarations.map((d) => d.name.getText(file)));
  }
  return names;
}

/** 関数の中に書いた "use server" (インラインの Server Action) */
function inlineActions(file: ts.SourceFile): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && "body" in node && node.body && ts.isBlock(node.body as ts.Node) && hasUseServer((node.body as ts.Block).statements)) {
      const name = "name" in node && node.name ? (node.name as ts.Node).getText(file) : ts.isVariableDeclaration(node.parent) ? node.parent.name.getText(file) : "anonymous";
      names.push(`inline:${name}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

export function writeEntrances(path: string, source: string): string[] {
  if (!source.includes("use server") && !/(^|\/)route\.tsx?$/.test(path)) return [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  if (hasUseServer(file.statements)) return exportedNames(file);
  const route = /(^|\/)route\.tsx?$/.test(path) ? exportedNames(file).filter((n) => WRITE_METHODS.includes(n) || n === "*") : [];
  return [...route, ...inlineActions(file)];
}

const listed = (c: FileCoverage): string[] => [
  ...Object.keys(c.op ?? {}),
  ...(["read", "undo", "confirm", "never", "machine"] as const).flatMap((k) => c[k]?.split(" ").filter(Boolean) ?? []),
];

describe("画面の操作と API が、ふぃたんにどう扱わせるか決まっている", () => {
  const actual = new Map(
    walk(SRC)
      .map((path) => [relative(SRC, path), writeEntrances(path, readFileSync(path, "utf8"))] as const)
      .filter(([, names]) => names.length > 0),
  );

  it("分けていない操作が無い", () => {
    const missing = [...actual].flatMap(([path, names]) => {
      const known = new Set(listed(COVERAGE[path] ?? {}));
      return names.filter((n) => !known.has(n)).map((n) => `${path} : ${n}`);
    });
    expect(missing, "src/lib/ops/coverage.ts に、ふぃたんに渡す (op)・まだ (undo / confirm)・渡さない (never) のどれかを書く").toEqual([]);
  });

  it("もう無い操作・二重に書いた操作が表に残っていない", () => {
    const stale = Object.entries(COVERAGE).flatMap(([path, c]) => {
      const names = listed(c);
      const now = new Set(actual.get(path) ?? []);
      return names.filter((n, i) => !now.has(n) || names.indexOf(n) !== i).map((n) => `${path} : ${n}`);
    });
    expect(stale).toEqual([]);
  });

  it("表の op は、本当に渡している操作を指している", () => {
    const names = new Set(OPS.map((o) => o.name));
    const wrong = Object.values(COVERAGE).flatMap((c) => Object.values(c.op ?? {}).filter((n) => !names.has(n)));
    expect(wrong).toEqual([]);
  });

  it("新しい操作を見つけられる (書き方が違っても)", () => {
    const f = "app/x/actions.ts";
    expect(writeEntrances(f, `"use server";\nexport async function a() {}\nexport const b = async () => {};\nfunction c() {}\nexport { c as d };`)).toEqual(["a", "b", "d"]);
    expect(writeEntrances(f, `"use server";\nexport * from "./other";`)).toEqual(["*"]);
    expect(writeEntrances("app/x/page.tsx", `export default function P() { async function save() { "use server"; } return null; }`)).toEqual(["inline:save"]);
    expect(writeEntrances("app/api/x/route.ts", `export async function GET() {}\nconst h = async () => {};\nexport { h as POST };`)).toEqual(["POST"]);
    expect(writeEntrances("lib/x.ts", `export async function a() {}`)).toEqual([]);
  });
});

describe("渡している操作", () => {
  it("外に出る・戻せない操作 (公開・push・隠す・削除) は、必ず確認カードになる", () => {
    const outside = OPS.filter((o) => /delete|publish|push|hide|visibility/i.test(o.name) && o.risk !== "read");
    expect(outside.map((o) => o.name).sort()).toEqual(["anniversary.delete", "announcement.delete", "announcement.publish", "article.hide", "article.push", "asset.delete", "clip.delete", "dictionary.delete", "dictionary.editPublished", "dictionary.publish", "dossier.delete", "event.delete", "place.delete", "repo.delete"]);
    for (const o of outside) expect(o.risk, o.name).toBe("confirm");
    // X に出る告知・人が読んだ印・企画まで変わる「出典を外す」・費用のかかる処理・機密も
    for (const name of ["asset.recognize", "asset.setClassification", "dossier.setClassification", "tweet.change", "article.review", "article.removeSources", "discovery.review", "discovery.changeFood", "anniversary.save", "site.rebuild", "repo.fetch", "mention.watch", "mention.exclude", "mention.run", "song.merge", "testimonial.review", "discovery.retry"]) expect(OPS.find((o) => o.name === name)?.risk, name).toBe("confirm");
  });

  it("確認カードの操作には、カードの作り方・実行・頼みの言葉の条件がある。記事を外に出すのは admin だけ", () => {
    for (const o of OPS) {
      if (o.risk !== "confirm") continue;
      expect([typeof o.prepare, typeof o.execute], o.name).toEqual(["function", "function"]);
      expect(o.intents.length, o.name).toBeGreaterThan(0);
      expect(o.roles, o.name).not.toContain("viewer");
      if (o.name.startsWith("article.")) expect(o.roles, o.name).toEqual(["admin"]);
    }
  });

  it("変更には必ず戻し方と、件数が多いときのカードと、頼みの言葉の条件がある", () => {
    for (const o of OPS) {
      if (o.risk !== "undoable") continue;
      expect([typeof o.undo, typeof o.bulk], o.name).toEqual(["function", "function"]);
      expect(o.intents.length, o.name).toBeGreaterThan(0);
      expect(o.roles, o.name).not.toContain("viewer");
    }
  });

  it("名前が重ならない", () => {
    expect(new Set(OPS.map((o) => o.name)).size).toBe(OPS.length);
    const tools = OPS.flatMap((o) => o.tool ?? []);
    expect(new Set(tools).size).toBe(tools.length);
  });
});

describe("確認カードを実行できるのは、人が押すボタンの口だけ (ペーンと Discord)", () => {
  // テストの土台 (src/test) は本番のコードから読み込まれない
  const files = walk(SRC).filter((path) => !relative(SRC, path).startsWith("test/")).map((path) => [relative(SRC, path), readFileSync(path, "utf8")] as const);

  it("confirm.ts を読み込むのは /api/fitan/confirm と、Discord のボタン (relay-press.ts・remote.ts) だけ", () => {
    const users = files.filter(([, s]) => /["'](?:@\/lib\/fitan|\.|\.\.\/fitan)\/confirm["']/.test(s)).map(([p]) => p);
    expect(users.sort()).toEqual(["app/api/fitan/confirm/route.ts", "lib/fitan/relay-press.ts", "lib/fitan/remote.ts"]);
    const relay = files.filter(([, s]) => /["'](?:@\/lib\/fitan|\.)\/relay-press["']/.test(s)).map(([p]) => p);
    expect(relay).toEqual(["app/api/v1/fitan/press/route.ts"]);
    const remote = files.filter(([, s]) => /["'](?:@\/lib\/fitan|\.)\/remote["']/.test(s)).map(([p]) => p);
    expect(remote).toEqual(["app/api/v1/fitan/decide/route.ts"]);
  });

  it("6 桁の登録と再開を呼ぶのは、ログインした人の画面だけ。Discord からは止めることしかできない", () => {
    const users = files.filter(([p, s]) => p !== "lib/fitan/remote-store.ts" && /\b(?:startOtp|finishOtp|resumeRemote)\b/.test(s)).map(([p]) => p);
    expect(users).toEqual(["app/(main)/admin/discord/actions.ts"]);
  });

  it("Discord で中身を見て押せるのは、記事の公開・push・隠すと、消す操作だけ。機密・見られる人・告知・お金がかかるものは入れない", () => {
    expect(Object.keys(DECIDES).sort()).toEqual(["article.hide", "article.push", ...OPS.filter((o) => o.name.endsWith(".delete")).map((o) => o.name)].sort());
    for (const [name, kind] of Object.entries(DECIDES)) {
      expect(OPS.find((o) => o.name === name)?.risk, name).toBe("confirm");
      expect(kind, name).toBe(name.endsWith(".delete") ? "delete" : "publish");
    }
  });

  it("Discord から使えるのは、読む操作とすぐ戻せる操作だけ。渡さないものの表に、もう無い操作が残っていない", () => {
    expect(OPS.filter(isRelayOp).filter((o) => o.risk === "confirm")).toEqual([]);
    expect(Object.keys(HELD).filter((name) => OPS.find((o) => o.name === name)?.risk !== "undoable")).toEqual([]);
  });

  it("Discord に渡さない操作には、案内する画面がある", () => {
    for (const name of GUIDED) expect(guideFor(name), name).toMatchObject({ label: expect.any(String), path: expect.stringMatching(/^\//) });
  });

  it("件数のほかの理由で確認カードにする操作は、Discord で押せない印 (exposes) を付けている", () => {
    // `throw new NeedsConfirm()` のうち、すぐ前の条件が件数 (ctx.limit) でないもの。別の操作に切り替えるものは、その操作の種類で落ちる
    const blocks = files.filter(([p]) => /^lib\/ops\/[\w-]+\.ts$/.test(p)).flatMap(([p, s]) => s.split(/(?=^export const \w+ = defineOp\()/m).filter((b) => /^export const \w+ = defineOp\(/.test(b)).map((b) => [`${p}: ${b.match(/name: "([^"]+)"/)?.[1]}`, b] as const));
    const needs = blocks.filter(([, b]) => b.split("\n").some((l) => /throw new NeedsConfirm\(\)/.test(l) && !/ctx\.limit/.test(l)));
    expect(needs.length).toBeGreaterThan(8);
    // 同じ題の企画がもうあるだけで、サイトには何も出ない
    expect(needs.filter(([, b]) => !/exposes[:,]/.test(b)).map(([n]) => n)).toEqual(["lib/ops/write.ts: dossier.create"]);
  });

  it("exposes を付けうる操作は、戻すときも確かめる (undoExposes か、undo の中で断る)", () => {
    const blocks = files.filter(([p]) => /^lib\/ops\/[\w-]+\.ts$/.test(p)).flatMap(([, s]) => s.split(/(?=^export const \w+ = defineOp\()/m).filter((b) => /^export const \w+ = defineOp\(/.test(b) && /risk: "undoable"/.test(b) && /exposes[:,]/.test(b)));
    // 足すときは、undo が公開中かどうかを見て断ることを確かめてから、ここに書く
    expect(blocks.filter((b) => !/undoExposes/.test(b)).map((b) => b.match(/name: "([^"]+)"/)![1]).sort()).toEqual(
      // 公開中かが変わっていたら断る・すぐ動かしたときに出ていなければ、戻しても出ていない
      ["announcement.save", "collected.set", "dictionary.examples", "meetgreet.save", "place.edit", "testimonial.edit"],
    );
  });

  it("ふぃたんの中で操作の execute を呼ぶのは confirm.ts だけ", () => {
    const callers = files.filter(([p, s]) => /^lib\/(?:fitan|ops)\//.test(p) && /\.execute\(/.test(s)).map(([p]) => p);
    expect(callers).toEqual(["lib/fitan/confirm.ts"]);
  });
});
