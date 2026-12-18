# 動画のビューア内再生（再生用コピーを R2 に置く）

ギャラリーの全画面ビューアで、動画をその場で滑らかに再生する。元動画は Google Drive に残したまま、再生用のコピーを Cloudflare R2 に置き、ブラウザから R2 に直接 Range 要求で取らせる。**Vercel の関数は 1 バイトも中継しない**（Fast Origin Transfer の課金と遅さを避ける。`docs/performance.md`）。

## 何を置くか

- **Drive 上の大きさが 100 MB 以下の動画だけ**（`PLAYBACK_MAX_SOURCE_BYTES`）。番組・ライブなど長尺は置かず、従来どおり「Drive で再生」
- 形式は **H.264 (High, 8bit 4:2:0) / AAC の mp4、`+faststart`**（moov を先頭に置く。頭を読めば再生が始まる）。iOS Safari で再生できる
- 元が H.264 / AAC（または無音）で、長い辺が 1280 以下・4 Mbps 以下なら**詰め直すだけ**（`-c copy`。画質が落ちず速い）。それ以外（HEVC・1080p・高ビットレート・10bit など）は長い辺 1280（横長 1280x720 / 縦長 720x1280）に**作り直す**（libx264 CRF 23・上限 3 Mbps、AAC 128k）。判定は `src/lib/video-playback/plan.ts`（純粋関数・テストあり）
- key は元動画の SHA-256 で決める（`videos/sha256/<sha>.mp4`、無ければ `videos/asset/<id>.mp4`）。同じ動画が複数のアセットにあっても 1 つで済み、やり直しても同じ場所に上書きされる

2026-12-16 時点の数（読むだけで数えた）:

| | 本数 | 元の容量 | 長さ |
|---|---|---|---|
| 対象（100 MB 以下） | 15,455 | 112.9 GB | 107 時間 |
| うちギャラリーに出るもの（坂井新奈・サムネあり） | 851 | 4.2 GB | 6.4 時間 |
| 対象外（100 MB 超） | 579 | 230.8 GB | 104 時間 |
| 対象外（DB に大きさが無い。Drive に問い合わせると全部 100 MB 超） | 221 | 948 GB | — |

## アクセス制御

サムネイルのバケット（`R2_BUCKET_NAME`）は独自ドメインで誰にでも公開されている。動画は同じにしない。

- **別のバケット `R2_VIDEO_BUCKET_NAME` に置き、公開ドメインも r2.dev も付けない**
- 配るときは、閲覧者のクリアランスで `withClearance` を通して読めた行の `playbackKey` にだけ、**署名付き URL（S3 互換 API の presigned GET、6 時間）**を付ける（`src/app/(main)/gallery/gallery-items.ts` → `signPlaybackUrl`）。key 自体は画面に渡さない。署名は手元の計算だけで R2 に問い合わせない
- 署名の時刻は 1 時間単位で切り捨てる。同じ時間帯に開き直しても URL が変わらず、ブラウザのキャッシュが効く（URL は最低 5 時間使える）
- `<video>` は `crossOrigin` を付けないので CORS の設定は要らない
- 期限が切れた・コピーが消えたなどで読み込みに失敗したら、その動画は「Drive で再生」に戻る
- 署名付き URL を他人に渡すと、期限まではその人も見られる（Drive の閲覧リンクと同じ程度）。アセットの機密を上げた・人のクリアランスを下げたときも、渡し済みの URL は期限（最大 6 時間）まで使える

## 作り方（`pnpm cli:video-playback`）

手元の Mac で回す（ffmpeg / ffprobe は libx264 入り。Vercel は通らない）。

```bash
pnpm cli:video-playback --count-only          # 対象を数えるだけ
pnpm cli:video-playback                       # 下見 (= --dry-run): 先頭 3 本を実際に落として変換し、大きさを見せる。上げない・書かない
pnpm cli:video-playback --gallery --apply     # ギャラリーに出る動画だけ置く
pnpm cli:video-playback --apply               # 全部置く (--limit N / --asset <id> / --concurrency N / --retry-failed)
```

- 1 本ごとに: 置いてあれば（HEAD）DB に書くだけ → Drive の大きさを確かめる → 手元に落とす → ffprobe → 詰め直し / 作り直し → R2 に PUT → `Asset.playbackKey` / `playbackAt` を書く
- 作れない（100 MB 超・Drive に無い・ffmpeg が読めない）ものは `playbackError` を書いて次から外す（`--retry-failed` でやり直す）。Drive の 400 / 401 / 403 / 429 / 5xx（認証切れ・流量制限）・通信の失敗・Ctrl-C で止めた分は書かずに次回へ回す（ずっと 403 のファイルは毎回やり直しになる）
- 中断しても、置き終えた分は残り、もう一度流すと続きから

下見の実測（ギャラリーの新しい 10 本）: 8 本は詰め直し、2 本は HEVC 1080x1920 で作り直し。出力は元の 115%（HEVC → H.264 は大きくなる）。

## 毎日の自動実行（sekai の `video-playback.timer`）

後から入った動画は、`sekai` のユーザーユニットが毎日 04:30 JST ごろ（最大 10 分ずらす）に `--gallery --apply --heartbeat --concurrency 1` で置く。対象はギャラリーに出る 100 MB 以下の動画と、坂井新奈のトークの音声（下の「スライドショー」の音声）。3 つ目の `ExecStart` で、スライドショーの大きい画像も足りない分だけ作る（`pnpm cli:large-images --apply --concurrency 2`）。2 つ目の `ExecStart` で、長い動画の場面の切り抜きも写す（`pnpm cli:scene-clips --apply`。[動画の場面の設計](./video-scenes-design.md#ギャラリーで切り抜きを見せる)）。

- ユニットは `deploy/video-playback.service` / `.timer`（`~/.config/systemd/user/` に置く）。コードは専用のチェックアウト `~/akashic-video-playback`（`main`）、Node は nvm の v22.23.0
- 鍵は `~/.config/akashic-video-playback/playback.env`（0600）。`DIRECT_URL`（`akashic_cli`。DDL 不可）・`DATABASE_URL`（`app_runtime`。ハートビートの `Job` を書く）・`R2_*` と `R2_VIDEO_BUCKET_NAME`・Drive は場面ワーカーと同じ `drive.readonly` の OAuth（`~/.config/akashic-video-scenes/drive-readonly.json` の値。読むだけで足りる）
- **同時実行**: `Type=oneshot` なので、前の回が走っている間は timer が次を起こさない。手で `systemctl --user start video-playback` しても同じユニットなので重ならない（手元の Mac から同時に流しても、同じ key に同じ中身を上書きするだけ）
- **失敗の残し方**: 出力は journald（`journalctl --user -u video-playback`。1 本 1 行と最後の「終わり」の集計）。終わりに `/status` の外部ワーカー `worker.video_playback` にハートビートを送る。要約の本数は **internal 以下の動画だけ**で数える（`/status` はログインした全員に見えるため。タイトルは載せない）。Drive の認証切れ（400 / 401）で 1 本も進まなかったとき・設定漏れ・DB や R2 の例外は error を送って終了コード 1（ユニットも failed）。error は `/status` で約 1 日、成功が 3 日無ければ途絶として error になり、Discord に流れる
- **再試行**: Drive の一時的な失敗（400 / 401 / 403 / 429 / 5xx・通信）と中断は記録しないので、次の日に自動でやり直す。個々の動画のこの失敗だけなら ok のまま（ずっと 403 の動画が 1 本あるだけで毎日 error にしない）。100 MB 超・Drive に無い・ffmpeg が読めない・ffmpeg がメモリの上限などで殺されたものは `playbackError` を書いて外し、毎日はやり直さない（直したら手で `--retry-failed`）
- 制限: `Nice=15`・`CPUQuota=100%`・`MemoryMax=1500M`（sekai の user@ は cpu / memory を委譲済みなので効く）・3 時間で打ち切り（SIGTERM。今の 1 本は記録せず次回へ回し、集計とハートビートを送ってから終わる）。作業ファイルは `PrivateTmp` に 1 本ずつ（100 MB 以下）落として消す

```bash
ssh sekai
systemctl --user list-timers video-playback.timer     # 次の実行
journalctl --user -u video-playback -n 50 --no-pager  # 直近のログ
systemctl --user start video-playback                 # 今すぐ 1 回 (終わるまで戻らない)
systemctl --user disable --now video-playback.timer   # 止める (再開は enable --now)
# コードの更新 (main がこの CLI を変えたとき)
cd ~/akashic-video-playback && git pull --ff-only && PATH=~/.nvm/versions/node/v22.23.0/bin:$PATH corepack pnpm install --frozen-lockfile && PATH=~/.nvm/versions/node/v22.23.0/bin:$PATH corepack pnpm db:generate
```

## ビューア（`src/app/(main)/gallery/gallery-viewer.tsx`）

- 再生用コピーのある動画は、今の 1 枚にだけ `<video playsInline preload="metadata">` をサムネイルの上に重ねる。再生が始まるまではサムネイル（= ポスター）を見せ、読み込み中はくるくるを出す
- **動画の上のタップで再生 / 一時停止**（ダブルタップを待たずにその場で `play()`。iOS は遅らせると音付きで再生させない。動画ではダブルタップの拡大は効かず、ピンチだけ）。動画の外の黒い所のタップはこれまでどおり帯の出し入れ。帯を隠していたら、動画のタップで帯も戻す。`<video>` は `pointer-events: none` で、指の操作はこれまでどおり帯が受ける（左右で送る・下へ引いて閉じる・ピンチ）
- シークバー・再生ボタン・消音は**下の帯（指の操作の外）**に置く。シークの横なぞりで写真が送られない。進み具合で描き直すのはこの部品だけ
- **ほかの写真へ送ったら止める**（送り始めに `pause()`、送り終えると前の `<video>` は外れる）。閉じたときも外れる
- 再生用コピーが無い動画は「Drive で再生」のまま

## スライドショー（`src/app/(main)/gallery/gallery-slideshow.tsx`）

ギャラリーの「スライドショー」で、今の絞り込み（顔認識・ブログ・トーク・画像・動画）の結果を途切れなく流す。

- **並び**: 順番（一覧と同じ）かランダム。1 周 = 絞り込みに入るアセットすべてで、最後まで行ったら最初へ、ランダムは全件を回ってから混ぜ直す（周の最後と次の周の最初が同じにならない）。周の変わり目で id を読み直すので、流している間に増えたものは次の周から入る。決め方は `src/lib/gallery/slideshow.ts`（純粋・テストあり）
- **読み方**: `GET /api/gallery/slideshow?<一覧と同じ絞り込み>[&audio=1]` で id だけをすべて取り（約 4,500 件で 130 KB。RLS をバイパスし `classificationFilterSql` で明示して絞る手書きの EXISTS。0.1〜0.6 秒。5 分キャッシュ）、中身は `?ids=` で 8 件ずつ閲覧者の RLS を通して読む。署名付き URL は使う直前に付くので 6 時間の期限に当たらない
- **流し方**: 画像は 4〜30 秒（既定 8 秒）で次へ。動画・音声は最後まで再生して次へ。長いものは上限（既定 5 分。1 分〜最後まで）で打ち切る。次のものは最初の 1 コマが出せるまで読んでから重ねて切り替える（黒い画面を挟まない。12 秒で読めなければ飛ばす）
- **メディア**: 画像はスマホでは公開 R2 のサムネイル（640px）、PC では非公開 R2 の大きい画像（長い辺 1920px の webp、`images/large/<assetId>.webp`、署名付き URL）。大きい画像は `pnpm cli:large-images --apply` が R2 に無いものだけ作る（置いたかは DB に持たない）。まだ無い画像は 404 になり、その場でサムネイルに戻す。動画・音声は非公開 R2 の再生用コピーだけ。Drive の中継（`/api/drive-image`）は使わないので、流しっぱなしでも Vercel の転送量は増えない。再生用コピーの無い動画・音声は飛ばす
- **先読みと解放**: 画像 2 枚・動画か音声 1 本まで。`<video>` 3 つ・`<audio>` 2 つを使い回し（`slideshow-media.ts`）、使い終わったら src を外して手放す。戻れる履歴は 50 件。何時間流しても要素・バッファ・手元の項目は増えない
- **音声**（設定の「音声も流す」）: 顔認識・種類の絞り込みは掛けず、エンティティ（坂井新奈・トークなど）だけで絞る。画面には、最後に見せた画像・動画をぼかして敷き、真ん中に音符・タイトル・日付を出す。流れるのは再生用コピーのある音声だけで、置くのは**坂井新奈のトーク**（`pnpm cli:video-playback --audio`、毎日の `--gallery` にも入る）: 坂井新奈が書き手（`author`）・タグ「トーク」・文字起こしが空でないもの。AAC はそのまま faststart の m4a に詰め直し（`audio/sha256/<sha>.m4a`、`audio/mp4`）、それ以外は AAC 128 kbps に作り直す
  - 2026-12-18 時点: 坂井新奈タグの音声 52 件のうち 43 件を置いた（約 40 MB）。外したのは、ほかのメンバーと出たラジオ番組の全体 8 件（タグ「ラジオ」、書き手が付かない）と、声の入っていないトーク 1 件（2026-01-03 13:17。14 秒で文字起こしが空、Whisper は無音の決まり文句しか返さない）
  - 本人が歌っているトーク（文字起こしの書き出しで見て少なくとも 5 件）も本人の声のトークなので入れている
- **操作**: PC は開くとフルスクリーン。Space / K で一時停止、←→ で前後、F でフルスクリーン、M で消音、Esc で終わる（フルスクリーンを Esc で抜けたときも終わる）。スマホはタップで操作を出す / 隠す、左右のスワイプで前後、下へ引いて閉じる、戻るで閉じる。操作は 3 秒触らないと消える
- 流している間は画面を消さない（Wake Lock。一時停止中は外す）。ロック画面・メディアキーの再生 / 一時停止 / 前後も効く（Media Session）
- iOS は操作の外で音付きの再生をさせないので、開くボタンを押したその場で使い回しの要素をすべて `load()` しておく。それでも断られたら、動画は消音にして流し続け（消音ボタンで戻す）、音声は「タップして再生」を出す

## 費用の見積もり（R2 Standard、2026 年の公開価格）

| | 置く量 | 月額 |
|---|---|---|
| ギャラリーの分だけ | 約 5 GB | 無料枠（10 GB / 月）に収まる |
| 対象を全部 | 約 115〜130 GB（元の 100〜115%） | 約 $1.6〜1.8（$0.015 / GB・月、無料枠 10 GB を引く） |

- 取り出し（egress）は R2 では無料。Range 要求は 1 回ごとに Class B 操作（$0.36 / 100 万回、月 1,000 万回まで無料）で、再生 1 回は数回〜十数回なので実質 0
- アップロードは Class A（$4.50 / 100 万回、月 100 万回まで無料）。全部で 1.5 万回なので 0
- Vercel 側は署名付き URL の文字列が一覧の応答に増えるだけ（1 本 500 バイトほど）

## 出す順番

1. 本番にマイグレーション `20261217000000_asset_playback_copy` を当てる（**コードより先**。ギャラリーが `playbackKey` を読むので、列が無いままコードを出すと 500 になる）
2. 非公開バケットを作り、R2 のトークンをそのバケットにも効くようにする。Vercel と手元に `R2_VIDEO_BUCKET_NAME` を入れる
3. コードを出す（バケット名が無いうちは、どの動画も Drive で再生のまま）
4. `pnpm cli:video-playback --apply` で置く

## 残っていること

- 新しく入った動画は毎日 1 回置く（上の「毎日の自動実行」）。入ってから置かれるまで最大 1 日は「Drive で再生」のまま
- アセットを消しても R2 のコピーは残る（サムネイルと同じ）。同じ SHA-256 を別のアセットが使っていることがあるので、消すなら参照が無いことを確かめてから
- ギャラリー以外（アセット詳細・検索）の動画はまだ Drive で再生
