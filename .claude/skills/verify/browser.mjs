// 見本のユーザーでログインしたブラウザーを開く。shot (一覧の撮影) と、自分で書く操作のスクリプトの両方から使う
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { DIR, readState } from "./state.mjs";

const VIEW = {
  pc: { viewport: { width: 1440, height: 900 } },
  sp: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

/** playwright-core はリポジトリの依存に足さず、キャッシュに 1 回だけ入れる。ブラウザーは入っている Chrome を使う (ふだんの Chrome とは別のプロセス・別のプロフィール) */
function playwright() {
  const home = join(homedir(), ".cache/akashic-verify");
  if (!existsSync(join(home, "node_modules/playwright-core"))) {
    mkdirSync(home, { recursive: true });
    execFileSync("npm", ["i", "--prefix", home, "--no-audit", "--no-fund", "--silent", "playwright-core@1"], { stdio: "inherit" });
  }
  return createRequire(join(home, "x.js"))("playwright-core");
}

/**
 * ログインして、タブ 1 枚を返す。`size` は pc / sp、`as` は admin / member / viewer。
 * `engine` は chrome / webkit (webkit は先に `npx --prefix ~/.cache/akashic-verify playwright-core install webkit`)。
 *
 * - `page` … Playwright の Page。`goto("/studio")` のようにパスだけで開ける
 * - `errors` … 画面のエラーと失敗した通信がたまる
 * - `shoot(名前)` … 撮って保存先を返す
 * - `ask(文)` … ふぃたんのペーンを開き、新しい会話で頼んで、返事が終わるまで待つ
 * - `tab()` … 同じログインでもう 1 枚開く (page・errors・shoot・ask を返す)
 */
export async function open({ size = "pc", as = "admin", engine = "chrome" } = {}) {
  const s = readState();
  if (!s?.ready) throw new Error("先に `verify.mjs up`");
  if (!VIEW[size]) throw new Error(`幅は ${Object.keys(VIEW).join(" / ")}: ${size}`);
  if (!["admin", "member", "viewer"].includes(as)) throw new Error(`ログインする人は admin / member / viewer: ${as}`);
  const base = `http://localhost:${s.port}`;
  const isLocal = (u) => ["localhost", "127.0.0.1"].includes(new URL(u).hostname);
  const browser = engine === "webkit" ? await playwright().webkit.launch() : await playwright().chromium.launch({ channel: "chrome" });
  const fetchFake = (u, headers) => ctx.request.get(u, { headers });
  const ctx = await browser.newContext({ ...VIEW[size], baseURL: base, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  await ctx.route((u) => u.protocol.startsWith("http") && !isLocal(u), (r) => r.abort());
  // 非公開バケットの期限つき URL は、ブラウザが R2 に直に取りに行く。偽の R2 へ回す
  await ctx.route((u) => u.hostname.endsWith(".r2.cloudflarestorage.com"), async (r) => {
    const { pathname, search } = new URL(r.request().url());
    return r.fulfill({ response: await fetchFake(`http://127.0.0.1:${s.fake}/r2${pathname}${search}`, r.request().headers().range ? { range: r.request().headers().range } : {}) });
  });
  // Next の開発用の印を画像に写さない
  await ctx.addInitScript(() => addEventListener("DOMContentLoaded", () => document.head.insertAdjacentHTML("beforeend", "<style>nextjs-portal{display:none}</style>")));

  async function tab() {
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);
    page.setDefaultNavigationTimeout(120_000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(`画面のエラー: ${e.message.slice(0, 300)}`));
    page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && errors.push(`console: ${m.text().slice(0, 300)}`));
    page.on("response", (r) => r.status() >= 400 && isLocal(r.url()) && errors.push(`${r.status()} ${r.url().replace(base, "")}`));
    const shoot = async (name) => {
      const file = join(DIR, "shots", `${size}-${name}.png`);
      await page.screenshot({ path: file });
      return file;
    };
    const ask = async (text) => {
      const input = page.getByLabel("ふぃたんへの頼み");
      const opener = page.getByRole("button", { name: /ふぃたんに頼む/ }).filter({ visible: true });
      // 前に開いたペーンは、画面を移ると少し遅れてひとりでに開く。開くかボタンが出るまで待ってから決める
      await input.or(opener).filter({ visible: true }).first().waitFor();
      await page.waitForTimeout(500);
      if (!(await input.isVisible())) await opener.first().click();
      await input.waitFor();
      // 作業台では、本文がペーンにつながるまで待つ (先に送ると、本文を書く頼みにならない)。
      // ミーグリ・ライブの記事の前は本文の欄が無く、つながらないまま使うので、待ちきれなくても進む
      if (/^\/studio\/[^/]+$/.test(new URL(page.url()).pathname)) await page.getByText("この企画と本文").first().waitFor({ timeout: 8_000 }).catch(() => {});
      // 会話は本人ごとに DB に残り、前の返事が出たままになる。会話が空なら押せない
      const fresh = page.getByRole("button", { name: "新しい会話" });
      await page.waitForTimeout(500);
      if (await fresh.isEnabled()) await fresh.click();
      await input.fill(text);
      const response = page.waitForResponse((r) => r.url().endsWith("/api/fitan/chat"));
      await page.locator("button[type=submit]", { hasText: /^頼む$/ }).filter({ visible: true }).click();
      await (await response).finished();
      await page.waitForTimeout(800);
    };
    return { page, errors, shoot, ask };
  }

  const first = await tab();
  try {
    await first.page.goto("/login", { waitUntil: "networkidle" });
    await first.page.locator("[name=email]").fill(`${as}@example.com`);
    await first.page.locator("[name=password]").fill("mihon");
    await first.page.getByRole("button", { name: "メールでログイン" }).click();
    await first.page.waitForURL("**/search", { timeout: 120_000 });
  } catch (e) {
    await browser.close();
    throw e;
  }
  first.errors.length = 0;
  return { ...first, tab, browser, base };
}

/** 1 枚撮り、気になる点を返す */
async function check({ page, errors, shoot }, path, prefix) {
  errors.length = 0;
  const res = await page.goto(path);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(500);
  const name = decodeURIComponent(path).replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "") || "top";
  const file = await shoot(prefix + name);
  const notes = [...new Set(errors)];
  const at = new URL(page.url()).pathname;
  if (at !== path.split("?")[0]) notes.unshift(`${at} へ移された`);
  // loading.tsx のある画面は、404 でも状態コードが 200 で返る
  if (res.status() >= 400 || (await page.getByText("This page could not be found").count())) notes.unshift("見つからない・エラーの画面");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (wide > 0) notes.push(`横に ${wide}px はみ出している`);
  return { file, notes };
}

/** PC とスマホ幅を同時に、それぞれタブ 2 枚で撮る */
export async function shot(args) {
  const paths = [], opt = {};
  for (let i = 0; i < args.length; i++) args[i].startsWith("--") ? (opt[args[i].slice(2)] = args[++i]) : paths.push(args[i]);
  if (!paths.length) throw new Error("パスを 1 つ以上渡す (例: shot '/search?q=見本' /gallery)");
  const sizes = opt.only ? [opt.only] : ["pc", "sp"];
  const done = await Promise.all(sizes.map(async (size) => {
    const session = await open({ size, as: opt.as });
    const results = [], queue = paths.map((path, i) => ({ path, i }));
    const work = async (tab) => {
      for (let job; (job = queue.shift()); ) results[job.i] = await check(tab, job.path, opt.as ? `${opt.as}-` : "");
    };
    try {
      await Promise.all([work(session), ...(paths.length > 1 ? [session.tab().then(work)] : [])]);
    } finally {
      await session.browser.close();
    }
    return results;
  }));
  let bad = 0;
  sizes.forEach((size, n) => paths.forEach((path, i) => {
    const { file, notes } = done[n][i];
    if (notes.length) bad++;
    console.log(`${notes.length ? "△" : "○"} ${size} ${path}  ${file}${notes.map((x) => `\n    ${x}`).join("")}`);
  }));
  console.log(bad ? `△ が ${bad} 枚。理由を見る` : "エラーなし。画像を開いて見る");
}
