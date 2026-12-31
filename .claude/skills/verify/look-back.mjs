// 見返す画面 (/look-back) を押して確かめる。ブログを順に読む・その場でクリップ・観点・続きから・絞り込み。
// 「読んだ」は人ごとなので、PC は admin・スマホは member で同時に見る。DB の中身を変えるので、使い捨ての DB でだけ動く
import { open } from "./browser.mjs";

const READ = "/look-back/blog/read";
const at = (page, id) => page.waitForURL((u) => u.pathname === READ && u.searchParams.get("id") === id);
const heading = (page, text) => page.getByRole("heading", { level: 1, name: text }).waitFor();
const toBottom = (page) => page.evaluate(() => { const m = document.querySelector("main"); m.scrollTop = m.scrollHeight; });
const form = (page) => page.getByRole("form", { name: "クリップ" });
const opener = (page) => page.locator("main").getByRole("button", { name: /^観点/ }).first();
const finish = (page, name) => page.getByRole("button", { name: `「${name}」はクリップし切った` });
/** ほかの画面へ移ったときに、WebKit が先読みを取りやめた知らせ (取りやめなので、動きは変わらない) */
const NOISE = /Viewport argument key .* not recognized|TypeError: Load failed|ChunkLoadError/;

/** 押して、保存が返るまで待つ */
async function press(page, button) {
  const done = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/look-back") && !r.url().endsWith("/read"));
  await button.click();
  await Promise.race([(await done).finished(), page.waitForTimeout(10_000)]);
}

async function run(size, as, engine) {
  const { page, errors, shoot, browser } = await open({ size, as, engine });
  page.setDefaultTimeout(15_000);
  let bad = 0;
  const say = (ok, name) => { console.log(`${ok ? "○" : "△"} ${size} ${name}`); if (!ok) bad++; };
  const phone = size === "sp";
  const forward = () => (phone ? page.getByRole("button", { name: "次へ", exact: true }) : page.getByRole("button", { name: /^読んだ。次へ/ }));
  const viewpoint = phone ? "辞典の言葉" : "名言";
  try {
    // 観点を選ぶ。次に開いても残る
    await page.goto("/look-back/blog");
    await page.waitForTimeout(800);
    await opener(page).click();
    await shoot("kanten-list");
    await press(page, page.getByRole("button", { name: new RegExp(`^${viewpoint}`) }));
    await page.getByRole("button", { name: `「${viewpoint}」はまだ` }).waitFor();
    await page.reload();
    say((await opener(page).innerText()).includes(viewpoint), "選んだ観点は、次に開いても残る");
    await shoot("blog-list");

    // 一覧から開く → 前後
    await page.getByRole("link", { name: /短いお知らせ/ }).click();
    await at(page, "yomublog2");
    await heading(page, "短いお知らせ");
    await finish(page, viewpoint).waitFor();
    await page.waitForTimeout(500);
    const before = await finish(page, viewpoint).getAttribute("aria-pressed");
    await press(page, finish(page, viewpoint));
    say((await finish(page, viewpoint).getAttribute("aria-pressed")) !== before, "今の観点の印が付け外しできる");
    await shoot("kanten-button");
    await opener(page).click();
    await page.waitForTimeout(200);
    await shoot("kanten-open");
    await page.keyboard.press("Escape");
    await forward().click();
    await at(page, "yomublog3");
    await heading(page, /ノートの最後のページ/);
    say((await page.evaluate(() => document.querySelector("main").scrollTop)) === 0, "次へで、次のブログの先頭が出る");
    await (phone ? page.getByRole("button", { name: "前へ", exact: true }).click() : (await toBottom(page), page.getByRole("button", { name: "← 前のブログ" }).click()));
    await at(page, "yomublog2");
    await heading(page, "短いお知らせ");
    say((await finish(page, viewpoint).getAttribute("aria-pressed")) !== before, "前に戻っても、付けた印が見える");
    await forward().click();
    await at(page, "yomublog3");
    await heading(page, /ノートの最後のページ/);

    // 印を付けてすぐ次へ動いて読み始めても、位置が飛ばない (保存のあとの描き直しが、替わった URL に届くと飛ぶ)
    await (phone ? page.getByRole("button", { name: "前へ", exact: true }).click() : (await toBottom(page), page.getByRole("button", { name: "← 前のブログ" }).click()));
    await heading(page, "短いお知らせ");
    await finish(page, viewpoint).click();
    await finish(page, viewpoint).click({ trial: true });
    await forward().click();
    await heading(page, /ノートの最後のページ/);
    await page.waitForTimeout(150);
    await page.evaluate(() => { document.querySelector("main").scrollTop = 700; });
    await page.waitForTimeout(2500);
    say((await page.evaluate(() => document.querySelector("main").scrollTop)) === 700, "印を付けてすぐ次へ動いても、読んでいる位置が飛ばない");

    // 途中で離れる → 続きから
    await page.getByText("ノートの 20 行目です").evaluate((el) => { const m = document.querySelector("main"); m.scrollTop += el.getBoundingClientRect().top - m.getBoundingClientRect().top - 10; });
    await page.waitForTimeout(500);
    await (phone ? page.getByRole("button", { name: /戻る/ }).first() : page.getByRole("link", { name: "← ブログの一覧へ" })).click();
    await page.waitForURL((u) => u.pathname === "/look-back/blog");
    await page.locator("main").getByText("途中", { exact: true }).waitFor();
    say(true, "離れると、一覧に「途中」と出る");
    await page.waitForTimeout(1000);
    await page.goto("/look-back");
    await page.getByRole("heading", { name: "続きから" }).waitFor();
    await shoot("home");
    await page.locator("main").getByRole("link", { name: /ノートの最後のページ/ }).first().click();
    await heading(page, /ノートの最後のページ/);
    await page.getByText("前に読んだ所から出しています").waitFor();
    await page.waitForTimeout(400);
    const top = await page.getByText("ノートの 20 行目です").evaluate((el) => el.getBoundingClientRect().top - document.querySelector("main").getBoundingClientRect().top);
    say(Math.abs(top) < 90, `続きは、離れた行から出る (上から ${Math.round(top)}px)`);
    await shoot("resume");

    // その場でクリップ
    const line = page.getByText("ノートの 21 行目です");
    if (phone) {
      await page.waitForTimeout(3200);
      await line.tap();
      await form(page).waitFor();
      await page.getByText("ノートの 22 行目です").tap();
      await page.waitForTimeout(300);
      const text = await form(page).innerText();
      say(text.includes("21 行目") && text.includes("22 行目"), "行を押すと選べて、ほかの行を押すと広がる");
    } else {
      const box = await line.boundingBox();
      await page.mouse.move(box.x + 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 200, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
      await form(page).waitFor();
      say((await form(page).innerText()).includes("ノートの 21"), "なぞると選べる");
    }
    await form(page).getByLabel("メモ").fill("見本のメモ");
    if (phone) {
      // キーボードが出て見える高さが縮んだときの置き場所
      const fits = await page.evaluate(async () => {
        const v = window.visualViewport;
        const height = innerHeight - 330;
        Object.defineProperty(v, "height", { configurable: true, get: () => height });
        v.dispatchEvent(new Event("resize"));
        await new Promise((r) => setTimeout(r, 100));
        const b = document.querySelector("form[aria-label=クリップ]").getBoundingClientRect();
        const ok = Math.abs(b.bottom - height) <= 2 && b.top > 0;
        delete v.height;
        v.dispatchEvent(new Event("resize"));
        return ok;
      });
      say(fits, "キーボードが出ると、メモの欄がその上に来る");
      // 長押しで選んだとき: 選択が生きている間は本文を作り替えない (作り替えると選んだ端がずれる)
      await form(page).getByRole("button", { name: "閉じる" }).tap();
      await page.locator("main h1").dispatchEvent("pointerdown", { pointerType: "touch" });
      const picked = await page.evaluate(async () => {
        const el = [...document.querySelectorAll("[data-text-content] [data-o]")].find((x) => x.textContent.startsWith("ノートの 21 行目"));
        const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
        const sel = getSelection();
        sel.setBaseAndExtent(node, 3, node, 12);
        await new Promise((r) => setTimeout(r, 1200));
        const kept = sel.toString();
        const quote = document.querySelector("form[aria-label=クリップ]")?.innerText ?? "";
        sel.removeAllRanges();
        await new Promise((r) => setTimeout(r, 300));
        return { kept, same: quote.includes(kept), painted: document.querySelector("[data-hl=pick]")?.textContent };
      });
      say(picked.kept.length === 9 && picked.same && picked.painted === picked.kept, `指で選んだ範囲がそのまま残る (${picked.kept})`);
    }
    await page.waitForTimeout(200);
    await shoot("clip-form");
    const y = await page.evaluate(() => document.querySelector("main").scrollTop);
    await press(page, form(page).getByRole("button", { name: "クリップ", exact: true }));
    await page.getByText("クリップを残しました").waitFor();
    await page.waitForTimeout(800);
    say((await page.locator("mark[data-hl=clip]").count()) > 0, "残した所に色が付く");
    say(Math.abs((await page.evaluate(() => document.querySelector("main").scrollTop)) - y) < 5, "クリップしても画面が動かない");
    await shoot("clip-saved");
    await page.getByRole("button", { name: "元に戻す" }).click();
    await page.getByText("クリップを取り消しました").waitFor();
    await page.waitForTimeout(800);
    say((await page.locator("mark[data-hl=clip]").count()) === 0, "元に戻すと色が消える");

    // 終わりまで読むと「読んだ」。一覧・絞り込みに出る
    await toBottom(page);
    await page.waitForResponse((r) => r.url().endsWith("/api/look-back/read") && r.ok());
    await page.goto("/look-back/blog?state=unread");
    await page.waitForTimeout(600);
    const unread = await page.locator("main").innerText();
    say(!unread.includes("ノートの最後のページ") && !unread.includes("短いお知らせ") && unread.includes("長い一日"), "読んだものは「まだ読んでいない」から外れる");
    await shoot("unread");
    await page.goto("/look-back/blog?order=stale");
    await page.waitForTimeout(600);
    await shoot("order");

    // ほかのメンバーのブログは、新奈の話が出る所へ行ける
    await page.goto(`${READ}?id=yomublog4&who=mention`);
    await page.getByRole("button", { name: "新奈の話が出る所へ" }).click();
    await page.waitForTimeout(400);
    say(await page.locator("mark[data-hl=nina]").first().evaluate((el) => { const r = el.getBoundingClientRect(); return r.top > 60 && r.bottom < innerHeight - 60; }), "新奈の話が出る所へ動く");
    await shoot("mention");
    if (phone) {
      await page.getByRole("button", { name: /並び$/ }).click();
      await page.getByRole("dialog").waitFor();
      await page.waitForTimeout(300);
      await shoot("sheet");
    }
    const shown = errors.filter((e) => !NOISE.test(e));
    say(shown.length === 0, `画面のエラーなし ${shown.slice(0, 2).join(" / ")}`);
  } catch (e) {
    say(false, `途中で止まった: ${e.message.slice(0, 600)}`);
    await shoot("look-back-stop").catch(() => {});
  } finally {
    await browser.close();
  }
  return bad;
}

/** 観点を足す・名前を直す・使わなくする (admin)。member には出ない */
async function names(engine) {
  const { page, errors, shoot, browser } = await open({ size: "sp", engine });
  page.setDefaultTimeout(15_000);
  let bad = 0;
  // 続けて 2 回動かしても、前の回の名前とぶつからない
  const first = `服${Date.now() % 100000}`;
  const renamed = `${first}の色`;
  const say = (ok, name) => { console.log(`${ok ? "○" : "△"} 観点 ${name}`); if (!ok) bad++; };
  try {
    await page.goto("/look-back/blog");
    await page.waitForTimeout(800);
    await opener(page).click();
    await page.getByRole("button", { name: "観点を足す・直す" }).click();
    await page.waitForTimeout(200);
    await shoot("kanten-edit");
    await page.getByLabel("新しい観点の名前").fill(first);
    await press(page, page.getByRole("button", { name: "足す", exact: true }));
    await page.getByRole("button", { name: new RegExp(`^${first}`) }).waitFor();
    say(true, "足せる");
    await page.getByRole("button", { name: "観点を足す・直す" }).click();
    await page.getByLabel(`「${first}」の名前`).fill(renamed);
    await press(page, page.getByRole("button", { name: "直す", exact: true }));
    await page.getByLabel(`「${renamed}」の名前`).waitFor();
    say(true, "名前を直せる");
    await page.getByLabel("新しい観点の名前").fill(renamed);
    await press(page, page.getByRole("button", { name: "足す", exact: true }));
    say(/同じ名前/.test(await page.locator("main [role=alert]").innerText()), "同じ名前は断る");
    await press(page, page.locator("li", { has: page.getByLabel(`「${renamed}」の名前`) }).getByRole("button", { name: "使わない" }));
    await page.getByRole("button", { name: "また使う" }).last().waitFor();
    say((await page.getByLabel(`「${renamed}」の名前`).count()) === 0, "使わなくできる");
    say(errors.filter((e) => !NOISE.test(e)).length === 0, `画面のエラーなし ${errors.slice(0, 2).join(" / ")}`);
  } catch (e) {
    say(false, `途中で止まった: ${e.message.slice(0, 600)}`);
    await shoot("kanten-stop").catch(() => {});
  } finally {
    await browser.close();
  }
  return bad;
}

export async function lookBack(args) {
  const engine = args.includes("--webkit") ? "webkit" : "chrome";
  const bad = await Promise.all([run("pc", "admin", engine), run("sp", "member", engine), names(engine)]);
  if (bad.some(Boolean)) process.exitCode = 1;
}
