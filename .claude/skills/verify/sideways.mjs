// スマホ幅で、画面が指で横に動かないか・右が切れて押せない所が無いかを調べる (docs/mobile-width.md)
// CI の mobile-width と、手元の `verify.mjs sideways` の両方から使う
import { open } from "./browser.mjs";

export const WIDTHS = [320, 375, 390, 430];

/** 主な画面。見本データ (seed.ts) の番号 */
export const PATHS = [
  "/search", "/search?q=見本&entityIds=tagnagai", "/search?q=見本&view=gallery", "/gallery", "/assets", "/assets/new",
  "/assets/mihonphoto5", "/assets/mihonphoto5/edit", "/assets/mihonvideo2", "/assets/mihonblog1", "/assets/memoblog", "/inbox", "/clips",
  "/entities", "/entities/entcafe", "/faces", "/places", "/places/new", "/places/cafe",
  "/anniversaries", "/anniversaries/new", "/anniversaries/kinenbi1", "/announcements", "/announcements/new", "/announcements/oshirase1",
  "/studio", "/studio/new", "/studio/kikaku_column", "/dossiers/new", "/studio/kikaku_item", "/studio/kikaku_kiji", "/studio/kikaku_sozai", "/studio/kikaku_outing/materials",
  "/studio/kikaku_meetgreet", "/studio/kikaku_live", "/studio/kikaku_live?tab=sketch", "/studio/kikaku_live2?tab=sketch&outfit=isho2",
  "/articles", "/articles/kiji", "/articles/site", "/articles/kanren", "/articles/snapode/edit", "/articles/push", "/articles/tweets",
  "/progress/blog", "/progress/hinaai", "/progress/hinanari", "/progress/madamada", "/look-back/talk/day/2026-11-12",
  "/meetgreets", "/meetgreets/new", "/meetgreets/import", "/meetgreets/mihonmg", "/lives", "/lives/work", "/lives/new", "/lives/mihonlive/watch", "/lives/mihonlive2/watch", "/lives/mihonlive2/watch#d=2026-11-03&n=2", "/lives/minilive18/watch", "/watch/minilive/minifixed", "/lives/mihonlive", "/lives/mihonlive/frames", "/lives/mihonlive2",
  "/look-back", "/look-back/blog", "/look-back/blog?who=mention", "/look-back/blog/read?id=yomublog1", "/look-back/blog/read?id=yomublog3&state=unread", "/look-back/blog/read?id=yomublog4&who=mention", "/look-back/blog/read?id=yomublog9&who=entmember", "/look-back/talk", "/look-back/talk/read?ym=2026-08", "/look-back/talk/read?ym=2026-08&day=2026-08-15", "/look-back/talk/read?ym=2026-08&who=entohana&day=2026-08-02", "/look-back/more", "/look-back/more/magazine", "/look-back/more/radio", "/look-back/more/read?kind=magazine&key=asset%3Azasshi2", "/look-back/more/read?kind=radio&key=radioi1%3A2", "/look-back/more/read?kind=instagram&key=https%3A%2F%2Fwww.instagram.com%2Fstories%2Fhinatazaka46%2F",
  "/watch", "/watch/hinaai", "/watch/hinaai?state=unread", "/watch/hinaai/bangumi399", "/watch/hinaai/bangumi400", "/watch/tv/tv2", "/watch/teiten", "/watch/teiten/teitennina1", "/watch/hinachan", "/watch/hinachan/ytch1", "/watch/official/ytgone", "/watch/bluray/bd1", "/watch/tiktok", "/watch/tiktok/tiktok1", "/assets/tv1",
  "/songs", "/repo", "/repo/sozairepo", "/mentions", "/testimonials", "/quotes", "/quotes/mihonq3", "/quotes/meigen1", "/video-scenes", "/video-scenes/mihonvideo2",
  "/discoveries", "/discoveries?tab=foods", "/dictionary", "/dictionary/word3", "/coverage", "/graph", "/analysis", "/dashboard", "/status", "/costs", "/ai-questions",
  "/admin", "/admin/ai", "/admin/article-prompts", "/admin/discord", "/admin/insta", "/admin/invitations", "/admin/sketch", "/admin/tiktok", "/admin/users",
];

/**
 * 画面の中で動く。見つけた問題を文で返す。
 * main は横を隠しているので、scrollWidth だけでは分からない。はみ出した要素そのものを位置で探す
 */
export function findSideways() {
  const vw = document.documentElement.clientWidth;
  const out = [];
  const name = (e) => {
    const own = `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${e.name ? `[name=${e.name}]` : ""}`;
    const cls = typeof e.className === "string" ? e.className.split(/\s+/).slice(0, 6).join(".") : "";
    return `${own}.${cls} 「${(e.getAttribute("aria-label") || e.textContent || "").trim().replace(/\s+/g, " ").slice(0, 24)}」`;
  };
  const page = document.scrollingElement;
  if (page.scrollWidth > vw + 1) out.push(`ページ全体が横に ${page.scrollWidth - vw}px 動く`);
  const main = document.querySelector("main");
  // 指では動かなくても、入力欄に移ったときなどに勝手にずれて、そのまま残ることがある
  if (main) {
    main.scrollLeft = 200;
    if (main.scrollLeft) out.push(`main が横に ${main.scrollLeft}px ずれたまま残る`);
    main.scrollLeft = 0;
  }
  const bad = new Set();
  for (const e of document.body.querySelectorAll("*")) {
    if (e.closest("nextjs-portal, svg *, script, style, option")) continue;
    const css = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    if (css.visibility === "hidden" || css.display === "contents" || !r.width || !r.height) continue;
    // 縦に送る入れ物は、横を決めていないと一緒に横にも動く
    if (["auto", "scroll"].includes(css.overflowX) && e.scrollWidth > e.clientWidth + 1 && !e.matches("[class*=overflow-x-auto], .table-wrapper, .meetrail-shots, pre, textarea"))
      out.push(`入れ物が横に ${e.scrollWidth - e.clientWidth}px 動く: ${e === main ? "main (画面の中身)" : name(e)}`);
    // 端を決めているのは、画面か、いちばん近い「隠す」入れ物。横に送れる入れ物の中は、はみ出していてよい
    let left = 0, right = vw, ok = false, cut = null;
    if (css.position !== "fixed") {
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p);
        if (p !== main && p.matches("[class*=overflow-x-auto], .table-wrapper, pre")) { ok = true; break; }
        if (o.overflowX !== "visible" && !p.hasAttribute("data-page-frame")) {
          const b = p.getBoundingClientRect();
          [left, right, cut] = [Math.max(left, b.left), Math.min(right, b.right), p];
          break;
        }
        if (o.position === "fixed") break;
      }
    }
    if (ok || (r.right <= right + 1 && r.left >= left - 1)) continue;
    // 隠す入れ物の中 (角丸の写真・「…」で省く文など) は、押せる物と表が切れているときだけ
    if (cut && cut !== main) {
      if (!e.matches("button, a, input, select, textarea, table") || getComputedStyle(cut).textOverflow === "ellipsis") continue;
      if (e.matches("a") && css.display === "inline") continue;
    }
    // 画面の外にすっかり出してある物 (閉じたペーンなど) は、画面を広げていなければよい
    if (css.position === "fixed" && (r.left >= vw || r.right <= 0)) continue;
    bad.add(e);
  }
  // 親がはみ出すのは子のせいなので、いちばん内側だけを出す
  for (const e of bad) if (![...bad].some((o) => o !== e && e.contains(o))) {
    const r = e.getBoundingClientRect();
    out.push(`はみ出し (左 ${Math.round(r.left)} 右 ${Math.round(r.right)} / 幅 ${vw}): ${name(e)}`);
  }
  return [...new Set(out)];
}

/** たたんである欄を全部開く */
export const openDetails = (page) => page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));

/** 長い選択肢を足す。閉じた select は、いちばん長い選択肢の幅になる */
export const lengthenSelects = (page) => page.evaluate(() => document.querySelectorAll("select").forEach((s) => {
  if (!s.querySelector("[data-long]")) s.insertAdjacentHTML("beforeend", `<option data-long>${"とても長い名前の場所や出来事".repeat(5)}</option>`);
}));

export async function sweep(page, where, found, widths = WIDTHS) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    for (const note of await page.evaluate(findSideways)) {
      const key = `${where}  ${note.replace(/\(左.*?\)/, "").replace(/\d+px/, "")}`;
      if (!found.has(key)) found.set(key, `${where} [${width}] ${note}`);
    }
  }
}

/** 前の画面の移動が残っていると 1 回目は止められることがある */
async function go(page, path) {
  const opt = { waitUntil: "load", timeout: 60_000 };
  await page.goto(path, opt).catch(async () => { await page.waitForTimeout(500); await page.goto(path, opt); });
  // 中身が出るまで待つ (骨組みだけを見て通さない)
  await page.waitForFunction(() => !document.querySelector("main .animate-pulse"), null, { timeout: 10_000 }).catch(() => {});
}

/** 押すと出る欄・窓・ペーンも見る。見えているボタンとタブを 1 つずつ押す (見本データと偽の外部なので、保存を押してもよい) */
async function clickThrough(page, path, found) {
  const width = 320;
  const list = () => page.evaluate(() => {
    const all = [...document.querySelectorAll("button, [role=tab], [role=button]")].filter((b) => !b.disabled && b.checkVisibility() && !b.closest("nextjs-portal"));
    const seen = {};
    // 一覧の行ごとに同じボタンがあるので、同じ名前のものは 1 つだけ
    return all.map((b) => (b.getAttribute("aria-label") || b.textContent || b.title || "").trim().replace(/\s+/g, " ").slice(0, 40)).filter((n) => !(seen[n] = (seen[n] ?? 0) + 1, seen[n] > 1));
  });
  const press = (n) => page.evaluate((n) => {
    const b = [...document.querySelectorAll("button, [role=tab], [role=button]")].find((b) => !b.disabled && b.checkVisibility() && (b.getAttribute("aria-label") || b.textContent || b.title || "").trim().replace(/\s+/g, " ").slice(0, 40) === n);
    b?.click();
    return !!b;
  }, n);
  await page.setViewportSize({ width, height: 844 });
  for (const n of (await list()).slice(0, 40)) {
    if (!(await press(n))) continue;
    await page.waitForTimeout(250);
    await openDetails(page).catch(() => {});
    await lengthenSelects(page).catch(() => {});
    await sweep(page, `${path} →「${n}」`, found, [width]).catch(() => {});
    // 次のボタンは、開き直した画面で押す
    await go(page, path);
    await page.waitForTimeout(150);
    await openDetails(page);
  }
}

export async function sideways(args) {
  const engine = args.includes("--webkit") ? "webkit" : "chrome";
  const [part, parts] = (args.find((a) => /^--part=/.test(a))?.slice(7) ?? "1/1").split("/").map(Number);
  const given = args.filter((a) => a.startsWith("/"));
  const paths = (given.length ? given : PATHS).filter((_, i) => i % parts === part - 1);
  const queue = [...paths];
  const session = await open({ size: "sp", engine });
  const found = new Map();
  const work = async ({ page, shoot }) => {
    page.on("dialog", (d) => (d.type() === "beforeunload" ? d.accept() : d.dismiss()).catch(() => {}));
    const measure = async (path) => {
      await go(page, path);
      await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
      if (await page.getByText("This page could not be found").count()) found.set(path, `${path} 見つからない画面 (見本データの番号を直す)`);
      await openDetails(page);
      await lengthenSelects(page);
      await sweep(page, path, found);
    };
    for (let path; (path = queue.shift()); ) {
      try {
        const before = found.size;
        // 測っている途中で画面が自分で移ると 1 回目は落ちる。はみ出しの結果ではないので、1 回だけ測り直す
        await measure(path).catch((e) => { if (/context was destroyed|navigation/i.test(e.message)) return measure(path); throw e; });
        if (found.size > before) await shoot(`sideways-${path.replace(/[^\p{L}\p{N}]+/gu, "_")}`);
        if (args.includes("--click")) await clickThrough(page, path, found);
      } catch (e) {
        found.set(path, `${path} 開けない: ${e.message.split("\n")[0]}`);
      }
    }
  };
  try {
    await Promise.all([session, await session.tab(), await session.tab()].map(work));
  } finally {
    await session.browser.close();
  }
  for (const line of [...found.values()].sort()) console.log(`△ ${line}`);
  console.log(found.size ? `△ が ${found.size} 件。直し方は docs/mobile-width.md` : `○ ${paths.length} 画面とも、横にはみ出さない (${engine})`);
  if (found.size) process.exitCode = 1;
}
