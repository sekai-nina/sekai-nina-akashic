// 保存のボタンを押したあと、画面が作り直されず (骨組みに戻る・上に戻る)、描き直しが最後まで出るかを調べる。
// Next 16.1.6 で、本番ビルドのときだけ壊れていた (docs/performance.md の 7)。
// `verify.mjs up --prod` で立ち上げてから使う。next dev では、壊れていても通ってしまう
import { spawn } from "node:child_process";
import { open } from "./browser.mjs";
import { CONTAINER, readState } from "./state.mjs";

/** 見本データの長いブログ (seed.ts)。リンクは素材の進捗の一覧にある */
const ASSET = "/assets/nagaiblog";
const FROM = "/progress/materials/blog";
/** 描き直しを遅らせる長さ */
const SLOW_MS = 1200;
const LIMIT_MS = 6000;

/**
 * 使い捨ての DB で、画面だけが読む表 (リレーション) をしばらく押さえる。保存はすぐ済み、描き直しだけが遅れて届く。
 * 手元の DB は速すぎて、これが無いと「描き直しが届いても画面が変わらない」不具合が出ない
 */
function slowRedraw(ms) {
  const psql = spawn("docker", ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-qAt"], { stdio: ["pipe", "pipe", "inherit"] });
  psql.stdin.end(`BEGIN; LOCK TABLE "AssetRelation"; SELECT 'locked'; SELECT pg_sleep(${ms / 1000}); COMMIT;\n`);
  return new Promise((ok, ng) => {
    psql.stdout.once("data", ok);
    psql.once("error", ng);
    psql.once("exit", (code) => ng(new Error(`表を押さえられない (${code})`)));
  });
}

/** いまの位置を覚え、以後は毎フレーム、位置・骨組み・作り直しを見張る */
function watch() {
  const main = document.querySelector("main");
  const text = document.querySelector("[data-text-content]");
  const seen = (window.__seen = { from: main.scrollTop, moved: 0, skeleton: false, rebuilt: false, stop: false });
  const step = () => {
    if (seen.stop) return;
    seen.moved = Math.max(seen.moved, Math.abs(main.scrollTop - seen.from));
    seen.skeleton ||= !!main.querySelector(".animate-pulse[aria-busy=true]");
    seen.rebuilt ||= !text.isConnected || text.offsetParent === null;
    requestAnimationFrame(step);
  };
  step();
}

/** 本文の `phrase` を範囲選択し、画面の中ほどに置く */
function selectText(phrase) {
  const main = document.querySelector("main");
  const el = document.querySelector("[data-text-content]");
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode()) && !node.data.includes(phrase));
  const range = document.createRange();
  range.setStart(node, node.data.indexOf(phrase));
  range.setEnd(node, node.data.indexOf(phrase) + phrase.length);
  main.scrollTop += range.getBoundingClientRect().top - 400;
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
}

async function run(size, engine, para) {
  const { page, shoot, browser } = await open({ size, engine });
  page.setDefaultTimeout(10_000);
  page.on("dialog", (d) => d.accept().catch(() => {}));
  const bad = [], good = [];
  /** `act` をして、`done` になるまで待つ。その間に画面が動いたら知らせる */
  const check = async (name, act, done, arg) => {
    try {
      await slowRedraw(SLOW_MS);
      await page.evaluate(watch);
      const t = Date.now();
      await act();
      const ok = await page.waitForFunction(done, arg, { timeout: LIMIT_MS, polling: 50 }).then(() => true, () => false);
      const took = Date.now() - t;
      await page.waitForTimeout(400);
      const seen = await page.evaluate(() => { window.__seen.stop = true; return { ...window.__seen }; });
      const why = [!ok && `${LIMIT_MS / 1000} 秒待っても表示が変わらない`, seen.skeleton && "読み込みの骨組みに戻った", seen.rebuilt && "本文が作り直された", seen.moved > 2 && `位置が ${Math.round(seen.moved)}px 動いた`].filter(Boolean);
      if (why.length) {
        bad.push(`${name}: ${why.join("・")}`);
        await shoot(`after-save-${bad.length}`);
      } else good.push(`${name} ${took}ms・位置 ${Math.round(seen.from)} のまま`);
    } catch (e) {
      bad.push(`${name}: ${e.message.split("\n")[0]}`);
      await shoot(`after-save-${bad.length}`).catch(() => {});
    }
  };
  const marks = () => page.locator("mark[data-hl=clip]").count();
  const dialog = page.getByRole("dialog");
  const clip = async (n) => {
    await page.evaluate(selectText, `長い段落 ${n} です`);
    await page.locator("[data-excerpt-floater] button", { hasText: "クリップ" }).click();
  };
  const enter = async () => {
    // 一覧のリンクから開く。URL を直に開いたときは、骨組みに戻る不具合が出ない
    await page.goto(FROM);
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.locator(`main a[href="${ASSET}"]`).filter({ visible: true }).first().click();
    await page.waitForURL(`**${ASSET}`);
    await page.locator("[data-text-content]").first().waitFor();
    await page.waitForTimeout(800);
  };

  try {
    await enter();
    await clip(para);
    let n = await marks();
    await check("クリップを作って、すぐ窓を閉じる", async () => {
      await dialog.getByRole("button", { name: "クリップする" }).click();
      await dialog.getByRole("button", { name: "閉じる" }).click();
    }, (n) => document.querySelectorAll("mark[data-hl=clip]").length > n, n);

    n = await marks();
    // 削除のボタンは右の欄 (スマホは本文の下) にある。位置を動かさないよう、画面の外のまま押す
    await check("クリップを消す", () => page.locator("main button[title=削除]").first().evaluate((b) => b.click()),
      (n) => document.querySelectorAll("mark[data-hl=clip]").length < n, n);

    await enter();
    const finish = page.locator("main button", { hasText: /クリップし切った|クリップ済/ }).first();
    for (const name of ["クリップし切ったを押す", "押し直して戻す"]) {
      const was = await finish.getAttribute("aria-pressed");
      await page.evaluate(() => (document.querySelector("main").scrollTop = 1500));
      await check(name, () => finish.evaluate((b) => b.click()),
        (was) => [...document.querySelectorAll("main button")].some((b) => /クリップし切った|クリップ済/.test(b.textContent) && b.getAttribute("aria-pressed") !== was && !b.disabled), was);
    }

    // 通信が切れたとき。窓の中にエラーを出し、書いたメモを残して、もう一度押せる
    await page.route((u) => u.pathname === ASSET, (r) => (r.request().method() === "POST" ? r.abort() : r.fallback()));
    await clip(para + 1);
    await dialog.getByLabel("メモ").fill("消えないメモ");
    await check("クリップに失敗する", () => dialog.getByRole("button", { name: "クリップする" }).click(), () => {
      const d = document.querySelector("[role=dialog]");
      return d?.textContent.includes("クリップできませんでした") && [...d.querySelectorAll("textarea")].some((t) => t.value === "消えないメモ") && !d.querySelector("button[type=submit]").disabled;
    });
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await check("クリップし切ったに失敗する", () => finish.evaluate((b) => b.click()),
      () => [...document.querySelectorAll("main [role=alert]")].some((a) => a.textContent.includes("失敗")) && ![...document.querySelectorAll("main button")].some((b) => b.textContent.includes("保存中")));
  } catch (e) {
    bad.push(`途中で止まった: ${e.message.split("\n")[0]}`);
    await shoot("after-save-stop").catch(() => {});
  } finally {
    await browser.close();
  }
  return { size, bad, good };
}

export async function afterSave(args) {
  if (!readState()?.prod) {
    console.error("✗ 本番ビルドで立ち上げてから (`down` → `up --prod`)。next dev では、壊れていても通ってしまう");
    process.exit(1);
  }
  const engine = args.includes("--webkit") ? "webkit" : "chrome";
  // 同じ素材の済・クリップを触るので、並べずに順に
  const results = [await run("pc", engine, 60), await run("sp", engine, 80)];
  for (const { size, bad, good } of results) {
    for (const line of good) console.log(`○ ${size} ${line}`);
    for (const line of bad) console.log(`△ ${size} ${line}`);
  }
  if (results.some((r) => r.bad.length)) process.exitCode = 1;
}
