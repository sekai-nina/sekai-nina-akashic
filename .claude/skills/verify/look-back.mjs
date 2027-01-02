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
  const forward = () => (phone ? page.getByRole("button", { name: "次へ", exact: true }) : page.getByRole("button", { name: /^(読んだ。次へ|印を付けずに次へ)/ }));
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

/** 数の表・一覧の丸・「済みにして次へ」。印を変えるので、ほかの部分と違う観点 (スナップ) で見て、終わりに戻す */
async function table(size, as, engine) {
  const { page, errors, shoot, browser } = await open({ size, as, engine });
  page.setDefaultTimeout(15_000);
  let bad = 0;
  const say = (ok, name) => { console.log(`${ok ? "○" : "△"} ${size} 表 ${name}`); if (!ok) bad++; };
  const row = page.locator("main li").filter({ has: page.getByRole("link", { name: "坂井新奈のブログ", exact: true }) });
  const count = async (n) => {
    await row.getByText(`済み ${n} / 4本`).waitFor();
    return true;
  };
  const circle = (t) => page.getByRole("button", { name: `「${t}」はクリップし切った` });
  try {
    await page.goto("/look-back");
    await page.getByText("観点を選ぶと、クリップし切った数と残りが出ます。").waitFor();
    await opener(page).click();
    await press(page, page.getByRole("button", { name: /^スナップ/ }));
    await page.keyboard.press("Escape");
    say(await count(0), "観点を選ぶと、済みの数と残りが出る");
    await shoot("table");

    // 一覧の丸 → 戻るとすぐ数が合う
    await row.getByRole("link", { name: "坂井新奈のブログ", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/look-back/blog");
    await page.getByRole("button", { name: "「スナップ」はまだ" }).click();
    await circle("短いお知らせ").waitFor();
    await page.waitForTimeout(300);
    await press(page, circle("短いお知らせ"));
    say((await circle("短いお知らせ").getAttribute("aria-pressed")) === "true", "丸を押すと付き、「まだ」に絞っていても行が残る");
    await shoot("table-circle");
    await page.getByRole("link", { name: "続き", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/look-back");
    say(await count(1), "付けてすぐ戻っても、数が合う");

    // 残り → まだの 1 件目 → 済みにして次へ → 済みのものは飛ばす
    await row.getByRole("link", { name: /残り 3/ }).click();
    await heading(page, "風の強い日");
    await toBottom(page);
    const saved = page.waitForResponse((r) => r.url().endsWith("/look-back/write") && r.ok());
    await page.getByRole("button", { name: /^済みにして次へ/ }).click();
    await heading(page, /ノートの最後のページ/);
    await saved;
    say((await topOf(page)) === 0, "「済みにして次へ」で、まだの次の 1 本が先頭から出る");
    await toBottom(page);
    await page.getByRole("button", { name: /^印を付けずに次へ/ }).waitFor();
    say(true, "印を付けずに進むこともできる");
    await shoot("table-next");
    await page.goBack();
    await page.waitForURL((u) => u.pathname === "/look-back");
    say(await count(2), "読む画面から戻っても、数が合う");

    // 印を戻す
    await page.goto("/look-back/blog");
    await circle("短いお知らせ").waitFor();
    await page.waitForTimeout(800);
    await press(page, circle("短いお知らせ"));
    await press(page, circle("風の強い日"));
    await page.goto("/look-back");
    say(await count(0), "丸をもう一度押すと外れる");

    // 動画の一覧
    await page.goto("/watch/hinachan");
    const video = page.getByRole("button", { name: /はクリップし切った$/ }).first();
    await video.waitFor();
    await page.waitForTimeout(500);
    await press(page, video);
    say((await video.getAttribute("aria-pressed")) === "true", "動画の一覧でも丸で付けられる");
    await press(page, video);
    // 送れなかったら、丸を元に戻して知らせる
    await page.route("**/api/look-back/write", (r) => r.abort());
    await video.click();
    await page.getByText("の印を保存できませんでした").waitFor();
    say((await video.getAttribute("aria-pressed")) === "false", "保存できなければ、丸が元に戻る");
    await page.unroute("**/api/look-back/write");
    const shown = errors.filter((e) => !NOISE.test(e) && !/Failed to load resource|look-back\/write/.test(e));
    say(shown.length === 0, `画面のエラーなし ${shown.slice(0, 2).join(" / ")}`);
  } catch (e) {
    say(false, `途中で止まった: ${e.message.slice(0, 600)}`);
    await shoot("table-stop").catch(() => {});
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

const TALK = "/look-back/talk/read";
const topOf = (page) => page.evaluate(() => document.querySelector("main").scrollTop);
/** その日の帯が上に来るまで、指で送るのと同じように少しずつ動かす */
async function scrollBy(page, px, step = 250) {
  for (let y = 0; y < px; y += step) {
    await page.evaluate((d) => { document.querySelector("main").scrollTop += d; }, step);
    await page.waitForTimeout(120);
  }
}

/** トークを 1 か月分ずつ読む。PC は admin (まだ何も読んでいない)、スマホは member (8/5 の途中) */
async function talk(size, as, engine) {
  const { page, errors, shoot, browser } = await open({ size, as, engine });
  page.setDefaultTimeout(15_000);
  let bad = 0;
  const phone = size === "sp";
  const say = (ok, name) => { console.log(`${ok ? "○" : "△"} ${size} トーク ${name}`); if (!ok) bad++; };
  const reads = [];
  const media = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/look-back/read")) reads.push(JSON.parse(r.postData()));
    if (r.url().includes("/talks/mihon/")) media.push(r.url());
  });
  const day = (d) => page.locator(`[data-day="${d}"]`);
  const heads = () => page.evaluate(() => {
    const y = document.querySelector("main").getBoundingClientRect().top;
    return [...document.querySelectorAll("[data-day]")].filter((e) => e.getBoundingClientRect().top <= y + 2).at(-1)?.dataset.day;
  });
  const openDay = async (d) => {
    if (phone) await page.getByRole("button", { name: /カレンダーを開く/ }).click();
    await page.getByRole("button", { name: new RegExp(`^8月${d}日（`) }).filter({ visible: true }).click();
    await page.waitForTimeout(400);
  };
  try {
    // 月の一覧
    await page.goto("/look-back/talk");
    await page.getByRole("link", { name: /2026年8月/ }).waitFor();
    await page.waitForTimeout(800);
    await opener(page).click();
    await press(page, page.getByRole("button", { name: /^スナップ/ }));
    await page.getByRole("button", { name: "「スナップ」はまだ" }).waitFor();
    await shoot("talk-list");
    await page.getByRole("button", { name: "声がある日" }).click();
    say(/3日/.test(await page.locator("main").innerText()), "声がある日だけに絞れる");
    await page.getByRole("button", { name: "全部", exact: true }).click();

    // 開く
    await page.getByRole("link", { name: phone ? "8月5日の続きから読む" : "はじめから読む" }).click();
    await page.waitForURL((u) => u.pathname === TALK);
    await page.getByRole("heading", { level: 1, name: "2026年8月のトーク" }).waitFor({ state: "attached" });
    await page.waitForTimeout(600);
    if (phone) {
      say((await heads()) === "2026-08-05" && (await page.getByText("ここから続き").isVisible()), "続きの日の、離れた 1 件から出る");
    } else say((await topOf(page)) === 0, "月の頭から出る");
    await shoot("talk-open");
    say(reads.length === 0, "開いただけでは読んだ記録を付けない");
    say(media.length === 0, "開いただけでは動画と声を読まない");

    // 飛ばした日は読んだことにならない → 送った日は付く
    await openDay(11);
    say((await heads()) === "2026-08-11", "カレンダーから日へ動く");
    say(reads.length === 0, "飛び越した日には、読んだ印を付けない");
    await page.waitForTimeout(1200);
    await scrollBy(page, (await day("2026-08-11").evaluate((e) => e.offsetHeight)) + 200);
    await page.waitForTimeout(500);
    say(reads.some((r) => r.itemKey === "nina:2026-08-11" && r.read), "下へ送ると、通り過ぎた日が「読んだ」になる");
    say(reads.filter((r) => r.read).length <= 2, `読んだ記録は 1 日に 1 回 (${reads.length} 回)`);

    // 写真の多い日
    await openDay(15);
    await page.waitForTimeout(1000);
    await shoot("talk-photos");
    const frame = await day("2026-08-15").locator("img").first().evaluate((e) => { const r = e.parentElement.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    say(frame[0] === 230 && Math.abs(frame[1] - 307) <= 1, `写真の枠は、読み込む前から同じ大きさ (${frame})`);
    const far = await page.evaluate(() => [...document.querySelectorAll("[data-day] img")].filter((i) => i.getBoundingClientRect().top > innerHeight * 6).map((i) => i.complete && i.naturalWidth > 0));
    say(far.length === 0 || far.some((x) => !x), "遠くの写真は、近づくまで読まない");

    // 声と動画
    await openDay(13);
    const voice = day("2026-08-13").getByRole("button", { name: /の声を再生/ });
    await voice.scrollIntoViewIfNeeded();
    await voice.click();
    // Linux の WebKit (CI) は見本の mp4 を流せないので、押したら読みに行くことだけを見る
    const mute = engine === "webkit" && process.platform === "linux";
    const plays = async (d, tag) => {
      if (!mute) return page.waitForFunction((q) => document.querySelector(q)?.currentTime > 0, `[data-day='${d}'] ${tag}`, { timeout: 12_000 }).then(() => true, () => false);
      await page.waitForTimeout(2000);
      return media.some((u) => u.includes(`/tk8_${Number(d.slice(-2))}_`));
    };
    say(await plays("2026-08-13", "audio"), "声がその場で流れる");
    await shoot("talk-voice");
    await openDay(14);
    const video = day("2026-08-14").getByRole("button", { name: /の動画を再生/ });
    await video.scrollIntoViewIfNeeded();
    await video.click();
    say((await plays("2026-08-14", "video")) && (await page.evaluate(() => document.querySelector("[data-day='2026-08-13'] audio").paused)), "動画を流すと、声は止まる");
    await shoot("talk-video");

    // 2 件をまとめてクリップ
    await openDay(20);
    const cut = day("2026-08-20").getByRole("button", { name: /の 1 件をクリップ/ });
    await cut.nth(0).click();
    await form(page).waitFor();
    await cut.nth(1).click();
    await form(page).getByText("2件を1つのクリップにします").waitFor();
    await form(page).getByLabel("メモ").fill("作り物のメモ");
    await page.waitForTimeout(200);
    await shoot("talk-clip-form");
    let y = await topOf(page);
    await press(page, form(page).getByRole("button", { name: "残す" }));
    await page.getByText("2件を1つのクリップに残しました").waitFor();
    await page.waitForTimeout(800);
    say(Math.abs((await topOf(page)) - y) < 2, "クリップしても画面が動かない");
    say(await day("2026-08-20").getByText("クリップ済（2件まとめて）　作り物のメモ").isVisible(), "まとめたクリップが 1 つの印で出る");
    await shoot("talk-clipped");
    await page.getByRole("button", { name: "元に戻す" }).click();
    await page.getByText("クリップを取り消しました").waitFor();
    say((await day("2026-08-20").getByText(/クリップ済/).count()) === 0, "元に戻せる");
    await cut.nth(0).click();
    await press(page, form(page).getByRole("button", { name: "残す" }));
    await page.getByText("クリップを残しました").waitFor();

    // 観点の印
    const done = day("2026-08-20").getByRole("button", { name: /クリップし切った/ });
    const before = await done.getAttribute("aria-pressed");
    y = await topOf(page);
    await press(page, done);
    say((await done.getAttribute("aria-pressed")) !== before && Math.abs((await topOf(page)) - y) < 2, "観点の印が 1 日ごとに付き、画面が動かない");

    // ほかのメンバーのトークを外しても、見ていた所が動かない
    await openDay(24);
    await page.waitForTimeout(300);
    const where = () => day("2026-08-24").locator("[data-own]").first().evaluate((e) => Math.round(e.getBoundingClientRect().top));
    const [height, count] = [await where(), await page.locator("[data-at]").count()];
    const toggle = page.getByRole("button", { name: /ほかのメンバーのトークも並べる/ });
    await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/look-back/write")), toggle.evaluate((e) => e.click())]);
    await page.waitForTimeout(300);
    say((await page.locator("[data-at]").count()) < count && Math.abs((await where()) - height) < 2, "ほかのメンバーのトークを外しても、見ていた所が動かない");
    await toggle.evaluate((e) => e.click());

    // 離れて戻る → 残した所から。PC とスマホで同じ記録を見るので、別の画面でも同じ
    await scrollBy(page, 300, 150);
    const left = await heads();
    await page.waitForTimeout(300);
    const line = await page.evaluate(() => { const t = document.querySelector("main").getBoundingClientRect().top + 56; return [...document.querySelectorAll("[data-at]")].find((e) => e.getBoundingClientRect().bottom > t).dataset.at; });
    if (phone) await page.getByRole("button", { name: /戻る/ }).first().click();
    else await page.getByRole("link", { name: "← トークの月の一覧へ" }).evaluate((e) => e.click());
    await page.waitForURL((u) => u.pathname === "/look-back/talk");
    await page.waitForTimeout(1200);
    const other = await open({ size: phone ? "pc" : "sp", as, engine });
    await other.page.goto("/look-back");
    await other.page.getByRole("link", { name: /2026年8月のトーク/ }).click();
    await other.page.getByText("ここから続き").waitFor();
    await other.page.waitForTimeout(600);
    const back = await other.page.evaluate(() => { const li = document.querySelector("[data-resume]"); const el = li.matches("section") ? li.querySelector("[data-at]") : li.nextElementSibling; return [el.closest("[data-day]").dataset.day, el.dataset.at]; });
    say(back[0] === left && back[1] === line, `別の端末でも、離れた 1 件から続く (${back})`);
    await other.browser.close();

    // 月の終わりから次の月へ
    await page.goto(`${TALK}?ym=2026-08&day=2026-08-31`);
    await page.waitForTimeout(500);
    await toBottom(page);
    await page.getByRole("button", { name: /^読んだ。2026年9月へ/ }).click();
    await page.getByRole("heading", { level: 1, name: "2026年9月のトーク" }).waitFor();
    await page.waitForTimeout(400);
    say((await topOf(page)) === 0 && reads.some((r) => r.itemKey === "nina:2026-08-31" && r.read), "次の月の頭へ進み、終わりの日が「読んだ」になる");
    await toBottom(page);
    await page.waitForTimeout(2600);
    say(reads.some((r) => r.itemKey === "nina:2026-09-05" && r.read), "いちばん新しい所まで来ると「読んだ」になる");
    await page.goto("/look-back/talk?state=noclip");
    await page.waitForTimeout(800);
    await page.getByRole("link", { name: /2026年8月/ }).click();
    await page.waitForURL((u) => u.pathname === TALK);
    await day("2026-08-21").waitFor({ state: "attached" });
    say((await day("2026-08-20").count()) === 0 && (await day("2026-08-21").count()) === 1, "クリップがまだ無い日だけを読める");

    // ほかのメンバー
    await page.goto(`${TALK}?ym=2026-08&who=entohana`);
    await page.waitForTimeout(600);
    say((await page.getByRole("button", { name: /クリップし切った|並べる/ }).count()) === 0, "ほかのメンバーには、観点の印を出さない");
    await openDay(2);
    await shoot("talk-member");
    if (phone) {
      await page.getByRole("button", { name: /カレンダーを開く/ }).click();
      await page.waitForTimeout(300);
      await shoot("talk-calendar");
    }
    const shown = errors.filter((e) => !NOISE.test(e));
    say(shown.length === 0, `画面のエラーなし ${shown.slice(0, 2).join(" / ")}`);
  } catch (e) {
    say(false, `途中で止まった: ${e.message.slice(0, 600)}`);
    await shoot("talk-stop").catch(() => {});
  } finally {
    await browser.close();
  }
  return bad;
}

/** 雑誌・ラジオ・Instagram を 1 件ずつ見る。付けた印とクリップは、終わりに戻す */
async function more(size, as, engine) {
  const { page, errors, shoot, browser } = await open({ size, as, engine });
  page.setDefaultTimeout(15_000);
  let bad = 0;
  const say = (ok, name) => { console.log(`${ok ? "○" : "△"} ${size} ほか ${name}`); if (!ok) bad++; };
  const isOn = (key) => page.waitForURL((u) => u.pathname === "/look-back/more/read" && u.searchParams.get("key") === key);
  const undo = () => page.getByRole("button", { name: "元に戻す" });
  try {
    await page.goto("/look-back/more");
    await page.getByRole("heading", { name: "Instagram" }).waitFor();
    await opener(page).click();
    await press(page, page.getByRole("button", { name: /^記事の素材/ }));
    await page.keyboard.press("Escape");
    await page.getByText("済み 1 / 4冊").waitFor();
    say(true, "種類ごとに、済みの数と新しいものが出る");
    await shoot("more");

    await page.getByRole("link", { name: "雑誌を全部見る →" }).click();
    await page.waitForURL((u) => u.pathname === "/look-back/more/magazine");
    await page.getByRole("link", { name: "まだの雑誌を順に見る →" }).waitFor();
    await shoot("more-list");
    await page.getByRole("link", { name: "まだの雑誌を順に見る →" }).click();
    await isOn("asset:zasshi1");
    await page.getByText("1冊目 / 残り 3冊").waitFor();
    await page.getByText("まだ取り込まれていません").waitFor();
    await toBottom(page);
    await page.getByRole("button", { name: /^印を付けずに次へ/ }).click();
    await isOn("asset:zasshi2");
    await page.getByRole("button", { name: "表紙 の写真を大きく見る" }).waitFor();
    const names = await page.getByRole("button", { name: /の写真を大きく見る$/ }).evaluateAll((all) => all.map((b) => b.getAttribute("aria-label").split(" ")[0]));
    say(names.join() === "表紙,p.010,p.011,p.012,p.013,p.014", `誌面が、表紙からページの順に並ぶ ${names}`);
    say((await topOf(page)) === 0, "次へで、次の 1 冊の先頭が出る");
    await page.waitForTimeout(500);
    await shoot("more-read");

    // 写真を 2 枚まとめてクリップ → 元に戻す
    await page.getByRole("button", { name: "p.011 をクリップ" }).click();
    await page.getByRole("button", { name: "p.012 をクリップ" }).click();
    await page.getByText("2件を1つのクリップにします").waitFor();
    await shoot("more-clip");
    await press(page, form(page).getByRole("button", { name: "残す" }));
    await page.getByText("クリップ済（2件まとめて）").waitFor();
    await press(page, undo());
    await page.getByText("クリップを取り消しました").waitFor();
    say((await page.getByText("クリップ済（2件まとめて）").count()) === 0, "誌面を 2 枚まとめてクリップし、元に戻せる");

    // 保存を待たずに次へ進んで戻っても、付けたクリップが見える
    await page.route("**/api/look-back/write", async (r) => { await new Promise((ok) => setTimeout(ok, 1200)); await r.continue(); });
    const late = page.waitForResponse((r) => r.url().endsWith("/look-back/write"));
    await page.getByRole("button", { name: "p.014 をクリップ" }).click();
    await form(page).getByRole("button", { name: "残す" }).click();
    await toBottom(page);
    await page.getByRole("button", { name: /^印を付けずに次へ/ }).click();
    await isOn("asset:zasshi3");
    const kept = await (await late).json();
    await page.unroute("**/api/look-back/write");
    await (size === "sp" ? page.getByRole("button", { name: "前へ", exact: true }) : page.getByRole("button", { name: "← 前へ" })).click();
    await isOn("asset:zasshi2");
    await page.locator('[data-id="zasshi2p4"]').getByText("クリップ済").waitFor();
    say(true, "保存を待たずに次へ進んで戻っても、付けたクリップが見える");
    await page.evaluate((ids) => fetch("/api/look-back/write", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "unclip", ids }) }), kept.ids);

    // 本文の言葉を選ぶ。写真の欄と 2 つ同時には出ない
    await page.getByRole("button", { name: "p.013 をクリップ" }).click();
    await form(page).waitFor();
    const line = page.getByText("最後に、来年の目標を紙に書いてもらいました。");
    await line.scrollIntoViewIfNeeded();
    await (size === "sp" ? line.tap() : line.click({ clickCount: 3 }));
    await form(page).getByRole("button", { name: "クリップ", exact: true }).waitFor();
    await form(page).getByRole("button", { name: "残す" }).waitFor({ state: "detached" });
    say((await form(page).count()) === 1, "本文を選ぶと、写真の欄は閉じる");
    await shoot("more-text");
    await press(page, form(page).getByRole("button", { name: "クリップ", exact: true }));
    await page.locator('mark[data-hl="clip"]').first().waitFor();
    await press(page, undo());
    await page.locator('mark[data-hl="clip"]').first().waitFor({ state: "detached" });
    say(true, "本文の言葉をクリップし、元に戻せる");

    // 済みにして次へ → 前へ → 外す
    await toBottom(page);
    const saved = page.waitForResponse((r) => r.url().endsWith("/look-back/write") && r.ok());
    await page.getByRole("button", { name: /^済みにして次へ/ }).click();
    await isOn("asset:zasshi3");
    await saved;
    await (size === "sp" ? page.getByRole("button", { name: "前へ", exact: true }) : page.getByRole("button", { name: "← 前へ" })).click();
    await isOn("asset:zasshi2");
    await page.getByText("2冊目 / 残り 3冊").waitFor();
    say((await finish(page, "記事の素材").getAttribute("aria-pressed")) === "true", "済みにして次へ進み、前に戻ると印が付いている");
    await page.goBack();
    await page.waitForURL((u) => u.pathname === "/look-back/more/magazine");
    await page.getByText("2 / 4", { exact: false }).waitFor();
    say(true, "一覧に戻ると、数が合う");
    await press(page, page.getByRole("button", { name: /^「つくりもの誌 秋の号.*」はクリップし切った/ }));
    await page.getByText("1 / 4", { exact: false }).waitFor();

    // ラジオ: 流して、時刻つきでクリップ
    // 一覧の描き直しの途中で移ると、WebKit では Next が一覧を開き直して、移動とぶつかる
    await page.waitForTimeout(1500);
    await page.goto("/look-back/more/read?kind=radio&key=radioi1%3A2");
    await page.getByRole("button", { name: /の声を再生$/ }).click();
    await page.waitForFunction(() => (document.querySelector("main audio")?.currentTime ?? 0) > 1.2).catch(() => {});
    await page.getByRole("button", { name: /をクリップ$/ }).click();
    await form(page).getByRole("textbox", { name: "始まりの時刻" }).fill("0:12");
    await press(page, form(page).getByRole("button", { name: "残す" }));
    await page.getByText("クリップ済").waitFor();
    say((await page.getByText("クリップ済").innerText()).includes("0:12"), "ラジオの声に、時刻つきでクリップできる");
    await shoot("more-radio");
    await press(page, undo());

    // ストーリーズ
    await page.goto("/look-back/more/read?kind=instagram&key=https%3A%2F%2Fwww.instagram.com%2Fstories%2Fhinatazaka46%2F");
    await page.getByRole("button", { name: /の動画を再生$/ }).waitFor();
    await page.waitForTimeout(500);
    await shoot("more-story");
    await page.getByRole("button", { name: /の動画を再生$/ }).click();
    const wide = await page.locator("main video").evaluate((v) => v.getBoundingClientRect().width);
    say(wide > 250, `動画を流すと大きくなる (${Math.round(wide)}px)`);
    const shown = errors.filter((e) => !NOISE.test(e));
    say(shown.length === 0, `画面のエラーなし ${shown.slice(0, 2).join(" / ")}`);
  } catch (e) {
    say(false, `途中で止まった: ${e.message.slice(0, 600)}`);
    await shoot("more-stop").catch(() => {});
  } finally {
    await browser.close();
  }
  return bad;
}

/** 公開後に写真が差し替わったブログ: 今と前の切り替え・履歴・一覧の印・切り替えの下の言葉のクリップ */
async function versions(size, as, engine) {
  const { page, errors, shoot, browser } = await open({ size, as, engine });
  page.setDefaultTimeout(15_000);
  let bad = 0;
  const say = (ok, name) => { console.log(`${ok ? "○" : "△"} ${size} ${name}`); if (!ok) bad++; };
  const photos = () => page.locator("[data-text-content] img").evaluateAll((all) => all.map((i) => i.getAttribute("src")));
  const tab = (name) => page.getByRole("button", { name, exact: true });
  try {
    await page.goto("/look-back/blog/read?id=yomublog9&who=entmember");
    await heading(page, "写真を入れ替えた日");
    await page.waitForTimeout(800);
    const now = await photos();
    say(now.length === 4, `いつもは今の写真だけ (${now.length} 枚)`);
    await shoot("versions-now");
    await tab("前の写真").click();
    const before = await photos();
    say(before.length === 4 && before[0] !== now[0] && before[1] === now[1], "「前の写真」で、その 1 枚だけが替わる");
    await page.getByRole("note", { name: "11月6日 19:50 に保存。公開時の写真" }).waitFor();
    await shoot("versions-before");
    await tab("前の写真 2 枚").click();
    say((await photos()).length === 3, "3 枚と 2 枚の差し替えは、まとめて替わる");
    await tab("今の写真 3 枚").click();
    await tab("今の写真").click();
    say((await photos()).join() === now.join(), "「今の写真」で元に戻る");

    // 切り替えの下の言葉を選んでも、位置がずれない
    const line = page.locator("[data-o]", { hasText: "帰り道の写真です。" });
    if (size === "sp") await line.tap();
    else {
      await line.scrollIntoViewIfNeeded();
      const b = await line.boundingBox();
      await page.mouse.move(b.x + 1, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + 400, b.y + b.height / 2, { steps: 5 });
      await page.mouse.up();
    }
    await form(page).waitFor();
    say((await page.locator('[data-hl="pick"]').allInnerTexts()).join("") === "帰り道の写真です。", "切り替えの下の言葉を選ぶと、その言葉に色が付く");
    await press(page, form(page).getByRole("button", { name: "クリップ", exact: true }));
    await page.locator('mark[data-hl="clip"]', { hasText: "帰り道の写真です。" }).waitFor();
    await press(page, page.getByRole("button", { name: "元に戻す" }));

    await page.getByRole("button", { name: /^公開後に変更/ }).click();
    const box = page.getByRole("dialog");
    const words = await box.innerText();
    say(["11月8日 9:12 に気付いた変更", "写真 1 枚が公式から消えた", "11月6日 20:47 に公式で更新", "写真を 4 枚差し替え", "公開時の本文と写真 4 枚"].every((t) => words.includes(t)), "履歴が新しい順に出る");
    await page.waitForTimeout(500);
    await shoot("versions-history");
    await box.getByRole("button", { name: "写真を大きく見る" }).first().click();
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    say(await box.isVisible(), "大きい写真を Esc で閉じても、履歴は残る");
    await page.keyboard.press("Escape");

    await page.goto("/gallery");
    await page.getByRole("button", { name: "見本の写真 5（前の写真）" }).waitFor();
    say((await page.getByRole("button", { name: "見本の写真 8", exact: true }).count()) === 1, "ギャラリーに今と前が両方出て、前だけに印が付く");
    await shoot("versions-gallery");
    await page.goto("/search?q=見本の写真&view=gallery");
    const card = (id) => page.locator(`[data-result="${id}"]`);
    await card("mihonphoto5").getByText("前の写真").waitFor();
    say((await card("mihonphoto8").getByText("前の写真").count()) === 0 && (await card("mihonphoto9").getByText("前の写真").count()) === 0, "検索に両方出て、消えただけの写真には印が付かない");
    await shoot("versions-search");
    await page.goto("/assets/mihonphoto5");
    await page.getByRole("link", { name: "今の写真を見る" }).waitFor();
    await shoot("versions-asset");
    // この企画を開けるのは admin だけ
    if (as === "admin") {
      await page.goto("/studio/kikaku_meetgreet/materials");
      await page.getByText("公式では差し替わっています").first().waitFor();
      say(true, "前の写真を使っている企画に、差し替わったことが出る");
      await shoot("versions-materials");
    }
    // 見本の環境には Drive の鍵が無いので、アセットの画面の元画像は取れない
    const shown = errors.filter((e) => !NOISE.test(e) && !e.includes("/api/drive-image/"));
    say(shown.length === 0, `画面のエラーなし ${shown.slice(0, 2).join(" / ")}`);
  } catch (e) {
    say(false, `途中で止まった: ${e.message.slice(0, 600)}`);
    await shoot("versions-stop").catch(() => {});
  } finally {
    await browser.close();
  }
  return bad;
}

export async function lookBack(args) {
  const engine = args.includes("--webkit") ? "webkit" : "chrome";
  const only = ["table", "more", "versions"].some((a) => args.includes(a));
  const bad = only ? [] : await Promise.all([run("pc", "admin", engine), run("sp", "member", engine), names(engine)]);
  // 5 つ同時に動かすと、CI の小さい機械では待ち切れないことがある
  if (!only) bad.push(...(await Promise.all([talk("pc", "admin", engine), talk("sp", "member", engine)])));
  // 印は全員で共有なので、1 つずつ
  if (!only || args.includes("table")) bad.push(await table("pc", "admin", engine), await table("sp", "member", engine));
  if (!only || args.includes("more")) bad.push(await more("pc", "admin", engine), await more("sp", "member", engine));
  if (!only || args.includes("versions")) bad.push(...(await Promise.all([versions("pc", "admin", engine), versions("sp", "member", engine)])));
  if (bad.some(Boolean)) process.exitCode = 1;
}
