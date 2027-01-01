// 動画を見ながらのクリップ (/watch の 1 本・/lives/[id]/watch・トークの声と動画) を押して確かめる。
// 続きの時刻と「見た」は人ごとなので、PC は admin・スマホは member で同時に見る。DB の中身を変えるので、使い捨ての DB でだけ動く
import { open } from "./browser.mjs";

const NOISE = /Viewport argument key .* not recognized|TypeError: Load failed|ChunkLoadError|cross-origin|Blocked a frame|due to access control checks/;
const form = (page) => page.getByRole("form", { name: "クリップ" });
const start = (page) => form(page).getByLabel("始まりの時刻");
const seconds = (t) => t.replace("−", "-").split(":").map(Number).reduce((a, n) => a * 60 + n, 0);

/** 外への通信を止めているので、YouTube の再生画面は偽物にする。時計は実時間で進み、300 秒で終わる */
const FAKE_YT = `(() => {
  const S = { ended: 0, playing: 1, paused: 2 };
  window.YT = { Player: class {
    constructor(el, o) { this.o = o; window.__yt = this; this.box = document.createElement("div"); this.box.textContent = "偽の再生画面"; this.box.style.cssText = "color:#fff;padding:2rem"; el.replaceWith(this.box);
      this.id = o.videoId; this.at = o.playerVars.start || 0; this.on = false; this.loads = 1;
      this.timer = setInterval(() => { if (this.on && (this.at += 0.1) >= 300) { this.on = false; this.say(S.ended); } }, 100);
      setTimeout(() => { o.events.onReady(); if (o.playerVars.autoplay) this.playVideo(); }, 50); }
    say(data) { this.o.events.onStateChange({ data }); }
    getCurrentTime() { return this.at; } getDuration() { return 300; } getVideoData() { return { video_id: this.id }; }
    seekTo(s) { this.at = s; } playVideo() { this.on = true; this.say(S.playing); } pauseVideo() { this.on = false; this.say(S.paused); }
    loadVideoById({ videoId, startSeconds }) { this.id = videoId; this.at = startSeconds || 0; this.loads++; setTimeout(() => this.playVideo(), 50); }
    destroy() { clearInterval(this.timer); this.box.remove(); } } };
  window.onYouTubeIframeAPIReady?.();
})();`;

async function session(size, as, engine) {
  const s = await open({ size, as, engine });
  s.page.setDefaultTimeout(15_000);
  // 止めたままの枠 (エラーの画面) があると、スマホ幅ではその下が押せない
  await s.page.route("https://drive.google.com/**", (r) => r.fulfill({ contentType: "text/html; charset=utf-8", body: '<body style="background:#111;color:#fff">偽の Drive</body>' }));
  // スマホは iPhone と同じく、動画でない要素を全画面にできないことにする
  if (size === "sp") await s.page.addInitScript(() => Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false, configurable: true }));
  await s.page.route("https://www.youtube.com/iframe_api", (r) => r.fulfill({ contentType: "text/javascript", body: FAKE_YT }));
  const reads = [];
  let refreshes = 0;
  s.page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/look-back/read")) reads.push(r.postDataJSON());
    if (r.method() === "GET" && r.headers()["rsc"] && !r.headers()["next-router-prefetch"]) refreshes++;
  });
  let bad = 0;
  const say = (ok, name) => { console.log(`${ok ? "○" : "△"} ${size} ${name}`); if (!ok) bad++; };
  return { ...s, tag: `${size}${Date.now().toString(36).slice(-4)}`, reads, say, refreshes: () => refreshes, bad: () => bad };
}

async function guard(s, name, work) {
  try {
    await work();
    const shown = s.errors.filter((e) => !NOISE.test(e));
    s.say(shown.length === 0, `${name}: 画面のエラーなし ${shown.slice(0, 2).join(" / ")}`);
  } catch (e) {
    s.say(false, `${name}: 途中で止まった: ${e.message.slice(0, 500)}`);
    await s.shoot(`video-stop-${name}`).catch(() => {});
  } finally {
    await s.browser.close();
  }
  return s.bad();
}

/** 画面や通信に出るまで、5 秒まで待つ */
async function until(look) {
  for (let i = 0; i < 50; i++) {
    if (await look()) return true;
    await new Promise((done) => setTimeout(done, 100));
  }
  return false;
}

/** 押す。スマホは、上に付いてくる再生画面と下のタブに隠れない高さへ送り、落ち着いてから指で押す (Drive の枠の近くは、送った直後やマウスだと枠が取る) */
async function press(loc) {
  const touch = await loc.evaluate((e) => {
    const touch = matchMedia("(pointer: coarse)").matches;
    const main = e.closest("main");
    if (main) main.scrollTop += e.getBoundingClientRect().top - (touch ? 620 : 400);
    return touch;
  });
  await loc.page().waitForTimeout(200);
  await (touch ? loc.tap() : loc.click());
}

/** 保存が返るまで待つ */
async function write(page, act) {
  const done = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/look-back/write"));
  await act();
  return (await (await done).json()).ok;
}

/** 番組・YouTube の 1 本 */
async function watch(size, as, engine) {
  const s = await session(size, as, engine);
  const { page, say, shoot, reads } = s;
  const phone = size === "sp";
  const clips = page.locator("section", { has: page.getByRole("heading", { name: "この動画のクリップ" }) });
  return guard(s, "番組", async () => {
    // YouTube: 再生中にクリップしても、止まらない・戻らない・描き直さない
    await page.goto("/watch/hinachan");
    await page.getByRole("link", { name: /見本のちゃんねるの動画/ }).click();
    await page.waitForFunction(() => window.__yt?.on);
    await page.evaluate(() => window.__yt.seekTo(80));
    const button = page.getByRole("button", { name: /でクリップ$/ });
    await page.waitForFunction(() => /1:2\d でクリップ/.test(document.body.innerText));
    const before = s.refreshes();
    await (phone ? button.tap() : button.click());
    await form(page).waitFor();
    const first = await start(page).inputValue();
    say(/^1:2\d$/.test(first), `押した時の時刻が入る (${first})`);
    await form(page).getByRole("button", { name: "始まりを 5 秒前へ" }).click();
    say(seconds(await start(page).inputValue()) === seconds(first) - 5, "−5 秒で直せる");
    // 幅が変わると欄の置き場所 (下からのシート / 画面の中) が替わる
    const box = page.viewportSize();
    await page.setViewportSize(phone ? { width: box.height, height: box.width } : { width: 390, height: 844 });
    await page.waitForTimeout(300);
    const turned = await start(page).inputValue();
    await page.setViewportSize(box);
    await page.waitForTimeout(300);
    say(seconds(turned) === seconds(first) - 5 && (await start(page).inputValue()) === turned, "スマホの向きが変わっても、直した時刻は残る");
    await form(page).getByRole("button", { name: "終わりも付ける" }).click();
    await form(page).getByRole("button", { name: "今の時刻" }).click();
    await form(page).getByRole("button", { name: "終わりを 5 秒後へ" }).click();
    await form(page).getByLabel("メモ").fill(`${s.tag} 帽子の話`);
    await shoot("video-youtube-form");
    say(await write(page, () => form(page).getByRole("button", { name: "残す" }).click()), "クリップを残せる");
    await form(page).waitFor({ state: "detached" });
    const yt = await page.evaluate(() => ({ on: window.__yt.on, at: window.__yt.at, loads: window.__yt.loads }));
    say(yt.on && yt.at > 80 && yt.loads === 1 && s.refreshes() === before, `再生は止まらず、頭へも戻らない (${yt.at.toFixed(0)} 秒)`);
    await clips.getByText(`${s.tag} 帽子の話`).waitFor();
    await shoot("video-youtube-saved");
    await page.evaluate(() => window.__yt.seekTo(200));
    await clips.getByRole("button", { name: new RegExp(`${s.tag} 帽子の話`) }).first().click();
    say(await page.evaluate((t) => Math.abs(window.__yt.at - t) < 3, seconds(first) - 5), "残したクリップを押すと、その時刻へ戻る");

    // 直す・元に戻す
    await clips.getByRole("button", { name: /のクリップを直す$/ }).last().click();
    await form(page).getByLabel("メモ").fill(`${s.tag} 直したメモ`);
    await write(page, () => form(page).getByRole("button", { name: "直す", exact: true }).click());
    await clips.getByText(`${s.tag} 直したメモ`).waitFor();
    await button.click();
    await write(page, () => form(page).getByRole("button", { name: "残す" }).click());
    await page.getByRole("button", { name: "元に戻す" }).waitFor();
    const n = await clips.getByRole("listitem").count();
    await write(page, () => page.getByRole("button", { name: "元に戻す" }).click());
    await page.waitForTimeout(200);
    say((await clips.getByRole("listitem").count()) === n - 1, "直せて、残した直後なら元に戻せる");

    // 書いている間に次の動画へ進んでも、書き始めた動画のクリップになる
    // 終わりまで見ると「見た」が付き、次へ続く (いちばん新しい動画には次が無いので、1 本前から)
    await page.getByRole("button", { name: "前の動画" }).click();
    await page.waitForFunction(() => window.__yt.id === "mihonch0002" && window.__yt.on);
    await button.click();
    await form(page).getByLabel("メモ").fill(`${s.tag} 終わりぎわ`);
    await page.evaluate(() => window.__yt.seekTo(299.5));
    await page.waitForURL("**/watch/hinachan/ytch1**", { timeout: 15_000 });
    say(await until(() => reads.some((r) => r.itemKey === "ytch2" && r.read)), "終わりまで見ると「見た」が付いて、次へ続く");
    await form(page).getByText(/のクリップです$/).waitFor();
    await write(page, () => form(page).getByRole("button", { name: "残す" }).click());
    await page.waitForTimeout(300);
    say((await clips.getByText(`${s.tag} 終わりぎわ`).count()) === 0, "次の動画へ進んでも、書き始めた動画に残る");

    // 途中で離れて、別の端末で続きから
    await page.waitForFunction(() => window.__yt.id === "mihonch0001" && window.__yt.on);
    await page.evaluate(() => window.__yt.seekTo(120));
    await page.waitForTimeout(400);
    await page.locator("[data-page-back]").evaluate((e) => e.click());
    await page.waitForURL((u) => u.pathname === "/watch/hinachan");
    const left = () => reads.findLast((r) => r.itemKey === "ytch1");
    say(await until(() => left()?.position >= 119 && !left().read), `離れた所が残る (${left()?.position} 秒)`);
    await page.waitForTimeout(900);
    await shoot("video-list");
    const other = await session(phone ? "pc" : "sp", as, engine);
    await other.page.goto("/look-back");
    const card = other.page.getByRole("link", { name: /見本のちゃんねるの動画/ });
    await card.waitFor();
    say(/2:0\d から見る/.test(await card.innerText()), "別の端末の「続きから」に、時刻つきで出る");
    await other.shoot("video-resume");
    await card.click();
    await other.page.waitForFunction(() => window.__yt);
    await other.page.waitForTimeout(300);
    say(await other.page.evaluate(() => window.__yt.at >= 119), "続きの時刻から始まる");
    await other.browser.close();

    // 絞り込み: 見た動画は「まだ見ていない」から外れる
    await page.getByRole("button", { name: "まだ見ていない" }).click();
    await page.waitForTimeout(300);
    say((await page.getByRole("link", { name: /見本のちゃんねるの前の動画/ }).count()) === 0, "見た動画は「まだ見ていない」に出ない");
    await page.goto("/watch/hinachan/ytch2");
    await page.waitForFunction(() => window.__yt);
    await page.waitForTimeout(300);
    say(await page.evaluate(() => window.__yt.at < 5), "見終わった動画は、頭から始まる");

    // R2 のコピー: 途中から始まり、クリップの時刻から開ける
    await page.goto("/watch/open?id=tv2&t=12");
    await page.waitForURL((u) => u.pathname === "/watch/tv/tv2");
    const v = page.locator("main video");
    await v.waitFor();
    await page.waitForFunction(() => document.querySelector("main video")?.currentTime >= 11.9);
    say(true, "時刻のリンクから、その時刻で開く (再生用のコピー)");
    await v.evaluate((e) => { e.muted = true; return e.play(); });
    await page.waitForTimeout(500);
    await button.click();
    say(/^0:1\d$/.test(await start(page).inputValue()), "再生用のコピーでも、押した時の時刻が入る");
    await write(page, () => form(page).getByRole("button", { name: "残す" }).click());
    say(await v.evaluate((e) => !e.paused), "クリップしても、再生は止まらない");

    // Drive: 時刻は手で。見たは手で
    await page.goto("/watch/hinaai/bangumi390");
    await page.locator("main iframe").waitFor({ state: "attached" });
    await press(page.getByRole("button", { name: "時刻を入れてクリップ" }));
    await start(page).fill("1234");
    await start(page).blur();
    say((await start(page).inputValue()) === "12:34", "「1234」と打つと 12:34 になる");
    await form(page).getByLabel("メモ").fill(`${s.tag} 入場`);
    await shoot("video-drive-form");
    await write(page, () => press(form(page).getByRole("button", { name: "残す" })));
    await press(clips.getByRole("button", { name: new RegExp(`${s.tag} 入場`) }));
    say(await until(async () => /[?&]t=754/.test(await page.locator("main iframe").getAttribute("src"))), "Drive も、クリップの時刻から出し直せる");
    await page.getByText("12:34 から出しています").waitFor(); // 1 行足されて、下がずれる
    // Drive が全画面のボタンを出さない所 (iPhone) でだけ、自前の「全画面」が出る
    const full = page.getByRole("button", { name: "全画面", exact: true });
    say((await full.count()) === (phone ? 1 : 0), "「全画面」は、iPhone と同じ条件のときだけ出る");
    if (phone) {
      await page.frameLocator("main iframe").locator("body").evaluate(() => { window.__same = true; });
      await press(full);
      const wide = await page.locator("[data-wide]").boundingBox();
      const view = page.viewportSize();
      const hit = await page.evaluate(() => [[5, 5], [5, innerHeight - 5], [innerWidth - 5, 5], [innerWidth / 2, innerHeight - 20]].every(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-wide]")));
      say(Math.abs(wide.width - view.width) < 2 && Math.abs(wide.height - view.height) < 2 && hit, "押すと、画面いっぱいに広がり、ほかの部品が上に出ない");
      await shoot("video-drive-wide");
      await page.getByRole("button", { name: "全画面を閉じる" }).tap();
      say((await page.locator("[data-wide]").count()) === 0 && (await page.frameLocator("main iframe").locator("body").evaluate(() => window.__same === true)), "閉じると元に戻り、再生画面は作り直さない");
    }
    await press(page.getByRole("button", { name: "途中で止めた時刻を残す" }));
    await page.getByLabel("止めた時刻", { exact: true }).last().fill("2010");
    await press(page.getByRole("form", { name: "止めた時刻" }).getByRole("button", { name: "残す" }));
    await page.getByText("20:10 まで見た").first().waitFor();
    await press(page.getByRole("button", { name: "見た", exact: true }));
    const drive = () => reads.filter((r) => r.itemKey === "bangumi390");
    say(await until(() => drive().length === 2 && drive()[0].position === 1210 && drive()[1].read), "止めた時刻と「見た」を手で残せる");

    // 観点の印は、観点ごと
    await press(page.locator("main").getByRole("button", { name: /^観点/ }).first());
    await write(page, () => press(page.getByRole("button", { name: phone ? /^辞典の言葉/ : /^名言/ })));
    const mark = page.getByRole("button", { name: `「${phone ? "辞典の言葉" : "名言"}」はクリップし切った` });
    say(await write(page, () => press(mark)), "「クリップし切った」を今の観点に付けられる");
    await shoot("video-drive");
    await page.locator("[data-page-back]").evaluate((e) => e.click());
    await page.waitForURL((u) => u.pathname === "/watch/hinaai");
    let rowText = "";
    const row = page.getByRole("link", { name: /前の回 390/ });
    const dot = page.getByRole("button", { name: /前の回 390.*はクリップし切った$/ });
    say(await until(async () => ((await dot.getAttribute("aria-pressed")) === "true" && [/見た/, /クリップ \d/].every((w) => w.test(rowText))) || ((rowText = await row.innerText()), false)), "一覧に戻ると、見た・クリップ・印が付いている");
    await shoot("video-hinaai");
    await press(page.getByRole("button", { name: /」は済み$/ }));
    await page.waitForTimeout(300);
    say((await row.count()) === 1 && (await page.getByRole("link", { name: /前の回 391/ }).count()) === 0, "今の観点で「済み」だけに絞れる");
    await press(row);
    await page.waitForURL("**/bangumi390**");
    say(await until(async () => (await page.getByText(/は済み\s\d \/ [12]全部/).count()) === 1), "開いた先でも、絞った並びのまま");
  });
}

/** ライブを曲ごとに */
async function live(size, as, engine) {
  const s = await session(size, as, engine);
  const { page, say, shoot, reads } = s;
  const phone = size === "sp";
  const at = () => page.locator("main video").evaluate((v) => v.currentTime);
  const seen = (l) => l.filter({ visible: true }).first();
  // 画面の準備が終わる前に押すと、何も起きない
  const openWatch = async () => {
    await page.goto("/lives/mihonlive2/watch");
    await page.waitForFunction(() => Object.keys(document.querySelector('[data-row="0-1"]') ?? {}).some((k) => k.startsWith("__reactProps")));
  };
  return guard(s, "ライブ", async () => {
    await page.goto("/lives");
    await page.getByRole("searchbox").first().waitFor();
    await shoot("video-lives");
    await openWatch();
    await page.locator('[data-row="0-1"]').click();
    await page.waitForFunction(() => document.querySelector("main video")?.currentTime > 4.5);
    await page.locator("main video").evaluate((v) => { v.currentTime = 20; });
    await page.waitForFunction(() => document.querySelector("main video").currentTime > 20.3);
    const before = s.refreshes();
    await page.getByRole("button", { name: /でクリップ$/ }).click();
    const typed = await start(page).inputValue();
    say(/^0:1[5-9]$/.test(typed), `曲の頭からの時刻が入る (${typed})`);
    await form(page).getByLabel("メモ").fill(`${s.tag} 振り付け`);
    await shoot("video-live-form");
    await write(page, () => form(page).getByRole("button", { name: "残す" }).click());
    await form(page).waitFor({ state: "detached" });
    say((await at()) > 20 && (await page.locator("main video").evaluate((v) => !v.paused)) && s.refreshes() === before, "クリップしても、再生は止まらず、頭へも戻らない");
    await seen(page.getByText(`${s.tag} 振り付け`)).waitFor();
    await shoot("video-live-saved");
    // 次の曲を見ている所から、前の曲のクリップへ
    await page.getByRole("button", { name: "次の曲" }).click();
    await page.waitForFunction(() => location.hash.includes("n=2"));
    await page.waitForTimeout(500);
    const kept = seen(page.getByRole("button", { name: new RegExp(`${s.tag} 振り付け`) }));
    await press(kept);
    await page.waitForFunction(() => location.hash.includes("n=1"));
    await page.waitForFunction((t) => Math.abs(document.querySelector("main video").currentTime - t) < 3, 4 + seconds(typed));
    say(true, "残したクリップを押すと、その曲のその時刻へ戻る");
    // 全編の中の時刻のリンク。2 曲目 (全編の 40 秒から) の中
    await page.goto("/watch/open?id=mihonvideo2&t=75");
    await page.waitForFunction(() => location.hash.includes("n=2"));
    await page.locator("main video").evaluate((v) => { v.muted = true; return v.play(); });
    await page.waitForFunction(() => document.querySelector("main video").currentTime >= 35);
    say((await at()) < 38, "時刻のリンクから、その曲のその時刻で開く");
    // 離れて戻る。開いた所からほとんど見ていなければ残さないので、少し動かす (全編の 60 秒へ)
    await page.locator("main video").evaluate((v) => { v.currentTime = 20; });
    await page.waitForTimeout(600);
    await page.getByRole("link", { name: "記事の準備画面を開く" }).evaluate((e) => e.click());
    await page.waitForURL((u) => u.pathname === "/lives/mihonlive2");
    const left = () => reads.findLast((r) => r.itemKey === "mihonvideo2");
    const kept60 = await until(() => Math.abs(left()?.position - 60) < 8);
    await openWatch();
    const resume = seen(page.getByRole("button", { name: /^続きから/ }));
    await resume.waitFor();
    say(kept60, `離れた所が残り、「${(await resume.innerText()).trim()}」が出る`);
    await resume.click();
    await page.waitForFunction(() => document.querySelector("main video").currentTime > 19);
    // 最後の曲の終わりまで
    const toEnd = async (no) => {
      await page.waitForFunction((no) => location.hash.endsWith(`n=${no}`) && document.querySelector("main video").currentTime > 3.2 && document.querySelector("main video").currentTime < 30, no);
      await page.locator("main video").evaluate((v) => { v.currentTime = 37.5; });
    };
    await press(page.locator('[data-row="0-5"]'));
    await toEnd(5);
    await page.waitForTimeout(1500);
    say(!reads.some((r) => r.itemKey === "mihonvideo2" && r.read), "最後の曲だけを押しても、「見た」にはならない");
    await press(page.locator('[data-row="0-2"]'));
    for (const no of [2, 4, 5]) await toEnd(no);
    say(await until(() => reads.some((r) => r.itemKey === "mihonvideo2" && r.read)), "続けて最後の曲まで見ると、その公演は「見た」");
    await shoot("video-live-end");
    if (phone) await seen(page.getByRole("heading", { name: /のクリップ$/ })).evaluate((e) => e.scrollIntoView());
    await page.waitForTimeout(200);
    await shoot("video-live-marks");
  });
}

/** ミーグリの定点。1 日を 1 行にまとめ、「にぃたんの所だけ」と「全体」を中で切り替える */
async function teiten(size, as, engine) {
  const s = await session(size, as, engine);
  const { page, say, shoot } = s;
  const phone = size === "sp";
  return guard(s, "ミーグリの定点", async () => {
    await page.goto("/watch/teiten");
    const row = page.getByRole("link", { name: /2026年11月8日 ミーグリの定点/ });
    await row.waitFor();
    const text = await page.locator("main").innerText();
    say(/4本/.test(text) && (await row.count()) === 1 && /にぃたんの所だけ\s1:36\s+全体\s37:40/.test(await row.innerText()), "同じ日の 2 本が 1 行になり、長さが両方出る");
    say(/2026年2月14日 ミーグリの定点/.test(text) && !/ミニライブ/.test(text) && !/teiten_|期間のミーグリ/.test(text), "題は日本語で、日付は題の数字。ミニライブは混ざらない");
    await shoot("teiten-list");
    await row.click();
    await page.waitForURL("**/watch/teiten/teitennina1**");
    const cut = (name) => page.getByRole("group", { name: "見る範囲" }).getByRole("button", { name });
    const src = (id) => page.locator(`main iframe[src*="/d/${id}/"]`).waitFor({ state: "attached" }).then(() => true);
    say((await src("teitennina1")) && (await cut(/にぃたんの所だけ/).getAttribute("aria-pressed")) === "true", "最初に流れるのは「にぃたんの所だけ」");
    const clip = async (time, memo) => {
      await press(page.getByRole("button", { name: "時刻を入れてクリップ" }));
      await start(page).fill(time);
      await form(page).getByLabel("メモ").fill(memo);
      await write(page, () => press(form(page).getByRole("button", { name: "残す" })));
      await form(page).waitFor({ state: "detached" });
    };
    await clip("12", `${s.tag} 手を振る`);
    await shoot("teiten-nina");
    await press(cut(/全体/));
    await page.waitForURL("**/watch/teiten/teitenall1**");
    say((await src("teitenall1")) && (await page.getByText(`${s.tag} 手を振る`).count()) === 0, "「全体」に切り替わり、もう一方のクリップは混ざらない");
    await clip("1234", `${s.tag} 全体の側`);
    await shoot("teiten-whole");
    await press(page.getByRole("button", { name: /途中で止めた時刻を残す|まで見た（直す）/ }));
    await page.getByLabel("止めた時刻", { exact: true }).last().fill("2010");
    await press(page.getByRole("form", { name: "止めた時刻" }).getByRole("button", { name: "残す" }));
    await page.getByText("全体 20:10 まで見た").first().waitFor();
    await row.click();
    await page.waitForTimeout(300);
    say(page.url().includes("/teitenall1"), "一覧に、どちらの続きかが出る。今の行を押しても切り替わらない");
    await press(page.locator("main").getByRole("button", { name: /^観点/ }).first());
    const viewpoint = phone ? "辞典の言葉" : "名言";
    await write(page, () => press(page.getByRole("button", { name: new RegExp(`^${viewpoint}`) })));
    const done = page.getByRole("button", { name: `「${viewpoint}」はクリップし切った` });
    await write(page, () => press(done));
    await press(cut(/にぃたんの所だけ/));
    await page.waitForURL("**/watch/teiten/teitennina1**");
    await page.getByText(`${s.tag} 手を振る`).waitFor();
    say((await done.getAttribute("aria-pressed")) === "true" && (await page.getByText(`${s.tag} 全体の側`).count()) === 0, "「し切った」はその日に 1 つ。戻るとクリップも出る");
    // 読み込み直しても、DB から同じに出る
    await page.goto("/watch/teiten");
    const dot = page.getByRole("button", { name: /11月8日.*はクリップし切った$/ });
    await dot.waitFor();
    say((await dot.getAttribute("aria-pressed")) === "true" && /クリップ ([2-9]|[1-9]\d)/.test(await row.innerText()), "一覧の 1 行に、合わせたクリップの数と印が出る");
    await shoot("teiten-list-marked");
    await write(page, () => press(dot));
    await page.goto("/watch/teiten/teitenall1");
    await done.waitFor();
    say((await done.getAttribute("aria-pressed")) === "false", "一覧で外すと、「全体」の側でも外れている");
    // 1 本だけの日には、切り替えが出ない
    await page.goto("/watch/teiten/teitenall2");
    await src("teitenall2");
    say((await page.getByRole("group", { name: "見る範囲" }).count()) === 0, "1 本だけの日には、切り替えを出さない");
    await page.goto("/look-back");
    const line = page.getByText("ミーグリの定点", { exact: true });
    await line.first().waitFor();
    await line.first().scrollIntoViewIfNeeded();
    await shoot("teiten-table");
    say(true, "「どこまで済んだか」の表に「ミーグリの定点」がある");
  });
}

/** ミニライブの全編の映像。「ライブ」から開き、「ふつうの映像」「定点カメラ」「解説付き」を切り替える。「クリップし切った」も 1 本ずつ */
async function mini(size, as, engine) {
  const s = await session(size, as, engine);
  const { page, say, shoot } = s;
  const phone = size === "sp";
  return guard(s, "ミニライブ", async () => {
    await page.goto("/lives");
    const row = page.getByRole("link", { name: /18thシングル「あおぞら」ミニライブ/ });
    await row.waitFor();
    say(/ふつうの映像・定点カメラ・解説付き/.test(await row.innerText()) && (await page.getByRole("link", { name: /17枚目シングルのミニライブ/ }).getAttribute("href")) === "/watch/minilive/teitenlive", "ライブの一覧に、どの映像があるかが出る。登録のまだ無いミニライブも並ぶ");
    await row.scrollIntoViewIfNeeded();
    await shoot("mini-lives");
    await row.click();
    await page.waitForURL("**/lives/minilive18/watch");
    const whole = page.getByRole("group", { name: "全編を見る" }).getByRole("link");
    await whole.first().waitFor();
    say((await whole.count()) === 3, "1 本のライブの画面から、3 つの映像を開ける");
    await shoot("mini-live");
    await whole.filter({ hasText: "定点カメラ" }).click();
    await page.waitForURL("**/watch/minilive/minifixed**");
    const cut = (name) => page.getByRole("group", { name: "映像" }).getByRole("button", { name });
    const src = (id) => page.locator(`main iframe[src*="/d/${id}/"]`).waitFor({ state: "attached" }).then(() => true);
    say((await src("minifixed")) && (await cut(/定点カメラ/).getAttribute("aria-pressed")) === "true", "定点カメラが流れる");
    await press(page.getByRole("button", { name: "時刻を入れてクリップ" }));
    await start(page).fill("1234");
    await form(page).getByLabel("メモ").fill(`${s.tag} 手を振る`);
    await write(page, () => press(form(page).getByRole("button", { name: "残す" })));
    await form(page).waitFor({ state: "detached" });
    await press(page.locator("main").getByRole("button", { name: /^観点/ }).first());
    const viewpoint = phone ? "辞典の言葉" : "名言";
    await write(page, () => press(page.getByRole("button", { name: new RegExp(`^${viewpoint}`) })));
    const done = page.getByRole("button", { name: `「${viewpoint}」はクリップし切った` });
    await write(page, () => press(done));
    await shoot("mini-fixed");
    await press(cut(/ふつうの映像/));
    await page.waitForURL("**/watch/minilive/minifull**");
    say((await src("minifull")) && (await done.getAttribute("aria-pressed")) === "false" && (await page.getByText(`${s.tag} 手を振る`).count()) === 0, "ふつうの映像に切り替わり、クリップも「し切った」も混ざらない");
    await shoot("mini-full");
    // 定点カメラは済みなので飛ばして、解説付きへ。その次は無い (18 枚目より新しい回が無い)
    const go = page.getByRole("button", { name: /^済みにして次へ/ });
    await write(page, () => press(go));
    await page.waitForURL("**/watch/minilive/minitalk**");
    say((await src("minitalk")) && (await cut(/解説付き/).getAttribute("aria-pressed")) === "true" && (await go.count()) === 0, "「済みにして次へ」は、同じミニライブの残りの映像を先に出す");
    await shoot("mini-talk");
    await press(cut(/ふつうの映像/));
    await page.waitForURL("**/watch/minilive/minifull**");
    await write(page, () => press(done));
    // 前の URL と、クリップの時刻のリンク
    await page.goto("/watch/teiten/minifixed?t=754");
    await page.waitForURL("**/watch/minilive/minifixed?t=754");
    say((await done.getAttribute("aria-pressed")) === "true" && (await page.getByText(`${s.tag} 手を振る`).first().isVisible()), "前の URL でも新しい場所に着き、クリップと印が残っている");
    await write(page, () => press(done));
    await page.goto("/watch/open?id=minifixed&t=754");
    await page.waitForURL("**/watch/minilive/minifixed?t=754");
    await page.goto("/watch/minilive");
    await page.waitForURL("**/lives");
    say(true, "時刻のリンクと、まとまりの URL も開く");
    await page.goto("/watch");
    await page.getByRole("navigation", { name: "番組" }).waitFor();
    say((await page.getByText("ミニライブ").count()) === 0, "「番組」には出ない");
    await page.waitForTimeout(500); // 画面の準備が終わる前に撮ると、撮影の道具が変えた所をエラーと言われる
    await shoot("mini-watch-home");
  });
}

/** トークの声と動画 */
async function talk(size, as, engine) {
  const s = await session(size, as, engine);
  const { page, say, shoot } = s;
  return guard(s, "トーク", async () => {
    await page.goto("/look-back/talk/read?ym=2026-08&day=2026-08-13");
    const li = page.locator("li[data-id]", { has: page.locator("audio") }).first();
    await li.scrollIntoViewIfNeeded();
    // 画面の準備が終わる前に押すと、何も起きない
    await page.waitForFunction(() => Object.keys(document.querySelector("li[data-id] button") ?? {}).some((k) => k.startsWith("__reactProps")), null, { timeout: 60_000 }); // 立ち上げた直後は、組み立てに時間がかかる
    await li.getByRole("button", { name: /の声を再生/ }).click();
    await li.locator("audio").evaluate((a) => { a.muted = true; });
    await page.waitForFunction(() => [...document.querySelectorAll("main audio")].some((a) => a.currentTime > 1.2));
    await li.getByRole("button", { name: /をクリップ$/ }).click();
    const t = await start(page).inputValue();
    say(/^0:0[1-4]$/.test(t), `再生していた時刻が入る (${t})`);
    await start(page).fill("12");
    await shoot("video-talk-form");
    await write(page, () => form(page).getByRole("button", { name: "残す" }).click());
    const time = li.getByRole("button", { name: "0:12" }).last();
    await time.waitFor();
    say(await li.locator("audio").evaluate((a) => !a.paused), "クリップしても、声は止まらない");
    await time.click();
    await page.waitForFunction(() => [...document.querySelectorAll("main audio")].some((a) => a.currentTime >= 12 && a.currentTime < 16));
    say(true, "残した時刻を押すと、そこから流れる");
    await shoot("video-talk-saved");
  });
}

export async function lookBackVideo(args) {
  const engine = args.includes("--webkit") ? "webkit" : "chrome";
  // 名前を渡すと、その部分だけ (watch / teiten / mini / live / talk)。無ければ全部を順に
  const named = args.filter((a) => !a.startsWith("--"));
  const bad = [];
  for (const [name, part] of Object.entries({ watch, teiten, mini, live, talk })) {
    if (named.length && !named.includes(name)) continue;
    const sizes = [() => part("pc", "admin", engine), () => part("sp", "member", engine)];
    // ライブは、CI の遅い機械で 2 つの動画を同時に流すと、再生が進まなくなることがある。1 つずつ見る
    if (name === "live") for (const run of sizes) bad.push(await run());
    else bad.push(...(await Promise.all(sizes.map((run) => run()))));
  }
  if (bad.some(Boolean)) process.exitCode = 1;
}
