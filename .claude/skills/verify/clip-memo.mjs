// クリップの色に乗せる・触れると出るメモと、PC で付いてくる右の欄を調べる。CI の after-save.yml と手元の両方から使う
import { open } from "./browser.mjs";

/** 見本データ (seed.ts)。60 段落・クリップ 16 件 (重なり・メモなし・長いメモを含む) */
const ASSET = "/assets/memoblog";

/** Linux の WebKit だけが出す、知らない viewport の項目の知らせ */
const NOISE = /Viewport argument key .* not recognized/;

/** 色のうち、`text` で始まるもの */
const mark = (page, text) => page.locator("mark[data-hl=clip]", { hasText: text }).first();
const memo = (page) => page.getByRole("tooltip");
/** 出たメモが画面の中に収まり、上のメニューに隠れていないか */
const inside = (page) => page.evaluate(() => {
  const b = document.querySelector("[role=tooltip]").getBoundingClientRect();
  const m = document.querySelector("main").getBoundingClientRect();
  return b.left >= 0 && b.right <= innerWidth && b.top >= m.top && b.bottom <= innerHeight;
});
/** 本文の行の位置。メモを出しても動かないことを見る */
const lines = (page) => page.evaluate(() => [...document.querySelectorAll("[data-text-content] mark")].map((m) => { const r = m.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(); }).join("|"));

function report(size) {
  const bad = [];
  return {
    bad,
    say: (ok, name) => { console.log(`${ok ? "○" : "△"} ${size} ${name}`); if (!ok) bad.push(name); },
  };
}

async function pc(engine) {
  const { page, errors, shoot, browser } = await open({ size: "pc", engine });
  const { bad, say } = report("pc");
  page.setDefaultTimeout(8000);
  const away = async () => { await page.mouse.move(5, 500); await page.waitForTimeout(350); };
  try {
    await page.goto(ASSET);
    await mark(page, "メモの段落 2 です").waitFor();
    await page.waitForTimeout(800);

    const before = await lines(page);
    await mark(page, "メモの段落 2 です").hover();
    await memo(page).waitFor();
    say((await memo(page).innerText()).trim() === "2 段落目のメモ" && (await inside(page)), "乗せるとメモが出る");
    say((await lines(page)) === before, "メモを出しても文字が動かない");
    await shoot("memo-hover");
    await memo(page).hover();
    await page.waitForTimeout(400);
    say(await memo(page).isVisible(), "メモの上に移っても消えない");
    await away();
    say((await memo(page).count()) === 0, "離れると消える");

    await mark(page, "乗せたとき").hover();
    await memo(page).waitFor();
    const both = await memo(page).innerText();
    say(both.includes("2 段落目のメモ") && both.includes("重なったところのメモ"), "重なった所は両方のメモが出る");
    await shoot("memo-overlap");
    await away();

    await mark(page, "メモの段落 4 です").hover();
    await page.waitForTimeout(500);
    say((await memo(page).count()) === 0, "メモが空なら何も出ない");

    await mark(page, "メモの段落 5 です").hover();
    await memo(page).waitFor();
    say(await inside(page), "長いメモも画面の中に収まる");
    await shoot("memo-long");
    await away();

    // 色の上から範囲選択しても、メモに隠されず、選択のボタンが出る
    const box = await mark(page, "メモの段落 2 です").boundingBox();
    await page.mouse.move(box.x + 4, box.y + box.height / 2);
    await memo(page).waitFor();
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 5 });
    await page.waitForTimeout(400);
    const during = await memo(page).count();
    await page.mouse.up();
    await page.locator("[data-excerpt-floater]").waitFor();
    await page.waitForTimeout(300);
    const picked = await page.evaluate(() => getSelection().toString());
    say(!during && !(await memo(page).count()) && picked.length > 0, "色の上からも範囲選択でき、その間メモは出ない");
    await page.mouse.click(700, 120);
    await away();

    // キーボード
    await page.locator(".asset-actions a", { hasText: "編集" }).focus();
    for (let i = 0; i < 5 && !(await page.evaluate(() => document.activeElement?.matches("mark[data-clips]"))); i++) await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
    await memo(page).waitFor();
    const described = await page.evaluate(() => document.getElementById(document.activeElement.getAttribute("aria-describedby"))?.getAttribute("role") === "tooltip");
    say(described, "Tab で色に移るとメモが出る (読み上げにもつながる)");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    say((await memo(page).count()) === 0, "Esc で閉じる");

    // 画面の外の色へ移っても、送り終えた所に出る
    for (let i = 0; i < 8; i++) await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
    await page.waitForTimeout(500);
    say((await memo(page).count()) === 1 && (await inside(page)) && (await page.evaluate(() => document.querySelector("main").scrollTop)) > 200, "画面の外の色へ Tab で移っても、画面の中に出て残る");
    await page.keyboard.press("Escape");

    // 右の欄
    const side = () => page.evaluate(() => {
      const s = document.querySelector(".side-follow"), r = s.getBoundingClientRect(), m = document.querySelector("main").getBoundingClientRect();
      return { left: r.left, width: r.width, top: r.top - m.top, bottom: r.bottom, mainBottom: m.bottom, long: s.scrollHeight > s.clientHeight, sideways: s.scrollWidth - s.clientWidth };
    });
    await page.evaluate(() => (document.querySelector("main").scrollTop = 0));
    const at0 = await side();
    await page.evaluate(() => (document.querySelector("main").scrollTop = 2400));
    await page.waitForTimeout(200);
    const far = await side();
    say(far.top >= 0 && far.top < 40 && far.bottom <= far.mainBottom && far.left === at0.left && far.width === at0.width, `下へ送っても右の欄が付いてくる (上のメニューから ${Math.round(far.top)}px)`);
    say(far.long && far.sideways <= 0, "欄が画面より長い見本で、横には動かない");
    await shoot("side-follow");
    await page.evaluate(() => (document.querySelector("main").scrollTop = 99999));
    await page.waitForTimeout(200);
    say(await page.getByRole("navigation", { name: "前後の素材" }).isVisible(), "見本に、前後の素材のリンクがある");
    const end = await side();
    say(end.top >= 0 && end.bottom <= end.mainBottom, `一番下まで送っても、欄の先頭がメニューに隠れない (${Math.round(end.top)}px)`);
    const mainTop = await page.evaluate(() => document.querySelector("main").scrollTop);
    const last = page.locator(".side-follow summary", { hasText: "エンティティを追加" });
    await page.mouse.move(at0.left + 60, 500);
    for (let i = 0; i < 40 && !(await last.evaluate((e) => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.left + 5, r.top + r.height / 2) === e || e.contains(document.elementFromPoint(r.left + 5, r.top + r.height / 2)); })); i++) {
      await page.mouse.wheel(0, 150);
      await page.waitForTimeout(80);
    }
    const reach = await last.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + 5, r.top + r.height / 2)); });
    const moved = (await page.evaluate(() => document.querySelector("main").scrollTop)) - mainTop;
    say(reach && moved === 0, `欄の中を送ると一番下まで届き、本文は動かない${reach ? "" : " (届かない)"}${moved ? ` (本文が ${moved}px 動いた)` : ""}`);
    await shoot("side-end");
    const shown = errors.filter((e) => !NOISE.test(e));
    say(shown.length === 0, `画面のエラーなし ${shown.slice(0, 2).join(" / ")}`);
  } catch (e) {
    say(false, `途中で止まった: ${e.message.split("\n")[0]}`);
    await shoot("clip-memo-stop").catch(() => {});
  } finally {
    await browser.close();
  }
  return bad.length;
}

async function sp(engine) {
  const { page, errors, shoot, browser } = await open({ size: "sp", engine });
  const { bad, say } = report("sp");
  page.setDefaultTimeout(8000);
  try {
    await page.goto(ASSET);
    await mark(page, "メモの段落 2 です").waitFor();
    await page.waitForTimeout(800);
    await mark(page, "メモの段落 2 です").tap({ position: { x: 20, y: 8 } });
    await memo(page).waitFor();
    say((await memo(page).innerText()).trim() === "2 段落目のメモ" && (await inside(page)), "触れるとメモが出る");
    await shoot("memo-tap");
    await page.locator("h1").tap();
    await page.waitForTimeout(200);
    say((await memo(page).count()) === 0, "外を触ると閉じる");
    await mark(page, "メモの段落 5 です").tap();
    await memo(page).waitFor();
    say(await inside(page), "長いメモも画面の中に収まる");
    await mark(page, "メモの段落 5 です").tap();
    await page.waitForTimeout(200);
    say((await memo(page).count()) === 0, "もう一度触れても閉じる");
    await mark(page, "メモの段落 4 です").tap();
    await page.waitForTimeout(300);
    say((await memo(page).count()) === 0, "メモが空なら何も出ない");
    const side = await page.evaluate(() => { const s = getComputedStyle(document.querySelector(".side-follow")); return `${s.position} ${s.overflowY} ${s.maxHeight}`; });
    say(side === "static visible none", "右の欄は今までどおり本文の下");
    const shown = errors.filter((e) => !NOISE.test(e));
    say(shown.length === 0, `画面のエラーなし ${shown.slice(0, 2).join(" / ")}`);
  } catch (e) {
    say(false, `途中で止まった: ${e.message.split("\n")[0]}`);
    await shoot("clip-memo-stop").catch(() => {});
  } finally {
    await browser.close();
  }
  return bad.length;
}

export async function clipMemo(args) {
  const engine = args.includes("--webkit") ? "webkit" : "chrome";
  // 読むだけなので並べて見る
  const bad = await Promise.all([pc(engine), sp(engine)]);
  if (bad.some(Boolean)) process.exitCode = 1;
}
