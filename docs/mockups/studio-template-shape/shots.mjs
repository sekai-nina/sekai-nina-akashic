// モックの画像を撮る: node docs/mockups/studio-template-shape/shots.mjs <playwright の場所>
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)(process.argv[2] ?? "playwright");
const dir = dirname(fileURLToPath(import.meta.url));
const types = ["item", "outing", "attribute", "situational", "quote", "meetgreet", "live"];
const shots = [
  ...types.map((t, i) => [`shape-${i + 1}-${t}`, `t=${t}&s=empty`]),
  ["flow-1-pick", "t=outing&s=pick"], ["flow-2-press", "t=outing&s=press"], ["flow-3-memo", "t=outing&s=memo"],
  ["flow-4-ask", "t=outing&s=ask", "pane"], ["flow-5-done", "t=outing&s=done"], ["flow-6-check", "t=outing&s=check"],
  ["other-1-plan", "t=item&s=plan"], ["other-2-change", "t=item&s=change"], ["other-3-hide", "t=situational&s=empty&hide=3"],
];
const browser = await chromium.launch({ channel: "chrome" });
await Promise.all([["pc", 1280, 860], ["sp", 390, 844]].map(async ([name, width, height]) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => { console.error(name, e.message); process.exitCode = 1; });
  for (const [file, query, pane] of shots) {
    await page.goto(`file://${join(dir, "index.html")}?shot=1&${query}${pane && name === "sp" ? "&pane=1" : ""}`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) console.log(`${name} ${file}: 横に ${wide}px はみ出し`);
    await page.screenshot({ path: join(dir, `${name}-${file}.png`) });
  }
}));
await browser.close();
