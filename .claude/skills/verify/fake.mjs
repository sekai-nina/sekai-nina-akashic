// 手元の確認用の偽の外部サービス (127.0.0.1 だけで待つ)。Supabase Auth・Claude・GitHub・R2・見本の画像
// - 認証: admin@ / member@ / viewer@example.com なら、どんなパスワードでも通る (MFA 済みの扱い)。
//   JWT は本番と同じく公開鍵で確かめられる。鍵は起動のたびに作り、このプロセスの中だけに置く
// - Claude: ふぃたんのペーンと、スナップの下書き・ひとことにだけ、台本どおりに返す。ほかの AI の機能には 400 を返す
// - GitHub: 読み書きできるが、書いたものはこのプロセスの中にだけ残る (down で消える)
import { PLACE_FILE } from "./place-article.mjs";
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };

const userOf = (email) => ({
  id: createHash("md5").update(email).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5"),
  aud: "authenticated", role: "authenticated", email, app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z",
  factors: [{ id: "mihon", factor_type: "totp", status: "verified", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" }],
});

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const JWK = { ...publicKey.export({ format: "jwk" }), kid: randomUUID(), alg: "ES256", use: "sig", key_ops: ["verify"] };
const signJwt = (claims) => {
  const body = `${b64({ alg: "ES256", typ: "JWT", kid: JWK.kid })}.${b64(claims)}`;
  return `${body}.${sign("sha256", Buffer.from(body), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
};
/** 自分が署名した、期限内の JWT のメールアドレス。違えば投げる */
function emailOf(authorization) {
  const [head, claims, sig] = authorization.replace(/^Bearer /i, "").split(".");
  if (!verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))) throw new Error("署名が違う");
  const { email, exp } = JSON.parse(Buffer.from(claims, "base64url"));
  if (exp * 1000 < Date.now()) throw new Error("期限切れ");
  return email;
}

function session(email) {
  const user = userOf(email), now = Math.floor(Date.now() / 1000), exp = now + 86_400;
  const access_token = signJwt({ iss: "mihon", sub: user.id, email, aud: "authenticated", role: "authenticated", aal: "aal2", amr: [{ method: "totp", timestamp: now }], session_id: randomUUID(), iat: now, exp });
  return { access_token, token_type: "bearer", expires_in: 86_400, expires_at: exp, refresh_token: b64(email), user };
}

function auth(path, q, body, json) {
  if (path === "/auth/v1/token") {
    const email = body.refresh_token ? Buffer.from(body.refresh_token, "base64url").toString() : String(body.email ?? "");
    if (!/^(admin|member|viewer)@example\.com$/.test(email)) return json(400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
    return json(200, session(email));
  }
  if (path === "/auth/v1/user") {
    try { return json(200, userOf(emailOf(q.headers.authorization))); } catch { return json(401, { msg: "invalid" }); }
  }
  if (path === "/auth/v1/.well-known/jwks.json") return json(200, { keys: [JWK] });
  if (path === "/auth/v1/logout") return json(204);
  json(404, { msg: "見本の認証には無い" });
}

const blobSha = (s) => createHash("sha1").update(`blob ${Buffer.byteLength(s)}\0${s}`).digest("hex");
// 見本の記事 kokoa と futsuu1 は「前に送ったもの」、yukidaruma は「GitHub 側で変わったもの」(衝突) になる
const repo = { files: new Map([["item/kokoa.md", "old"], ["item/futsuu1.md", "old"], ["item/yukidaruma.md", "changed"], ["event/basho.md", PLACE_FILE], ...["event/ireru_mg", "item/ireru_it", "attribute/ireru_sn", "item/ireru_no", "event/ireru_li"].map((f) => [`${f}.md`, "old"])]), pending: [], commits: 0 };
function github(path, method, body, json) {
  if (method === "POST" && path.endsWith("/git/trees")) { repo.pending = body.tree; return json(201, { sha: "t1" }); }
  if (method === "POST" && path.endsWith("/git/commits")) return json(201, { sha: `c${++repo.commits}`.padEnd(40, "0"), html_url: "http://localhost/mihon-commit" });
  if (method === "PATCH") { for (const f of repo.pending) repo.files.set(f.path, f.content); return json(200, {}); }
  if (method !== "GET") return json(403, { message: "見本の GitHub には無い操作" });
  if (path.includes("/branches/")) return json(200, { commit: { sha: `c${repo.commits}`, commit: { tree: { sha: "t0" } } } });
  if (path.includes("/git/blobs/")) {
    const text = [...repo.files.values()].find((c) => blobSha(c) === path.split("/").pop());
    return text === undefined ? json(404, { message: "Not Found" }) : json(200, { content: Buffer.from(text).toString("base64"), encoding: "base64" });
  }
  json(200, { truncated: false, tree: [...repo.files].map(([p, c]) => ({ path: p, type: "blob", sha: blobSha(c) })) });
}

/** 頼みの言葉ごとの台本。道具は本物が動く */
// 読んでから変える頼み: [頼みの文, 読む道具, 変える道具]
const TWO_STEPS = [
  [/未選別のレポを全部却下/, ["read_reports", { collectionId: "sozairepo" }], ["set_report_status", { collectionId: "sozairepo", allOf: "undecided", status: "reject" }]],
  [/レポを採用/, ["read_reports", { collectionId: "sozairepo", status: "undecided" }], (f) => ["set_report_status", { collectionId: "sozairepo", reportIds: [f.reports[0].id], status: "keep" }]],
  [/レポの収集を消して/, ["read_reports", {}], ["prepare_report_delete", { collectionId: "sozairepo" }]],
  [/監視を止めて/, ["read_mentions", {}], ["prepare_mention_watch", { id: "kanshi1", enabled: false }]],
  [/参加にして/, ["read_songs", { q: "見本" }], ["edit_song", { ids: ["kyoku2"], participation: "member" }]],
  [/統合して/, ["read_songs", { q: "見本" }], ["prepare_song_merge", { sourceId: "kyoku2", targetId: "kyoku1" }]],
  [/口コミの分類/, ["read_testimonials", {}], ["edit_testimonial", { ids: ["kuchikomi1"], category: "relationship" }]],
  [/口コミを承認/, ["read_testimonials", {}], ["prepare_testimonial_review", { ids: ["kuchikomi1"], decision: "approved" }]],
  [/下書きをやり直/, ["list_discoveries", {}], ["prepare_discovery_retry", { assetId: "mihonblog3" }]],
  [/まで集めた/, ["read_collection_dates", {}], ["set_collection_date", { keys: ["mihonzasshi"], date: "2026-11-20" }]],
];

function reply(m) {
  const last = m.messages.at(-1).content;
  const blocks = Array.isArray(last) ? last : [{ type: "text", text: last }];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const result = blocks.find((b) => b.type === "tool_result");
  const found = result ? (typeof result.content === "string" ? result.content : JSON.stringify(result.content ?? "")) : "";
  const ask = (text.match(/<request>([\s\S]*?)<\/request>/g) ?? []).at(-1) ?? "";
  // 道具の結果のあとも、元の頼みと画面の記事を見られるように
  const all = JSON.stringify(m.messages.filter((x) => x.role === "user"));
  const asked = (all.match(/<request>([\s\S]*?)<\/request>/g) ?? []).at(-1) ?? "";
  const onScreen = all.match(/\\"shortId\\":\\"([^"\\]+)\\"/)?.[1];

  if (/ひとこと/.test(asked)) {
    if (!result) return { tools: [["read_article", { shortId: onScreen }]] };
    if (!result.is_error && !found.includes('"changed"')) return { tools: [["set_article_hitokoto", { shortId: onScreen, hitokoto: asked.match(/「([^」]+)」に/)?.[1] ?? "餅巾着がいちばん好き" }]] };
  }
  const two = TWO_STEPS.find(([re]) => re.test(asked));
  if (two && !result) return { tools: [two[1]] };
  if (two && !result.is_error && m.messages.at(-2).content.some?.((b) => b.name === two[1][0])) return { tools: [typeof two[2] === "function" ? two[2](JSON.parse(found)) : two[2]] };

  if (m.tools?.some((t) => t.name === "propose_edits")) {
    if (!result) return { tools: [["read_asset", { id: "mihonblog1" }]] };
    if (result.is_error) return { text: `できませんでした。${found.slice(0, 200)}` };
    return { tools: [["propose_edits", { reply: "ブログに帽子の話がありました。値段は見つかりませんでした。", edits: [
      { after: 0, text: "坂井新奈がもらった赤い帽子^[asset:mihonblog1]" },
      { after: 0, text: "- 値段は 3,000 円" },
    ], ...(/スナップ/.test(asked) ? { meta: { tags: ["見本タグ"], hitokoto: "赤い帽子をもらった" } } : {}) }]] };
  }
  // 聖地を記事に足す: 探す → つなぐ → カードの行き先を伝える
  if (result && !result.is_error && /聖地|場所/.test(asked) && found.includes('"onSite"')) {
    const studio = all.match(/\\"article\\":\{\\"shortId\\":\\"(\w+)\\"/)?.[1];
    const dossierId = all.match(/\bkikaku_\w+/)?.[0];
    return { tools: [["link_place", { placeId: JSON.parse(found).items[0].id, ...(studio ? { articleId: studio } : { dossierId }) }]] };
  }
  // 話ごとの道具: 読んでから変える
  if (result && !result.is_error && found.includes('"scenes"')) {
    if (/切り出し/.test(asked)) return { tools: [["prepare_video_scenes", { assetIds: ["mihonvideo2"], start: 80, end: 105 }]] };
    if (/写っていない/.test(asked)) return { tools: [["set_scene_clip_absent", { clipIds: [JSON.parse(found).scenes[1].clipId], absent: true }]] };
    return { text: `場面は ${JSON.parse(found).total} つです。` };
  }
  if (result && !result.is_error && found.includes('"chosen"')) {
    const w = JSON.parse(found);
    if (/使用例/.test(asked)) return { tools: [["change_dictionary_examples", { id: w.id, remove: [w.chosen[0].exampleId] }]] };
    return { tools: [["edit_dictionary_links", { id: w.id, word: asked.match(/「([^」]+)」に/)[1] }]] };
  }
  if (result && !result.is_error && found.includes('"listRow"')) {
    const row = JSON.parse(found).items[0];
    if (/出演一覧/.test(asked)) return { tools: [["prepare_list_row", { show: "hinaai", assetId: row.videos[0].assetId, gendou: true }]] };
    return { tools: [["set_progress", { what: "hinaai", keys: [row.key], target: "articles", status: "done" }]] };
  }
  if (result && !result.is_error && found.includes('"performances"') && /セトリ|セットリスト/.test(asked)) return { tools: [["set_live_setlist", { liveId: "mihonlive", performanceId: "kouen1", from: "edit", edit: [{ no: 2, participated: true }] }]] };
  if (result && found.includes('"mapCard"')) return { text: `つなぎました。${JSON.parse(found).mapCard}。` };
  if (result) {
    if (result.is_error) return { text: `できませんでした。${found.slice(0, 200)}` };
    if (found.includes("cardShown")) return { text: "確認カードを出しました。中身を見て、よければボタンを押してください。" };
    if (found.includes('"items"') && /出典に/.test(asked)) return { tools: [["add_article_sources", { shortId: onScreen, assetIds: [found.match(/\bmihonphoto\d+\b/)[0]] }]] };
    if (found.includes('"items"')) return { text: `見つかりました。\n${[...new Set(found.match(/\b(?:mihon(?:photo|blog)|sozai[a-z]+|bangumi)\d+\b/g) ?? [])].slice(0, 3).map((i) => `[[asset:${i}]]`).join("\n")}` };
    if (found.includes('"waiting"') && /短く/.test(asked)) {
      const [t] = JSON.parse(found).waiting;
      return { tools: [["prepare_tweet_change", { shortId: t.shortId, action: "edit", text: `新しい記事です。\n${t.text.match(/https?:\S+/)[0]}` }]] };
    }
    if (found.includes('"waiting"')) return { text: `順番待ちは ${JSON.parse(found).waiting.length} 件です。` };
    if (found.includes('"non_public"')) {
      const p = JSON.parse(found);
      const ids = (list) => list.filter((a) => /トークと同じ文|直した/.test(a.title)).map((a) => a.shortId);
      return { tools: [["prepare_push", { publish: ids(p.non_public), update: ids(p.update) }]] };
    }
    return { text: "しました。" };
  }
  if (/レポを.*集めて/.test(ask)) return { tools: [["prepare_report_fetch", { tags: ["坂井新奈"], startDate: "2026-11-01", endDate: "2026-11-02" }]] };
  if (/監視して/.test(ask)) return { tools: [["prepare_mention_watch", { query: "にいなちゃん" }]] };
  if (/言及を今すぐ/.test(ask)) return { tools: [["prepare_mention_run", {}]] };
  if (/発見を足して/.test(ask)) return { tools: [["prepare_discovery_review", { assetId: "mihonblog1", action: "confirm", adds: [{ heading: "ココアは二回まぜる", excerpt: "ココアは二回まぜるとおいしいです。", isFood: true, ingredients: ["ココア"], confidence: "certain" }] }]] };
  if (/お知らせを.*時に公開/.test(ask)) return { tools: [["prepare_announcement_publish", { id: "oshirase1", publish: true, at: "2099-01-05T12:00" }]] };
  if (/場面|切り出し/.test(ask)) return { tools: [["read_video_scenes", { assetId: "mihonvideo2" }]] };
  const mg = text.match(/"(?:viewingMeetGreet|meetGreet)":\{"id":"([^"]+)"/)?.[1];
  const live = text.match(/"(?:viewingLive|live)":\{"id":"([^"]+)"/)?.[1];
  if (/(?:回|ライブ|ミーグリ)の記事を/.test(ask)) return { tools: [["prepare_event_article", mg ? { meetGreetId: mg } : { liveId: live }]] };
  if (/登録を消して/.test(ask)) return { tools: [["prepare_event_delete", mg ? { meetGreetId: mg } : { liveId: live }]] };
  if (/ミーグリを登録/.test(ask)) return { tools: [["save_meetgreet", { date: "2026-10-05", format: "online", single: "見本のシングル" }]] };
  if (mg && /会場/.test(ask)) return { tools: [["save_meetgreet", { id: mg, venue: "見本メッセ" }]] };
  if (live && /公演を足/.test(ask)) return { tools: [["save_live", { id: live, addPerformances: [{ date: "2026-11-05", venue: "見本ホール" }] }]] };
  if (live && /セトリ/.test(ask)) return { tools: [["read_lives", { id: live }]] };
  if (/回はどれ/.test(ask)) return { tools: [["search_assets", { inTitle: "ひなあい", q: "みほん" }], ["search_captions", { q: "みほん/見本" }]] };
  if (/ひなあい|出演一覧/.test(ask)) return { tools: [["read_progress", { what: "hinaai" }]] };
  const viewed = (key) => text.match(new RegExp(`"${key}":\\{"id":"([^"]+)"`))?.[1];
  if (/候補の/.test(ask)) return { tools: [["set_dictionary_candidates", { words: ["ほわほわココア"], status: "later" }]] };
  if (viewed("viewingDictionaryWord")) return { tools: [["read_dictionary_word", { id: viewed("viewingDictionaryWord") }]] };
  if (viewed("viewingPlace") && /別名/.test(ask)) return { tools: [["edit_place_aliases", { placeId: "cafe", add: ["みほんカフェ"] }]] };
  // サイトに出すもの
  const viewing = (key) => text.match(new RegExp(`"${key}":\\{"id":"([^"]+)"`))?.[1];
  const blog = viewing("viewingAsset");
  if (/サイトを/.test(ask)) return { tools: [["prepare_site_rebuild", {}]] };
  if (/発見/.test(ask) && blog) {
    const action = /取り消/.test(ask) ? "restore" : /棄却/.test(ask) ? "reject" : "confirm";
    return { tools: [["prepare_discovery_review", { assetId: blog, action, ...(/直/.test(ask) ? { changes: [{ index: 1, ingredients: ["プリン", "黒蜜"] }, { index: 2, remove: true }] } : {}) }]] };
  }
  if (/乳製品/.test(ask)) return { tools: [["prepare_food_change", { name: "プリン", category: "dairy" }]] };
  const news = viewing("viewingAnnouncement");
  if (/お知らせ/.test(ask) && !news) return { tools: [["save_announcement", { title: "見本の新しいお知らせ", kind: "feature" }]] };
  if (news && /公開/.test(ask)) return { tools: [["prepare_announcement_publish", { id: news, publish: !/非公開/.test(ask) }]] };
  if (news && /消して/.test(ask)) return { tools: [["prepare_announcement_delete", { id: news }]] };
  if (news) return { tools: [["save_announcement", { id: news, body: "ふぃたんが直した見本の本文です。" }]] };
  const kinenbi = viewing("viewingAnniversary");
  if (kinenbi && /消して/.test(ask)) return { tools: [["prepare_anniversary_delete", { id: kinenbi }]] };
  if (/記念日/.test(ask)) return { tools: [["prepare_anniversary", kinenbi ? { id: kinenbi, date: "2024-11-17" } : { date: "2026-11-16", title: "見本の計測の日" }]] };
  // 企画そのものへの頼み。作業台と素材の整理のどちらでも
  const kikaku = /企画/.test(ask) && text.match(/\bkikaku_\w+/)?.[0];
  if (kikaku && /題名/.test(ask)) return { tools: [["edit_dossier", { dossierId: kikaku, title: "見本の新しい企画名" }]] };
  if (kikaku && /並べ替え/.test(ask)) return { tools: [["reorder_dossier", { dossierId: kikaku, by: "date_desc" }]] };
  if (kikaku && /見られるように|だけにして/.test(ask)) return { tools: [["set_dossier_sharing", { dossierId: kikaku, view: /だけ/.test(ask) ? "private" : "clearance" }]] };
  if (kikaku && /機密/.test(ask)) return { tools: [["prepare_dossier_classification", { dossierId: kikaku, level: /公開/.test(ask) ? "public" : "confidential" }]] };
  if (kikaku && /https?:/.test(ask)) return { tools: [["add_dossier_link", { dossierId: kikaku, url: ask.match(/https?:[^\s<]+/)[0], title: "見本のページ" }]] };
  if (kikaku && /企画を消して/.test(ask)) return { tools: [["prepare_dossier_delete", { dossierId: kikaku }]] };
  const shortId = text.match(/"shortId":"([^"]+)"/)?.[1];
  const photos = [...new Set(text.match(/\bmihon(?:photo|blog)\d+\b/g) ?? [])];
  if (/OCR|文字起こし/.test(ask) && photos.length) return { tools: [["prepare_text_recognition", { assetIds: photos }]] };
  if (/機密/.test(ask) && photos.length) return { tools: [["prepare_asset_classification", { assetIds: photos, level: /公開/.test(ask) ? "public" : "confidential" }]] };
  if (/出ていない/.test(ask) && photos.length) return { tools: [["set_nina_appearance", { assetIds: photos, state: "absent" }]] };
  if (/題名/.test(ask) && photos.length) return { tools: [["edit_asset", { assetIds: photos.slice(0, 1), title: "見本の新しい題名" }]] };
  if (/素材を消して/.test(ask) && photos.length) return { tools: [["prepare_asset_delete", { assetIds: photos }]] };
  const clips = [...new Set(text.match(/\bclip\d+\b/g) ?? [])];
  if (/クリップ|これ/.test(ask) && clips.length) {
    if (/消して/.test(ask)) return { tools: [["prepare_clip_delete", { clipIds: clips }]] };
    if (/企画/.test(ask)) return { tools: [["move_clips", { clipIds: clips, newTitle: "見本の新しい企画" }]] };
  }
  if (/告知/.test(ask)) return { tools: [["list_article_tweets", {}]] };
  if (/確認済み/.test(ask) && shortId) return { tools: [["prepare_article_review", { shortId }]] };
  if (/出典に/.test(ask) && shortId) return { tools: [["search_assets", { q: "見本の写真" }]] };
  if (/まとめて push/.test(ask)) return { tools: [["list_articles_to_push", {}]] };
  if (/公開/.test(ask) && shortId) return { tools: [["prepare_push", { publish: [shortId] }]] };
  if (/隠/.test(ask) && shortId) return { tools: [["prepare_hide", { shortId }]] };
  if (/辞典に/.test(ask)) return { tools: [["add_dictionary_word", { word: "ぽわんぽわん", meaning: "ふわふわした気持ちのこと。" }]] };
  if (/(?:聖地|場所).*(?:追加|入れて|載せて)/.test(ask)) return { tools: [["search_places", { q: "" }]] };
  if (/トークを探して/.test(ask)) return { tools: [["search_assets", { q: "坂井新奈トーク 2026.11.10" }]] };
  if (/探して|見せて/.test(ask)) return { tools: [["search_assets", { q: "見本" }]] };
  return { text: "見本の返事です。「見本の写真を探して」「この記事を公開して」「『ぽわんぽわん』を辞典に入れて」に答えます。" };
}

async function claude(m, r, json) {
  // スナップのひとこと (書き直し・下書きと同じ返事)
  const fields = m.output_config?.format?.schema?.properties;
  if (!m.stream && fields?.hitokoto) {
    const value = fields.body
      ? { body: "坂井新奈の好きなおでんの具についてまとめる。\n\n- 一番は餅巾着^[1]\n- 大根も好き^[1]", tags: ["見本タグ"], title: null, date: null, dateDisplay: null, hitokoto: "一番は餅巾着" }
      : { evidence: "- 一番は餅巾着", hitokoto: "餅巾着がいちばん好き", concern: "" };
    await wait(800);
    return json(200, { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: m.model, content: [{ type: "text", text: JSON.stringify(value) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 80 } });
  }
  if (!m.stream || !m.tools?.some((t) => t.name === "search_assets")) return json(400, { type: "error", error: { type: "invalid_request_error", message: "見本の AI は、ふぃたんのペーンにだけ答えます" } });
  const out = reply(m);
  await wait(500);
  r.writeHead(200, { "content-type": "text/event-stream" });
  const s = (o) => r.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
  s({ type: "message_start", message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: m.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } });
  if (out.text) {
    s({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    for (const c of out.text.match(/[\s\S]{1,12}/g)) { s({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: c } }); await wait(30); }
    s({ type: "content_block_stop", index: 0 });
  }
  (out.tools ?? []).forEach(([name, input], index) => {
    s({ type: "content_block_start", index, content_block: { type: "tool_use", id: `tu_${randomUUID()}`, name, input: {} } });
    s({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
    s({ type: "content_block_stop", index });
  });
  s({ type: "message_delta", delta: { stop_reason: out.tools ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 80 } });
  s({ type: "message_stop" });
  r.end();
}

const svg = (n) => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="${n % 3 ? 800 : 400}"><rect width="100%" height="100%" fill="hsl(${(n * 47) % 360} 60% 75%)"/><text x="50%" y="50%" font-size="90" text-anchor="middle" font-family="sans-serif">見本 ${n}</text></svg>`;

/** 見本の写真 (写真として読める PNG。上から下へ色が変わる)。記事に入れる画像の写しを作る所で使う */
const png = (n) => {
  const [w, h] = [900, 600];
  const rows = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from([(n * 83) % 256, (y * 255) / h, 200]))])));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length), body.copy(out, 4), out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w), head.writeUInt32BE(h, 4), head.set([8, 2], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
};

/** 見本のコマ。服の色だけが衣装ごとに違う人形 */
const frameSvg = (n, full) => {
  const doll = `<circle cx="100" cy="45" r="22" fill="#f3d3bd"/><path d="M60 80h80l25 130H35z" fill="hsl(${Math.floor(n / 10) * 67} 55% 60%)"/><path d="M75 210v70M125 210v70" stroke="#f3d3bd" stroke-width="14"/><text x="100" y="150" font-size="26" text-anchor="middle" font-family="sans-serif">${n}</text>`;
  return full
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 533 300" width="1920" height="1080"><rect width="533" height="300" fill="#334"/><g transform="translate(167 0)">${doll}</g></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300" width="660" height="990"><rect width="200" height="300" fill="#334"/>${doll}</svg>`;
};

/** 見本の曲の動画。40 秒の、秒数の出る色の帯と小さい音。早送りできるように、範囲の頼みにも答える。ffmpeg は依存に入っているものを使う (CI には無いため) */
let songBytes;
function sendVideo(q, r) {
  if (!songBytes) {
    const dir = mkdtempSync(join(tmpdir(), "akashic-mihon-"));
    spawnSync(createRequire(import.meta.url)("ffmpeg-static"), ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=640x360:r=15:d=40", "-f", "lavfi", "-i", "sine=f=330:d=40", "-af", "volume=0.05", "-pix_fmt", "yuv420p", "-g", "15", "-shortest", "-movflags", "+faststart", join(dir, "song.mp4")]);
    songBytes = existsSync(join(dir, "song.mp4")) ? readFileSync(join(dir, "song.mp4")) : null;
    rmSync(dir, { recursive: true });
  }
  if (!songBytes) return r.writeHead(404).end();
  const all = songBytes;
  const m = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? "");
  const [a, z] = m ? [Number(m[1]), Math.min(m[2] ? Number(m[2]) : Infinity, all.length - 1)] : [0, all.length - 1];
  // 保存用の URL は、R2 と同じように、頼まれた Content-Disposition を付けて返す
  const save = new URL(q.url, "http://x").searchParams.get("response-content-disposition");
  r.writeHead(m ? 206 : 200, { ...(save && { "content-disposition": save }), "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": z - a + 1, ...(m && { "content-range": `bytes ${a}-${z}/${all.length}` }), ...CORS });
  r.end(all.subarray(a, z + 1));
}

/** 偽の R2。置いた画像はこのプロセスの中だけに残る */
const objects = new Map();
async function r2(path, q, r) {
  if (q.method === "PUT") {
    const chunks = [];
    for await (const c of q) chunks.push(c);
    objects.set(path, { type: q.headers["content-type"], bytes: Buffer.concat(chunks) });
    return r.writeHead(200, { etag: '"mihon"' }).end();
  }
  if (q.method === "DELETE") return objects.delete(path), r.writeHead(204).end();
  // 見本のライブ映像のコマ (seed.ts)。名前の「<番号>-crop / -full」から絵を作る
  const frame = path.match(/\/live-frames\/mihon\/(\d+)-(crop|thumb|full)\.webp$/);
  if (frame) return r.writeHead(200, { "content-type": "image/svg+xml", ...CORS }).end(frameSvg(Number(frame[1]), frame[2] === "full"));
  const thumb = path.match(/\/live-thumbs\/mihon\/(\d+)\.webp$/);
  if (thumb) return r.writeHead(200, { "content-type": "image/svg+xml", ...CORS }).end(frameSvg(Number(thumb[1]), true));
  if (/\/(live-songs|talks|videos)\/mihon\/\w+\.mp4$/.test(path)) return q.method === "HEAD" ? r.writeHead(200, { "content-length": 900_000 }).end() : sendVideo(q, r);
  const o = objects.get(path);
  return o ? r.writeHead(200, { "content-type": o.type, ...CORS }).end(o.bytes) : r.writeHead(404).end();
}

http.createServer(async (q, r) => {
  if (q.url.startsWith("/r2/")) return r2(q.url.split("?")[0], q, r);
  let raw = "";
  for await (const c of q) raw += c;
  const path = q.url.split("?")[0];
  console.log(q.method, path);
  const json = (status, o) => { r.writeHead(status, { "content-type": "application/json", ...CORS }); r.end(o === undefined ? undefined : JSON.stringify(o)); };
  try {
    if (q.method === "OPTIONS") return json(204);
    const body = raw ? JSON.parse(raw) : {};
    if (path.startsWith("/auth/v1/")) return auth(path, q, body, json);
    if (path.startsWith("/github/")) return github(path, q.method, body, json);
    if (path === "/v1/messages") return await claude(body, r, json);
    const img = path.match(/^\/img\/(\d+)\.svg$/);
    if (img) { r.writeHead(200, { "content-type": "image/svg+xml", ...CORS }); return r.end(svg(Number(img[1]))); }
    const photo = path.match(/^\/img\/(\d+)\.png$/);
    if (photo) { r.writeHead(200, { "content-type": "image/png", ...CORS }); return r.end(png(Number(photo[1]))); }
    json(404, {});
  } catch (e) {
    console.error(e);
    if (r.headersSent) r.end(); else json(500, { message: String(e) });
  }
}).listen(Number(process.argv[2]), "127.0.0.1");
