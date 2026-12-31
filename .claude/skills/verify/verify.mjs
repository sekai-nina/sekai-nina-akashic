#!/usr/bin/env node
// 画面の動作確認の道具 (使い方は SKILL.md)。up / shot / sideways / after-save / clip-memo / look-back / look-back-video / status / down
// つなぐ先は、ここで立てた使い捨ての Postgres (127.0.0.1) だけ。URL は .env からも環境変数からも受け取らない
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { CONTAINER, DIR, HERE, ROOT, STATE, readState } from "./state.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const die = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };

const freePort = () => new Promise((ok, ng) => {
  const s = createServer().once("error", ng).listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
});

/** .env と .env.example に名前がある変数を全部空にする。Next は空の変数を .env で上書きしないので、本番の値が入らない */
function blankEnv() {
  const names = [".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local", ".env.example"]
    .filter((f) => existsSync(join(ROOT, f)))
    .flatMap((f) => [...readFileSync(join(ROOT, f), "utf8").matchAll(/^\s*(?:#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]+)\s*=/gm)].map((m) => m[1]));
  // 後ろの 2 つはどのファイルにも名前が無いが、シェルにあると渡ってしまう
  return Object.fromEntries([...names, "GOOGLE_MAPS_API_KEY", "ARTICLES_DIR"].map((n) => [n, ""]));
}

function start(name, cmd, args, env) {
  const log = openSync(join(DIR, `${name}.log`), "w");
  const p = spawn(cmd, args, { cwd: ROOT, env, detached: true, stdio: ["ignore", log, log] });
  p.unref();
  return p.pid;
}

/** 控えの pid が、いまも自分の始めたものか (番号の使い回しで他人のプロセスを止めないため) */
const isOurs = (pid, mark) => !!pid && (quiet("ps", ["-p", String(pid), "-o", "command="]).includes(mark) || nextServers().includes(String(pid)));
/** `next start` は、起きると名前が next-server だけになる。どの worktree のものかは、作業フォルダーで見分ける */
const cwdOf = (pid) => { try { return readlinkSync(`/proc/${pid}/cwd`); } catch { return quiet("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"]).split("\n").find((l) => l.startsWith("n"))?.slice(1); } };
const nextServers = () => quiet("pgrep", ["-f", "^next-server"]).split("\n").filter((pid) => pid && cwdOf(pid) === realpathSync(ROOT));
/** 画面のデータのキャッシュ (dev と本番ビルド) */
const DATA_CACHES = [".next/dev/cache/fetch-cache", ".next/cache/fetch-cache"];

const hasContainer = () => !!quiet("docker", ["ps", "-aq", "--filter", `name=^${CONTAINER}$`]);
/** この worktree で動いている next (自分が始めたものとは限らない) */
const nextPids = () => [...new Set([...quiet("pgrep", ["-f", `${ROOT}/node_modules/.*next/dist/(bin|server)/`]).split("\n").filter(Boolean), ...nextServers()])].join(", ");

async function up({ prod = false } = {}) {
  const old = readState();
  if (old) die(old.ready ? "この worktree ではもう動いている。`status` で見るか、`down` してから" : "立ち上げの途中か、途中で止まっている。ほかに `up` 中のものが無ければ `down` してから");
  if (!existsSync(join(ROOT, "node_modules/@prisma/client")) || !existsSync(join(realpathSync(join(ROOT, "node_modules/@prisma/client")), "../../.prisma/client/index.js"))) die("先に `pnpm install && pnpm db:generate`");
  if (!quiet("docker", ["info", "--format", "{{.ServerVersion}}"])) die("Docker が動いていない");
  if (hasContainer()) die("前の DB が残っている。`down` してから");
  const running = nextPids();
  if (running) die(`この worktree で別の next が動いている (pid ${running})。自分のものなら止めてから`);
  mkdirSync(join(DIR, "shots"), { recursive: true });
  const [port, fake] = [await freePort(), await freePort()];
  const state = { ready: false, prod, port, fake, pids: {} };
  // 控えは 1 つだけ作れる。同時に `up` しても、後の方は何も触らずに止まる
  try { writeFileSync(STATE, JSON.stringify(state), { flag: "wx" }); } catch { die("ほかの `up` が立ち上げている"); }
  const save = () => { writeFileSync(`${STATE}.tmp`, JSON.stringify(state, null, 2)); renameSync(`${STATE}.tmp`, STATE); };
  // 前の起動のデータのキャッシュ (本番につないだときのものが残っていることがある)
  for (const p of DATA_CACHES) rmSync(join(ROOT, p), { recursive: true, force: true });
  try {
    console.log("1/4 使い捨ての Postgres");
    execFileSync("docker", ["run", "-d", "--rm", "--name", CONTAINER, "-e", "POSTGRES_PASSWORD=test", "-p", "127.0.0.1::5432", "postgres:17-alpine"], { stdio: ["ignore", "ignore", "inherit"] });
    const pg = quiet("docker", ["port", CONTAINER, "5432/tcp"]).split(":").pop();
    // 空のままつなぐと、既定の 5432 番にいる別の DB を消しうる
    if (!/^\d+$/.test(pg)) throw new Error("DB のポートが分からない");
    for (let i = 0; !quiet("docker", ["exec", CONTAINER, "psql", "-h", "127.0.0.1", "-U", "postgres", "-tc", "select 1"]); i++) { if (i > 60) throw new Error("Postgres が起きない"); await sleep(500); }
    state.db = `127.0.0.1:${pg}`;
    const adminUrl = `postgresql://postgres:test@127.0.0.1:${pg}/postgres`;
    const base = { ...process.env, ...blankEnv(), NEXT_TELEMETRY_DISABLED: "1" };

    console.log("2/4 本番と同じ表・RLS と、見本データ");
    execFileSync("npx", ["tsx", join(HERE, "seed.ts")], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"], env: { ...base, DATABASE_URL: adminUrl, DIRECT_URL: adminUrl, VERIFY_FAKE: `http://127.0.0.1:${fake}` } });

    console.log("3/4 偽の認証・AI・GitHub");
    state.pids.fake = start("fake", process.execPath, [join(HERE, "fake.mjs"), String(fake)], base);
    save();

    const bin = join(ROOT, "node_modules/next/dist/bin/next");
    const env = {
      ...base,
      PORT: String(port),
      DATABASE_URL: `postgresql://app_runtime:app_runtime_test@127.0.0.1:${pg}/postgres`,
      DIRECT_URL: adminUrl,
      AUTH_URL: `http://localhost:${port}`,
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${fake}`,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "mihon",
      SUPABASE_SECRET_KEY: "mihon",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake}`,
      ANTHROPIC_API_KEY: "mihon",
      FITAN_PANE_ENABLED: "1",
      ARTICLES_GITHUB_TOKEN: "mihon",
      X_BEARER_TOKEN: "mihon", // カードを見るため。押しても外への通信は止まる
      ARTICLES_GITHUB_REPO: "mihon/articles",
      // 画像の置き場 (R2)。local-only.cjs が偽物へ回す
      R2_ACCOUNT_ID: "mihon",
      R2_ACCESS_KEY_ID: "mihon",
      R2_SECRET_ACCESS_KEY: "mihon",
      R2_BUCKET_NAME: "mihon",
      R2_VIDEO_BUCKET_NAME: "mihon-hikoukai",
      R2_PUBLIC_URL: `http://127.0.0.1:${fake}/r2`,
      VERIFY_FAKE: `http://127.0.0.1:${fake}`,
      NODE_OPTIONS: `--require ${JSON.stringify(join(HERE, "local-only.cjs"))}`,
    };
    console.log(prod ? "4/4 next build と next start (1〜2 分)" : "4/4 next dev");
    if (prod) {
      try { execFileSync(process.execPath, [bin, "build"], { cwd: ROOT, env: { ...env, NODE_OPTIONS: "" }, stdio: ["ignore", openSync(join(DIR, "build.log"), "w"), "inherit"] }); }
      catch { throw new Error(`next build に失敗した。${DIR}/build.log を見る`); }
    }
    state.pids.next = start("next", process.execPath, [bin, prod ? "start" : "dev", "-p", String(port), "-H", "127.0.0.1"], env);
    save();
    for (let i = 0; ; i++) {
      const ok = await fetch(`http://localhost:${port}/login`, { signal: AbortSignal.timeout(60_000) }).then((r) => r.ok, () => false);
      // 200 が返っても、ポートを取った別のサーバーかもしれない
      if (!isOurs(state.pids.fake, `fake.mjs ${fake}`)) throw new Error(`偽の外部が起きない。${DIR}/fake.log を見る`);
      if (i > 60 || !isOurs(state.pids.next, `-p ${port}`)) throw new Error(`next が起きない。${DIR}/next.log を見る`);
      if (ok) break;
      await sleep(1000);
    }
    state.ready = true;
    save();
  } catch (e) {
    save();
    console.error(e.message);
    await down();
    process.exit(1);
  }
  status();
}

function status() {
  const s = readState();
  if (!s) return console.log(hasContainer() ? "控えは無いが DB が残っている。`down` で消す" : `動いていない。画像とログの置き場所: ${DIR}`);
  if (!s.ready) return console.log("立ち上げの途中か、途中で止まっている。`down` で片付く");
  const who = quiet("docker", ["exec", CONTAINER, "psql", "-U", "postgres", "-tAc", `select string_agg(name, ' / ' order by name) from "User"`]);
  console.log(`画面   http://localhost:${s.port}  (next ${isOurs(s.pids.next, `-p ${s.port}`) ? "動作中" : "停止"}・偽の外部 ${isOurs(s.pids.fake, `fake.mjs ${s.fake}`) ? "動作中" : "停止"})
DB     ${s.db} (使い捨て)  ユーザー: ${who || "読めない"}
ログ   ${DIR}/next.log ・ fake.log
画像   ${DIR}/shots`);
}

async function down() {
  const s = readState() ?? { pids: {} };
  for (const [pid, mark] of [[s.pids.next, `-p ${s.port}`], [s.pids.fake, `fake.mjs ${s.fake}`]]) {
    if (!isOurs(pid, mark)) continue;
    const kill = (sig) => { try { process.kill(-pid, sig); } catch { /* もう終わっている */ } };
    kill("SIGTERM");
    for (let i = 0; i < 50 && isOurs(pid, mark); i++) await sleep(100);
    if (isOurs(pid, mark)) kill("SIGKILL");
  }
  quiet("docker", ["rm", "-f", CONTAINER]);
  if (hasContainer()) die(`DB のコンテナー ${CONTAINER} を消せない。もう一度 \`down\``);
  // 見本データのキャッシュと、typecheck を壊しうる next の型
  for (const p of [...DATA_CACHES, ".next/dev/types", ".next/types"]) rmSync(join(ROOT, p), { recursive: true, force: true });
  rmSync(STATE, { force: true });
  const rest = nextPids();
  if (rest) console.log(`△ この worktree の next がまだ動いている (pid ${rest})。控えに無いので止めていない。自分が始めたものか確かめる`);
  console.log(`止めた (サーバー・DB・見本データ)。画像とログは残る: ${DIR}`);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "up") await up({ prod: args.includes("--prod") });
else if (cmd === "shot") await (await import("./browser.mjs")).shot(args);
else if (cmd === "sideways") await (await import("./sideways.mjs")).sideways(args);
else if (cmd === "after-save") await (await import("./after-save.mjs")).afterSave(args);
else if (cmd === "clip-memo") await (await import("./clip-memo.mjs")).clipMemo(args);
else if (cmd === "look-back-video") await (await import("./look-back-video.mjs")).lookBackVideo(args);
else if (cmd === "look-back") await (await import("./look-back.mjs")).lookBack(args);
else if (cmd === "status") status();
else if (cmd === "down") await down();
else die("使い方: verify.mjs up [--prod] | shot [--as member] [--only pc|sp] <パス>… | sideways [--webkit] [<パス>…] | after-save [--webkit] | clip-memo [--webkit] | look-back [--webkit] | look-back-video [--webkit] [watch|live|talk] | status | down");
