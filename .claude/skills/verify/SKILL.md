---
name: verify
description: 画面の動作確認の手順。使い捨てのローカル DB と見本データでアプリを立ち上げ、ログインし、PC とスマホ幅の画像を撮って見て、片付けるまで。本番には触らない。「画面を確認して」「動かして見せて」「スクショ撮って」のとき、UI に届く変更を PR に出す前に使う。
---

# Verify

変えた画面を、自分で開いて、撮って、見る。本番の DB にも、外のサービスにもつながらない。

## 1. 立ち上げる (約 10 秒)

```bash
pnpm install && pnpm db:generate          # この worktree で初めてのとき・schema を変えたとき
node .claude/skills/verify/verify.mjs up
```

1 行目は、迷ったら実行してよい (済んでいれば数秒。「Ignored build scripts」の警告は無視)。

最後に、画面の URL・DB・ログ・画像の置き場所が出る。あとから見るには `status`。ポートは空いている所を自動で選ぶので、ほかの作業とぶつからない。コードを直すと、立てたまま画面に反映される。

`pnpm dev` は使わない。`.env` は本番の DB を指していて、画面での保存が本番に書かれる。

`up` がすること:

- `postgres:17-alpine` を 1 つ立て、本番と同じ表と RLS (`src/test/rls-db.ts`) と見本データを入れる
- `.env` の仲間と `.env.example` に名前のある変数を全部空にして、ローカルの値だけで `next dev` を動かす
- ログイン・Claude・GitHub は偽物が答える (`fake.mjs`)。ログインの確認は本番と同じコードが動く (偽物が、起動のたびに作る鍵で JWT に署名し、公開鍵を返す)。外への通信は止め、`next.log` に「外への通信を止めた」と出す (`registry.npmjs.org` は Next 自身の通信なので無視)

つながっている先は `status` の「DB 127.0.0.1」と「ユーザー: 見本 …」で分かる。画面では、「すべてのページ」(スマホは「メニュー」) の一番下の名前が「見本 admin」。

## 2. 撮る

```bash
node .claude/skills/verify/verify.mjs shot '/search?q=見本' /studio/kikaku_item /gallery
node .claude/skills/verify/verify.mjs shot --as viewer --only pc /gallery /studio/kikaku_none
```

ログインは自動。PC (1440×900) とスマホ幅 (390×844) を撮り、1 枚ずつ結果を出す。初めて開く画面は組み立てに数秒かかる。

- `○` でも、**画像を必ず開いて見る**。`△` は、画面のエラー・失敗した通信・見つからない画面・横のはみ出しの理由が付く。権限で別の画面へ移るのが正しいこともあるので、3 章の表と照らす
- `--as` は `admin` (既定・restricted) / `member` (internal) / `viewer` (public)。権限や機密に関わる変更は、3 人とも見る
- 撮るのは見えている範囲だけ。下のほうは、次の操作のスクリプトでスクロールして撮る

### スマホで横にはみ出さないか

```bash
node .claude/skills/verify/verify.mjs sideways /search /studio/kikaku_item
```

4 つの幅で、画面の端を越えた要素と、指で横に動く入れ物を探す。見た目を変えた画面は必ず通す (決まりと直し方は `docs/mobile-width.md`)。

### 押したあとに位置が飛ばないか・「保存中…」のまま止まらないか

```bash
node .claude/skills/verify/verify.mjs down
node .claude/skills/verify/verify.mjs up --prod        # 本番と同じ組み立て (next build → next start)。1〜2 分
node .claude/skills/verify/verify.mjs after-save       # --webkit で iPhone と同じ種類のブラウザー
```

長いブログ (`nagaiblog`) で、クリップを作る・消す、「クリップし切った」を付ける・外す、通信の失敗を押し、位置・骨組み・終わるまでの時間を見る。**この 2 つの不具合は `next dev` では出ない** (`docs/performance.md` の 7)。Next の版を上げたとき・保存のあとの描き直しを変えたときに通す。`--prod` ではコードを直しても画面に反映されないので、直したら `down` → `up --prod`。

### クリップのメモと、付いてくる右の欄

```bash
node .claude/skills/verify/verify.mjs clip-memo        # --webkit で iPhone と同じ種類のブラウザー
```

`/assets/memoblog` で、色に乗せる・触れる・Tab で移るとメモが出て、離れる・外を触る・Esc で消えるか、記事に引用済みの下線と「引用済み」の知らせが出るか、右の欄が付いてきて一番下まで届くかを見る。`next dev` のままでよい。

### 見返す画面

```bash
node .claude/skills/verify/verify.mjs look-back        # --webkit で iPhone と同じ種類のブラウザー
```

PC (admin) とスマホ (member) で、観点を選ぶ・印を付ける・前後に動く・途中で離れて続きから・その場でクリップして元に戻す・絞り込みを押し、観点を足す・直す・使わなくするも見る。「どこまで済んだか」の表・一覧の丸・「済みにして次へ」も見る（`table` を付けると、その部分だけ）。雑誌・ラジオ・Instagram は `more`（付けた印とクリップは自分で戻すので、続けて動かせる）。トークは、送った日が読んだになる・飛び越した日にはならない・声と動画・まとめたクリップ・次の月へ、も見る。印とクリップが変わるので、もう一度きれいに見たいときは `down` → `up`。

```bash
node .claude/skills/verify/verify.mjs look-back-video        # --webkit も。watch / teiten / mini / live / talk を付けると、その部分だけ
```

番組・ライブ・トークの声で、再生しながらクリップしても止まらない・戻らないこと、時刻の直し、その時刻へ戻る、続きから、見た、観点の印、絞り込みを押す。YouTube と Drive の再生画面は偽物。やり直すときは `down` → `up` (印が残っていると、押して外してしまう)。

### 押す・書くところまで見るとき

スクリプトを `status` に出る置き場所 (リポジトリの外) に書き、**別のコマンドで、実際のパスを書いて**動かす。

```js
// /tmp/akashic-verify/<ID>/try.mjs
import { open } from "<この worktree の絶対パス>/.claude/skills/verify/browser.mjs";
const { page, errors, shoot, ask, browser } = await open({ size: "pc", as: "admin" });
try {
  await page.goto("/articles/kiji");
  await ask("この記事を公開して"); // ふぃたんのペーンに頼み、返事が終わるまで待つ
  console.log(await shoot("publish-card"), errors);
} finally {
  await browser.close();
}
```

`page` は Playwright の Page。作業台と記事の本文の欄は textarea ではないので、`page.getByRole("textbox", { name: "本文", exact: true })` で探し、`page.keyboard.type()` で打つ。箇条書きの行末で改行すると、次の行の `- ` は自動で入る。

## 3. 見る

どの画面でも: 変えたはずのことが出ているか、文字の折り返し・見切れ・重なり、空の表示や読み込み中のままになっていないか。

| 画面 | パス | 見る点 |
|---|---|---|
| 検索 | `/search?q=見本` | admin は 35 件。member には「見本の機密の写真」「見本の限定の写真」が出ない |
| 検索の結果の見え方 | `/search?kind=image,video` | 初めは写真の中。「小・中・大」を押すとその場で並びが変わり、検索し直さない。途中まで送って押しても、見ていた件が残る。写真を開いて戻っても、読み込み直しても、選んだ大きさのまま。「一覧」も次に開いたときに残る |
| 動画 | `/watch` `/watch/hinaai` `/watch/hinachan` `/watch/hinaai/bangumi400` `/watch/official/ytgone` | 新しい回 3 本と、まとまりごとに 2 本。member のまだまだは #400（admin は機密の #401）。トーク・「見本のゲームのSHOWROOM」・30 秒の hinatazaka46 は出ない。再生の画面は、右（スマホは下）の一覧で切り替えると URL も変わり、「前に開いた回」に残る。`ytgone` は「YouTube で開く」。`/watch/mv/ytmvsaved` は、YouTube でなく保存した版 (Drive) を流し、題の下に案内と YouTube へのリンクが出る。外への通信を止めているので、再生画面の中は空 |
| 動画のページに入れる | `/assets/mihonradio` の「動画のページ」 | 「外番組」を押すと入り、「動画のページで見る」が出る。もう一度押すと外れる。viewer には出ない |
| 作業台の一覧 | `/studio` | 企画のカード、上のタブ |
| 入れていない素材 | `/studio?filter=pending` → `/studio/ireru_mg` `ireru_it` `ireru_sn` `ireru_no` | カードに素材の名前とボタン。企画を開くと、本文の上に帯。「入れない」はすぐ保存され、その場と「AI・準備」で戻せる。`mg` は「記事に入れる」で行が足され、「サイトに出す」が出る。`it` は行だけ足し、抜粋とメモは見ながら書く。`sn` は AI を使う (押す前に費用が出る。偽の AI では案まで出ない)。`no` は帯の中で種類を選ぶ。`ireru_li` (ライブ) は「直したセトリ・衣装も一緒に入る」と確かめてから保存する |
| 白紙から書く | `/studio/new` (入口は `/studio` と `/articles` の「記事を書く」) | 開くとすぐ本文に打てる。題が空のまま「保存」すると、題へ移って知らせる。保存すると作業台に移り、PC では素材と設定の欄が隠れていて、上の「素材」「設定」で出る。「公開する」は、保存してから確認を出す。viewer には入口が無い |
| 本文の画像 | `/studio/kikaku_gazou` (`/studio/new` でも) の「画像」 | 「端末から」で写真を選ぶと、カーソルの所に絵のカードが入る。「素材から」には、入れられる写真 2 枚と、トーク・限定の理由つきで選べない 2 枚。保存して「公開する」を押すと、端末の写真は「自分で撮った・作った / 引用」を選ぶまで押せない。置き場は偽の R2 |
| 作業台 (記事の前) | `/studio/kikaku_<種類>`。種類は `item` `outing` `quote_blog` `quote_situational` `attribute` `meetgreet` `live` `column` | 種類ごとの案内の行と、灰色の行の値。案内の文が本文に入らない。書くと行が消える (章は `## 見出し` だけで、冒頭と箇条書きは出典 `^[1]` も付けて)。スマホは下のタブ 3 つ |
| 作業台 (記事あり) | `/studio/kikaku_kiji` | 本文・出典・「公開する」の帯 |
| 作業台の素材の一覧 | `/studio/kikaku_sozai` (種類ひととおり) `/studio/kikaku_ooi` (40 件) | カードで中身が読めるか。スマホは下のタブの「素材」。member には「機密の本文」が出ない |
| スケッチ | `/studio/kikaku_meetgreet` `/studio/kikaku_live` の「スケッチ」、`/meetgreets/mihonmg2` (企画に画像が無い回) `/lives/mihonlive` | 「手元の絵をスケッチにする」で絵を入れると、確定して候補の一覧に「手元の絵」と出る。2 枚目は候補に足すだけで、確定は変わらない。置き場は偽の R2。AI で作るのは試せない。`kikaku_meetgreet` は写真 6 枚。押すと青い枠・白いすき間・青い丸のチェックになり、「選択中 N」が上に残る |
| 映像の衣装のコマ | `/lives/mihonlive/frames` (入口は `/lives/mihonlive` と `/studio/kikaku_live?tab=sketch`) | 衣装 3 着・7 枚と、自信のない 1 枚 (閉じた欄)。「参照に入れる」で作業台のスケッチへ移り、入れたコマが選ばれている。企画に写真が無くても「候補を生成」が押せる (AI は試せない)。viewer には入口も出ない。コマの絵は偽の R2 が作る |
| 衣装ごとの絵と曲 | `/studio/kikaku_live2?tab=sketch` (`&outfit=isho2` で 1 着を選んだ状態) `/lives/mihonlive2`。作る所は `/studio/kikaku_live?tab=sketch` | 衣装 3 着で「1 / 3 着が済み」。選ぶと青い枠、下に絵と曲。曲を直すと「まだ保存していない」が出て、「これで合っている」で「曲」が済みになる。衣装 3 だけ「消す」が出る。「記事に絵を出さない」にチェックを入れると、描く所が消えて見出しの欄が出て、曲だけで済みになる。`kikaku_live` で「衣装の一覧を作る」を押すと、コマから 3 着と曲の下書きができる。viewer には横長の 1 枚の欄だけ |
| 記事のセットリストの下見 | `/studio/kikaku_live2` で「記事を組み立てる」→「この内容で作る」 | 最初の章の手前に、曲と衣装の絵が点線の枠で出る。編集タブでは 1 行。「曲を直す」で 11/4 のセンターを変えて保存すると、下に「記事に入れる」が出て、差分を追記すると消える |
| ライブを曲ごとに見返す | `/lives` `/lives/mihonlive2/watch` (動画あり) `/lives/mihonlive/watch` (動画なし・4 日の曲順が空) | 開いただけでは動画を読まない。曲を押すと再生し、終わると次へ。2 曲目は「曲の前から」が出る。2 曲目の「聞いて直す」で頭と終わりを 1 秒ずつ動かして保存でき、「要確認」が消える。「保存 1 MB」でダウンロードが始まり、再生は止まらない (WebKit は道具の都合で動画の画面に移る。Chrome で見る)。一覧で「アンコールの」を探して ▶ を押すと、その曲から始まる。member は「動画なし」の曲が 1 つ。見本データは viewer に出ない。動画は偽の R2 が ffmpeg で作る 40 秒のもの |
| ライブの絵 | `/lives` `/lives/mihonlive2/watch` | 「衣装のあるライブ」は人形の絵、「見本のライブ」は日付だけの無地の枠。1 本の画面では曲の行の左に小さい絵が出て、絵の無い曲も曲名の頭がそろう。「一覧の絵を替える」で別の絵を押すと「いまの絵」が移り、`/lives` も替わる。「自動に戻す」で戻る |
| ライブの記事作りの一覧 | `/lives/work` | ライブ 3 本と進み具合 |
| ライブの X レポ | `/lives/mihonlive` の「X レポ」 | 集める条件が手直しされている知らせ。「組み直す」にチェックを入れてタグを保存すると、「集めるもの: …」に変わる。「いいね N 以上」は、手直し中は押せず、組み直すと一緒に保存できる。上限の欄と「件数だけ数える」(X は呼べないので、押すとエラー) |
| 作業台のほかの一覧 | `/studio/kikaku_meetgreet` の「候補」「感想」「レポ」、`/studio/kikaku_sozai` の「検索」「クリップ」 | 題名だけの行が無いか。候補は開催日から 10 日のトーク 4 件、レポは 2 件。候補を押すと緑の太い枠と丸いチェックが付き、上の「選択中 N 件」が変わる（文の行も同じ。左下の印で拡大）。採用したレポも同じ緑の枠。感想の「抜粋を提案」は偽の AI では試せない（`materials-step.test.tsx`） |
| 企画の素材の整理 | `/studio/kikaku_outing/materials` | 素材 3 つと場所の候補。企画を新しく作るのは `/dossiers/new` |
| サイトの再ビルドの案内 | `/anniversaries/kinenbi1` `/meetgreets/mihonmg2` `/places/cafe` と、それぞれの一覧 | 「サイトを再ビルド」と説明。保存すると黄色の案内が見える所に出る。`/places/himitsu` (限定)・`/meetgreets/mihonmg` (過ぎた回・記事なし)・viewer には出ない |
| 記事 | `/articles` `/articles/kiji` | 非公開・未 push の印、出典の番号 |
| 記事の関連メディア | `/articles/kanren` (下のほう)、`/articles/kanren/edit` の「プレビュー」 | 行の頭に種類の印 (画像・動画・音声・テキスト)。印の行に点が出ない。長い題名が印の下に回り込まない。【ブログ】【SHOWROOM】は文字のまま |
| 写真に付いた出典 | `/assets/mihonblog2` | 「記事での参照 (1)」に `shashin` が 1 件だけ出て、`[2]`「画像 1 [3]」「画像 2 [1]」が並ぶ。写真の `/assets/mihonphoto1` では `[3]` だけ |
| 長いブログ | `/assets/nagaiblog` (入口は `/progress/blog`) | 120 段落。下のほうでクリップを作る・消す、「クリップし切った」を押しても位置が動かない (`after-save`) |
| 見返す | `/look-back` `/look-back/blog` `/look-back/blog/read?id=yomublog1` `/look-back/blog/read?id=yomublog4&who=mention` | 坂井新奈のブログ 4 本。`yomublog1` は写真入りで admin が読んだもの、`yomublog2` は member が読んだもので「名言」の印つき、`yomublog3` は長い題と 40 行、`yomublog4` はほかのメンバーで新奈の話が出る所に印。viewer には観点が出ない。観点を選ぶと、表に済みの数と「残り N」、一覧の右に丸が出る (`look-back`) |
| 公開後に変わったブログ | `/look-back/blog/read?id=yomublog9&who=entmember` `/assets/mihonphoto5` | 写真 1 枚 → 1 枚と 2 枚 → 3 枚の差し替え、本文の直し、消えた写真 1 枚。`mihonphoto5`・`10`・`11` が「前の写真」で、ギャラリー・検索・企画の素材に印が出る。`mihonphoto9` は消えただけなので印は無い (`look-back versions`) |
| 見返す（トーク） | `/look-back/talk` `/look-back/talk/read?ym=2026-08`（`&day=2026-08-15` で写真の多い日、`&who=entohana` でほかのメンバー） | 8 月は 300 件ほどで、18 日だけ無い。声は 3・13・23 日、動画は 2・8・14・20・26 日、4 の倍数の日に「小花ひより」（実在しない人）のトークが挟まる。member は 8/4 まで読み、8/5 の途中。観点を選ぶと、日付の横に「クリップし切った」が出る。`entohana` の 8/2 は Drive の動画と声（中は出ない）。viewer には 1 日も出ない（`look-back`） |
| 見返す（ほか） | `/look-back/more` `/look-back/more/magazine` `/look-back/more/read?kind=magazine&key=asset%3Azasshi2` `/watch/tiktok` | 雑誌 4 冊（`zasshi1` は「まだ取り込まれていません」、`zasshi2` は誌面 6 枚が表紙からページの順・本文・読み取った文字、`zasshi4` は済み）、ラジオ 2 回（朝のほうは録音なし）、ストーリーズ 2 人。TikTok は 2 本で、「新奈の出ない短い動画」は出ない（`look-back more`） |
| クリップのメモ | `/assets/memoblog` | 色に乗せるとメモ。2 段落目の重なりは 2 つ、4 段落目 (メモなし) は出ない、5 段落目は長くて中で送る。右の欄は画面より長く、下へ送っても付いてくる (`clip-memo`) |
| 記事に引用済みの所 | `/assets/memoblog` | 3・6・40 段落目に紫の下線 (6 は下書きの記事、40 はクリップと重なる)。乗せる・押すと記事の題とリンク。下線の所を選ぶと「引用済み」と出るが、クリップは押せる。右の欄には、本文に見つからない言葉も出る (`clip-memo`) |
| 公開サイトに合わせた変換 | `/articles/site`、`/articles/site/edit` の「プレビュー」 | 番号のリンクを押すと出典の吹き出し。表の下に注記。中央寄せ。Google マップの枠 (外への通信を止めているので、中の地図は出ない)。アプリ「ミトレル」の紹介カード (スマホは画像の列だけ横に送れて、ページは動かない) |
| push | `/articles/push` | 送れる 2・非公開 6 (うち未確認 1 と、タグが空のスナップ 2 は選べない)・衝突 1。`utsushi` (トークと同じ文) を選んで押すと、1 本も送らずに「直す / それでも出す」が出る。`kiji` と `kokoa` は番号が 7 字でないので、選んでもこの画面からは送れない。admin だけ (ほかの人は `/articles` へ移る) |
| タグが空のスナップ | `/articles/snapmi1` `/articles/snapmi2/edit` (作業台へ移る) | 「公開する」が押せず、理由と「タグを付ける」が出る。押すとタグの欄へ移り、付けて保存すると公開できる |
| スナップのひとこと | `/articles/snapode/edit` (確認済み) `/articles/snapfur/edit` (本文を直したあと) `/articles/snapmik/edit` (未確認) `/studio/kikaku_attribute` (記事の前) | タグの下に出る。`snapfur` は「古いかもしれない」と「確認済みにする」が出る。「AI に書き直してもらう」を押すと未確認になる。ペーンに「ひとことを「一番は餅巾着」に直して」と頼むと、すぐ変わって「元に戻す」が出る |
| コラムの著者 | `/studio/kikaku_chosha` の「設定」 | タグの下に「著者」。「見本の筆者」を選ぶとアイコンも出ると書かれ、「新しい名前を書く」で欄が開く。空のまま「公開する」を押すと「著者が空です」と出るが、押せる。コラム以外の `/studio/kikaku_kiji` には欄が無い |
| 聖地の公開範囲 | `/studio/kikaku_basho/materials` の「見本食堂」を「限定」で聖地にしてから、その聖地の画面 | 「サイトから消しました（記事 1 本）」と、文章に名前が残っている記事の知らせ。GitHub が失敗すると赤い枠 |
| 辞典 | `/dictionary` `/dictionary/word1` `/dictionary/word3` | 候補 1、項目 3。`word3` は②の語釈・補説・品詞などをひととおり持つ。「見え方を確かめる」に、トークの使用例は出ない |
| ミーグリの定点 | `/watch/teiten` `/watch/teiten/teitennina1` | 4 本。ミニライブは出ない。11/8 と 10/25 は 1 行に「にぃたんの所だけ」と「全体」が入り、再生の画面で切り替わる。クリップと続きは 1 本ごと、「クリップし切った」はその日に 1 つ (`look-back-video teiten`) |
| ミニライブの映像 | `/lives` `/lives/minilive18/watch` `/watch/minilive/minifixed` | 18 枚目は「全編を見る」から「ふつうの映像」「定点カメラ」「解説付き」を開け、再生の画面で切り替わる。クリップも「クリップし切った」も 1 本ごと。17 枚目はライブの登録が無いので、一覧からそのまま再生の画面へ。`/watch` には出ない。`/watch/teiten/minifixed` は新しい場所へ移る (`look-back-video mini`) |
| 見返す（動画） | `/watch/hinaai` `/watch/hinaai/bangumi399` `/watch/hinachan/ytch1` `/watch/tv/tv2` `/lives/mihonlive2/watch` | `bangumi399` は見た・クリップ 2 つ・「名言」の印つき、`398` は admin が 12:34 まで見た (どちらも Drive なので、時刻は手で入れる)。`ytch1` は YouTube、`tv2` は再生用のコピー (40 秒)。ライブは 11/3 にクリップ 1 つ、11/4 は admin が見た。viewer にはクリップのボタンも観点も出ない (`look-back-video`) |
| クリップ | `/clips` | 23 枚 (うち 16 枚は `memoblog` のもの。1 枚は 2 件のまとまり) |
| ギャラリー | `/gallery` | 見本の番号の付いた画像。admin は 14 枚。member には 99 番が出ない |
| 記事化・日ごとのトーク | `/progress/blog` `/look-back/talk/day/2026-11-12` | 前の `/progress/materials/talk` などは「見返す」へ移る。トークは 11/10〜11/15 の 6 日と、8 月・9 月の 33 日 (見返す画面用) 。日ごとの画面は「クリップ済にして次の日へ」で前の日へ進む。言葉記事は本人のブログの行と状態で、「始める」で企画ができて作業台が開き、「対象外にする」は理由つきで、「対象外」から戻せる。viewer にはボタンが出ない |
| ふぃたんのペーン | どの画面でも `ask()` (admin だけに出る) | 下の表 |

見本データの中身は `seed.ts`。足りない状態は、`seed.ts` に足して `down` → `up`。データの作り直しも同じ。

### ふぃたんのペーン (費用 0 円)

偽の AI が台本どおりに答える。道具・権限・検査・カードは本物のコードが動く。

| 頼む文 | 画面 | 出るもの |
|---|---|---|
| 見本の写真を探して | どこでも | 素材のカード 3 枚 |
| ひなあいでみほんの話をした回はどれ | どこでも | #400 の動画のカード 1 枚 |
| トークを探して | どこでも | トークの文・画像の出たカード 3 枚 |
| この素材で、この形に書いて | `/studio/kikaku_item` | 本文への提案 2 つ。② は「要確認」 |
| この記事を公開して | `/articles/kiji` `/articles/utsushi` | 公開の確認カード。`utsushi` は「直す / それでも出す」つき |
| まとめて push して | `/articles/push` | 2 本の確認カード。`utsushi` だけ「直す / それでも出す」つき |
| この記事をサイトから隠して | `/articles/kokoa` | 隠す確認カード |
| この聖地を記事に追加して | `/studio/kikaku_outing` `/studio/kikaku_kiji` | 記事の前なら企画につなぎ、カードの入る章を返す。記事があれば、カードを入れる案 |
| この記事を確認済みにして | `/articles/mikakunin` | 確認済みの確認カード。「要確認」が 1 か所 |
| この告知ツイートをもっと短くして | `/articles/tweets` | 今の文と直したあとの確認カード |
| 見本の写真をこの記事の出典に足して | `/articles/kiji` | 済んだ印と「元に戻す」 |
| 選んだクリップで新しい企画を作って / このクリップを消して | `/clips` (先にカードを選ぶ) | 済んだ印と「元に戻す」 / 消す確認カード |
| この写真の題名を変えて / この写真、坂井新奈は出ていないにして | `/assets/mihonphoto5` | 済んだ印と「元に戻す」 |
| この写真の機密を限定に上げて / この素材を消して / この画像を OCR して (6 番だけ) | `/assets/mihonphoto5` `/assets/mihonphoto6` | 確認カード |
| この企画の題名を変えて / この企画を日付の新しい順に並べ替えて / https://example.com/x をこの企画に足して | `/studio/kikaku_outing/materials` | 済んだ印と「元に戻す」 |
| この企画を全員が見られるようにして / この企画を消して | `/studio/kikaku_outing/materials` | 確認カード |
| このブログの発見を確定して / 〜材料を直して / 〜棄却して | `/discoveries` | 確認カード。発見 2 つの中身と抜粋が全部出る |
| プリンを乳製品にして | `/discoveries?tab=foods` | 分類を変える確認カード |
| お知らせの下書きを作って / このお知らせの本文を直して | `/search` / `/announcements/oshirase1` | 済んだ印と「元に戻す」。公開中の `oshirase2` なら確認カード |
| このお知らせを公開して / このお知らせを消して | `/announcements/oshirase1` | 確認カード |
| 記念日に足して / この記念日の日付を直して | `/anniversaries` / `/anniversaries/kinenbi1` | 確認カード |
| 「ぽわんぽわん」を辞典に入れて | `/dictionary` | 済んだ印と「元に戻す」 |
| この動画の 1:20 から 1:45 を切り出して / 2 番目の場面は坂井新奈が写っていないにして | `/video-scenes/mihonvideo2` | 書き出しの確認カード / 済んだ印と「元に戻す」 |
| この聖地の別名に「みほんカフェ」を足して | `/places/cafe` | 済んだ印と「元に戻す」 |
| この辞典の使用例を 1 つ外して / 見出し語を「にーなび」に変えて | `/dictionary/word1` / `word2` | 公開中なので確認カード / 済んだ印と「元に戻す」 |
| この回の会場を直して | `/meetgreets/mihonmg` / `mihonmg2` | どちらも確認カード (会場は、過ぎた回でもサイトに出る) |
| ミーグリを登録して | `/meetgreets` | 済んだ印と「元に戻す」 |
| このライブに公演を足して / このライブのセトリの 2 曲目を参加にして | `/lives/mihonlive` | 済んだ印と「元に戻す」 |
| このミーグリの記事を作って / このライブの登録を消して | `/meetgreets/mihonmg` `/studio/kikaku_meetgreet` / `/lives/mihonlive` | 確認カード |
| ひなあいの記事化を済みにして / この回を出演一覧に足して | `/progress/hinaai` | 済んだ印と「元に戻す」 / 足す行の出た確認カード |
| 辞典の候補の「ほわほわココア」をあとでにして | `/dictionary` | 済んだ印と「元に戻す」 |
| このレポを採用して / 未選別のレポを全部却下して | `/repo/sozairepo` | 済んだ印と「元に戻す」 |
| #坂井新奈 のレポを 11/1 から 11/2 まで集めて / このレポの収集を消して | `/repo` `/repo/sozairepo` | 確認カード。集めるほうは費用の目安つき (X は呼べないので、押すと失敗の表示) |
| X で「にいなちゃん」を監視して / 「見本の言葉」の監視を止めて / 言及を今すぐ確認して | `/mentions` | 確認カード |
| 「見本の曲 2」を参加にして / 「見本の曲 2」を「見本の曲 1」に統合して | `/songs` | 済んだ印と「元に戻す」 / 確認カード |
| この口コミの分類を直して / この口コミを承認して | `/testimonials` | 済んだ印と「元に戻す」 / 確認カード |
| 見本の雑誌は 11 月 20 日まで集めた | `/coverage` | 公開サイトにも出る日付なので確認カード |
| 抜けている発見を足して / 下書きをやり直して | `/discoveries` | 確認カード |
| このお知らせを 1 月 5 日の 12 時に公開して | `/announcements/oshirase1` | 日時つきの確認カード |

- 公開・push は押してよい。送り先は偽の GitHub で、`down` で消える (`status` の URL が `localhost` なのを確かめてから)
- ほかの頼み方を試すなら `fake.mjs` の `reply()` に足す。AI の返事の良し悪しは、偽物では分からない
- 本物の AI は、探す頼みが 1 回 $0.001 前後、本文を書く頼みが 1 回 $0.05 前後 (上限 $0.60)。実測は `docs/fitan-pane-design.md`。本物で試すのは、オーナーの了承を得てから
- ペーン以外の AI (スケッチ・文字起こし・OCR・今日の発見の下書きなど) は、エラーの表示までしか見られない

## 4. 片付ける

```bash
node .claude/skills/verify/verify.mjs down
```

サーバー・DB・見本データ・画面のデータのキャッシュを消す (`.next` の組み立て結果は残る)。`status` が「動いていない」なら完了。撮影のブラウザーは毎回自分で閉じる。画像とログは `/tmp/akashic-verify/<ID>/` に残るので、要るものだけ PR に使う。worktree を消すときは、その前に `down`。**止めるのは `down` だけで行う** (`pkill` や `docker` の一括削除は、ほかの作業を巻き込む)。

`pnpm typecheck` は `down` のあとに回す (dev が作る型で落ちることがある)。

## 本番を見るとき (読むだけ)

見本データで足りないときだけ。`https://akashic.sekai-nina.com` を、オーナーがログイン済みの Chrome で開く。**本番かどうかはアドレスで見分ける** (手元は `localhost`)。

- してよいのは、開く・検索する・タブを切り替える・撮るだけ。保存・公開・push・告知・確認・タグ付け・ふぃたんへの頼みは、どれも本番に書かれるか費用がかかるので押さない
- ログインが切れていたら、自分で通さずオーナーに頼む
- 実データの画像は PR に貼らない (リポジトリは公開で、素材には機密がある)
- 手元のサーバーを本番の DB につながない。CLI から本番を読むときの決まりは CLAUDE.md の「最重要」

## つまずきやすい所

- **`node …/try.mjs` がフックに止められる** (「スクリプトが無い・読めない」): ファイルを作るコマンドと動かすコマンドを分け、パスに変数を使わず、`cd` も並べない。`AKASHIC_GUARD_REVIEWED=1` は付けない
- **`up` が「この worktree で別の next が動いている」で止まる**: 1 つの worktree で `next dev` は 1 つだけ。自分が始めたものなら止める。分からなければ止めずに聞く
- **直したのに古い表示のまま**: 件数や一覧は数分キャッシュされる。DB を直接書き換えたときは `down` → `up`
- **スマホ幅で要素が見つからない**: PC 用とスマホ用の両方が DOM にあることが多い。`.filter({ visible: true })` で絞る
- **`△` に見覚えのないエラーが出る**: 自分の変更のせいか、`git stash` は使わず (ほかの worktree と共有)、`next.log` と差分で確かめる

## この手順では確かめられないもの

動画の再生と切り抜き (非公開 R2)、Google Drive の画像、地図のタイルとピン、本物の検索の当たり方と速さ (PGroonga の代わりに「語を含むか」だけを見ている)、Discord でのログインと MFA、cron、実際の push・告知ツイート。
