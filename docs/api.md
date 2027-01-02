# Akashic REST API v1

## 動画の場面ワーカー（#394）

`POST /api/v1/video-scenes/tasks`。`video_scene_worker` または `write` の API キーかつ admin / member。ワーカー専用の member / internal ユーザーには `video_scene_worker` だけを持たせる（他の書き込み API は使えない）。JSON の `operation` で操作を分ける。すべてキーの clearance で `withClearance` を通し、元動画が見えない依頼には触れない。

| operation | 入力 | 応答 |
|---|---|---|
| `claim` | 任意で `kind:"export"` | `{task: null}` または `{task: {id, kind, assetId, startSec, endSec, leaseToken, asset: {title, classification, fileSize, sourceRevision, sourceSha256, sourceDriveFileId, sourceBytes}}}`。1 件を処理中にする。export を優先。kind を指定すると export だけを取得。sourceRevision は保存先・更新時刻・容量・Drive上のSHA-256を混ぜた不透明な識別子。sourceSha256は元ファイルのSHA-256（取得できない場合null）で、取得後の検証に使う。sourceDriveFileIdは当該元動画だけの直接取得用Drive ID、sourceBytesはDrive実容量（不明時null、2GB超も表現可能）。OAuth tokenは返さない |
| `discover` | なし | `{task: null}` または分析の依頼。本人の人物タグ・確定した顔を持つ新しい未依頼の動画を 1 件だけキューに足す |
| `heartbeat` | `taskId`, `token` | `{ok:true}`。有効な処理の期限を 10 分先へ延長 |
| `yield` | `taskId`, `token` | `{ok:true}`。分析の正常な区間終了。同じ依頼を queued に戻し、lease・クラッシュ試行回数を解放する。継続は最大128回。書き出し依頼・古いleaseは不可 |
| `upload` | `taskId`, `token`, `slot`, `mimeType` | `{fileId, uploadUrl}`。Drive の resumable URL。slot は英数字・`_`・`-` の 1〜80 文字。MIME は image/jpeg / video/mp4 |
| `uploaded` | `taskId`, `token`, `fileId`, `driveFileId` | 保存したファイルの `id,mimeType,fileSize`。Drive の保存先・appProperties・MIME・容量を確認する。公開権限を付けない |
| `complete` | `taskId`, `token`, `result` | `{ok:true}`。この依頼にアップロードしたファイルだけで生成結果を確定 |
| `fail` | `taskId`, `token`、任意で `code:"source-staging-required"` | `{ok:true}`。画面には一般的なエラーか、Vercel転送量を抑えるための元動画直接取得待ちを表示。外部サービスのエラー本文は送らない |

claim / discover 以外の処理中の操作は claim の `leaseToken` を `token` に渡す。有効期限切れ・別のトークンは 409、不正な入力は 400、容量超過の JSON は 413。生成・アップロードの JSON 上限は 1 MB。画像は 4 MB 以下、動画は 100 MB 以下。アップロード URL・token・API キーはログに出さない。

claim の task には `files:[{id}]` も含む。同じ依頼の登録済みファイルIDだけを返し、ローカルのSHA-256台帳と合わせてアップロードの再利用に使う。生成物のDriveキーは返さない。1依頼は最大4,000ファイル・2,000場面。手動でfailedを再試行した場合は継続回数もリセットする。

分析の `result` は `{duration, scenes:[{id,start,end,videoFileId,posterFileId,shots:[{fileId,time}]}]}`。秒数は有限で動画内。表紙は同じ場面の shots に含まれること。3 分以下の動画の `videoFileId` は null、長い動画の 1 場面の動画は 90 秒以内。本人が検出されない場合は scenes を空にして正常終了する。

書き出しの `result` は `{fileId}`。登録された同じ依頼の MP4 の ID に限る。範囲指定の依頼は画面の Server Action で作り、0.1 秒単位・90 秒以内をサーバーで確認する。分析済みなら動画の長さもサーバーで確認し、未分析ならワーカーの ffprobe で動画外の範囲を拒否する。

ブラウザの元動画・生成物の読み取りは `GET /api/video-scenes/media/:id`（元動画は `?source=1`）。セッションと通常の MFA を必要とする。ワーカーは Cookie 不要の `GET /api/v1/video-scenes/assets/:assetId/source` を read / video_scene_worker キーで利用する。いずれもキー／セッションの clearance で元動画を確認する。`Range: bytes=<start>-<end>` を指定すると最大 4 MB の 206 と `Content-Range` を返す。開放端・末尾の Range にも対応。すべて `private, no-store`。存在しない／見えない対象は 404。

画面の状況確認用の `GET /api/video-scenes/assets/:assetId` と `GET /api/video-scenes/tasks/:taskId` はセッション認証だけ。leaseToken と Drive のキーは返さない。詳細は [動画の場面の設計](./video-scenes-design.md)。

Akashicのデータを外部システムから操作するためのREST API。

> AI アシスタントから使う場合は、同じ API キーで叩ける **MCP サーバー**がある → [docs/mcp.md](./mcp.md)

## Base URL

```
http://<host>:3000/api/v1
```

## 認証

すべてのリクエストに `Authorization` ヘッダーが必要。

```
Authorization: Bearer ak_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

APIキーは `pnpm cli:keygen <user-email> <key-name> [permissions]` で発行する。キーは発行時に一度だけ表示され、以降は復元できない。

### パーミッション

キーには `read` と `write` のパーミッションがある（デフォルトは両方付与）。

- `read`: GET系のエンドポイント
- `write`: POST / PUT / PATCH / ファイルアップロード
- `insta_worker`: iPad の story ワーカー専用（`/insta/jobs/:id/start` 等の報告と、自分のジョブの参照だけ）。`pnpm cli:keygen <email> "ipad-insta-worker" insta_worker` で **read / write を持たないキー**を作って iPad に置く。permission はルートを絞るだけで RLS の範囲は持ち主のクリアランスのままなので、**clearance が internal の専用ユーザー**に発行する。なお `GET /insta/targets` `/insta/account` `/ai-status` は「キーが有効なら誰でも読める」設計なので、このキーからも読める
- `article_push`: 記事 1 本を公開リポジトリに push する（`POST /articles/:shortId/push`）。`write` とは別に持たせる。Discord bot のキーにだけ付ける（#209）
- `clip`: クリップを 1 件作る（`POST /clips`）だけを通す。Discord の返信からクリップする bot 用（#286）。**clearance が internal の bot 専用ユーザー**に発行する（/clips の作成者はキーの持ち主になる）。`insta_worker` と同じく、「キーが有効なら誰でも読める」`GET /insta/targets` `/insta/account` `/tiktok/targets` `/ai-status` はこのキーからも読める
- `fitan_relay`: Discord のふぃたんの中継（`POST /fitan/*`）だけを通す。**動くのは鍵の持ち主ではなく、`discordUserId` で引いた管理者として。** clearance が internal の bot 専用ユーザーに、この権限だけの鍵を発行する
- `fitan_publish`: Discord から公開・削除を押す入口（`POST /fitan/decide`）だけを通す。**押せるのは鍵の持ち主本人だけ**なので、本人のユーザーに、この権限だけの鍵を 1 つ発行する（ほかの権限とは一緒に付けられない）

### エラーレスポンス

```json
{ "error": "Invalid or missing API key" }   // 401
{ "error": "Missing permission: write" }     // 403
```

---

## エンドポイント一覧

| メソッド | パス | パーミッション | 説明 |
|---------|------|-------------|------|
| GET | `/assets` | read | アセット一覧 |
| POST | `/assets` | write | アセット作成 |
| GET | `/assets/:id` | read | アセット詳細 |
| PATCH | `/assets/:id` | write | アセット更新 |
| POST | `/assets/lookup` | read | 出典キー（ブログの URL / トークのメッセージ ID）から登録済みのアセットと本文をまとめて引く |
| POST | `/assets/batch` | read | ID でまとめて、出典の表示に要る列だけ引く（500 件まで） |
| GET | `/assets/:id/revisions` | read | 本文の版の一覧 |
| POST | `/assets/:id/revisions` | write | 取り直した本文を送る（現行と違えば新しい版として積む） |
| POST | `/assets/:id/blog-version` | write | 公開後に変わった公式ブログの新しい版（本文と写真の並び）を送る・ブログごと消えたことを残す |
| PUT | `/assets/:id/nina-appearance` | write | 坂井新奈が出ているか（出ている / 出ていない / 未確認）を置く |
| GET | `/assets/:id/thumbnail` | セッション or read | サムネイルへ 302 リダイレクト（`<img>` 埋め込み用。同一オリジンの `<img>` はセッション cookie で通る。clearance の RLS 適用。サムネイルが無ければ 404） |
| GET | `/assets/search` | read | 全文検索 |
| GET | `/entities` | read | エンティティ一覧・検索 |
| POST | `/entities` | write | エンティティ作成 |
| GET | `/places` | read | 聖地一覧（緯度経度・住所・種類） |
| POST | `/places` | write | 聖地作成 |
| GET | `/places/:id` | read | 聖地詳細 |
| PATCH | `/places/:id` | write | 聖地更新 |
| DELETE | `/places/:id` | write | 聖地削除 |
| GET | `/anniversaries` | read | 記念日（初めて〇〇した日）一覧と埋まった日数 |
| POST | `/anniversaries` | write | 記念日作成 |
| GET | `/anniversaries/:id` | read | 記念日詳細 |
| PATCH | `/anniversaries/:id` | write | 記念日の部分更新 |
| DELETE | `/anniversaries/:id` | write | 記念日削除 |
| GET | `/announcements` | read | お知らせ（公開サイト向け。既定は公開済みのみ、新しい順） |
| POST | `/announcements` | write | お知らせ作成 |
| GET | `/announcements/:id` | read | お知らせ詳細 |
| PATCH | `/announcements/:id` | write | お知らせの部分更新 |
| DELETE | `/announcements/:id` | write | お知らせ削除 |
| POST | `/upload` | write | ファイルアップロード |
| GET | `/datasources` | read | データソース一覧 |
| POST | `/datasources` | write | データソース作成 |
| PATCH | `/datasources/:id` | write | データソース更新（手入力の収集済みの日付 `collectedUntil` を含む） |
| GET | `/coverage/summary` | read | 公開サイト用の要約（ソースごとの収集済みの日付） |
| GET / POST / PATCH | `/lenses`, `/lenses/:id` | read / write | 終了（410） |
| GET / PUT | `/coverage` | read / write | 終了（410） |
| GET | `/coverage/items` | read | 終了（410） |
| PUT / POST | `/coverage/checks`, `/coverage/checks/bulk` | write | 終了（410） |
| GET | `/articles` | read | 記事一覧（`hasPending=true` で未反映の紐づけがある記事） |
| POST | `/articles` | write | 記事の新規作成（`shortId` / `path` はサーバ採番。既定 `draft: true`・AI 書きたて（未確認）） |
| GET | `/articles/:shortId` | read | 記事詳細（本文・frontmatter・出典） |
| PATCH | `/articles/:shortId` | write | 記事の部分更新（`updatedAt` 必須の楽観ロック） |
| POST | `/articles/:shortId/sources` | write | アセット（と抜粋）を記事に pending で紐づける（internal 以下のみ） |
| POST | `/articles/:shortId/sources/:sourceId/apply` | write | 紐づけを反映済みにする（公開判断。internal 以下のみ） |
| POST | `/articles/:shortId/append` | write | 本文の置き換えと出典の追加を 1 トランザクションで（bot の一覧追記） |
| POST | `/articles/:shortId/push` | article_push | この記事 1 本だけを公開リポジトリに push |
| POST | `/jobs/:key/runs` | write（`omokage.*` は face_worker、`youtube-captions.worker` は caption_worker も可） | ハートビート（bot / ワーカーのジョブが実行結果を報告する） |
| GET | `/captions/youtube` | caption_worker / write | YouTube の字幕: 字幕がまだの YouTube 動画（`?limit=` 1〜200、既定 50） |
| POST | `/captions/youtube` | caption_worker / write | YouTube の字幕: 取った字幕（json3）か、取れなかった理由を送る |
| GET | `/faces/queue` | face_worker | 顔認識: まだこのモデルで処理していない画像の一覧 |
| GET | `/faces/assets/:id/original` | face_worker / read | 顔認識: 元画像のバイナリ（4.4 MB まで） |
| PUT | `/faces/assets/:id` | face_worker | 顔認識: 1 枚の推論結果を書き込む（閾値以上は人物タグを自動で付ける） |
| GET | `/faces/references` | face_worker | 顔認識: 参照に足す顔（人が見た顔だけ。メンバーの手本と、却下した「そのメンバーではない」手本） |
| GET | `/faces/appearances` | read | 顔認識: その人物が写っている画像のうち、指定時刻以降に登録されたもの（書き手が本人のものは除く） |
| GET | `/faces/review-feed` | read | 顔認識: Discord で 1 顔ずつ確認してもらう顔（確認待ちと、書き手が本人ではない画像の自動の顔） |
| POST | `/faces/reviews` | write | 顔認識: 顔の確定・却下（画面の「顔の確認」と同じ規則） |
| GET | `/discoveries` | read | 今日の発見の全件（通し番号・材料・できあがる味・確信度つき） |
| GET | `/dictionary` | read | 坂井新奈辞典の「サイトに出す」項目（回数・時期・ブログの使用例。トークの文は返さない） |
| GET | `/archive` | read | Sekai Nina Archive（年鑑）の章データ。巻（`year`）と締めの時刻（`until`）を渡す。internal まで |
| GET | `/insta/targets` | 有効なキー | insta-watch が見張るハンドルの一覧 |
| GET / POST | `/insta/account` | 有効なキー / write | story 取得に使うアカウントの状態 |
| GET | `/insta/jobs` | read | story ジョブ一覧（iPad ワーカー） |
| POST | `/insta/jobs` | write | story ジョブ作成（空いていれば即 Pushcut で iPad に送る） |
| GET | `/insta/jobs/:id` | read or insta_worker | story ジョブ詳細 |
| POST | `/insta/jobs/:id/start` | insta_worker or write | iPad が受け取った報告（→ processing） |
| POST | `/insta/media-urls` | insta_worker or write | 同上。**jobId を知らない呼び出し元**（Instagram Download 内の仕込み）用 |
| POST | `/insta/jobs/:id/media-urls` | insta_worker or write | 媒体 URL を渡してサーバに取得・登録させる |
| POST | `/insta/jobs/:id/upload-url` | insta_worker or write | Drive へ直接 PUT する URL を発行（端末から上げる経路） |
| POST | `/insta/jobs/:id/result` | insta_worker or write | 落としたファイル 1 件を登録（JSON か multipart） |
| POST | `/insta/jobs/:id/complete` | insta_worker or write | 完了（Discord 通知・次のジョブを送る） |
| POST | `/insta/jobs/:id/error` | insta_worker or write | 失敗の報告 |
| POST | `/usage` | write | LLM の利用量の自己申告（トークン数を送ると akashic が金額に換算する） |
| GET | `/meetgreets` | read | ミーグリ（記事ワークフロー）一覧と進み具合 |
| POST | `/meetgreets` | write | ミーグリ作成（ドシエと X レポ収集を自動作成し収集を 1 回実行、素材候補を返す） |
| GET | `/meetgreets/:id` | read | ミーグリ詳細 + 素材候補 |
| PATCH | `/meetgreets/:id` | write | シングル名・呼び分け・スケッチ追加指示の更新 |
| POST | `/meetgreets/:id/materials` | write | 素材候補のチェック結果をドシエに反映 |
| POST | `/meetgreets/:id/reports` | write | X レポの再収集 |
| POST | `/meetgreets/:id/sketch` | write | 服装スケッチの候補を生成（作り直しも） |
| POST | `/meetgreets/:id/sketch/crops` | write | 参照写真の切り抜き枠を保存 |
| POST | `/meetgreets/:id/sketch/select` | write | 候補の 1 枚を確定 |
| POST | `/meetgreets/:id/article` | write | 記事を生成（既存があれば増えた分だけ追記） |
| GET | `/dossiers/:id/article` | read | ドシエの記事テンプレートと紐づく記事 |
| POST | `/dossiers/:id/article` | write | 器を持たないドシエから記事を生成（テンプレート指定つき） |
| POST | `/clips` | clip or write | アセットのクリップを 1 件作る（メモ・引用） |
| POST | `/fitan/ask` | fitan_relay | Discord のふぃたんから、管理者の頼みを Akashic のふぃたんに渡す |
| POST | `/fitan/press` | fitan_relay | 返ったカードのボタンを押す（実行・やめる・出し直す・元に戻す） |
| POST | `/fitan/detail` | fitan_relay | 頼んだ本人だけに見せる中身 |
| POST | `/fitan/decide` | fitan_publish | 公開・push・隠す・削除を、中身を見て 2 回押す。止める |
| GET | `/lives` | read | ライブ（記事ワークフロー）一覧と進み具合 |
| POST | `/lives` | write | ライブ作成（ドシエと X レポ収集を自動作成し、公演と曲を入れ、素材候補を返す） |
| GET | `/lives/:id` | read | ライブ詳細 + 素材候補 |
| PATCH | `/lives/:id` | write | ライブ名・補足・X レポのハッシュタグ・スケッチ追加指示の更新 |
| DELETE | `/lives/:id` | write | ライブの行を消す（ドシエ・収集・エンティティは残る） |
| PUT | `/lives/:id/setlist` | write | 公演と披露曲を丸ごと入れ替える |
| PUT | `/lives/:id/performances/:performanceId/setlist` | write | 1 公演のセトリ（全曲・参加・センター）を入れ替え、披露曲を組み直す |
| POST | `/lives/:id/materials` | write | 素材候補のチェック結果をドシエに反映 |
| POST | `/lives/:id/reports` | write | X レポの (再) 収集 |
| POST | `/lives/:id/sketch` | write | 衣装スケッチの候補を生成（作り直しも） |
| POST | `/lives/:id/sketch/crops` | write | 参照写真の切り抜き枠を保存 |
| POST | `/lives/:id/sketch/select` | write | 候補の 1 枚を確定 |
| POST | `/lives/:id/article` | write | ライブ記事を生成（既存があれば増えた分だけ追記。公演の表は毎回作り直す） |
| GET | `/songs` | read | 曲マスタ（公式ディスコグラフィ + 公演で披露した曲）の一覧 |

---

### 機密レベル (`classification`) の変更制限

API キーからは **引き上げしかできない。** `PATCH /assets/:id` / `PATCH /places/:id` / `PATCH /anniversaries/:id` に現在より低い `classification` を渡すと `403 {"error":"Cannot lower classification (<現在> -> <指定>) via API key"}` を返す。

`assertClearance` は「自分のクリアランスより上を付ける」操作しか止めず、引き下げ (例: `restricted` → `public`) は素通りするため。API キーは MCP（LLM がツールを呼ぶ経路）と共通なので、アプリ層で塞いでいる。引き下げは画面から人間が行う。

**例外は `POST /articles/:shortId/sources/:sourceId/apply`。** 記事の紐づけを反映済みにする操作は、その出典を公開リポジトリの frontmatter に載せる = `ArticleSource` の classification を `public` に下げる操作そのもので、これが API の目的なので許している。ただし **`internal` 以下の出典に限る**（`confidential` / `restricted` は 403。画面から人間が行う）。

## Assets

### GET /assets

アセットの一覧を取得する。

**クエリパラメータ:**

| パラメータ | 型 | デフォルト | 説明 |
|-----------|-----|----------|------|
| `status` | string | - | `inbox`, `triaging`, `organized`, `archived` |
| `kind` | string | - | `image`, `video`, `audio`, `text`, `document`, `other` |
| `trustLevel` | string | - | `unverified`, `low`, `medium`, `high`, `official` |
| `sourceType` | string | - | `web`, `manual`, `discord`, `import` |
| `page` | number | 1 | ページ番号 |
| `perPage` | number | 20 | 1ページあたりの件数（最大100） |

**レスポンス例:**

```json
{
  "items": [
    {
      "id": "cm...",
      "kind": "image",
      "title": "ブログ写真",
      "description": "",
      "status": "inbox",
      "trustLevel": "unverified",
      "canonicalDate": null,
      "originalFilename": "photo.jpg",
      "mimeType": "image/jpeg",
      "fileSize": 204800,
      "sha256": "abcdef...",
      "sourceType": "web",
      "storageProvider": "gdrive",
      "storageKey": "1ABC...",
      "storageUrl": "https://drive.google.com/...",
      "thumbnailUrl": "/api/drive-image/1ABC...",
      "createdAt": "2026-03-24T00:00:00.000Z",
      "updatedAt": "2026-03-24T00:00:00.000Z"
    }
  ],
  "total": 42
}
```

### POST /assets

アセットをメタデータから作成する。ファイルアップロードを伴う場合は `POST /upload` を使う。

リクエストボディは zod で検証される。**未知のキーは除去される**（拒否ではない）ので、`id` などを指定しても無視される。`classification` の空文字は未指定扱い、日付は `YYYY-MM-DD` と ISO 8601 の両方を受け付ける。型が合わないキーがあると `400 {"error":"<field>: <理由>"}` を返す。

作成に成功すると一覧・統計のキャッシュが無効化される。

**リクエストボディ (JSON):**

```json
{
  "kind": "text",
  "title": "ブログ記事タイトル",
  "description": "2024年1月15日のブログ",
  "sourceType": "web",
  "canonicalDate": "2024-01-15T00:00:00.000Z",
  "texts": [
    {
      "textType": "body",
      "content": "ブログ本文のテキスト...",
      "language": "ja"
    }
  ],
  "entities": [
    {
      "entityId": "cm_entity_id",
      "roleLabel": "author"
    }
  ],
  "sourceRecords": [
    {
      "sourceKind": "url",
      "title": "ブログタイトル",
      "url": "https://example.com/blog/123",
      "publisher": "Ameba",
      "publishedAt": "2024-01-15T00:00:00.000Z"
    }
  ]
}
```

**必須フィールド:**

- `kind`: `image` | `video` | `audio` | `text` | `document` | `other`

**省略可能なフィールド:**

| フィールド | 型 | 説明 |
|-----------|-----|------|
| `title` | string | タイトル |
| `description` | string | 説明 |
| `status` | string | デフォルト `inbox` |
| `trustLevel` | string | デフォルト `unverified` |
| `sourceType` | string | デフォルト `manual` |
| `canonicalDate` | string (ISO 8601) | 元コンテンツの日付 |
| `storageProvider` | string | `gdrive`, `discord_url`, `external_url`, `local_none` |
| `storageUrl` | string | ファイルのURL |
| `thumbnailUrl` | string | サムネイルURL |
| `texts` | array | テキストデータ（本文、OCR等） |
| `entities` | array | 紐付けるエンティティ |
| `sourceRecords` | array | ソース情報 |

**texts の各要素:**

| フィールド | 型 | 必須 | 説明 |
|-----------|-----|-----|------|
| `textType` | string | Yes | `title`, `body`, `description`, `message_body`, `ocr`, `transcript`, `note`, `extracted` |
| `content` | string | Yes | テキスト内容 |
| `language` | string | No | 言語コード (例: `ja`) |

**sourceRecords の各要素:**

| フィールド | 型 | 必須 | 説明 |
|-----------|-----|-----|------|
| `sourceKind` | string | Yes | `url`, `discord_message`, `drive_file`, `manual`, `other` |
| `title` | string | No | ソースのタイトル |
| `url` | string | No | ソースURL |
| `publisher` | string | No | 配信元 |
| `publishedAt` | string | No | 公開日時 (ISO 8601) |
| `metadata` | object | No | 任意の追加情報 |

**レスポンス (201):**

作成されたアセット（リレーション含む）が返る。

### GET /assets/:id

アセットの詳細を取得する。texts, entities, sourceRecords, annotations, collectionItems のリレーションが含まれる。

**レスポンス例:**

```json
{
  "id": "cm...",
  "kind": "image",
  "title": "ブログ写真",
  "status": "inbox",
  "texts": [
    {
      "id": "cm...",
      "textType": "body",
      "content": "本文テキスト",
      "normalizedContent": "本文テキスト",
      "language": "ja"
    }
  ],
  "entities": [
    {
      "id": "cm...",
      "entityId": "cm...",
      "roleLabel": "featured",
      "entity": {
        "id": "cm...",
        "type": "person",
        "canonicalName": "坂井新奈",
        "aliases": []
      }
    }
  ],
  "sourceRecords": [...],
  "annotations": [...],
  "collectionItems": [...],
  "ninaAbsent": false,
  "ninaAppearance": "appears"
}
```

`ninaAppearance` は坂井新奈が出ているか（#261）。`absent` = 確認して出ていない（`ninaAbsent: true`。本人の投稿で author として紐づいていても、写っていなければこちら） / `appears` = 坂井新奈のエンティティが紐づいていて `ninaAbsent` が無い（roleLabel は問わない） / `unchecked` = どちらも無い（未確認）。書き換えは `PUT /assets/:id/nina-appearance` で行う。

**エラー:**

```json
{ "error": "Not found" }  // 404
```

### PATCH /assets/:id

アセットのフィールドを部分更新する。指定したフィールドのみ更新される。

**リクエストボディ (JSON):**

```json
{
  "title": "更新後のタイトル",
  "status": "organized",
  "trustLevel": "high",
  "canonicalDate": "2026-03-23T19:34:00+09:00",
  "sourceType": "web",
  "entities": [
    {"entityId": "cm_xxx", "roleLabel": "author"},
    {"entityId": "cm_yyy"}
  ],
  "sourceRecords": [
    {
      "sourceKind": "url",
      "url": "https://example.com/blog/123",
      "title": "ブログタイトル",
      "publisher": "公式ブログ",
      "publishedAt": "2026-03-23T19:34:00+09:00"
    }
  ]
}
```

更新可能なフィールドは `POST /assets` のトップレベルフィールドと同じ。加えて `entities` と `sourceRecords` も指定可能。

**entities の挙動:**
- 渡された entityId が既にアセットに紐付いていれば、`roleLabel` を渡したときだけ更新する。省略・空文字なら既存の値（本人の投稿の `author` 等）を残す（#392）。roleLabel を空に戻したいときは、紐づきを外してから付け直す
- 紐付いていなければ新規追加する
- 渡さなかった既存の紐付けは削除されない（追加・更新のみ）
- 坂井新奈を渡すと `ninaAbsent`（確認して出ていない）は外れる（出ている / 出ていないを両立させない）
- `ninaAbsent` 自体はボディに入れても無視される。`PUT /assets/:id/nina-appearance` で変える

**sourceRecords の挙動:**
- 渡されたレコードはすべて新規追加される
- 既存の sourceRecords は削除されない

**レスポンス:** 更新後のアセット（リレーション含む）が返る。

### PUT /assets/:id/nina-appearance

アセットに坂井新奈が出ているかを 3 状態のどれかに置く（#261）。Discord bot の ✅ / ❌（lemino_label / youtube_watch）が叩く。

**リクエストボディ (JSON):**

```json
{ "status": "absent" }
```

| `status` | 結果 |
|---|---|
| `appears` | 坂井新奈を roleLabel「出演」で紐づけ、`ninaAbsent` を外す。既に紐づいていれば roleLabel はそのまま |
| `absent` | 坂井新奈の紐づけを外し、`ninaAbsent` を立てる。著者 (author) の紐づけは外さずに `ninaAbsent` だけ立てる（本人の投稿で写っていない写真） |
| `unchecked` | 両方外す（未確認に戻す） |

同じ状態を何度置いても結果は変わらない（冪等）。

**レスポンス:**

```json
{ "id": "cm...", "ninaAppearance": "absent" }
```

**エラー:**

```json
{ "error": "status must be one of: appears, absent, unchecked" }  // 400
{ "error": "Not found" }  // 404 (無い、またはクリアランス外)
{ "error": "坂井新奈が著者 (author) のアセットは「未確認」にできません。写っていなければ「出ていない」にしてください" }  // 409
```

---

### POST /assets/lookup

出典キーから登録済みのアセットをまとめて引く (#262)。bot がブログ・トークの取りこぼしを毎日突き合わせるのに使う。

**リクエストボディ (JSON):**

```json
{
  "urls": ["https://www.hinatazaka46.com/s/official/diary/detail/70748"],
  "talkMessageIds": ["482357", 482358]
}
```

| フィールド | 説明 |
|---|---|
| `urls` | `SourceRecord.url` と完全一致で引く。ブログは `https://www.hinatazaka46.com/s/official/diary/detail/<番号>` |
| `talkMessageIds` | `SourceRecord.metadata.talk_message_id` で引く。文字列でも整数でもよい |

両方合わせて 500 件まで（超えると 400）。トークの ID を整数で送るときは 2^53 未満に限る（それ以上は精度が落ちるので文字列で送る）。

**レスポンス:**

```json
{
  "urls": {
    "https://www.hinatazaka46.com/s/official/diary/detail/70748": [
      { "id": "cm_text", "kind": "text", "title": "坂井新奈ブログ「揺れても、根を張る」",
        "texts": [{ "textType": "body", "content": "…{{IMG:cm_img1}}…" }] },
      { "id": "cm_img1", "kind": "image", "title": "坂井新奈ブログ「揺れても、根を張る」 (1/8)", "texts": [],
        "fileSize": 384579, "sha256": "…" }
    ]
  },
  "talkMessageIds": { "482357": [], "482358": [ … ] }
}
```

- 照会したキーはすべて結果に出る。登録が無い（または見えない）キーは空配列
- `texts` は `body` / `message_body` だけ。本文アセットが無い（= 取り込みが画像の途中で落ちた）ブログは、`kind: "text"` のアセットが無いことで分かる
- `fileSize` / `sha256` は画像だけ（分からなければ `null`）。公式の写真を落とさずに、大きさで見比べるのに使う
- clearance は API キーのユーザーに従う（見えないアセットは無いものとして返る）

### POST /assets/batch

アセットを ID でまとめて引く。出典の表示に要る列だけを返す（本文 `texts` などは返さない）。サイトの組み立て（sekai-nina-site の `scripts/sync-sources.ts`）が記事の出典を取るのに使う。

**リクエストボディ (JSON):**

```json
{ "ids": ["cm_a", "cm_b"] }
```

500 件まで（重複は 1 件として数える。超えると 400）。

**レスポンス:**

```json
{
  "items": [
    {
      "id": "cm_a", "title": "坂井新奈ブログ「…」", "kind": "text", "sourceType": "web",
      "canonicalDate": "2026-12-01T00:00:00.000Z", "storageUrl": null, "classification": "public",
      "updatedAt": "2026-12-02T03:04:05.000Z",
      "sourceRecords": [{ "url": "https://www.hinatazaka46.com/s/official/diary/detail/70748", "publisher": "日向坂46" }]
    }
  ],
  "missing": ["cm_b"]
}
```

- `items` の並びは指定しない（ID で突き合わせる）。`sourceRecords` の並びも `GET /assets/:id` と同じく指定しない
- `missing` は無い ID とクリアランス外の ID（`GET /assets/:id` の 404 と同じ扱い）

### GET /assets/:id/revisions

本文の版の一覧 (#262)。テキストごとにまとめ、その中で新しい順（`version` の降順）。版が積まれたことの無いテキストは含まない（= 初版のまま）。アセットが見えなければ 404。

```json
{
  "revisions": [
    { "id": "…", "assetTextId": "…", "version": 2, "content": "…", "fetchedAt": "2026-08-27T12:10:00.000Z" },
    { "id": "…", "assetTextId": "…", "version": 1, "content": "…", "fetchedAt": "2026-08-26T11:00:00.000Z" }
  ]
}
```

### POST /assets/:id/revisions

公式から取り直した本文を送る (#262)。公式ブログは公開後に本文が直されることがあるので、上書きせずに版として残す。

**リクエストボディ (JSON):**

```json
{ "content": "…{{IMG:cm_img1}}…", "textType": "body", "fetchedAt": "2026-08-27T21:10:00+09:00" }
```

| フィールド | 必須 | 説明 |
|---|---|---|
| `content` | ○ | 本文。画像は登録時と同じく `{{IMG:<assetId>}}` で埋める |
| `textType` | | 既定 `body` |
| `fetchedAt` | | 公式から取得した日時。時刻と時差つきの ISO 8601（`2026-08-27T21:10:00+09:00` / `…Z`）。日付だけは 400。既定は今 |

**挙動:**
- 同じ `textType` のテキスト（複数あれば最初に作られたもの）と `content` を完全一致で比べる
- 同じなら何もしない → `200 { "status": "unchanged", "assetTextId", "version" }`
- 違えば、旧本文を版として残し、テキストを新しい本文に書き換える → `201 { "status": "revised", "assetTextId", "version", "relocatedExcerpts", "unlocatedExcerpts" }`
  - 初めて版を積むときは、それまでの本文を第 1 版（`fetchedAt` はテキストの作成日時）として残す
  - 最新版のあとに画面で手編集されていたら、その本文も版（`fetchedAt` はテキストの更新日時）として残してから新しい版を積む
  - 検索・記事化など他の機能が読むのは常に最新版
  - この本文を指すクリップ・記事の出典の抜粋範囲を新しい本文で探し直す。1 か所だけ見つかれば範囲を書き換え（`relocatedExcerpts`）、見つからない・複数あれば触らない（`unlocatedExcerpts`。アセット詳細では「位置未確定」になる）
- テキストがまだ無ければ作る → `201 { "status": "created", "assetTextId" }`（版は積まない）
- アセットの画面での手編集はその場では版にならない（今までどおり上書き。次に版が積まれるときに上の規則で残る）
- アセットが見えなければ 404、入力が不正なら 400。同じアセットへの同時送信は直列に処理するが、版番号が衝突したら 409（送り直せばよい）

### POST /assets/:id/blog-version

公開後に変わった公式ブログの、新しい版を送る。新しい写真は先にアセットとして登録しておく。前の写真と本文のアセットは消さず、番号も変えない（仕組みは `docs/look-back-design.md` の「公開後に変わったブログ」）。

**リクエストボディ (JSON):**

```json
{
  "fetchedAt": "2026-11-01T20:48:00+09:00",
  "content": "…{{IMG:cm_new}}…{{IMG:cm_img2}}…",
  "images": [
    { "assetId": "cm_new", "url": "https://…/new.jpg", "etag": "…", "updatedAt": "2026-11-01T20:47:00+09:00" },
    { "assetId": "cm_img2", "url": "https://…/2.jpg" }
  ]
}
```

| フィールド | 必須 | 説明 |
|---|---|---|
| `fetchedAt` | ○ | 変更に気付いた日時（時差つき） |
| `content` | ○ | 今の本文の全部 |
| `images` | ○ | 今の写真の全部。`content` の `{{IMG:…}}` と過不足があれば 400。`etag` と `updatedAt`（公式の更新日時）は分かるときだけ |

**挙動:**
- 本文の版は `POST /assets/:id/revisions` と同じ規則で積む（クリップ・記事の出典の範囲も探し直す）。本文が今と同じなら版は積まない
- 変わっていれば、写真の親子の関係をそろえる → `201 { "status": "revised", "version": 2, "relations": { "created": 1, "updated": 2 }, "excerpts": { "relocated": 0, "unlocated": 0 } }`
  - 今の写真は本文の順、外れた写真はその後ろ。関係の `metadata` に、今の写真は `official`（URL・ETag・更新日時）、外れた写真は `removed`（日時と、今その場所にある写真 `replacedBy`。消えただけなら空）
- 本文が今と同じなら版は積まず `200 "unchanged"`（`relations` の足りない印と、`excerpts` のずれた範囲だけ直す。途中で落ちたら同じものを送り直す）。本文がまだ無いブログは `201 "created"`（`version` は `null`）
- もっと新しい `fetchedAt` の版があれば 400（遅れて届いた古い取得で上書きしない）
- ブログごと消えた・また出たときは `{ "fetchedAt": "…", "gone": true }` / `"gone": false` → `200 { "status": "gone", "updated": 1 }`。出典の `metadata.officialGoneAt` に残す
- ブログでない・見えないアセットは 404。版番号が衝突したら 409（送り直せばよい）

---

## Search

### GET /assets/search

アセットとテキストを横断する全文検索。タイトル、説明、本文、エンティティ名を対象に、PGroonga の N-gram 索引で部分一致検索する。

全角/半角と大文字小文字は `NormalizerNFKC130` が正規化するため、「日向坂46」は「日向坂４６」にも、「！」は「!」にもヒットする。

**クエリパラメータ:**

| パラメータ | 型 | デフォルト | 説明 |
|-----------|-----|----------|------|
| `q` | string | `""` | 検索クエリ。空なら下の絞り込みだけで引く（絞り込みも無ければ 0 件） |
| `target` | string | `all` | `all`, `assets`, `texts` |
| `kind` | string | - | アセット種別フィルタ |
| `status` | string | - | ステータスフィルタ |
| `trustLevel` | string | - | 信頼度フィルタ |
| `sourceType` | string | - | ソース種別フィルタ |
| `entityId` | string | - | 特定エンティティに紐づくもののみ |
| `entityIds` | string | - | カンマ区切りのエンティティ ID。既定はいずれかに紐づくもの (OR) |
| `entityMatch` | string | `any` | `all` にすると `entityIds` のすべてに紐づくもの (AND) |
| `dateFrom` | string (ISO 8601) | - | canonicalDate の開始日 |
| `dateTo` | string (ISO 8601) | - | canonicalDate の終了日 |
| `ninaAppearance` | string | - | 坂井新奈が出ているか: `appears` / `absent` / `unchecked`（#261）。`q` が空でも絞り込みだけで引ける。例: `?q=&kind=video&entityIds=<日向坂46公式チャンネル>&ninaAppearance=unchecked` で公式チャンネルの未確認の動画 |
| `page` | number | 1 | ページ番号 |
| `perPage` | number | 20 | 件数（最大100） |

**レスポンス例:**

```json
{
  "items": [
    {
      "type": "asset",
      "assetId": "cm...",
      "assetTitle": "ブログ記事",
      "assetKind": "text",
      "assetStatus": "organized",
      "thumbnailUrl": null,
      "storageUrl": null,
      "snippet": "...検索語を含む前後のテキスト...",
      "matchField": "title",
      "score": 0.85,
      "createdAt": "2026-03-24T00:00:00.000Z"
    }
  ],
  "total": 5,
  "page": 1,
  "perPage": 20
}
```

---

## Entities

エンティティは人物、場所、タグなどの分類用オブジェクト。アセットに紐付けて使う。

### GET /entities

聖地エンティティ（`type: "place"`）は、紐づく `Place` の `classification` がキーのクリアランスを超える場合に除外される。`GET /entities/:id` も同条件で `404` を返す。

アセットに紐づくエンティティ（`GET /assets/:id` と `GET /assets?include=entities` の `entities`）も同条件で除外される。

**クエリパラメータ:**

| パラメータ | 型 | デフォルト | 説明 |
|-----------|-----|----------|------|
| `q` | string | - | 名前で検索（指定時は検索モード） |
| `type` | string | - | `person`, `place`, `source`, `event`, `tag` |
| `page` | number | 1 | ページ番号（検索モード以外） |
| `perPage` | number | 20 | 件数（最大100、検索モード以外） |

**レスポンス例 (一覧モード):**

```json
{
  "items": [
    {
      "id": "cm...",
      "type": "person",
      "canonicalName": "坂井新奈",
      "normalizedName": "坂井新奈",
      "aliases": [],
      "description": "",
      "tagGroup": null
    }
  ],
  "total": 10
}
```

`tagGroup` はタグの区分（`hinakoi` / `unis_on_air`。一般タグと tag 以外は `null`）。ゲームのカード名タグを検索画面で一般タグと分けるのに使う。POST では指定できず、新しいタグは一般として作られる（区分はエンティティ詳細画面で変える）。

**レスポンス例 (検索モード: `?q=坂井`):**

```json
{
  "items": [...]
}
```

### POST /entities

`type: "place"` は受け付けない（`400`）。聖地は `Place` と対で作る必要があるため `POST /places` を使う。

エンティティを作成する。同じ `type` + `canonicalName` が既に存在する場合は、既存のものがそのまま返る（upsert）。

**リクエストボディ (JSON):**

```json
{
  "type": "tag",
  "canonicalName": "ブログ"
}
```

**必須フィールド:** `type`, `canonicalName`

---

## Places

聖地（ロケ地・訪問先）。`Entity`（`type: "place"`）と対で管理され、`classification` によるクリアランス制御を受ける。公開サイト（sekai-nina-site）の聖地マップはビルド時に `GET /places` を読む。

### GET /places

クリアランス内の聖地をすべて返す（ページングなし、名前順）。

```json
[
  {
    "id": "cm...",
    "entityId": "cm...",
    "name": "SHE WOLF DINER",
    "description": "2025年12月4日に下田衣珠季とハンバーガーを食べた",
    "latitude": 35.6638,
    "longitude": 139.7003,
    "googleMapsUrl": "https://maps.app.goo.gl/...",
    "address": "東京都渋谷区...",
    "kind": "food",
    "area": "東京",
    "classification": "internal",
    "assetCount": 3,
    "createdAt": "...",
    "updatedAt": "..."
  }
]
```

`kind` は聖地の種類で、公開サイトの地図でピンのアイコンと絞り込みに使う。`food`（グルメ）/ `leisure`（レジャー）/ `scenery`（寺社・公園・景色）/ `venue`（会場・放送局）/ `shop`（店・施設）/ `null`（未設定。サイト側が名前・説明から推定する）。

`area` は聖地マップのエリア名（`東京` / `横浜・川崎` / `名古屋` など、人が付ける自由文字列）。公開サイトの絞り込みと遠景でのまとまりに使う。`null` はサイト側で「その他」扱い。既存のエリア名と同じ表記を使うこと（画面の入力欄は既存の名前を候補に出す）。

`classification` は `internal` までが公開サイトに出る（聖地マップも、記事 frontmatter の `locations` も）。生活圏など公開サイトに出したくない場所は `confidential` 以上にする。記事との紐づけ（`ArticlePlace`、記事の編集画面で付ける）とアセットとの紐づけは残り、akashic の中だけで「どの記事・アセットに出てくるか」を追える（#283）。

**訪問の確度（#333）。** 記事×聖地の紐づけ（`ArticlePlace` = 訪問）は確度 `certainty` を持つ。`confirmed`（確定: 画像か検証できる証言があり、その場所と完全に一致する）と `likely`（ほぼ確定: 証言から十中八九ここだが、確定できるほど検証できる材料が無い）。記事の編集画面の聖地欄で訪問ごとに切り替え、`likely` には理由 `certaintyNote` を書ける。push では **`likely` の訪問だけ** frontmatter の `locations` に `certainty: likely` と `certainty_note`（理由があれば）を書く（確定の訪問は `{ name, place_id }` のまま）。取り込みは逆に読む。公開サイトは記事内の Google マップのカード（`place_id:` の行を持つ cardlink）に「ほぼ確定」の印と理由を出し、訪問がすべて `likely` の聖地は聖地マップのピンを見分ける。企画の場所候補も同じ `certainty` / `certaintyNote` を持ち、記事を作る・企画の記事に聖地を足すとその訪問に引き継ぐ（`GET /dossiers/:id` の `placeCandidates[]` に出る。旧 `confidence`（0-100）は使っていない）。企画の画面でアセットから入れた候補は聖地を指すだけで座標・住所を持たないので、`placeCandidates[]` はその値を聖地から補って返す。指している聖地がクリアランスで見えない候補は、行に値が残っていても名前・メモ・理由を空に、座標・住所を `null` にして返す。

### POST /places

**必須フィールド:** `name`, `latitude`, `longitude`。任意: `googleMapsUrl`, `address`, `description`, `aliases`, `kind`, `area`, `classification`（既定 `internal`）。`kind` に上記以外の値を渡すと `400`。

### PATCH /places/:id

渡したフィールドだけ更新する。`kind` / `area` は `null` で未設定に戻せる（`area` は空文字も未設定扱い）。`classification` は引き上げのみ（前述）。

`classification` に `confidential` 以上を渡すと、公開リポジトリの記事からもその聖地（`locations` と本文の地図のカード）をその場で取り除く。応答の `takedown` が結果で、`{state: "removed", articles, mentions, locates, commitUrl}` / `{state: "clean", mentions, locates}`（載っていなかった）/ `{state: "failed", message}`（聖地の変更は保存済み。同じ値で PATCH し直すとやり直す）。`locates` は、文章にどこにあるか分かるもの（地図の URL・住所・座標）が残っている記事の題名、`mentions` は名前だけが出てくる記事の題名。`classification` を渡さない・公開範囲のままなら `null`。

### DELETE /places/:id

聖地を消し、同じように公開リポジトリからも取り除く。応答は `{success: true, takedown}`。

---

## 記念日 (Anniversaries)

坂井新奈が「初めて〇〇した日」。公開サイト（sekai-nina-site）のトップ「今日は〇〇の日」と記念日ページの正で、366 日すべてを埋めるのが目標。サイトはビルド時に `GET /anniversaries` を読む（聖地と同じ方式）。`classification` によるクリアランス制御を受ける（既定 `internal` = 公開サイトに出る。`confidential` 以上は出ない）。

画面では、ブログ / トークのアセットページの「記念日に登録」から日付（`canonicalDate` の JST）と出典アセットが埋まった状態で登録する。

### GET /anniversaries

クリアランス内の記念日をすべて返す（ページングなし、**月日順**。同じ月日は年の古い順）。

```json
{
  "items": [
    {
      "id": "cm...",
      "date": "2025-04-10",
      "monthDay": "04-10",
      "title": "初ブログの日",
      "description": "『一生一度の 坂井新奈』というタイトルでブログを初めて投稿した",
      "source": { "url": "https://www.hinatazaka46.com/s/official/diary/detail/59569", "label": "坂井新奈ブログ「一生一度の坂井新奈」", "publisher": "日向坂46公式ブログ" },
      "asset": { "id": "cm...", "title": "坂井新奈ブログ「一生一度の坂井新奈」", "kind": "text", "date": "2025-04-10" },
      "article": { "id": "cm...", "shortId": "DhLvmF8", "path": "quote/ひなあい初登場時の自己紹介.md", "slug": null, "title": "ひなあい初登場時の自己紹介" },
      "classification": "internal",
      "createdAt": "...",
      "updatedAt": "..."
    }
  ],
  "filledDays": 10,
  "totalDays": 366
}
```

- `date` は JST の暦日文字列。`monthDay` が毎年の記念日、年は「〇年前」の計算に使う
- `source` は手入力の `sourceUrl` があればそれ、無ければ出典アセットの `SourceRecord`（url / publisher）から平らにしたもの。どちらも無ければ `null`
- `filledDays` は同じ月日を 1 と数えた埋まった日数（`items.length` とは違う）

### POST /anniversaries

**必須フィールド:** `date`（暦に実在する `YYYY-MM-DD`）, `title`（100 文字以内）。任意: `description`（1000 文字以内）, `assetId`（自分のクリアランスで見えるアセット）, `sourceUrl`（http(s)）, `articleId`（`Article.id`）, `classification`（既定 `internal`）。

### PATCH /anniversaries/:id

渡したフィールドだけ更新する。`assetId` / `sourceUrl` / `articleId` は `null` で外せる。`classification` は引き上げのみ（前述）。

---

## お知らせ (Announcements)

公開サイト（sekai-nina-site）のトップ「お知らせ」と `/news` に出す運営からの知らせ（機能を足した・記事を更新した・停止する 等）。X に投稿しなくても伝わる経路にするのが目的で、正はここ。サイトはビルド時に読むほか、閲覧時にも stats Worker（`stats.sekai-nina.com/news`、5 分キャッシュ）経由で取りに行くので、保存すれば再ビルド無しで数分で出る。

全部が公開前提で機密を持たないので `classification` は無い（非保護テーブル）。画面は `/announcements`。

### GET /announcements

新しい順（`publishedAt` の降順）。既定は **公開済み**（`publishedAt` が今以前）だけ。`?status=all` で下書き（`publishedAt: null`）と予約（未来日）も返す（下書きが先頭）。`?limit=N`（既定 50、最大 200）。

```json
{
  "items": [
    {
      "id": "cm...",
      "title": "記念日ページを追加しました",
      "kind": "feature",
      "body": "坂井新奈が初めて〇〇した日を集めた [[記念日]] ページを作りました。",
      "bodyHtml": "<p>坂井新奈が初めて〇〇した日を集めた <a class=\"wikilink\" href=\"/articles/AbC1234\">記念日</a> ページを作りました。</p>",
      "url": "/anniversaries",
      "publishedAt": "2026-09-20T09:00:00.000Z",
      "createdAt": "...",
      "updatedAt": "..."
    }
  ],
  "generatedAt": "2026-09-20T09:05:00.000Z"
}
```

- `kind` は `feature`（機能）/ `article`（記事）/ `info`（運営）
- `body` は Markdown、`bodyHtml` は記事と同じ描画（関連メディアの種類の印・表の直後の注記・Google マップの埋め込み・直接書いた中央寄せ・番号で出典を指すリンクは入れない）（`renderArticleBody`。サニタイズ済み、`[[記事名]]` は `/articles/<shortId>` になる）。サイトは `bodyHtml` をそのまま入れる
- `url` は「詳しく →」の飛び先。`/` で始まるサイト内パスか絶対 URL

### POST /announcements

**必須フィールド:** `title`（120 文字以内）。任意: `body`（Markdown、5000 文字以内）, `kind`（既定 `info`）, `url`（`/` 始まりか http(s)）, `publishedAt`（ISO 8601 か `"now"`。省略 / `null` で下書き）。

### PATCH /announcements/:id

渡したフィールドだけ更新する。`url` は `null` で外す。`publishedAt` は `null` で下書きに戻す、`"now"` で今公開する。

---

## Upload

### POST /upload

ファイルをアップロードしてアセットを作成する。Google Driveが設定されていればDriveに保存、なければローカルストレージに保存する。SHA256による重複チェックあり。

**リクエスト:** `multipart/form-data`

| フィールド | 型 | 必須 | 説明 |
|-----------|-----|-----|------|
| `file` | File | Yes | アップロードするファイル |
| `title` | string | No | タイトル（省略時はファイル名） |
| `kind` | string | No | アセット種別（省略時はMIMEタイプから自動判定） |
| `classification` | string | No | 機密レベル（省略時は `internal`。キーのクリアランスが `public` なら `public`）。キーのクリアランスを超える値はエラー、知らない値は 400 |

機密レベルの既定は **キーのクリアランスではなく `internal`**（`/upload/complete` も同じ）。bot は管理者のキーで送るので、キーのクリアランスを既定にすると管理者を `restricted` に上げた途端に取り込みが全部 `restricted` になり、メンバーにも記事にも出なくなった（2026-10-29〜31）。

**レスポンス (201):**

```json
{
  "id": "cm...",
  "duplicate": false
}
```

**重複時のレスポンス (200):**

```json
{
  "duplicate": true,
  "existingId": "cm...",
  "message": "Duplicate file: ブログ写真"
}
```

重複のときも `status` / `sourceType` / `entities` / `sourceRecords` は既存のアセットに足す。**題と `canonicalDate` は最初の取り込みのまま変えない**（`canonicalDate` は空のときだけ入れる。`/upload/initiate`・`/upload/complete` も同じ）。同じ画像が後日もう一度送られたトークで、題と日付が食い違わないようにするため。2 回目の日付は `SourceRecord.publishedAt` に残る。日付を直すときは `PATCH /assets/{id}`。

**curl例:**

```bash
curl -X POST http://localhost:3000/api/v1/upload \
  -H "Authorization: Bearer ak_your_key_here" \
  -F "file=@photo.jpg" \
  -F "title=ブログ写真"
```

---

## ファイル取得

アセットに紐づく画像やファイルは、アセットの `storageUrl` / `thumbnailUrl` フィールドに格納されたパスから取得する。

- Google Drive保存の場合: `/api/drive-image/<fileId>` （認証不要、キャッシュあり）
- ローカル保存の場合: `/api/files/<filename>` （認証不要）

画像のURLを組み立てるには:

```
GET /assets/:id → response.thumbnailUrl または response.storageUrl を取得
GET <そのパス> → 画像バイナリ
```

### 動画のサムネイル

**`/api/drive-image/<fileId>` を動画のサムネイルとして使ってはいけない。** このエンドポイントは Drive のファイル実体をそのまま返すため、動画アセットでは `video/mp4` が返る（`storageKey` は mp4 本体の fileId）。`<img>` では表示できず、かつ mp4 全体が毎回転送される。ダウンロード用途（`?download=1`）でのみ使う。

同様に `storageUrl` も Drive の閲覧ページ（HTML）の URL なので `<img>` には使えない。

動画のサムネイルは R2 上の実体（`thumbnailUrl`）のみが正となる。元画像には Drive が自動生成したサムネイル（`thumbnailLink`, 実測 640x360 程度）を使い、`pnpm cli:thumbnails --kind=video` で生成・登録する。まだ生成されていない動画は `thumbnailUrl` が `null` になるので、呼び出し側でプレースホルダを出すこと。

---

## 収集状況 (Coverage) — ソースごとの収集済みの日付

データソース (DataSource) ごとに「いつまでの分を取り込んだか（収集済みの日付）」を管理する（#253）。人がどこまで見たかは「見返す」（`/look-back`）、何が書いてあったかはクリップで管理する。詳細は `docs/coverage-design.md`。

- **自動**: bot のハートビートで出せるソースは、その bot が最後に正常に動いた日の前日（`Job.lastOkAt` の JST 日付 − 1 日。0:05 の回はその日の後半を見ていないため）。投稿の無い日も進み、bot が止まれば日付も止まる。対応表は `src/lib/coverage/collection.ts` の `SOURCE_HEARTBEAT_JOBS`（公式ブログ → `bot.blog_watch` / トーク → `bot.talk_monitor` / 日向坂ちゃんねる・公式チャンネル → `bot.youtube_watch` / TikTok → `bot.tiktok_watch`）
- **手入力**: それ以外のソースは `DataSource.collectedUntil` に入れる（`PATCH /datasources/:id`）

DataSource は classification ベースの RLS 対象。`public` は「公開サイトに出すか」を表す。

**itemRule**（`DataSource`）: `blog_url`（publisher が一致する SourceRecord の distinct url = 記事1本）/ `talk_date`（publisher が一致する Asset の canonicalDate 日単位 distinct）/ `source_url`（pattern が一致する distinct url = 番組回・動画単位）/ `manual`（導出なし）。`publisherPattern` / `titlePattern` は SourceRecord への SQL LIKE（null=不問）。いずれも `|` 区切りで複数パターンを書ける（いずれかに一致で OR。番組の切り分け・雑誌の複数誌対応。空要素は無視）。素材の導出は「見返す」（`/look-back`）と `/coverage` の「最新の取り込み」表示で使う。

### GET /datasources

データソース一覧（`sortOrder` 昇順。`active=false` も含む）。

```json
[
  {
    "id": "cl...", "key": "magazine", "name": "雑誌", "kind": "magazine",
    "description": null, "sortOrder": 70, "active": true, "public": true,
    "classification": "internal", "itemRule": "source_url",
    "publisherPattern": "EX大衆%|BRODY%", "titlePattern": null,
    "collectedUntil": "2026-10-01T00:00:00.000Z",
    "collectedUntilUpdatedAt": "2026-10-25T03:00:00.000Z", "collectedUntilUpdatedById": "cl...",
    "createdAt": "...", "updatedAt": "..."
  }
]
```

`kind` は `blog` `talk` `tv` `youtube` `sns` `radio` `magazine` `live_event` `other`。`collectedUntil` は手入力の収集済みの日付（JST の暦日を UTC 00:00 で表す）。自動のソースでは使わない（実際の日付は `GET /coverage/summary`）。

### POST /datasources

**ボディ:** `key`（必須・不変・`^[a-z][a-z0-9_]*$`）, `name`（必須）, `kind`（必須）, `description`, `sortOrder`, `public`, `classification`。

### PATCH /datasources/:id

`name` / `kind` / `description` / `sortOrder` / `active` / `public` / `classification` / `itemRule` / `publisherPattern` / `titlePattern` / `collectedUntil` を更新。`key` は不変。DELETE は無く、`active=false` で無効化する。

- `collectedUntil`: `"YYYY-MM-DD"`（1900-01-01 から今日（JST）までの有効な暦日）か `null`（未確認に戻す）。省略は保持。設定・解除の両方で `collectedUntilUpdatedAt` / `collectedUntilUpdatedById` を記録する（監査は他の項目と同じ `datasource.update`。画面からの手入力は `datasource.collected_until`）
- 他の項目と同じ 1 回の更新で書く。自動のソース（`SOURCE_HEARTBEAT_JOBS` にある key）への `collectedUntil` や日付の形式違いは 400 で、**そのとき他の項目も保存しない**
- JSON オブジェクトでない本文は 400、見えない / 存在しないソースは 404

### GET /coverage/summary

公開サイト `/status` 用の要約。public かつ active で、classification が internal 以下のソースだけ（API キーのクリアランスが高くても confidential 以上の名前は出さない）。手入力の設定者・設定日時・内部の設定は含めない。

```json
{
  "generatedAt": "2026-10-25T00:00:00.000Z",
  "sources": [
    { "key": "blog", "name": "公式ブログ", "collectedUntil": "2026-10-24", "auto": true },
    { "key": "magazine", "name": "雑誌", "collectedUntil": null, "auto": false }
  ]
}
```

`collectedUntil` は YYYY-MM-DD（JST）。null は未確認（自動なら bot の報告が無い、手入力なら未設定）。`auto` は bot の稼働記録から出した日付か。

**移行 (#253):** 以前の応答は `lenses[].sources[].continuousUntil`（観点 × ソースの確認済み日付）だった。公開サイトを先に「`sources` があれば新表示、無ければ旧表示」にしてから Akashic を切り替える。stats Worker は JSON を中継するだけで、最大 30 分の更新待ちがある。

### 終了した観点の API

観点（Lens）ごとの管理は #253 で終了した。以下は認証・権限の検証後に **410 Gone** を返し、本文は処理しない。`Lens` / `Coverage` / `LensItemCheck` のテーブルと行は残す。

| エンドポイント | 権限 |
|---|---|
| `GET /lenses` / `POST /lenses` / `PATCH /lenses/:id` | read / write / write |
| `GET /coverage` / `PUT /coverage` | read / write |
| `GET /coverage/items` | read |
| `PUT /coverage/checks` / `POST /coverage/checks/bulk` | write（#233 段階3で終了） |

---

## 記事 (Articles)

公開サイト（世界新奈、`sekai-nina/sekai-nina-public`）の記事。akashic の DB が編集バッファで、書き込みは `dirty` になり、`/articles/push`（画面。admin のみ）で GitHub にまとめて push されるまで公開サイトには出ない。

想定する使い方は **「未反映の紐づけ（pending）を見て、抜粋を本文に反映し、applied にする」**:

1. `GET /articles?hasPending=true` で対象の記事を探す
2. `GET /articles/:shortId` で本文と `sources`（`status: "pending"` の行の `excerpt` が根拠の抜粋）を読む
3. `POST /articles/:shortId/sources/:sourceId/apply` で先に脚注番号 `sourceNo` を採る（公開判断）
4. 返った `sourceNo` で本文に `^[n]` を書き、`PATCH /articles/:shortId` に `body` と（apply が返した）`updatedAt` を渡して保存する

3 → 4 の順なのは、途中で止まっても「本文から参照されていない出典」（quote 記事では普通の状態）になるだけで、本文に宛先の無い `^[n]` が残らないため。

記事を起こすところから任せるときは、先に `POST /articles` で作る（`draft: true` かつ「AI 書きたて（未確認）」で作られるので、push されても公開サイトには出ない。公開は人が確認済みにしてから、記事の詳細ページの「サイトに公開する」で行う）。紐づけ（pending）がまだ無いアセットは、2 の前に `POST /articles/:shortId/sources` で紐づける。

書き込み系（PATCH / apply）は **`updatedAt` による楽観ロックが必須**。GET が返した `updatedAt`（ISO 8601）をそのまま渡し、その間に別の保存・取り込み・apply が入っていれば `409 {"reason": "conflict", "updatedAt": "<現在>"}` が返る（読み直して作り直す）。push は `updatedAt` を動かさないので、push を挟んでも通る。

エラー応答の `reason` は機械可読な区別用（409 が衝突以外にも使われる apply で見る）。`conflict` 以外の 409 は再試行しても解消しない。

### GET /articles

**クエリパラメータ:**

| パラメータ | 説明 |
|---|---|
| `q` | タイトル・本文の部分一致 |
| `type` | `attribute` / `event` / `quote` / `column` / `item` |
| `hasPending` | `true` で未反映の紐づけがある記事だけ |
| `dirty` | `true` で未 push の記事だけ |
| `includeDraft` | 既定 `true`。`false` で下書きを除く |
| `page` / `perPage` | ページング（`perPage` は最大 100、既定 20） |

**レスポンス:**

```json
{
  "items": [
    {
      "shortId": "ygoez7r",
      "path": "attribute/draft_呼ばれ方.md",
      "title": "呼ばれ方",
      "type": "attribute",
      "tags": ["呼び名"],
      "publishedAt": "2026-03-14",
      "articleUpdatedAt": "2026-03-14",
      "draft": true,
      "unlisted": false,
      "dirty": false,
      "editedAt": null,
      "updatedAt": "2026-09-15T16:11:34.995Z",
      "sourceCount": 3,
      "pendingCount": 1
    }
  ],
  "total": 1, "page": 1, "perPage": 20
}
```

`sourceCount` はキーの持ち主のクリアランスで見える行の数（`ArticleSource` は RLS 対象）。`pendingCount` と `hasPending` は **API から apply できる pending 行（`internal` 以下）だけ**を数える（下記）。

### POST /articles

記事を新規作成する。`title` と `type` が必須、残りは PATCH と同じ項目を省略可。`shortId` と `path` はサーバが採番する（クライアントは指定できない）。

```json
{
  "title": "Yes, me now?",
  "type": "quote",
  "tags": ["歌詞"],
  "body": "## 概要\n\n…",
  "date": "2026-09-01"
}
```

| フィールド | 型 | 備考 |
|---|---|---|
| `title` | string | **必須。空不可**（PATCH と違う）。`path` のファイル名になる |
| `type` | `attribute` / `event` / `quote` / `column` / `item` | **必須**。`path` のディレクトリになる |
| `tags` / `body` / `date` / `dateDisplay` / `dateMode` / `publishedAt` / `articleUpdatedAt` / `draft` / `unlisted` / `ongoing` | PATCH と同じ | 省略時は下の既定値。正規化・検証も PATCH と同じ |

**省略時の既定値:**

| フィールド | 既定 | 理由 |
|---|---|---|
| `draft` | `true` | 非公開。**2026-12-22 から push（まとめて・`POST /articles/:shortId/push`）は非公開の記事を送らない**（それ以前に作られた非公開の記事は公開リポジトリに載っている）。公開サイトに出すのは人が記事の詳細ページの「サイトに公開する」（#327。その 1 本をすぐ push する）、push 画面の「非公開」の欄でチェックを入れてまとめて push したとき（公開にしてから一緒に送る）か PATCH で `draft: false` にしたとき（作成時に `draft: false` を明示することもできる）。あわせて `needsReview: true`（AI 書きたて）で作られ、人が確認済みにするまで push 画面で選べない。PATCH + `POST /articles/:shortId/push` の経路は `needsReview` を見ない |
| `publishedAt` / `articleUpdatedAt` | 今日（JST） | Obsidian のテンプレートと同じ。呼び出し側が UTC で「今日」を計算すると JST 0〜9 時に 1 日ずれるので、省略してサーバに任せるのが安全 |
| `date` | null | event 以外はほぼ空。出来事の日は明示する |
| `tags` / `body` | `[]` / `""` | |
| `dateDisplay` / `dateMode` | null | |
| `unlisted` / `ongoing` | `false` | |

明示した `null` / `""` は空のまま（今日で埋めない）。

**採番規則:**

- `shortId`: 7 桁 base62 のランダム（公開サイトの `scripts/assign-slugs.ts` と同じ。衝突なら再採番）
- `path`: `<type>/<ファイル名>.md`。ファイル名はタイトルを **NFC に正規化 → 制御文字を除去 → ファイル名に使えない `/ \ : * ? " < > |` を全角 `／ ＼ ： ＊ ？ ” ＜ ＞ ｜` に置換 → 前後の空白を trim** したもの（上の例は `quote/Yes, me now？.md`）。**タイトルは NFC 正規化だけで、全角置換はしない**（`title` は `Yes, me now?` のまま）
- 409 は**導出後の path** で判定し、大文字小文字は区別しない（macOS の checkout が `abc.md` と `ABC.md` を同時に持てないため）。`Yes, me now?` と `Yes, me now？` は同じ `path` になるので衝突する。全角置換は多対一なので、`path_exists` の応答には既存記事の `title` も入る
- 判定は DB だけでなく**公開リポジトリの tree に対しても行う**（`ARTICLES_GITHUB_TOKEN` がある環境のみ。取り込み前のファイルと同じ path で作ると、次の取り込みが中断し、その記事も永久に push できなくなる）
- タイトルは NFC に正規化し、制御文字を取り除いてから保存する（`\u0000` は Postgres の `text` に入らず、他の C0 文字は公開リポジトリの `title:` に不可視文字として残る）
- 作成後にタイトルを変えても `path` は追随しない（PATCH と同じ）。`slug` は null、モデル外の frontmatter は空

**レスポンス:** `201` で `GET /articles/:shortId` と同じ形（`sources` は空）。`updatedAt` は続けて PATCH するときの楽観ロックに使う。

| ステータス | `reason` | 意味 |
|---|---|---|
| 400 | | JSON / 型の誤り、`title` / `type` の欠落・空（zod の検証。`reason` なし） |
| 400 | `invalid` | 暦に無い日付・本文の長さ超過・`dateMode` 不正（`fieldErrors` 付き） |
| 400 | `invalid_path` | `path` にできないタイトル（`.` / `_` 始まり、`readme` を含む、ファイル名が 255 バイト超）。理由は `fieldErrors.title` |
| 409 | `path_exists` | 同じ `path` の記事が既にある（大文字小文字は区別しない）。`{"reason": "path_exists", "path": "…", "shortId": "<既存>", "title": "<既存のタイトル>"}`。再試行せず、同じ題材ならその `shortId` を PATCH し、別の記事ならタイトルを変える |
| 409 | `path_exists_upstream` | 公開リポジトリに同じ `path` のファイルがあるが、akashic に取り込まれていない。**そのまま作ると取り込みが止まる**ので作らせない。別のタイトルにするか、先に `pnpm cli:import-articles` を実行してもらう |

書いたら `dirty = true` / `editedAt = now` になり、次の push で新規ファイルとして公開リポジトリに載る。`path` は必ず `<type>/` 始まりなので、`quiz/` 配下（実データ 3 本。`type` は `attribute`）はこの API からは作れない。出典（`ArticleSource`）は作成時には付かない。

### GET /articles/:shortId

```json
{
  "shortId": "ygoez7r",
  "path": "attribute/draft_呼ばれ方.md",
  "slug": null,
  "title": "呼ばれ方",
  "type": "attribute",
  "tags": ["呼び名"],
  "body": "## 本人が提案した呼び名\n\n- 「にぃたん」^[1]\n…",
  "date": "2025-04-10",
  "dateDisplay": "2025年4月10日〜2025年4月28日",
  "dateMode": null,
  "publishedAt": "2026-03-14",
  "articleUpdatedAt": "2026-03-14",
  "draft": true, "unlisted": false, "ongoing": false,
  "needsReview": true,
  "frontmatterExtraKeys": [],
  "dirty": false, "editedAt": null, "lastPushedAt": null,
  "updatedAt": "2026-09-15T16:11:34.995Z",
  "sources": [
    {
      "id": "cmu2bckbt000cd597c70p1isv",
      "status": "applied",
      "sourceNo": 1,
      "label": "坂井新奈ブログ「一生一度の 坂井新奈」",
      "url": "https://www.hinatazaka46.com/s/official/diary/detail/59569",
      "date": "2025-04-10",
      "classification": "public",
      "excerpt": "", "excerptType": null, "excerptStart": null, "excerptEnd": null, "note": "",
      "sortOrder": 0,
      "originalRef": "cmn3m8pho000qmoww7achsc61",
      "refArticle": null,
      "asset": {"id": "cmn3m8pho000qmoww7achsc61", "title": "…", "kind": "text", "canonicalDate": "2025-04-10T00:00:00.000Z", "classification": "internal"}
    },
    {
      "id": "cmu34rssz0001d5a54vg9h6op",
      "status": "pending",
      "sourceNo": null,
      "label": "",
      "url": null, "date": null,
      "classification": "internal",
      "excerpt": "本文から選んだ抜粋…", "excerptType": "body", "excerptStart": 120, "excerptEnd": 180, "note": "",
      "sortOrder": 2,
      "originalRef": null,
      "refArticle": null,
      "asset": {"id": "cmu2uyds80001jv048dzpukm7", "title": "おいしいよ〜😋", "kind": "text", "canonicalDate": null, "classification": "internal"}
    }
  ]
}
```

- `status`: `applied` = 本文の `^[n]` から参照される出典（frontmatter に載る）/ `pending` = akashic 側で紐づけただけで未反映 / `unresolved` = frontmatter にあるが Asset に解決できていない
- 日付の frontmatter 列（`date` / `publishedAt` / `articleUpdatedAt` / `sources[].date`）は `YYYY-MM-DD`（編集 UI と同じく暦日に丸める）。PATCH の入力と同じ形
- `needsReview` は「AI 書きたて（未確認）」の印（#327）。新規作成（`POST /articles`）と企画から作った記事で `true` になり、人が編集画面で確認済みにすると `false`。`true` の記事は push 画面で選べない（`POST /articles/:shortId/push` は止めない）。API からは変えられない。frontmatter には出ない
- `frontmatterExtraKeys` はモデル化していない frontmatter のキー名（`featured_quotes` 等）。API からは触れない（push 時にそのまま復元される）
- クリアランスを超える出典は返らない（RLS）。加えて **`classification` が `internal` より上の `pending` 行は API では返さない**（API からは apply できないので、抜粋だけ見せて本文に貼らせる経路を作らない。画面には出る）
- `sources[].asset` は Asset が削除済み（`assetId` が null）か、Asset の classification がキーのクリアランスを超えるとき `null`
- `sources[].refArticle` は別の記事を出典にした行（#320）の参照先 `{ "shortId", "title" }`。それ以外の行と、参照先が削除済みの行は `null`。記事出典の `url` は `/articles/<shortId>` で、`label` は空（公開サイトがその時のタイトルを出す）。記事出典は編集画面の記事パネルからだけ作れる（API からは作れない）

### PATCH /articles/:shortId

編集 UI と同じ 12 項目を部分更新する。渡した項目だけ変わる。`updatedAt` は必須。

```json
{
  "updatedAt": "2026-09-15T16:11:34.995Z",
  "body": "## 本人が提案した呼び名\n\n- 「にぃたん」^[1]\n- 「にな」^[3]\n",
  "articleUpdatedAt": "2026-09-16"
}
```

| フィールド | 型 | 備考 |
|---|---|---|
| `title` | string | 空も可（下書き） |
| `type` | `attribute` / `event` / `quote` / `column` / `item` / null | |
| `tags` | string[] | 全置換。この並びで公開サイトに出る。trim と重複除去あり |
| `body` | string | frontmatter を除いた Markdown。`\r\n` は `\n` に、先頭の空行は落とす（UI と同じ正規化） |
| `date` / `publishedAt` / `articleUpdatedAt` | `YYYY-MM-DD` / `""` / null | 暦に無い日付は 400 |
| `dateDisplay` | string / null | |
| `dateMode` | `single` / `range` / null | |
| `draft` / `unlisted` / `ongoing` | boolean | |

- `null` で消せるのは `type` / 日付 3 列 / `dateDisplay` / `dateMode` だけ。`title` / `body` / `tags` / 真偽値に `null` は 400（`tags` を空にするなら `[]`）
- `body` の上限は 200,000 文字（編集 UI と同じ `BODY_MAX_LENGTH`）
- 未知のキーは無視する。`path` / `shortId` / `slug` / `frontmatterExtra` / 出典は変えられない
- **変わっていなければ書かない**（`changed` が空で返り、`dirty` / `editedAt` も立たない）
- 書いたら `dirty = true` / `editedAt = now` になり、次の push に載る

**レスポンス:**

```json
{"shortId": "ygoez7r", "changed": ["body", "articleUpdatedAt"], "updatedAt": "2026-09-15T20:35:45.692Z"}
```

| ステータス | 意味 |
|---|---|
| 400 | JSON / 型の誤り、`updatedAt` 欠落、更新項目なし、`dateMode` 不正、暦に無い日付・本文の長さ超過（`fieldErrors` 付き） |
| 404 | 記事が無い |
| 409 | `updatedAt` が現在と違う。`{"error": …, "reason": "conflict", "updatedAt": "<現在>"}` |

### POST /articles/:shortId/append

本文を置き換えて出典を足す（#209）。**本文の置き換えと出典の追加を 1 トランザクションで**行う。Discord bot が一覧記事（出演一覧・雑誌掲載一覧 等）に 1 行足すのに使う。行の挿入位置や連番の振り直しは呼び出し側が決め、追記後の本文全体を渡す。

```json
{
  "updatedAt": "2026-10-03T06:42:42.577Z",
  "body": "…| 384 | 2026/10/12 | [企画名](https://lemino…) | ○ | … |\n",
  "articleUpdatedAt": "2026-10-12",
  "sources": [
    { "assetId": "cmn…", "url": "https://lemino.docomo.ne.jp/…", "label": "日向坂で会いましょう【企画名】#384", "date": "2026-10-12" }
  ]
}
```

| フィールド | 型 | 備考 |
|---|---|---|
| `updatedAt` | string | 必須。`GET /articles/:shortId` で読んだ値（楽観ロック） |
| `body` | string | 必須。追記後の本文全体（frontmatter を除く）。PATCH と同じ正規化・上限 |
| `articleUpdatedAt` | `YYYY-MM-DD` / null | frontmatter の `updated_at`。省略で変えない |
| `sources` | array | 最大 20。各要素は `assetId` か `url` のどちらかが必須。`label`（省略でアセットのタイトル）/ `date`（`YYYY-MM-DD`）は任意 |

- 出典は `applied` / `public` で作る（push で frontmatter の `source[]` に載り、`ref` は `assetId`）。脚注番号（`id`）は振らない（一覧記事の表は `^[n]` を使わない）。並びは既存の出典の後ろ
- **同じアセット（`assetId` が無ければ同じ URL）の出典が既にあれば足さない。** 再送しても重複しない
- `assetId` はキーの持ち主のクリアランスで見えるもの、かつ **`internal` 以下**だけ（apply と同じ上限。見えなければ 400、`internal` より上なら 403）。出典は public で作られ ref と label が公開リポジトリに載るため
- 本文も出典も変わらなければ何も書かない（`changed: []` / `addedSources: 0`）
- 書いたら `dirty = true`。公開は `POST /articles/:shortId/push`
- 足した出典は記事の企画 (`Article.dossierId`) にも素材として入る (#337。企画が無ければ作る)。応答には出さない。失敗しても append は成功のまま (`pnpm cli:sync-article-dossiers` で直す)

**レスポンス:** `{"shortId", "changed": ["body", "articleUpdatedAt"], "addedSources": 1, "hadPendingEdits": false, "updatedAt": "…"}`

`hadPendingEdits` は **書く前から push 待ちだった**（= 人の未 push の編集が残っている）。このとき呼び出し側は自動で push せず、人に任せる。

| ステータス | 意味 |
|---|---|
| 400 | JSON / 型の誤り、`updatedAt` 欠落、本文の検証エラー（`fieldErrors`）、見えない `assetId` |
| 403 | `assetId` が `internal` より上 |
| 404 | 記事が無い |
| 409 | `updatedAt` が現在と違う。`{"reason": "conflict", "updatedAt": "<現在>"}` |

### POST /articles/:shortId/push

**この記事 1 本だけ**を公開リポジトリに push する（#209）。permission `article_push` を持つキーだけ（`write` だけでは押せない。MCP や AI エージェント用のキーに公開までさせないため）。`pnpm cli:keygen <email> <name> read,write,article_push` で発行する。

```json
{ "subject": "日向坂で会いましょう#384 を出演一覧に追記", "expectedUpdatedAt": "2026-10-12T00:01:02.345Z" }
```

body は省略可（`subject` を省くと既定のコミットメッセージ）。`expectedUpdatedAt` に append の応答の `updatedAt` を渡すと、それ以降に記事が編集されていたら push せず 409 を返す（bot が書いた直後に人が足した編集を、bot の push でまとめて出さない）。

**push はその記事の未 push の変更をすべて出す。** append の応答の `hadPendingEdits` が真（書く前から人の未 push の編集があった）なら、呼び出し側は push せず人に任せること。サーバはこれを強制しない。

**レスポンス:** `{"shortId", "pushed": 1, "unchanged": 0, "blocked": 0, "conflicts": 0, "commitUrl": "https://github.com/…", "dbError": null, "draft": false}`

- **非公開 (`draft: true`) の記事は送らない**（`pushed: 0`・`draft: true` で返す。2026-12-22）。公開リポジトリに出すのは人が「公開する」（記事の詳細・作業台）を押したときだけ。PATCH で `draft: false` にしてから押せば送る

- push 待ちでなければ何もしない（`pushed: 0`）
- `conflicts: 1` は GitHub 側が先に変わっている（Akashic で `pnpm cli:import-articles` してから押し直す）
- 記事が無ければ 404。`expectedUpdatedAt` と食い違えば 409（`reason: "conflict"`）
- スナップ（`type: attribute`）の「ひとこと」は、この API では読み書きできない。題か本文を変えると確認が外れ、次の push で frontmatter の `hitokoto` が消えることがある（人が編集画面で「確認済みにする」を付けると戻る。`docs/article-studio-design.md`）
- 本文かひとことに、出典か企画にあるトークと同じ文があれば送らず 409（`{"error", "reason": "talk_copies", "copies": <か所の数>}`）。「それでも出す」は人が `/articles/push` か記事の画面でだけ選べる（API に印を渡す口は無い）。確かめられなければ 503（`reason: "talk_check_failed"`）
- 本文に、入れられない素材の画像か、まだ「自分で撮った / 引用」を選んでいない写真があれば送らず 409（`{"error", "reason": "images_unchecked"}`）。人が記事の「公開する」か `/articles/push` で選ぶ
- タグが空のスナップ（`type: "attribute"`）が新しくサイトに出るときは、送らず 409（`{"error", "reason": "no_tags"}`）。`tags` を 1 つ以上付けてから押し直す。公開中のスナップの更新は止めない
- GitHub の 422（読んでから commit するまでにブランチが進んだ）は 409（`reason: "branch_moved"`）。少し待って再送する。それ以外の GitHub の失敗は 502
- `ARTICLES_GITHUB_TOKEN` が未設定なら 503
- push したら監査ログに `article.push` を残す（画面の一括 push と同じ）

### POST /articles/:shortId/sources

アセット（と抜粋）を記事に **pending** で紐づける（#110）。公開はされない（公開は次節の apply）。画面の「記事に追加」と同じ domain 関数（`addArticleSource` → `addAssetToArticle` と同じ規則）。

```json
{
  "assetId": "cmn3mpcty01jymowwnddkbqu4",
  "label": "坂井新奈ブログ「17さい！」",
  "excerpt": "……",
  "excerptType": "body",
  "excerptStart": 120,
  "excerptEnd": 180
}
```

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `assetId` | string | ✓ | 紐づけるアセット |
| `label` | string (≤500) | | 出典の表示名。省略時は空（apply 時に Asset のタイトルで埋まる） |
| `excerpt` | string (≤10000) | | 本文に反映したい抜粋 |
| `excerptType` | `TextType` | | 抜粋の出どころ（`body` / `ocr` / `transcript` など） |
| `excerptStart` / `excerptEnd` | int ≥ 0 | | 抜粋の位置（start ≤ end） |

- 応答 `201`: `GET /articles/:shortId` の `sources[]` と同じ形（`id` / `status: "pending"` / `classification` / `asset` …）に `shortId` を足したもの。`id` を apply の `:sourceId` に渡す
- `classification` は元アセットから継承する。同じアセットを抜粋ごとに何度でも紐づけられる（重複チェックなし）
- **`internal` より上のアセットは 403**（`reason: "above_limit"`）。API キーからは apply できず、記事詳細でも返さないため、紐づけた時点で断る（画面からは紐づけられる）
- 見えない / 存在しないアセットは 404（`reason: "asset_not_found"`）、記事が無ければ 404（`reason: "article_not_found"`）
- pending の追加は push の出力に影響しないので、記事の `updatedAt` / `dirty` / `editedAt` は変わらない（楽観ロック不要）
- 監査ログ `article.source.add`（画面の「記事に追加」でも書く）
- 紐づけたアセットは記事の企画 (`Article.dossierId`) にも素材として入る (#337)。企画が無ければ作る。企画にもう同じアセットがあれば足さない。企画より機密が上のアセットは足さない。画面で候補を外すと、企画からも消える (企画で人がメモ・抜粋を書いたものは残し、「記事に足さない」にする)

### POST /articles/:shortId/sources/:sourceId/apply

`pending` の紐づけを `applied` にし、脚注番号を採番して返す。**公開を決める操作**: `ArticleSource` の classification が `public` になり、次の push でこの出典の `label` / `ref`（Asset ID）が公開リポジトリの frontmatter に載る。

```json
{"updatedAt": "2026-09-15T16:11:34.995Z"}
```

- `sourceNo` は `max(既存の脚注番号 ∪ 本文の ^[n]) + 1`。`sortOrder` は既存の出典の末尾
- `label` が空なら Asset のタイトルで埋める。`url` / `date` は付けない
- `excerpt` / `note` は残る（public 行になるので akashic 内では誰でも読める = 抜粋ごと公開判断）
- Article に `dirty = true` / `editedAt = now` が立つ
- 403 の判定は **出典行の `classification`（紐づけ時のアセットの値）と Asset の現在の `classification` の両方**に掛ける。紐づけ後にアセットが confidential に上げられていれば反映できない

**レスポンス:**

```json
{"shortId": "ygoez7r", "sourceId": "cmu34rssz0001d5a54vg9h6op", "sourceNo": 3, "updatedAt": "2026-09-15T20:35:15.234Z"}
```

| ステータス | `reason` | 意味 |
|---|---|---|
| 400 | | `updatedAt` 欠落・不正 |
| 403 | `above_limit` | 出典（またはその Asset）の classification が `internal` より上（画面から人間が行う） |
| 404 | `not_found` | 記事か紐づけが無い / クリアランスが足りず見えない（Asset が見えない場合を含む）/ 別の記事の紐づけ |
| 409 | `not_pending` | 既に反映済みか取り込み由来の出典。再試行しない |
| 409 | `asset_missing` | 紐づけ先の Asset が削除済み。再試行しない（画面のふぃたんがネットで見つけたページの、URL だけの出典は反映できる） |
| 409 | `conflict` | `updatedAt` が現在と違う。`updatedAt` に現在の値が付くので、それで再試行するか読み直す |

記事の削除 API は無い（削除は画面から人間が行う）。出典を pending で紐づける API は #110。

---

## ドシエ (Dossiers)

`GET /dossiers`（一覧）と `GET /dossiers/:id`（詳細。アイテムのテキスト・出典・エンティティ込み）。RLS は所有者と `viewMode` で決まる（`withSession`）。

- `GET /dossiers` は作った新しい順（`createdAt` の降順）
- **`GET /dossiers` にはクリップのプール（`kind = clips` のドシエ、#41）は出ない。** 記事未定の抜粋の置き場で、画面の `/clips` 専用。`GET /dossiers/:id` は id を直接指定すれば返す（RLS 内なので可視性は変わらない）
- `GET /dossiers/:id` の `items[].mediaStartSec` / `mediaEndSec` は、動画・音声のどこを抜き出したか（元のファイルの頭からの秒。無ければ `null`。終わりだけ `null` のこともある）
- `POST /dossiers/:id/external-image` はプールには使えない（400）

### GET /dossiers/:id/article

ドシエの記事テンプレート（#169）と、このドシエを素材にした記事を返す。`POST` で何を送ればよいかを知るためのもの。

```json
{
  "dossierId": "…",
  "container": null,
  "template": "quote_blog",
  "templateSupported": true,
  "suggestedTemplate": "quote_blog",
  "selectableTemplates": ["quote_blog", "quote_situational", "attribute", "outing", "item", "column"],
  "articles": [{"id": "…", "shortId": "HtP8cV6", "title": "ブログ「だいすき！」", "type": "quote", "draft": false}]
}
```

- `container` は `meetgreet` / `live` / `null`。**器に使われているドシエは `/meetgreets/:id/article` から作る**（`POST` は 400）。器が呼び出し側の機密より上だと `null` に見えるが、その場合も `template` が `meetgreet` / `live` なので `POST` は 400
- `template` は `Dossier.articleTemplate`（`meetgreet` / `live` / `outing` / `quote_blog` / `quote_situational` / `attribute` / `item` / `column`、未設定は `null`）。`templateSupported` が `false` なら、決まってはいるがまだ組み立てに対応していない（`meetgreet` / `live` は器側で組むので `true`）
- `suggestedTemplate` は紐づく記事の型から推した既定値（`attribute` → `attribute`、`event` → `outing`、`item` → `item`、`column` → `column`、`quote` → タイトルが「ブログ「」で始まるか `『…』より` なら `quote_blog`、それ以外 `quote_situational`。推せなければ `null`）
- `selectableTemplates` は器を持たないドシエが `POST` の `template` に指定できるもの（実装済みのものだけ。`quote_blog` / `quote_situational` / `attribute` / `outing` / `item` / `column`。`meetgreet` / `live` は器側）

### POST /dossiers/:id/article

器（MeetGreet / Live）を持たないドシエから記事を生成する。本体は `POST /meetgreets/:id/article` と同じ（`dryRun` / `expectedDigest` / `exclude` / `restore` の意味・制約・レスポンスも同じ）で、次の 2 つが足される。

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `template` | string | 未設定なら必須 | 記事テンプレート。`selectableTemplates` のいずれか。未設定のドシエに決める（監査ログ `dossier.template.set`）。**記事を作った後は別の型に変えられない**（400）。既に同じ値ならそのまま。**永続化されるのは保存のときだけ**で、`dryRun` / `restore` と併せたときはその要求の間だけ当てる（`dryRun` は書き込まない、の約束を守る） |
| `articleId` | string | 記事が 2 本以上のとき必須 | 追記する記事。`GET` の `articles[].id`。1 本ならそれに追記、0 本なら新規作成 |
| `aiDraft` | object \| null | | **本文を AI が書くテンプレート**（`attribute` / `outing` / `quote_situational` / `item` / `column`）の新規作成で、`dryRun` が返した `aiDraft` をそのまま渡す（`{ body, tags, title, date, dateDisplay }`。`body` ≤ 20,000 字、`tags` ≤ 10）。保存で生成し直すと別の文になり `expectedDigest` が合わないため。`null` か省略なら AI を使わず骨組み（出典だけ採番、本文はプレースホルダ）で作る。`dryRun` / `restore` とは併用できない（400） |

- テンプレートが未設定のまま送ると 400（`template` で決めてから）
- クリップのプール（`kind = clips`）は 400。器に使われているドシエも 400
- **保存はドシエの編集権限が要る**（`editMode` と所有者。`dryRun` は見えれば可）。無ければ 403
- 作った記事は `Article.dossierId` でドシエに紐づく（`GET /dossiers/:id/article` の `articles[]` で辿れる）
- 「足さない」(画面では「入れない」) は `Dossier.articleExclusions` に覚える（形式は MeetGreet と同じ）。**ドシエ単位で 1 つ**なので、同じドシエから記事を 2 本作っている場合は両方に効く
- 本文に載る機密レベルの上限（`internal`）、出典の作り方、`dirty` の扱いはミーグリと同じ
- **本文を AI が書くテンプレートの `dryRun` は Claude を 1 回呼ぶ**（数十秒・数十円。`/costs` に `akashic.article_body` で積まれ、監査ログ `dossier.article.ai` が残る。`dryRun` で書き込むのはこの 2 つと、`item` の購入リンクの題（空か店の名前だけのキャプションにページタイトルを書く）だけ）。**ドシエの編集権限が要る**（見えるだけの人に費用を使わせない。403）。`dryRun` の応答は常に `ai` と `aiDraft` を持ち、AI を使わないテンプレート（`quote_blog` / ミーグリ）では両方 `null`。`ai` は `{ status: "generated" | "unavailable", model, reason, included, truncated, usage: { inputTokens, cachedInputTokens, outputTokens } | null, costUsd, talkBlocked }`。**トーク（有料）の文と 12 字以上続けて同じ所があれば 1 回だけ言い直させ、残ったら使わせない**（`status: "unavailable"`・`aiDraft: null`。`talkBlocked` は使わなかった下書きと重なっている所 `{ body, copies: [{ text, label }] }`、それ以外は `null`）。`ANTHROPIC_API_KEY` が無い・Claude が失敗したときは `status: "unavailable"` で本文がプレースホルダの骨組みになる（保存はできる）。追記では AI を呼ばない（地の文は人のもの）
- **新規作成の `expectedDigest` は本文 + 出典で取る**（AI の本文は素材と独立なので、本文だけだと `dryRun` のあとで素材が増減して脚注の宛先がずれても気づけない）。`dryRun` の `digest` をそのまま渡せばよい。**本文を AI が書くテンプレートは出典だけで取る**（`aiDraft.body` は人が直してから渡してよい。作業台は下書きをエディタで直してから作る）
- `aiDraft.body` の `^[n]` は出典に無い番号（AI が作った / 古い下書き）を落として保存する。宛先の無い脚注を公開リポジトリに出さないため
- AI が書いた記事は **「AI 書きたて（未確認）」（`needsReview: true`）で保存される**（#327）。記事の編集画面で読んで直し、「確認済みにする」を付けて保存すると公開できる。機械で完成するテンプレート（`quote_blog` / `live` / ミーグリ）は確認済みで作る
- **作る記事は非公開（`draft: true`）**（2026-12-22）。push（まとめて・1 本とも）は非公開の記事を送らない。公開リポジトリに出すのは人が「公開する」を押したとき

テンプレートごとの形:

| template | 記事の型 | 本文 | 備考 |
|---|---|---|---|
| `quote_blog` | `quote` | 「坂井新奈ブログでの名言を紹介する。」（記事なら「『X』での坂井新奈の名言を紹介する。」）+ ドシエの抜粋を `>` の引用ブロックで併記 | 本人ブログ **1 本**か、記事（雑誌のページの OCR・Web の記事の本文など、ブログ・トーク以外の出典）**1 件**の抜粋だけを使う（抜粋のあるブログ・記事が合わせて 2 件以上なら 400。ひなたぼっこ日記・トーク・ブログ画像の抜粋は数えない。同じ URL の雑誌のページは 1 件にまとめる）。タイトルはブログなら `坂井新奈ブログ「X」` → `ブログ「X」`、記事なら出典の題 X から `『X』より`。出典は抜粋のある 1 件（ラベルは出典の題、日付は投稿日か `canonicalDate`、URL が無ければリンク無し）。`date` / 関連メディアは持たない。追記は増えた抜粋を末尾に足す |
| `attribute` | `attribute` | **AI（Claude）が書く**: リード 1 文 + 事実の箇条書き、各事実に `^[n]`（出典番号は素材と同じ採番: ブログ → トーク） | タイトル = ドシエのタイトル。`date` 無し。tags は既存タグから選ぶよう AI に指示する（保証はしない。他メンバー名可）。`[[…]]` は公開済み記事のタイトルにだけ張るよう指示する。**ドシエに画像しか入っていないブログは、同じ URL の本文アセットを素材に足して出典の宛先にする**（人はブログを読んで書くため。RLS と機密の上限は同じに効く。`outing` / `quote_situational` / `item` も同じ）。「AI 書きたて（未確認）」で保存。追記は本文に足すものが無い（新しい素材を反映するには記事の編集画面で手で書く。作り直しは後続） |
| `outing` | `event` | **AI が書く**: 冒頭 1〜2 文 + 場所 / 行動ごとの `##` と事実の箇条書き `^[n]`（引用しない）。そのあとに機械で `## 関連メディア`（画像・動画のトークとブログ画像をリンクで、TikTok を埋め込みで、1 つの箇条書きに。文章のトークは出典にだけ。URL 付きの番組・動画・音声は `【動画】` のように種別だけで載る。AI が書いてしまった同名の章は落とす） | タイトル = ドシエのタイトル。`date` / `date_display` は AI の提案（日が分からなければ月の 1 日 + 「YYYY年M月頃」）。tags = 同行者 + カテゴリ。**`locations` は場所候補から**（聖地に昇格済みなら `{ name, place_id }`、未昇格で座標があれば `{ name, lat, lng, google_maps_url? }`、座標も無ければ落とす。**昇格先の聖地が `internal` を超える / 見えない候補は記事にも AI にも出さない**）。昇格済みの候補は**非公開の聖地も含めて**記事の `ArticlePlace` に紐づける（frontmatter に出るのは push 時に `internal` 以下のものだけ。#283）。候補の確度・理由はその訪問に引き継ぐ（#333）。本文の聖地のカードは `place_id:` / `lat:` / `lng:` の行を持つ。場所候補の名前・住所・Google マップ URL も AI に渡す（編集メモは渡さない）。**新規作成では、場所のカードをその場所の話が出る章の最後に自動で入れる**（どの章か決められなければ最後の `## 場所`。本文にもうある場所は足さない。追記では足さない → `docs/article-studio-design.md`）。「AI 書きたて（未確認）」。追記は関連メディアを足し、文字起こし・抜粋・メモのある番組・動画だけ AI が本文に組み込む（`locations` は追記で更新しない。場所候補を足したら記事の編集画面で） |
| `quote_situational` | `quote` | **AI が書く**: 状況の地の文 → `>` 発言 → 反応 1 文 | **タイトルは AI が実際の発言の表記に整えてよい**（ドシエのタイトルは目安。`yes, me now?` → `Yes, me now?`。path もそのタイトルで決まる。同名の記事があれば 409）。`date` / `date_display` は発言の時期（分からなければ素材の投稿日 + 「頃」）、tags は関係するメンバー。関連メディアは出さない。「AI 書きたて（未確認）」。追記は本文に足すものが無い |
| `item` | `item` | 冒頭に機械でサムネの `<img>`（企画の外部画像。キャプション「サムネ」、無ければ先頭の 1 枚。frontmatter の `thumbnail` にも入れ、公開サイトの「物」の一覧に出る）。**AI が書く**: リード 1〜2 文 + 事実の箇条書き `^[n]`。そのあとに機械で `## 購入リンク`（企画の外部リンクのうち TikTok 以外をリンクカードで。題はアイテムのキャプション。空か店の名前だけ（「アマゾン」「楽天」など）ならプレビュー（`dryRun`）と組み込みの案を作るときにリンク先のページのタイトルを取ってキャプションに書く（Amazon の「Amazon.co.jp: … : カテゴリ」は商品名だけにする）。取れなければ物の名前。Amazon のカードには保存の直前に商品画像（`image:`）を足す。前からある記事のカードは `pnpm cli:backfill-amazon-cards` で埋める）と `## 関連メディア`（`outing` と同じ。画像・動画のトークとブログ画像をリンクで、TikTok を埋め込みで。文章のトークは出典にだけ。URL 付きの番組・動画・音声は `【動画】` のように種別だけで載る。AI が書いてしまった同名の章は落とす） | タイトル = ドシエのタイトル（= 物の名前）。`date` / `date_display` は AI の提案（その物が話に出た最も早い時期。分からなければ月の 1 日 + 「YYYY年M月頃」）。tags = 関係するメンバー + カテゴリ。場所候補は使わない。「AI 書きたて（未確認）」。追記は購入リンクと関連メディアを足し、文字起こし・抜粋・メモのある番組・動画だけ AI が本文に組み込む（サムネは追記で更新しない。外部リンク・外部画像は反映待ちには数えない） |
| `column` | `column` | **AI が書く**: 決まった章立ての無い読み物の下書き、素材にもとづく文に `^[n]`。機械が足す章は無い | タイトル = ドシエのタイトル。`date` 無し。人が白紙から書くコラム（画面の `/studio/new`）と同じ種類で、`aiDraft.body` はそのまま本文になる（番号や空白を落とさない） |

（`meetgreet` / `live` は器側で組む: `POST /meetgreets/:id/article` / `POST /lives/:id/article`）

## 顔認識 (Faces)

推論ワーカー（[sekai-nina-omokage](https://github.com/sekai-nina/sekai-nina-omokage)）が叩く API（#384）。ワーカーは **`face_worker` だけを持つキー**で叩く（read / write は持たせない）。`GET /faces/appearances` と `GET /faces/assets/:id/original` は `read` のキーでも叩ける（#395。discord bot 用）。読める・書ける範囲はキーの持ち主のクリアランスで決まる（RLS）。設計は [face-design.md](./face-design.md)。

### GET /faces/queue

まだ `modelVersion` で処理していない画像（`kind = image`・Drive に実体がある）と、タグ「トーク」の動画（200 MB まで。#403）を新しい順に返す。`kind` で見分ける。

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `modelVersion` | string | （必須） | 推論したモデルのバージョン（例: `buffalo_l@1`）。英数字と `. _ @ : -` の 64 文字まで |
| `videoModelVersion` | string | `modelVersion` | 動画だけに使う処理済みの版（例: `buffalo_l@3:video1`）。形式は `modelVersion` と同じ。画像の再走査を避けて動画だけ再処理する |
| `limit` | number | 50 | 1〜200 |
| `count` | `1` | - | 付けると `remaining`（残りの件数）を数えて返す。画像全体を数えるので、毎回のポーリングでは付けない（付けなければ `null`） |

```json
{
  "items": [
    { "id": "cm...", "kind": "image", "mimeType": "image/jpeg", "fileSize": 812345, "thumbnailUrl": "https://r2.sekai-nina.com/thumbnails/cm.../gallery.webp", "createdAt": "2026-11-08T14:06:41.920Z", "driveFileId": "1AbC..." }
  ],
  "remaining": null
}
```

`driveFileId` は元ファイルの Google Drive のファイル ID。ワーカーは自分の `drive.readonly` の認証で Drive から直接取る（`/faces/assets/:id/original` を使うと Vercel の Fast Origin Transfer で課金される。2026-11 に約 257 GB かかった）。queue の候補は 5 分使い回すので、その間に上のクリアランスへ変えられた画像も取れてしまうが、結果の書き込み（`PUT /faces/assets/:id`）は RLS で 404 になる。

### GET /faces/assets/:id/original

元画像のバイナリ（`Content-Type` はアセットの `mimeType`）。`/api/drive-image` はログインのセッションが要るので、ワーカー用に別に持つ。権限は `face_worker` か `read`。

| ステータス | 意味 |
|---|---|
| 404 | アセットが無い・見えない・画像ではない・Drive に実体が無い |
| 206 | `Range: bytes=<start>-<end>` を付けたとき。その範囲だけを返し、`Content-Range: bytes <start>-<end>/<全体>` を付ける。範囲は 4.4 MB まで（`end` を省くと 4.4 MB 分）。動画はこれで小分けに取る（#403） |
| 413 | 4.4 MB を超える（Vercel の応答上限）。画像は `thumbnailUrl` に落として処理する。動画は `Range` で取る |
| 416 | `Range` の形が違う・ファイルの大きさを超える |
| 502 | Drive からの取得に失敗（一時的なものとして後で取り直す） |

### PUT /faces/assets/:id

1 枚の画像の推論結果を書き込む。顔が 0 個でも `faces: []` で送る（`FaceScan` を記録して、次の queue に出さない）。

取り直しても直らない失敗（元画像が 404・413 でサムネイルも無い・画像として読めない）は、`{"modelVersion": "...", "faces": [], "error": "<理由>"}` を送る。顔とタグには触らず、失敗として記録して queue から外す（送らないと、その画像が queue の先頭に居座る）。一時的な失敗（502 など）では送らず、次の回に取り直す。

```json
{
  "modelVersion": "buffalo_l@1",
  "faces": [
    {
      "bbox": [0.42, 0.23, 0.50, 0.38],
      "detScore": 0.88,
      "embedding": "<float32 × 512 のリトルエンディアンを base64 で>",
      "predictedEntityId": "cmmtp8vrg0004mo381neyztvn",
      "similarity": 0.61
    }
  ]
}
```

| フィールド | 説明 |
|---|---|
| `bbox` | 顔の枠 `[x1, y1, x2, y2]`。画像の幅・高さに対する 0〜1 の割合 |
| `detScore` | 顔検出の確からしさ（0〜1） |
| `embedding` | L2 正規化した float32 × 512（2,048 バイト）の base64。NaN / Inf を含むもの・ノルムが 1 から 0.01 以上ずれるものは 400 |
| `predictedEntityId` | いちばん似ていた person エンティティ。参照が空なら `null` |
| `similarity` | そのメンバーとのコサイン類似度（-1〜1）。`null` 可 |
| `frameSec` | 動画の何秒目の顔か（0 以上。#403）。画像は省くか `null`。動画では、切り出したコマの顔からメンバーごとにいちばん似ていた顔を送る |
| `videoEvidence` | 任意。`{version: "nina-temporal-v1", distinctBins: 整数0〜10000, spanSec: 0〜86400}`。ワーカーが類似度0.4・検出0.5・候補差0.05・同一匿名トラック・最大間隔1秒・0.5秒枠で集計した最良区間。動画の坂井新奈は2枠以上かつ0.5秒以上ないと確認待ち。省略した旧ワーカーも確認待ち。実際のアセット種別で判断する |

- 1 枚あたり 100 顔まで
- 同じ画像の、**人が見ていない結果（`auto` / `pending`）は置き換える**。人が確定・却下した顔は残す
- 類似度が **0.40 以上**の顔は `AssetEntity`（`roleLabel = "face"`）を自動で付ける。閾値はサーバーが持つ。次の場合は付けずに `pending`（人の確認待ち）にする
  - 「坂井新奈は出ていない」（`ninaAbsent`）の画像で坂井新奈と判定した顔
  - 同じアセットで、人が却下済みのメンバー
- 前回自動で付けたメンバーのうち、今回付かなくなったものの `face` タグは外す。人が付けたタグ（`author` / `subject` / `出演` など。手入力で `face` と書いたものも含む）と、人が確定した顔のメンバーのタグには触らない。同じメンバーのタグが既にあれば `roleLabel` は変えない
- `error`（任意）: 取り直しても直らない失敗の理由（500 文字まで）。付けるなら `faces` は空にする
- モデルは 1 つずつ動かす。新旧のワーカーが同じ画像に書くと、後から書いた方の結果が残る

**レスポンス:**

```json
{ "auto": 1, "pending": 0, "tagsAdded": ["cmmtp8vrg0004mo381neyztvn"], "tagsRemoved": [] }
```

400: 形が不正・`predictedEntityId` が person のエンティティではない。404: アセットが無い・見えない・画像ではない・Drive に実体が無い（queue と同じ対象）。

### GET /faces/references

参照に足す顔。**人が見た顔（確定・却下）だけ**を返す（自動で付けた顔は返さない。間違いが参照に混ざって広がるのを防ぐ）。id の昇順で、`next` が `null` になるまで `after=<next>` で続きを取る。

- `entityId`: 正解のメンバー。そのメンバーの手本にする
- `negativeEntityId`（#447）: 推定のメンバーを人が却下し、正解の無い顔（Discord の ❌ など）の、却下されたメンバー。「そのメンバーではない」手本にする。ワーカーは、そのメンバーではない手本のほうが、そのメンバーの手本より 0.05 を超えて近い顔を、そのメンバーと推定しない
- どちらかがあれば `embedding` が付く

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `after` | string | - | 前のページの `next` |
| `limit` | number | 1000 | 1〜1000 |
| `updatedAfter` | ISO8601 | - | 付けると**差分**を返す（#420）。下を参照 |
| `manifest` | `1` | - | 付けると全件の**一覧**（id と版の印だけ。特徴量なし）を返す。`limit` は 1〜20000（既定 20000）。下を参照 |
| `ids` | string | - | カンマ区切りの id（200 件まで）。その手本だけを返す。`manifest`・`ids`・`updatedAfter` は 1 つだけ付ける |

```json
{
  "items": [
    { "id": "cm...", "assetId": "cm...", "entityId": "cm...", "negativeEntityId": null, "modelVersion": "buffalo_l@3", "embedding": "<base64>", "reviewedAt": "2026-11-10T03:00:00.000Z", "updatedAt": "2026-11-10T03:00:00.000Z", "rev": "Zk3v0aQ_1x" },
    { "id": "cm...", "assetId": "cm...", "entityId": null, "negativeEntityId": "cm...", "modelVersion": "buffalo_l@3", "embedding": "<base64>", "reviewedAt": "2026-11-14T03:00:00.000Z", "updatedAt": "2026-11-14T03:00:00.000Z", "rev": "b7Yt-2LmPq" }
  ],
  "next": null
}
```

**差分（`updatedAfter`）**: その時刻より後に変わった、人が見た顔（確定・却下）を `(updatedAt, id)` の昇順で返す。`next` は `"<updatedAt>|<id>"` の形で、そのまま `after` に渡す。手本にならない顔（メンバー以外。判断し直して手本から外れた顔を含む）は `entityId: null`・`negativeEntityId: null`・`embedding: null` で返すので、呼ぶ側は手本から外す。人が判断を変えたときと、推論し直しで判断を引き継いだとき（#386。特徴量の差し替え）に `updatedAt` が進む。アセットごと消えた顔・機密が変わって見えなくなった（見えるようになった）顔は差分に出ないので、ワーカーは 1 日 1 回、下の一覧と突き合わせる

**一覧（`manifest=1`）と指定（`ids`）**: 全件（約 46 MB）を取り直さずに、手元の手本が最新かを確かめるため。一覧は `{ "manifest": [["<id>", "<rev>"], …], "next": null }`（id の昇順。約 1 万 7 千件で約 0.7 MB）。`rev` は手本 1 件の版の印で、メンバー・モデルの版・`updatedAt` のどれかが変われば変わる（全件・差分・指定の各項目にも同じ値が付く）。呼ぶ側は一覧に無い顔を手元から外し、`rev` が違う・手元に無い顔だけを `ids` で取る。`ids` で返らなかった顔は、手本でなくなったか見えない顔。何も変わっていなければ特徴量は 1 件も送らない

### GET /faces/appearances

顔認識で、その人物が写っている画像のうち `createdAfter` 以降に登録されたもの（登録の古い順。#395）。権限は `read`。discord bot が「他のメンバーのトーク・ブログに坂井新奈が写っていたら流す」ために数分おきに叩く。

- 写っている = 自動（`auto`）の推定か、人が見た顔（`confirmed` / `rejected`）の正解がその人物。確認待ち（`pending`）は入れない
- **その人物が書き手（`author`）の画像は除く。** 親（ブログ本文など、`parent_child` の元）の書き手も見る
- 顔認識は登録の数分後に付くので、呼ぶ側は少し前からの範囲を毎回聞き直し、流したかどうかは自分で覚える。登録時刻で切るので、モデルの版を上げて全画像を処理し直しても古い画像は出てこない

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `entityId` | string | （必須） | 人物のエンティティ。人物でなければ 404 |
| `createdAfter` | ISO8601 | （必須） | この時刻以降に登録された画像。14 日前まで |
| `limit` | number | 50 | 1〜200 |
| `after` | string | — | 前のページの `next`。続きを取る |

**満杯のページ（`limit` 件）には `next`（`"<createdAt の ISO8601>|<id>"`）が付く。** 続きは同じパラメータに `after=<next>` を足して取り、`next` が `null` になるまで繰り返す。Drive の一括取り込みなどで数百件が同じ登録時刻になるので、時刻だけを進めて続きを取ろうとすると同じ所を回る（2026-11-14 に 200 件以上が同じ時刻になり、その後の公式サイトの画像が流れなかった）。

```json
{
  "next": null,
  "items": [
    {
      "id": "cm...", "title": "上村ひなのトーク 2026.11.8 18:09", "createdAt": "2026-11-08T09:19:37.403Z",
      "canonicalDate": "2026-11-08T09:09:22.000Z", "mimeType": "image/jpeg", "fileSize": 161884,
      "thumbnailUrl": "https://r2.sekai-nina.com/thumbnails/cm.../gallery.webp",
      "authors": ["上村ひなの"], "tags": ["トーク"], "faces": 1, "confirmed": false, "maxSimilarity": 0.67,
      "text": "本文の先頭 500 文字 (message_body か body)",
      "sources": [{ "sourceKind": "other", "url": null, "publishedAt": "2026-11-08T09:09:22.000Z", "metadata": { "talk_message_id": 484879 } }],
      "parent": { "id": "cm...", "title": "…ブログ「…」", "url": "https://www.hinatazaka46.com/s/official/diary/detail/71734", "text": "…" }
    }
  ]
}
```

`parent` は `parent_child` の親（ブログ本文など）。無ければ `null`。

### GET /faces/review-feed

Discord で 1 顔ずつ確認してもらう顔（#441）。`createdAfter` 以降に登録された画像の、その人物と推定された顔。登録の古い順。権限は `read`。discord bot が 1 分おきに叩き、1 顔ずつ ✅ / ❌ を付けられる形で流す。

- 確認待ち（`pending`）はすべて。自動（`auto`）は、その人物が書き手（`author`。親の書き手も見る）ではない画像だけ（= `/faces/appearances` で転送される顔）
- 動画の顔（`frameSec` あり）は出さない。確定・却下した顔はもう出ない
- パラメータは `/faces/appearances` と同じ（`entityId` / `createdAfter`（14 日前まで）/ `limit`（1〜200、既定 50）/ `after`）。満杯のページには `next` が付く（形は `"<画像の createdAt>|<顔の id>"`）

```json
{
  "items": [
    {
      "id": "cm...", "assetId": "cm...", "status": "pending", "similarity": 0.36, "bbox": [0.41, 0.18, 0.55, 0.39],
      "assetTitle": "下田衣珠季トーク 2026.11.13 17:00", "createdAt": "2026-11-13T08:10:00.000Z",
      "mimeType": "image/jpeg", "fileSize": 161884, "thumbnailUrl": "https://r2.sekai-nina.com/...",
      "authors": ["下田衣珠季"], "url": null
    }
  ]
}
```

`bbox` は画像の幅・高さに対する 0〜1 の割合（x1, y1, x2, y2）。`url` は出典（無ければ親の出典）。

### POST /faces/reviews

顔の確定・却下を保存する（#441）。画面の「顔の確認」（`/faces`）と同じ規則（[face-design.md の「確認」](./face-design.md)）。権限は `write`。判断した人（`reviewedById`）はキーの持ち主になる。確定・却下済みの顔も判断し直せる（上書き）。

```json
{ "decisions": [{ "faceId": "cm...", "action": "confirm" }] }
```

`action` は `confirm`（推定どおり）/ `reject`（推定のメンバーではない）/ `nonmember`（メンバー以外）/ `other`（別のメンバー。`entityId` も付ける）。1 回に 100 顔まで。

- 200: `{ "updated": 1, "tagsAdded": 1, "tagsRemoved": 0 }`
- 400: 形が違う・同じ顔が重複・推定の無い顔を `confirm`
- 404: 見えない・無い顔がある（クリアランスより上・モデルの版を上げて作り直された）。一部だけ保存はしない

## クリップ (Clips)

### POST /clips

アセットのクリップ（#41）を 1 件作る（#286）。画面の「クリップ」と同じ処理で、プール（`kind = clips` のドシエ）に入る。Discord bot が、トークの投稿への返信から叩く。`clip` か `write` を持つキーだけ。

**リクエストボディ (JSON):**

```json
{
  "assetId": "cm_talk",
  "note": "ここ記事にしたい",
  "excerpt": "揺れても、根を張る",
  "requestedBy": "discord-user"
}
```

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `assetId` | string | ✓ | クリップするアセット（100 字まで） |
| `note` | string | | メモ（10,000 字まで） |
| `excerpt` | string | | 引用（10,000 字まで）。本文から位置を探し、見つかればハイライトの範囲も保存する（空白・改行の違いは吸収）。見つからなければ文字列だけ保存する |
| `requestedBy` | string | | 頼んだ人（返信した人の Discord 名など。200 字まで）。監査ログ `clip.create` の metadata に残すだけ |

`note` と `excerpt` のどちらかは必須。

**レスポンス (201):**

```json
{ "id": "cm_item", "assetId": "cm_talk", "located": true }
```

- `located` は引用の位置が本文に見つかったか（メモだけなら `false`）
- アセットが無い・キーの持ち主に見えないときは 404。メモも引用も空なら 400
- プールより上の機密（`internal` を超える）のアセットは 400（抜粋がプールの機密レベルで見えてしまうため）
- キーの持ち主のクリアランスが `internal` 未満、または role が viewer なら 403
- 作成者はキーの持ち主（bot 専用ユーザー）。/clips とアセット詳細のクリップ欄に出る
- **冪等ではない。** 同じ内容を 2 回送ると 2 件できる。クリップを保存したあと監査ログの書き込みで落ちると 500 になるので、5xx を自動で再送しない（bot は失敗を返信で知らせ、人が確かめる）

## Discord のふぃたんの中継 (Fitan)

設計は `docs/discord-fitan-design.md`。`decide` は `fitan_publish`、ほかは `fitan_relay` の鍵だけ。`discordUserId` は **Discord から受け取った発言者・押した人の ID** で、`User.discordId` が一致する admin でなければ 403。`FITAN_PANE_ENABLED` が無ければ 503。

### POST /fitan/ask

```json
{
  "discordUserId": "100000000000000001",
  "messageId": "300000000000000001",
  "place": "200000000000000001",
  "private": false,
  "text": "「冬の散歩」って企画作って",
  "replyTo": "dcr-…",
  "photos": ["https://cdn.discordapp.com/attachments/…"],
  "decide": true,
  "context": [{ "who": "member", "text": "散歩の話いいね" }]
}
```

| フィールド | 説明 |
|---|---|
| `messageId` | 発言の番号。**同じ番号は 1 回しか動かず、2 回目は前の結果を返す**（通信が切れたら同じ番号で送り直してよい） |
| `place` | チャンネル・スレッド・DM の番号。1 つの場所が 1 つの会話 |
| `private` | 管理者との DM なら true。中身（`detail`）も一緒に返る |
| `text` / `choice` | 元の文（2,000 字まで）か、選んだ選択肢 `{ "runId", "index" }`。どちらか 1 つ。選択肢 1 つにつき 1 回だけ動く |
| `replyTo` | 返信先が前のカードなら、その `runId` |
| `photos` | 頼んだ発言と返信先に付いている写真の URL（10 枚まで）。Discord の添付の URL だけで、ほかは 400。「入れて」と頼んだときだけ素材に登録する（未整理・`internal`） |
| `decide` | `decide` の入口のボタンを受けられるなら true。無ければ、公開・削除はカードにせず、画面のリンクを返す |
| `context` | 前に流れた発言（12 件・500 字まで）。`who` は `requester` / `member` / `fitan`。材料として扱い、頼みとは数えない |

```json
{
  "runId": "dcr-…",
  "card": {
    "tone": "done",
    "title": "✓ 企画を作りました",
    "lines": ["企画: 冬の散歩"],
    "buttons": [
      { "label": "作業台で開く", "url": "https://…/studio/…" },
      { "label": "中身を見る", "action": "detail" },
      { "label": "元に戻す", "action": "undo" }
    ]
  }
}
```

- `card` は、ほかの人のいる場所にそのまま出してよい文だけ。素材の題・調べた答えは入らない
- 使えるのは、読む操作と、すぐ戻せる操作。公開・push・隠す・削除は、`action: "decide"`（中身を見て決める）のボタンのカードになる。ほかを頼まれると、できる画面のリンクがボタンで返る
- `tone` は `done` / `wait`（押すのを待っている。まだ何も変わっていない）/ `info` / `error`
- 終わるまで待って返す（最長 300 秒）
- 断ったときは `{ "code", "error" }`。402 = 今月の分を使い切った、409 = できない頼み、429 = 前の頼みが終わっていない

### POST /fitan/press

`{ "discordUserId", "runId", "action": "run" | "cancel" | "renew" | "undo", "private", "shown" }`。`shown` は押したカードに出ている文。`ask` と同じ形に、本人だけに見せる `notice`（戻せない理由など。無ければ null）を足して返す。頼んだ本人でなければ 409。実行できるのは、すぐ戻せる操作だけ。公開サイトに出ているものか、見られる人が変わるものは、実行も元に戻すのも断る。

### POST /fitan/detail

`{ "discordUserId", "runId" }` → `{ "detail": { "lines": [{ "text", "url"? }], "choices": [{ "index", "label" }] } }`。**頼んだ本人だけに見える所に出す。** トークの文がある行は落としてある。

### POST /fitan/decide

公開・push・隠す・削除。`fitan_publish` の鍵の持ち主が押したときだけ動く。**自動で送り直さない。**

| `step` | 送るもの | すること |
|---|---|---|
| `show` | `discordUserId` `runId` `private` `shown` | 中身を返し、見せた記録を残す |
| `arm` | 同じ | 見せた中身のままなら、2 分で切れる 1 回だけの `token` を返す |
| `run` | 上に加えて `token`、削除は `code`（認証アプリの 6 桁） | 実行する |
| `cancel` | `show` と同じ | カードをやめる |
| `hide` | 同じ | 公開したあと、「サイトから隠す」の確認を出す |
| `stop` | `discordUserId` だけ | Discord からの公開と削除を全部止める。`{ "notice" }` が返る |

```json
{
  "runId": "dcr-…",
  "panel": { "title": "…", "lines": ["…"], "danger": true, "buttons": [{ "label": "6 桁を入れて完全に消す", "step": "code", "token": "…", "danger": true }] },
  "reply": { "runId": "dcr-…", "card": {} },
  "notice": "…",
  "dm": { "title": "記録: …", "lines": [], "danger": false, "buttons": [{ "label": "止める", "step": "stop", "danger": true }] }
}
```

- `runId` のほかは、あるときだけ。`panel` と `notice` は**押した本人だけに見える所**に、`dm` は本人との DM に、`reply` はチャンネルのカードに出す（`ask` の返事と同じ形）
- ボタンの `step: "code"` は、6 桁の欄を出してから `run` を送る
- 500（`code: "failed"`）と、返事を読めなかったときは、**済んでいるかもしれない**。断られた（何もしていない）とは扱わない
- 1 日の上限（公開 5・削除 3）、6 桁の間違い、期限切れ、中身が変わったときは、実行せずに `notice` で返す

## ミーグリ記事ワークフロー (MeetGreets)

ミーグリ 1 回分の記事を作る手順（素材のドシエ → X レポ → スケッチ → 記事）を akashic で完結させるための器（設計は #106）。1 回のミーグリにつき 1 行で、素材置き場の `Dossier`（1:1、作成時に自動生成）・X レポの `RepoCollection`・生成した `Article` を束ねる。Discord bot はここを叩いて「確認はこちら」のリンクを返す想定。

`MeetGreet` は保護テーブル（`classification`、既定 `internal`）。一覧・詳細は API キーの持ち主の clearance で見える行だけ。

「本人の感想」の抜粋提案（ドシエのブログ本文から該当箇所を LLM に選ばせる）は**画面だけ**の機能で API は無い。公開サイトに載る引用文なので、人が範囲を確認してからドシエに入れる前提のため。

### GET /meetgreets

日付降順の一覧。各行に進み具合（ドシエの件数 / keep 件数 / スケッチ有無 / 記事有無）が付く。

```json
{
  "items": [
    {
      "id": "…",
      "date": "2026-08-01",
      "format": "real",
      "single": "17thシングル「Kind of love」",
      "label": "京都",
      "venue": "幕張メッセ",
      "edition": null,
      "pairMember": "",
      "classification": "internal",
      "dossier": {"id": "…", "title": "2026-08-01 京都リアミ", "itemCount": 18, "updatedAt": "…"},
      "dossierId": "…",
      "repoCollection": {"id": "…", "name": "…", "lastFetchedAt": "…", "keep": 8, "total": 99},
      "article": null,
      "sketch": {"key": null, "url": null, "candidates": [{"key": "meetgreet/…/sketch/0.png", "url": "https://…"}], "extraPrompt": ""},
      "createdBy": {"id": "…", "name": "…"},
      "createdAt": "…",
      "updatedAt": "…"
    }
  ]
}
```

- `format` は `online` / `real`。記事のタイトル・地の文では「オンラインミーグリ / リアルミーグリ」（略称は使わない）
- `date` は JST の暦日（`YYYY-MM-DD`）。ISO 日時ではない
- `article` は記事を作る / 紐づけると埋まる。`sketch` はスケッチ生成後に埋まる
- `sketch.candidates[].key` のファイル名が `upload-` で始まるものは、AI で作ったものではなく、画面の「手元の絵をスケッチにする」で入れた絵
- **`dossier` は `null` になりうる。** ドシエは別テーブルで所有者・`viewMode` による RLS が別に効くので、所有者があとから `private` に戻したり機密を上げると、他の人には見えなくなる。ID は常に `dossierId` で返すので、`dossier` が `null` なら「ドシエが見えない」を表示する
- `repoCollection` も `null` になりうる（収集を消した場合。`classification` は MeetGreet と同じ値で作られるので、通常は同じ人に見える）

### GET /meetgreets/upcoming

予告コーデ（本人がブログ / トークで事前に公言した、次回以降のミーグリのコーデ）のある回のうち、開催日が今日（JST）以降のものを開催日の昇順で返す（#203）。公開サイト（世界新奈）の `/meetgreet`「次回以降のミーグリ」がビルド時に読む。

```json
{
  "items": [
    {
      "id": "…",
      "date": "2026-10-18",
      "format": "online",
      "single": "18thシングル「イチャイチャ虫」",
      "label": "通常",
      "venue": null,
      "edition": "regular",
      "pairMember": "",
      "outfit": "秋らしい、茶色を基調にしたコーデ",
      "sources": [
        { "assetId": "…", "label": "坂井新奈ブログ「…」", "title": "坂井新奈ブログ「…」", "date": "2026-10-01", "url": "https://www.hinatazaka46.com/s/official/diary/detail/…" },
        { "assetId": "…", "label": "坂井新奈トーク", "title": "坂井新奈トーク 2026.10.2 18:00", "date": "2026-10-02", "url": null }
      ]
    }
  ]
}
```

- 予告は `/meetgreets/:id` の画面か、ブログ / トークのアセットページの「ミーグリの予告」から書く。下書きの段階は無く、書けば出る
- `sources` は出典アセット。`label` はトークの末尾の投稿日時を落としたもの、`url` は `SourceRecord` の URL（トークは `null`）。見えない（clearance 外）・消えたアセットは落ちる
- 「今日」はリクエスト時点の JST。サイト側もビルドが古くなったときのために開催日で絞り直す
- `?all=1` を付けると予告の無い回も返す（`outfit` は `""`、`sources` は `[]`）。公開サイトが今後の予定（日付・形式・会場）を出すのに使う（#242）。予告が付くのは実際には通常盤のオンラインだけ

### POST /meetgreets

起点。1 回の呼び出しで次を行う:

1. ドシエを `"<date> <label><オンミ|リアミ>"`（例: `2026-08-01 京都リアミ`）で作成。`viewMode` / `editMode` は `clearance`（キーの持ち主以外も編集できるように）
2. X レポ収集（`RepoCollection`）を既定のハッシュタグ条件（`src/lib/meetgreet/config.ts` の `reportTagGroups`。オンライン = `(#坂井新奈 #ミーグリ) OR (#坂井新奈 #ミーグリレポ) OR #にぃぐり`、リアルはさらに `#リアルミーグリ` / `#リアルレポ` / `#リアミレポ` / `#坂井新奈` 単独）、期間 = 当日〜翌日 で作成する（**収集は走らせない**）。検索条件の編集・プリセット（`RepoQueryPreset`）・既存の収集への差し替えは `/meetgreets/[id]` の画面だけで行い、REST には出していない
3. 素材候補（下記）を返す

`dossierId` / `repoCollectionId` を渡すと、新しく作らず**既にあるものを使う**。`/meetgreets` を作る前から手で用意していたドシエ・収集を拾い直すときに使う（画面の「過去のドシエを取り込む」が内部でこれを呼ぶ）。

作成は **1 トランザクション**。途中で失敗しても名前だけ同じドシエが残ることはない。

**X の収集はここでは走らない**（#118）。収集するかどうかは別の判断なので、`POST /meetgreets/:id/reports` で明示的に実行する。作成自体は数秒で返る。

**同じ回を二度作らない（#112）。** `(date, format, label)` が同じ行が既にあれば、新しく作らずそれを返す（`200`、作ったときは `201`）。作成は数十秒かかることがあり、タイムアウトして再送するとドシエ・収集が二重にできていた。DB 側にも `@@unique([date, format, label])` があるので、同時に 2 本走っても 1 つに収束する。

同じ日に 2 回あるとき（通常盤と初回限定盤、会場違いなど）は **`label` で呼び分ける**。label が同じだと同じ回と見なされる。

- 返すのは既にある行そのままで、**`single` / `classification` など送った値は反映しない**（再送の取りこぼしを拾うのが目的で、更新の口ではない。直すなら `PATCH /meetgreets/:id`）
- **`dossierId` / `repoCollectionId` を送ったのに既存の行が別のものを指している場合は 400。** 「成功したのに紐づいていない」状態を作らないため
- 自分のクリアランスでは見えない回とぶつかったときも 400（`label` を変えれば作れる）。500 で返して再送を繰り返させない

```json
{
  "date": "2026-08-01",
  "format": "real",
  "single": "17thシングル「Kind of love」",
  "label": "京都",
  "classification": "internal"
}
```

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `date` | `YYYY-MM-DD` | ✓ | 開催日（JST） |
| `format` | `"online"` / `"real"` | ✓ | 形式 |
| `single` | string (≤200) | | シングル名。記事 frontmatter の `meetgreet.single` に出る |
| `label` | string (≤50) | | 回の呼び分け（通常 / 初回限定盤 / 京都 など）。ドシエ・収集の名前に付くだけ |
| `classification` | enum | | 既定 `internal`。キーの持ち主の clearance より上は 403。**MeetGreet・ドシエ・X レポ収集の 3 つに同じ値が付く**（既存のものに紐づけるときは、そちらの値は変えない） |
| `dossierId` | string | | 既にあるドシエを使う。未指定なら新しく作る |
| `repoCollectionId` | string | | 既にある X レポ収集を使う。未指定なら新しく作る |

未知のフィールドは 400（strict）。`date` は**暦に実在する日付**でなければ 400（`2026-02-30` のような日付は `Date.parse` が 3/2 に正規化して通してしまうので、往復で検証している）。

エラーの切り分け: 入力が不正なら 400、clearance が足りなければ 403、それ以外（DB エラー等）は 500。**400 は「直さない限り何度送っても失敗する」を意味する**ので、再送してよいのは入力を直したときだけ。

既に別のミーグリに使われているドシエ・収集を指定すると 400。

**削除は REST に無い**（画面だけ）。消せるのは**作った人か管理者**で、ドシエの削除が所有者だけなのに合わせている（#112）。回を消してもドシエと記事そのものは残る。逆に、**ミーグリで使われているドシエは先に回を消さないと削除できない**（スケッチ・切り抜き枠・記事の紐づけ・除外リストが巻き添えで消えるため）。

**レスポンス（作成なら `201`、既にあったものを返すなら `200`）:** 一覧の 1 行と同じ形に `candidates` が付く。

```json
{
  "id": "…",
  "…": "…",
  "candidates": [
    {
      "key": "blog:https://www.hinatazaka46.com/s/official/diary/detail/70435",
      "kind": "blog",
      "title": "坂井新奈ブログ「待ち合わせ🎐」",
      "url": "https://www.hinatazaka46.com/s/official/diary/detail/70435",
      "matched": true,
      "assets": [
        {"id": "…", "kind": "text", "title": "坂井新奈ブログ「待ち合わせ🎐」", "canonicalDate": "…", "thumbnailUrl": null, "inDossier": false, "suggested": true},
        {"id": "…", "kind": "image", "title": "坂井新奈ブログ「待ち合わせ🎐」 (1/11)", "canonicalDate": "…", "thumbnailUrl": "https://…", "inDossier": false, "suggested": true}
      ]
    },
    {"key": "talk", "kind": "talk", "title": "トーク", "url": null, "matched": false, "assets": ["…"]}
  ]
}
```

- `candidates` は当日〜10 日後の、坂井新奈が付いたアセットを **出典で分類**したもの（`kind`: `blog` = 本人ブログ / `staff` = ひなたぼっこ日記 / `talk` = トーク / `other`）。ブログは URL ごとに 1 グループ
- `suggested` が初期チェック（本文にミーグリの話があるブログ = `matched` の全アセット、当日〜翌日のトーク画像 / 動画、本文にミーグリの話があるトークのテキスト）。`inDossier` は既にドシエに入っている
- 抜粋（本人の感想）はここでは付かない。ドシエ側の範囲選択（#108 で LLM の提案が入る）

### GET /meetgreets/:id

一覧の 1 行 + `candidates`（`POST` と同じ形。`inDossier` は現在のドシエの状態を反映）。

### PATCH /meetgreets/:id

`single` / `label` / `venue` / `edition` / `pairMember` / `extraSketchPrompt` を部分更新（渡した項目だけ変わる）。`edition` は盤（`"regular"` = 通常盤 / `"limited"` = 初回限定盤、`null` で消す）、`pairMember` はペアレーンの相手のメンバー名（空文字で消す）。どちらもオンラインの回に使い、公開サイトのミーグリページ（過去のミーグリのカード・次回以降のミーグリ）に出る。`venue` は会場の正式名称（「幕張メッセ」）で、**リアルミーグリの記事タイトルに出る**（空文字で消す）。`label` は短い呼び分け（「通常」「京都」）でドシエ名・収集名に使うだけなので、記事には出ない。`date` / `format` は変えられない（変えたければ作り直す。ドシエ・収集は残る）。更新項目が 1 つも無い（`{}`）なら 400。

**レスポンス:** 更新後の行（`GET /meetgreets` の 1 行と同じ形。`candidates` は付かない）。

なお `label` を変えても、**作成済みのドシエ名・収集名は変わらない**（それぞれの画面で変更する）。

### POST /meetgreets/:id/materials

```json
{"assetIds": ["…", "…"]}
```

指定したアセットをドシエに `asset_ref` で入れる（caption = アセットのタイトル、`sortOrder` は末尾に連番）。**同じアセットは 2 回入らない**（既にドシエにある / キーの clearance で見えない / 存在しないものは `skipped` に数えて飛ばす）。1 回に 500 件まで。

書き込みはドシエの編集権限が要る（`editMode: clearance` + role `admin` / `member` + clearance が足りること。作成時のドシエはこの条件を満たす）。権限が無ければ 403、ドシエが消えていれば 404。

**レスポンス:** `{"added": 12, "skipped": 2, "dossierId": "…"}`

### POST /meetgreets/:id/reports

X レポを収集する（作成時には走らないので、**最初の 1 回もこれで実行する**）。ボディ無し。成功で `{"fetched": n, "added": n, "mediaSaved": n, "truncated": bool}`。X の全期間検索 (`/2/tweets/search/all`) で収集の期間を新しい順に取り直す（1 回 1000 件まで。超えたら `truncated: true` で、古い側が欠けている）。収集が紐づいていなければ 409、X API 側の失敗（トークン未設定・レート制限・プランが全期間検索に対応していない）は 502。**数十秒かかる**（X API のページングと、取得した画像を 1 枚ずつ縮小して R2 に上げるため。実測で最大 80 秒程度）。bot から呼ぶときは先に deferred ack すること。

keep / total は `GET /meetgreets/:id` の `repoCollection` で読む。判定（keep / reject）自体の API は無い（画面 `/repo/:id` で人が行う）。

---

### POST /meetgreets/:id/sketch

その日の服装スケッチ（記事のサムネ / OGP 画像）の候補を生成する。ドシエに入っている写真を参照に、シリーズの画風をそろえるための**基準スケッチ**を添えて OpenAI の画像編集 API（`gpt-image-2.5-sunburst`）に投げる。

```json
{"assetIds": ["…", "…"], "revisionOf": "meetgreet/…/sketch/1789…-0.png", "revisionNote": "袖のふくらみをもっと大きく"}
```

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `assetIds` | string[] | | 参照にする画像。**ドシエに入っている `internal` 以下の画像に限る** |
| `refKeys` | string[] | | その回だけの参考画像の key（#159）。アセットにもドシエにも入っていない、画面からアップロードしたもの |
| `revisionOf` | string | | 作り直しの元にする候補の key（`sketch.candidates[].key`）。渡すとその画像も参照に足す |
| `revisionNote` | string (≤2000) | | 作り直しの指示 |

`assetIds` と `refKeys` は**合わせて 1 枚以上**必要（両方空なら 400）。合計の上限は下の「16 枚まで」の話に従う。

**レスポンス:** `{"candidates": [{"key": "…", "url": "https://…"}, …]}`（既定 2 枚）。`sketch.candidates` には追記され、過去の候補は消えない。確定するまで `sketchKey` は変わらない。

- **1 回あたり 1 分前後かかる**（実測: 参照 2 枚 + 基準スケッチで 59 秒）。`POST /meetgreets` と同じく bot は deferred ack してから呼ぶ
- 回ごとの追加指示（どの髪型を中央にするか等）は `PATCH /meetgreets/:id` の `extraSketchPrompt` に入れておく。生成のたびにプロンプトの末尾に足される。**顔を描かない・写真のポーズや構図や背景を写さない・服の絵柄やロゴや文字を細かく写さない、の 3 つは、`extraSketchPrompt` や `revisionNote` に書いても優先される**（`SKETCH_FIXED_RULES`）
- 入力は **16 枚まで**という API の制限があり、最後の 1 枚を基準スケッチに使うので写真は 15 枚まで。**作り直しのときは直す候補でもう 1 枚使うので 14 枚まで**（超えると 400）
- **`confidential` 以上のアセットは参照にできない。** 画像の中身を外部 API に送る操作なので、`internal` 以下に限っている（[docs/security-dev.md](./security-dev.md)）
- **ミーグリ自体が `internal` を超えていると生成できない**（#159）。アップロードした参考画像にはアセット側の検査が無く、ここが唯一の歯止めになるため。生成したスケッチは公開 URL の R2 に置かれる
- **参考画像のアップロードは画面だけ**（`POST /api/meetgreets/:id/sketch-refs`。REST v1 には出していない）。アセットにもドシエにも入らず、R2 に置いて `MeetGreet.sketchRefs` に key を覚えるだけ。切り抜き（`sketch/crops`）は assetId と同じように key を指定すれば効く
- 画像は Drive に原本があればそれを、無ければ R2 の 640px サムネイルを使う
- **切り抜き枠 (`POST /meetgreets/:id/sketch/crops`) があれば、その範囲だけを送る。** ツーショットの写真で隣の人の服を拾わないようにするためのもの（#136）
- **プロンプト本体と基準スケッチは画面の設定（`/admin/sketch`）から変えられる。** 全体で 1 つの設定で、すべての回に効く。未設定なら組み込みの既定
- 生成は `1536x1024` で行い、**左右に白を足して 1.91:1（1956x1024）にする**。`gpt-image-1` が出せるのは 1024x1024 / 1536x1024 / 1024x1536 の 3 つだけで 1.91:1 を直接出せないため。上下を切ると頭や補助スケッチが欠けるので、描かれたものが減らない白埋めにしている
- `revisionNote` は `revisionOf` と一緒にしか渡せない（単独なら 400）
- 入力が不正なら 400、生成の失敗（OpenAI / R2）は 502、こちらの設定漏れ（キー未設定等）は 500

### POST /meetgreets/:id/sketch/crops

参照写真の**切り抜き枠**を保存する（#136）。ツーショットの写真をそのまま参照に渡すと隣の人の服を拾うので、本人のところだけを送れるようにする。

```json
{"cmf…abc": {"x": 0.42, "y": 0.05, "w": 0.5, "h": 0.9}, "cmf…def": null}
```

| フィールド | 型 | 説明 |
|---|---|---|
| `<assetId>` | object \| null | 枠、または `null`（枠を外す = 画像全体を使う） |
| `x` / `y` | number (0〜1) | 枠の左上。**画像に対する割合** |
| `w` / `h` | number (0.02〜1) | 枠の幅・高さ（割合） |

**レスポンス:** `{"crops": {"<assetId>": {"x": …, "y": …, "w": …, "h": …}}}`（保存後の全量）。

- **画素ではなく割合で渡す。** 画面で枠を引くのは 640px のサムネイルだが、生成に使うのは Drive の原本を 1280px に縮めたもので解像度が違う
- **ドシエに入っている `internal` 以下の画像に限る**（それ以外は 400）。一度に指定できるのは 60 枚まで
- 枠が画像の外にはみ出すもの、幅か高さが 2% 未満のものは 400
- 枠は回ごとに持つ。同じ画像を別の回で使うときは別の枠になる
- 切り抜いた画像は保存しない。**生成のたびに sharp で切り出す**（アセットもドシエも増えない）。切り出せなかったときは枠を無視して画像全体を送る（参照が 1 枚減るより、隣の人が写っても生成が続くほうがまし）

### POST /meetgreets/:id/sketch/select

```json
{"key": "meetgreet/…/sketch/1789…-0.png"}
```

候補の 1 枚を確定して `sketchKey` にする（記事のサムネになる）。`sketch.candidates` に無い key は 400。**レスポンス:** 更新後の行。

---

### POST /meetgreets/:id/article

ドシエと採用した X レポから記事を生成する。**既存の記事が紐づいていれば「増えた分だけ」追記**し、無ければ新規作成する。

```json
{"dryRun": true}
```

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `dryRun` | boolean | | `true` なら記事に書き込まず、適用後の本文と増える行だけ返す（`item` の購入リンクの題だけ企画に書く） |
| `expectedDigest` | string | | `dryRun` が返した `digest`。渡すと、組み立て直した結果が変わっていたら 409（見せた内容と別のものを保存しない）。追記の指紋は本文 + 足す出典で取る（出典だけ足すときは本文が変わらないため） |
| `exclude` | string[] | | **今後この回では足さない**ものの key（`dryRun` の `additions[].key`）。最大 200 件。`dryRun` と併せると「外した形」で本文を見せるだけ（覚えない）、保存では成功したときだけ覚える。**記事がまだ無い（`mode: "create"`）ときは 409**（フル生成に外す口が無いため） |
| `restore` | string[] | | `exclude` の取り消し（`dryRun` の `excluded[].key`）。最大 200 件。**単独で送る**（`dryRun` / `exclude` / `expectedDigest` と併用すると 400。空配列でも単独でなければ 400） |

**レスポンス（`dryRun: true`）:**

```json
{
  "mode": "append",
  "title": "2026年8月1日 リアルミーグリ（京都）",
  "body": "…適用後の本文…",
  "digest": "3f2a…",
  "addedLines": [42],
  "newSources": [{"sourceNo": 6, "label": "坂井新奈トーク 2026.8.3 12:00", "url": null, "date": "2026-08-03", "assetId": "…"}],
  "droppedByClearance": 0,
  "additions": [
    {"key": "report:2083484444254752944", "kind": "report", "label": "レポ https://x.com/Ariorihaberi710/status/2083484444254752944"}
  ],
  "excluded": [{"key": "asset:cmf…", "label": "- 【トーク・動画】坂井新奈トーク 2026.8.3 12:00"}],
  "empty": false,
  "shortId": "0izz31T"
}
```

**レスポンス（保存）:** `{"mode": "append", "shortId": "…", "added": 1, "sources": 1}`
**レスポンス（`restore` のみ）:** `{"restored": 1}`

- `mode` は `create` / `append`。**フル再生成は無い**（手で入れた `![rep]` や文面の調整を消すため。必要なら記事の編集画面から）
- **追記は「純粋な追記」でなければ中止する**（既存行が 1 行でも消える形になったら 409）。脚注番号も既存のまま据え置き、新しい出典だけ末尾に採番する
- **本文に載るのは `internal` 以下のアセットだけ。** `Article` は非保護テーブルで、本文は push でそのまま公開リポジトリに載るため。落とした件数は `droppedByClearance` で返す（[docs/security-dev.md](./security-dev.md)）
- 出典は `applyArticleSource` と同じ経路で作られるので、公開に落とせる機密レベルの制限もそのまま効く
- `additions[].kind` は `quote` / `report` / `tiktok` / `talk` / `blogImage` / `source` / `link`。`link` は物の記事の購入リンクで、`label` は URL。`source` は本文を AI / 人が書くテンプレート（スナップ・言葉（場面）・おでかけ・物）で、本文の行を伴わずに出典だけ足すもの。本文の `^[n]` は記事の編集画面で書く（#267）。`label` は画面に出す文で、**形は種別ごとに違う**（レポは URL、トーク・画像は本文に足す行そのもの、`source` は `出典: <出典名>（…）`）。機械で読むなら `key` を使う
- **`mode: "create"` では `additions` / `excluded` はどちらも空。** 新規作成はフル生成で、外す仕組みが無い
- **`additions` が「今回足すもの」、`excluded` が「足さないと覚えているもの」。** 追記は「本文に無い = まだ足していない」としか判断できないので、人が意図的に消したもの（X 側で消えたレポなど）を `exclude` で覚えさせないと、次の追記で復活する
- **外したものの出典は作らない。** 本文に出ないのに `ArticleSource` が残ると、frontmatter に載って公開リポジトリに push されてしまう。ただし**効くのは「これから足すもの」だけ**で、すでに追記済みのものを後から外しても、そのとき作った出典は残る（手で本文の行を消した場合と同じ。取り下げは記事の編集画面から）
- 記事のスナップショット（`frontmatterExtra.dossier`）は、`item_count` / `updated_at` が動いたときだけ書き換える。`synced_at` だけの差では `dirty` を立てない（push するものが無いのに「要反映」が残るため）
- 生成しただけでは公開されない。`dirty` な記事になり、`/articles/push`（画面）で公開リポジトリに出る
- **TikTok は短縮 URL を解決できたものだけ載せる。** 解決に失敗したものは落とす（短縮のままでは埋め込みにならず、video ID が無いので次の追記で重複するため）
- TikTok の短縮 URL を解決するため外部に出る。数秒〜十数秒かかることがある

---

## ライブ記事ワークフロー (Lives)

ライブ（ツアー）1 つ分の記事を作る手順（公演と曲 → 素材のドシエ → X レポ → スケッチ → 記事）を akashic で完結させるための器（設計は #148）。ミーグリ（上）と同じ作りで、**1 記事 = 1 ライブ**、公演は記事本文の表になる。`Live` 1 行が素材置き場の `Dossier`（1:1、作成時に自動生成）・X レポの `RepoCollection`・生成した `Article`・event `Entity` を束ね、公演（`LivePerformance`）と披露曲（`LiveSong` → `Song`）を持つ。

`Live` / `LivePerformance` / `LiveSong` は保護テーブル（`Live.classification`、既定 `internal`。子 2 つは親に従う）。一覧・詳細は API キーの持ち主の clearance で見える行だけ。`Song` は曲名しか持たない非保護のマスタで、**入力した曲名がそのまま find-or-create される**（表記揺れは別の曲になる。既存記事の表記に合わせる）。

X レポ・スケッチはミーグリと同じ仕組み（#150）。記事生成は `POST /lives/:id/article`（#151）。

### GET /lives

初日の新しい順の一覧。各行に進み具合（ドシエの件数 / keep 件数 / スケッチ有無 / 記事有無）が付く。

```json
{
  "items": [
    {
      "id": "…",
      "name": "日向坂46 ARENA TOUR 2025「MONSTER GROOVE」",
      "note": "",
      "classification": "internal",
      "entity": {"id": "…", "name": "日向坂46 ARENA TOUR 2025「MONSTER GROOVE」"},
      "firstDate": "2025-09-20",
      "lastDate": "2025-11-21",
      "commonSongs": ["NO WAR in the future 2020", "キツネ", "空飛ぶ車"],
      "performances": [
        {"id": "…", "date": "2025-09-20", "venue": "セキスイハイムスーパーアリーナ（宮城）", "label": "", "note": "", "songs": [], "centerSongs": [], "setlist": [], "setlistSource": {"label": "", "url": ""}},
        {"id": "…", "date": "2025-09-28", "venue": "広島サンプラザホール", "label": "", "note": "", "songs": ["One choice"], "centerSongs": [], "setlist": [], "setlistSource": {"label": "", "url": ""}}
      ],
      "dossier": {"id": "…", "title": "日向坂46 ARENA TOUR 2025「MONSTER GROOVE」", "itemCount": 0, "updatedAt": "…"},
      "dossierId": "…",
      "reportTags": ["MONSTER_GROOVE"],
      "reportMinLikes": null,
      "repoCollection": {"id": "…", "name": "… 坂井新奈", "lastFetchedAt": null, "keep": 0, "total": 0},
      "article": null,
      "sketch": {"key": null, "url": null, "candidates": [], "extraPrompt": ""},
      "createdBy": {"id": "…", "name": "…"},
      "createdAt": "…",
      "updatedAt": "…"
    }
  ]
}
```

- `firstDate` / `lastDate` は公演の初日 / 最終日（JST の暦日）。公演が無ければ `null`
- `entity` は **`null` になりうる**（`confidential` 以上で作ったライブは同名のエンティティを作らない。エンティティが消されたときも `SetNull`）
- `commonSongs` は全公演で披露した曲、`performances[].songs` はその公演だけの追加曲、`performances[].centerSongs` はセンター曲。順番は入力順
- `performances[].setlist` はその公演のセトリ（坂井新奈が出ていない曲も含めた全曲、順番どおり）。各要素は `{"title", "section", "participated", "center"}`（`section` は `""` = 本編 / `"アンコール"` / `"Wアンコール"`）。入っていない公演は `[]`。`performances[].setlistSource` はセトリの出典 `{"label", "url"}`（セトリが無ければ空文字）。セトリのある公演の `songs` / `centerSongs` と `commonSongs` はセトリから組み直したもの（参加した曲だけ）
- `performances` は `sortOrder` 順（= 入力順。日付順とは限らない）
- `dossier` / `repoCollection` が `null` になりうるのはミーグリと同じ（`GET /meetgreets` 参照）

### POST /lives

起点。1 回の呼び出しで次を行う:

1. event エンティティを決める。`entityId` があればそれ、無ければ**ライブ名と同名の event エンティティを find-or-create**（過去のライブは MV の取り込み等で既にあるので、名前を打ち直して別のエンティティを作らないよう `GET /entities?type=event` で探して渡す）。**`classification` が `confidential` 以上のときは作らない**（`Entity` は非保護でライブ名が全員に見えるため。`entityId` で既にあるものを選ぶのは可）
2. ドシエをライブ名で作成。`viewMode` / `editMode` は `clearance`
3. X レポ収集（`RepoCollection`）を `#坂井新奈` 単独の条件、期間 = 初日〜最終日の翌日 で作成する（**収集は走らせない**。ライブごとのハッシュタグは `PATCH /lives/:id` の `reportTags` で足す）
4. 公演と曲を入れる（曲は `Song` に find-or-create）
5. 素材候補（下記）を返す

`dossierId` / `repoCollectionId` を渡すと、新しく作らず**既にあるものを使う**（別のライブ / ミーグリに使われているもの、クリップのプールは 400。そちらの `classification` は変えない）。渡した X レポ収集は、期間だけこのライブに合わせ、作ってあった検索条件は変えない。作成は **1 トランザクション**。

**冪等ではない**ので、応答が無いときは再送せず `GET /lives` で作成済みか確かめる。

```json
{
  "name": "日向坂46 ARENA TOUR 2025「MONSTER GROOVE」",
  "note": "",
  "commonSongs": ["NO WAR in the future 2020", "キツネ"],
  "performances": [
    {"date": "2025-09-20", "venue": "セキスイハイムスーパーアリーナ（宮城）"},
    {"date": "2025-09-28", "venue": "広島サンプラザホール", "songs": ["One choice"]}
  ]
}
```

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `name` | string (≤80 文字) | ✓ | ライブ名。記事のタイトル（= ファイル名。255 バイト以内に収めるための上限）・ドシエ名・収集名・エンティティ名になる |
| `performances` | array (1〜100) | ✓ | 公演。各要素は `date`（`YYYY-MM-DD`、必須）/ `venue`（≤200）/ `label`（≤50。「昼公演」等）/ `note`（≤500）/ `songs`（string[]。公演限定の追加曲）/ `centerSongs`（string[]）。**`id` は受け付けない**（`PUT /lives/:id/setlist` 用） |
| `commonSongs` | string[] | | ライブ共通の披露曲。`songs` / `centerSongs` も同じ上限（各リスト ≤100 曲、曲名 ≤100 文字） |
| `note` | string (≤2000) | | 補足。記事の公演の章の頭に出す |
| `classification` | enum | | 既定 `internal`。キーの持ち主の clearance より上は 403。**Live・ドシエ・X レポ収集の 3 つに同じ値が付く** |
| `entityId` | string | | 既にある event エンティティを使う。event 以外は 400 |
| `dossierId` / `repoCollectionId` | string | | 既にあるものを使う。未指定なら新しく作る |

未知のフィールドは 400（strict）。曲名は前後の空白を落とし、同じリスト内の重複は 1 つにする。

**レスポンス（201）:** 一覧の 1 行と同じ形に `candidates`（`POST /meetgreets` と同じ形）が付く。

- `candidates` は **各公演日〜10 日後**の坂井新奈が付いたアセット **∪ event エンティティが付いたアセット**を、出典で分類したもの（`kind`: `blog` / `staff` / `talk` / `other`）
- `suggested`（「おすすめ」。#160 以降は初期チェックではなく、画面でまとめて入れる導線）は、本文にライブの話（ライブ / 公演 / ツアー / セトリ 等 + **ライブ名・鍵括弧の中・会場名**）があるブログ、どれかの公演日〜翌日のトーク画像 / 動画、本文にライブの話があるトークのテキスト
- event エンティティ経由のアセットのうち、ブログ / トークでないもの（ライブ MV など。`kind: other`）は列挙されるがおすすめにしない

### GET /lives/:id

一覧の 1 行 + `candidates`（`POST` と同じ形。`inDossier` は現在のドシエの状態を反映）。

### PATCH /lives/:id

`name` / `note` / `reportTags` / `rebuildReportQuery` / `extraSketchPrompt` を部分更新（渡した項目だけ変わる）。更新項目が 1 つも無い（`{}`）なら 400。**作成済みのドシエ名・収集名・エンティティ名は変わらない**（それぞれの画面で変更する）。

| フィールド | 型 | 説明 |
|---|---|---|
| `reportTags` | string[] (≤10、各 ≤50) | X レポ収集のハッシュタグ。`#` は付けても付けなくてもよい。条件は **「`#坂井新奈` か、本人の名前・呼び名（`src/lib/live/report-query.ts` の `REPORT_PERSON_WORDS`）のどれか」AND「タグのどれか」**。空なら `#坂井新奈` だけ。変えると紐づく `RepoCollection` の条件と期間が追随する（`PUT /setlist` で公演を直したときも同じ）。**収集の条件が手直しされているときは条件を変えず、期間だけ合わせる** |
| `reportMinLikes` | number \| null（1〜100000） | X レポ収集で、いいねがこの数以上の投稿だけを集める（X の `min_likes:`）。`null` で外す。収集の追加条件に入れるので、専用の列は無い。収集の条件が手直しされているときは 400（`rebuildReportQuery` と一緒なら入る） |
| `rebuildReportQuery` | boolean | `true` なら手直しされた収集の条件を捨てて、`reportTags` から組み直す |
| `extraSketchPrompt` | string (≤4000) | スケッチ生成の追加指示（ミーグリと同じ） |

**レスポンス:** 更新後の行（`GET /lives` の 1 行と同じ形。`candidates` は付かない）。

### DELETE /lives/:id

`Live` の行を消す（公演と曲の紐づけも消える）。**ドシエ・X レポ収集・event エンティティ・記事は残る**（それぞれの画面から消す）。204。

消せるのは**作った人（キーの持ち主）か admin だけ**（ミーグリ #112 と同じ）。それ以外は 400。ドシエ側から先に消すことはできない（`Restrict`。ドシエの削除は「先にライブを消してください」で止まる）。

### PUT /lives/:id/setlist

公演と曲を**丸ごと入れ替える**。本文は `POST /lives` の `performances` / `commonSongs` と同じ形。

- `performances[].id` を付けた行は残して更新する（公演の ID が変わらない）。付けない行は新しく作る。**本文に無い既存の公演は消える**
- 同じ `id` を 2 回渡すと 400（既存のものでも未知のものでも）。他のライブの公演の `id` は「無いもの」として扱われ、新しい行が作られる
- 曲は毎回 `LiveSong` を作り直す。`Song` は増えるだけで消えない

**レスポンス:** 更新後の行（`GET /lives` の 1 行と同じ形）。

### PUT /lives/:id/performances/:performanceId/setlist

1 公演のセトリ（全曲）を**丸ごと入れ替える**。

```json
{"items": [
  {"title": "円周率"},
  {"title": "ホントの時間", "participated": false},
  {"title": "月と星が踊るMidnight", "center": true},
  {"title": "ママのドレス", "section": "アンコール"}
],
 "source": {"label": "Sakamichi Universe", "url": "https://…"}}
```

- 順番は配列の順。同じ曲を 2 回入れてよい（再披露）。最大 80 曲、曲名 ≤100 文字
- `participated` の既定は `true`。`center: true` の曲は `participated` に関係なく参加扱い
- 保存のあと、ライブの `commonSongs` / 各公演の `songs` / `centerSongs` を**参加した曲だけで組み直す**（全公演の共通部分が `commonSongs`、残りが `songs`）。セトリの無い公演は今の `commonSongs` + `songs` をその公演の曲とみなすので、一部の公演だけ入れても他の公演の曲は消えない
- 以後 `PUT /lives/:id/setlist` で送った曲は、セトリのある公演については組み直しで上書きされる
- **曲があれば `source.label`（どこから写したか、≤100 文字）が必須**。`source.url` は任意（http(s) のみ）。公開サイトはセトリの下に出典として出す
- `{"items": []}` でその公演のセトリと出典を消す（披露曲は直前の組み直しのまま残る）
- 公演がこのライブのものでなければ 400

#### Sakamichi Universe からの取り込み (API ではない)

セトリは [Sakamichi Universe](https://meaning-of-goodbye.com/sakamichi-search/)（個人運営の坂道シリーズのデータベース。About で「データベースはオープンデータととらえて差し支えない」）の公開 REST（`wp-json/sakamichi-universe/v1`）から組める。出典は必ず `Sakamichi Universe` とそのライブのページになる。

- 画面: `/lives/[id]` の「セトリ (全曲)」で公演を開き「Sakamichi Universe から読み込む」。保存はしない（行の下に備考と参加の根拠が出るので、確かめてから保存）
- まとめて: `pnpm cli:import-setlists-su [--out report.md] [--live <id>] [--overwrite] [--apply] [--as <email>]`。既定は dry-run で、公演ごとのセトリと「今の披露曲との差」をレポートに書く。`--apply` で画面と同じ経路（`replacePerformanceSetlist`）で保存。既にセトリのある公演は飛ばす
- 公演との突き合わせは日付（昼夜・午前午後は公演の呼び分け `label` で選ぶ）
- 参加: ① 備考（「C坂井」= センター、坂井の名前・「全員」・5 期生を含む期 = 参加、坂井の無い名前の並び・ソロ・5 期生を含まない期・オリメン = 不参加）→ ② 公演に今入っている披露曲 / センター曲 → ③ 5 期生のライブ・ひなた坂46 LIVE なら参加 → ④ 坂井新奈の参加楽曲（Sakamichi Universe）か曲マスタの「参加楽曲」。ロジックは `src/lib/live/sakamichi-universe.ts` / `src/lib/domain/live-su.ts`

**レスポンス:** 更新後の行（`GET /lives` の 1 行と同じ形）。

### POST /lives/:id/materials

`POST /meetgreets/:id/materials` と同じ（`{"assetIds": […]}` をドシエに `asset_ref` で入れる。1 回に 500 件、同じアセットは 2 回入らない、権限が無ければ 403、ドシエが消えていれば 404）。

**レスポンス:** `{"added": 12, "skipped": 2, "dossierId": "…"}`

### POST /lives/:id/reports

`POST /meetgreets/:id/reports` と同じ（X レポの (再) 収集。収集が紐づいていなければ 409、X API の失敗は 502）。作成時には走らせないので、最初の収集もここ。X の全期間検索で取るので、日が経ってからでも取れる。集める期間は**公演ごとに当日〜翌日**（続いた日はまとめる。間の空いたツアーで、公演と関係ない日は集めない）。条件は呼び名の一覧の今の内容で組み直して使う（手直しされた条件はそのまま）。途中の期間で X が失敗したときは、取れた分を保存して `stoppedBy` に理由を返す。

### POST /lives/:id/sketch

`POST /meetgreets/:id/sketch` と同じ本文・制限（参照 15 枚まで、`internal` 以下のみ、ライブ自体が `internal` を超えていると 400）。違いはプロンプトに「ステージ衣装。衣装が複数あれば補助スケッチに別の衣装」の指示が足されることと、生成物の置き場が `live/<id>/sketch/…` になること。参考画像のアップロードは画面だけ（`POST /api/lives/:id/sketch-refs`）。

### POST /lives/:id/sketch/crops

`POST /meetgreets/:id/sketch/crops` と同じ。

### POST /lives/:id/sketch/select

`POST /meetgreets/:id/sketch/select` と同じ（候補の 1 枚を `sketchKey` にする。**レスポンス:** 更新後の行）。

### POST /lives/:id/article

ライブ記事を生成する（#151）。本体・入力・応答は `POST /meetgreets/:id/article` と同じ（`dryRun` / `expectedDigest` / `exclude` / `restore`。実装も `handleArticleGenerate` を共用）。違いは記事の形だけ:

- **1 記事 = 1 ライブ（ツアー）。** タイトル = `Live.name`、path `event/<name>.md`、tags `[ライブ]`、`date` = 初日、複数日なら `date_mode: range` と `date_display`「2025年9月20日〜11月21日」（同じ年なら後ろの年を省く。1 日なら単日）
- 本文: サムネ（確定したスケッチ → ドシエの「サムネ」）→ イントロ（「YYYY年M月D日〜M月D日、<name> が開催された。坂井新奈は N 公演に参加した。」）→ `## 公演`（`Live.note` があればその段落 → **`<!-- live:performances -->` 〜 `<!-- /live:performances -->` の間に Markdown の表**: 日付 / 会場 / 追加曲 / センター曲 / 備考。空の列は出さない。同日の呼び分け `label` は日付の後ろ。表の下に「共通披露曲：A / B / C」。**すべての公演にセトリがあれば、追加曲・センター曲の列と共通披露曲の行は出さない**。曲は公開サイトが `live.performances[].setlist` から並べる）→ `## 本人の感想（ブログより）` → `## ファンによるライブレポ` → `## 関連メディア`（ミーグリと同じ規則）
- **追記では公演の表の区間を毎回作り直す**（公演や曲を直したら記事にも反映される。区間の外は 1 行も触らない。区間の中に人が足した文は、作り直した表の後ろに残る。表のセルを手で直した所は、公演の内容で上書きされる）。区間が無い記事（マーカーを消した / 旧い記事）には `## 公演` の章を作ってマーカーごと置く。他の章は「まだ無いものだけ足す」。表だけ変わったときも `dryRun` は `empty: false` で、`addedLines` は「足した行 + 区間の中身」（区間の中で行が減っても以降の行を差分扱いにしない）。開始マーカーだけ残して終了マーカーを消した記事は 400（次の追記で間の文章を巻き込むため）
- frontmatter `live:`（サイトの `/live` ページが読む予定。スキーマは sekai-nina-site 側の Issue）:

  ```yaml
  live:
    name: 日向坂46 ARENA TOUR 2025「MONSTER GROOVE」
    common_songs: [NO WAR in the future 2020, キツネ]
    performances:
      - date: 2025-09-20
        venue: セキスイハイムスーパーアリーナ（宮城）
        label: ""
        songs: []            # 公演限定の追加曲
        center_songs: []
        note: ""
        setlist: [...]       # その公演の全曲。セトリが無ければ出ない → docs/live-outfits.md
        setlist_source: {label: Sakamichi Universe, url: https://...}
    outfit_image: https://r2.sekai-nina.com/...   # 確定したスケッチ、無ければドシエの「サムネ」。どちらも無ければ出ない
    outfits: [...]           # 衣装ごとの絵と曲。絵を確定し、曲を確かめた衣装だけ。無ければ出ない → docs/live-outfits.md
    outfit_unknown_songs: [...]
  ```

- `live:` ブロックも公演の表と同じく機械のもので、**追記のたびに作り直す**（`meetgreet:` / `locations` は新規作成時のまま）
- 「足さない」(画面では「入れない」) は `Live.articleExclusions`、記事の紐づけは `Live.articleId`（+ `Article.dossierId`）。機密の上限（`internal`）はミーグリと同じで、ライブ自身・ドシエ・X レポ収集のそれぞれで見る

---

## 曲マスタ (Songs)

公式ディスコグラフィ（Sony Music の JSON API。公式サイトが描画に使っているもの）を `pnpm cli:import-songs` で取り込んだ `Song` / `Release` / `ReleaseTrack` と、ライブの公演フォームで打った曲（find-or-create）の一覧（設計は #167）。曲名は `normalizedTitle`（NFKC → 小文字 → 空白・記号を落とす）で名寄せされる。3 テーブルとも公開情報なので非保護。**披露回数だけはキーの持ち主に見えるライブのぶん**（`LiveSong` は保護）。

公開サイトのディスコグラフィ / 参加楽曲ページはここから作る想定（site リポで別 Issue）。編集（曲名・参加・メモ・統合）は画面 `/songs` のみで API は無い。

### GET /songs

```
GET /api/v1/songs?q=ハニー&participation=member
```

| パラメータ | 説明 |
|---|---|
| `q` | 曲名の部分一致（≤100）。名寄せキー（NFKC → 小文字 → 空白・記号除去）で比べるので「HEY!OHISAMA!」でも「HEY！OHISAMA！」でも当たる。**ひらがな / カタカナは畳まない**（`はにー` では当たらない） |
| `participation` | `unknown` / `member` / `none`（坂井新奈の参加楽曲か。人が付ける。省略で絞らない。曲の既定値は `unknown`） |
| `orphan` | `1` でどの作品にも入っていない曲だけ（ライブ限定アレンジ・誤字の候補） |

未知のパラメータは無視、空の値は「指定なし」。

```json
{
  "items": [
    {
      "id": "…",
      "title": "君はハニーデュー",
      "artist": "日向坂46",
      "participation": "unknown",
      "note": "",
      "firstRelease": {"id": "…", "title": "君はハニーデュー", "kind": "single", "releaseDate": "2024-05-08", "artist": "日向坂46", "trackNo": 1},
      "releaseCount": 2,
      "performanceCount": 3
    }
  ]
}
```

- 並びは**初出の作品の新しい順 → その作品でのトラック順**。未収録の曲は末尾（題の順）。作品ごとに見出しを付けるならこの順のまま `firstRelease.id` でまとめればよい
- `firstRelease` は発売日が最も古い収録作品。未収録なら `null`。`trackNo` はその作品でのトラック番号。`kind` は `single` / `album`（Sony の種別。「Kind of love」は Sony ではアルバムだが 17th シングルなので `single` に補正している）
- `releaseCount` は収録作品数（アルバム再収録を含む）
- 何枚目のシングルか（ordinal）は持たない

---

## パイプライン監視 (Jobs)

bot や外部ワーカーの各ジョブが実行ごとに結果を報告し、akashic の `/status` が「報告が途絶えた」「失敗した」を検知する（設計は `docs/status-design.md`）。

### POST /jobs/:key/runs

1 サイクル分の実行結果を報告する。`key` は報告側が名乗る識別子（`^[a-z0-9][a-z0-9_.-]{0,63}$`。`bot.blog_watch` / `worker.stats` のように `<出所>.<ジョブ>`）。Job は**初回の報告で自動作成**される。

```json
{
  "status": "ok",
  "message": "",
  "count": 2,
  "durationMs": 1830,
  "intervalSec": 60,
  "name": "bot: ブログ監視"
}
```

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `status` | `"ok"` / `"error"` | ✓ | 例外で落ちた回は `error` |
| `message` | string (≤2000) | | 失敗理由の**要約**。ok でも補足があれば |
| `count` | integer ≥ 0 | | 処理した件数（登録した記事数など）。`0` は「無し」と同じ扱い |
| `durationMs` | integer ≥ 0 | | 実行時間 |
| `intervalSec` | integer ≥ 1 | | 実行間隔（秒）。**申告すると `/status` が「その 3 倍の時間、成功が無い」を途絶として検知する**（下限 15 分）。毎回送ってよい |
| `name` | string (≤100) | | 表示名。無ければ `key` |

未知のフィールドは 400（strict）。`key` が `^[a-z0-9][a-z0-9_.-]{0,63}$` に合わなければ 400。

- **正常で何も無かった回も `ok` で報告する**（それが生存の証拠）。`ok` で `count` が無い報告は、最新の履歴行（`JobRun`）から 1 時間以内なら行を増やさず最終成功時刻だけ更新する（= 静かな成功は 1 時間に 1 行）
- **`message` に本文や秘密を入れない。** `/status` はログイン済み全員に見え、要約は Discord にも流れる（要約は 200 字に切る）。例外の型と一言で十分。署名付き URL・トークン・処理対象のメッセージ本文は載せない
- 1 回の `error` では `/status` は error にならない。**1 周期（下限 15 分）成功が無い**ときに error になる（一時的な失敗で通知が往復しないため）
- 報告の失敗（akashic 側の障害）は報告側でログに残すだけにし、監視処理を止めない
- 監査ログには残さない
- どの write キーでもどの `key` にも報告できる（報告元の記録と制限は #102）

**レスポンス:**

```json
{
  "job": {"key": "bot.blog_watch", "name": "bot: ブログ監視", "intervalSec": 60, "lastRunAt": "…", "lastOkAt": "…", "lastStatus": "ok"},
  "recorded": true
}
```

`recorded` は履歴行を作ったかどうか（上のまとめ規則で作らなかったときは `false`）。

### POST /usage

LLM の利用量を報告する。akashic が単価表で USD に換算し、**日次 × プロバイダ × モデル × 機能**に積む（設計は `docs/costs-design.md`）。

```json
{
  "provider": "openai",
  "model": "gpt-5.4-mini",
  "feature": "bot.discovery",
  "inputTokens": 741,
  "cachedInputTokens": 0,
  "outputTokens": 47,
  "requests": 1
}
```

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `provider` | `"openai"` / `"anthropic"` / `"google"` / `"groq"` | ✓ | 音声の文字起こし (`groq`、`openai` の `gpt-transcribe`) は `inputTokens` に課金秒数を入れる |
| `model` | string (≤100) | ✓ | API に渡したモデル名そのまま。日付サフィックスや `models/` 接頭辞が付いていてもよい |
| `feature` | string | ✓ | 呼び出し元。`^[a-z0-9][a-z0-9_.:-]{0,63}$`。`<出所>.<機能>` で揃える（`bot.discovery` / `worker.fitan_site`） |
| `inputTokens` | integer ≥ 0 | | キャッシュ読み出しを**含まない**入力 |
| `cachedInputTokens` | integer ≥ 0 | | キャッシュから読んだ入力（安い単価で換算する） |
| `outputTokens` | integer ≥ 0 | | |
| `requests` | integer ≥ 0 | | 省略時は 1。まとめて報告するときだけ指定する |
| `date` | `YYYY-MM-DD` | | **JST の暦日**。省略時は今日。過去分をまとめて入れるときだけ指定 |

未知のフィールドは 400（strict）。

- **同じ日・同じモデル・同じ機能への報告は足し込まれる**（1 回ごとに送ってよい）
- **単価表（`src/lib/costs/pricing.ts`）に無いモデルは金額を出さず、トークンだけ記録する。** 応答の `unpriced` が `true` になり、`/costs` に「価格未登録」として出る（黙って 0 円にはしない）
- 報告の失敗で呼び出し側の本処理を止めないこと（集計より本処理が優先）
- 監査ログには残さない

**レスポンス:**

```json
{"date": "2026-09-19", "costUsd": 0.000139, "unpriced": false}
```

---

## Instagram の監視対象

### GET /insta/targets

insta-watch が見張るハンドルの一覧。**有効なものだけ**返す。

認証は API キー（読むだけなので read / write の別は問わない）。

```json
{
  "targets": [
    { "handle": "hinatazaka46", "tier": "normal", "intervalMinutes": 18 },
    { "handle": "hiyotan928_official", "tier": "hot", "intervalMinutes": 10 }
  ]
}
```

| フィールド | 内容 |
|---|---|
| `handle` | `@` を除いた小文字のハンドル |
| `tier` | `hot` / `normal` / `cold` |
| `intervalMinutes` | 実際に使う間隔（分）。明示指定が無ければ tier の既定（10 / 18 / 240） |

対象は `/admin/insta`（admin のみ）から登録する。**bot 側は最後に読めた一覧を保持する**
前提で、ここが一時的に落ちても監視は止まらない。

### GET /insta/account

story を取りに行くときに使うアカウント。**パスワードは扱わない。**

```json
{ "username": "someaccount", "configured": true, "sessionValid": false }
```

### POST /insta/account

bot がセッションの生死を報告する（**write 権限**）。`/admin/insta` で
「要ログイン」が見えるようにするためのもので、認証情報はやり取りしない。

```json
{ "valid": false, "error": "challenge required", "loggedInAt": "2026-09-20T06:00:00.000Z" }
```

| フィールド | 必須 | 内容 |
|---|---|---|
| `valid` | ○ | セッションが使えるか |
| `error` | | 使えないときの理由（300 字まで。人が読む用） |
| `loggedInAt` | | login し直した時刻（ISO 8601） |

## story ジョブ（iPad ワーカー）

story の実体はサーバから自動取得できない（内部 API は 429、`/stories/` は `scraping_warning` にリダイレクト）。
そこで **iPad をワーカーにする**: Akashic がジョブを持ち、Pushcut Automation Server で iPad 上のラッパー Shortcut を
起こし、Shortcut が RoutineHub の「Instagram Download」で落としたファイルを Akashic に返す。
iPad 側の作り方は [docs/ipad-instagram-worker.md](./ipad-instagram-worker.md)。

状態は `pending`（作った）→ `dispatched`（Pushcut に送った）→ `processing`（iPad が受け取った）→ `completed` | `failed`。
**iPad は 1 台**なので同時に走るのは 1 件だけで、complete / error / 失効のたびに次の `pending` を送る。
`dispatched` のまま 10 分・`processing` で最後の報告（start / result）から 20 分・`pending` のまま 24 時間で失効（`failed`）。
失効の回収と再送は `/api/cron/insta-jobs`（10 分ごと・`CRON_SECRET`）でも行う。

必要な環境変数: `PUSHCUT_API_KEY` / `PUSHCUT_SHORTCUT_NAME`（任意で `PUSHCUT_SERVER_ID`）、通知は `DISCORD_INSTA_WEBHOOK_URL`。

### POST /insta/jobs

insta-watch が story を検知したら叩く（**write 権限**）。`url` は
`https://www.instagram.com/stories/<handle>/` または `.../stories/<handle>/<id>/` だけ受け付ける
（ハンドルだけでも可。**instagram.com の story 以外は 400** — iPad に任意の URL を開かせない）。

```json
{ "url": "https://www.instagram.com/stories/hinatazaka46/" }
```

同じハンドルのジョブが進行中ならそれを返す（200・`existing: true`。それが `pending` のまま送れていなければ、
この呼び出しを機に送り直す）。新規なら 201。キーの持ち主の clearance が `internal` 未満なら 403。

```json
{
  "id": "cmg…",
  "handle": "hinatazaka46",
  "url": "https://www.instagram.com/stories/hinatazaka46/",
  "status": "dispatched",
  "result": { "files": [] },
  "error": null,
  "createdAt": "2026-09-22T00:00:00.000Z",
  "dispatchedAt": "2026-09-22T00:00:01.000Z",
  "startedAt": null,
  "completedAt": null,
  "existing": false,
  "dispatch": { "ok": true, "dispatcher": "pushcut" }
}
```

`dispatch` は作成直後に送った結果。送る番でなければ（前のジョブが走っている）`null`、Pushcut が
未設定・失敗なら `{ "ok": false, "error": "…" }` でジョブは `pending` のまま残る。

### GET /insta/jobs

一覧（新しい順）。クエリ `status` / `handle` / `limit`（既定 30・最大 100）。`read` 権限（ワーカーのキーでは読めない。
ワーカーは Pushcut から受け取った `jobId` で `GET /insta/jobs/:id` を見る）。

```json
{ "jobs": [ { "id": "…", "handle": "…", "status": "completed", "result": { "files": [ … ] }, … } ] }
```

### GET /insta/jobs/:id

詳細（`read` か `insta_worker`）。`result.files[]` の各要素:

| フィールド | 内容 |
|---|---|
| `assetId` | 登録した（または既にあった）Asset |
| `duplicate` | 同じ実体が既にあった（SHA256）。新しい Asset は作っていない |
| `driveFileId` | Drive のファイル ID（duplicate のときは null） |
| `filename` / `mimeType` / `fileSize` / `sha256` | 受け取った実体 |
| `receivedAt` | 受け取った時刻 |

### POST /insta/jobs/:id/start

iPad のラッパー Shortcut がジョブを受け取った報告。`dispatched` → `processing`。冪等（processing なら何もしない）。
`pending` からも通す（Pushcut を経ずに手で Shortcut を走らせたとき）。終わったジョブには 409。

### POST /insta/jobs/:id/media-urls

iPhone が見つけた媒体の URL を渡し、**サーバが取りに行って** Asset にする（**既定の経路**）。

端末に落とさせると、Instagram の CDN はホスト名が変わるので iOS の許可ダイアログ
（許可は「ショートカット × ドメイン」単位で記録される）が出るたびに Shortcut が止まる。
署名付きの CDN URL は cookie 無しで取れるので、実体の取得はサーバでやる。

```json
{ "urls": ["https://scontent-nrt6-1.cdninstagram.com/v/t51.../819581039_1820.jpg?stp=..."] }
```

**`text` でもよい**（Shortcuts で JSON の配列を組み立てるのは壊れやすく、空配列が飛んできても原因が分からないため）。
Shortcut の結果をそのまま入れれば、中の `http(s)` の URL を拾う（改行区切り・JSON・前後にゴミがあっても可）。

```json
{ "text": "https://scontent-....jpg\nhttps://scontent-....mp4\n" }
```

- 受け付けるのは **https** で、ホストが `*.cdninstagram.com` / `*.fbcdn.net` のものだけ（それ以外は取りに行かない）。
  リダイレクトは追わない
- 1 回につき 30 件まで。同じ URL が 2 度あっても 1 回しか取りに行かない
- **1 本ごとに独立**して扱い、失敗したものは `failed` に入れて残りを続ける（1 コマの失効で story 全体を落とさない）
- 登録の形・重複判定は `result` と同じ。`SourceRecord.metadata.mediaUrl` に取得元が残る

```json
{
  "id": "cmg…", "status": "processing",
  "registered": 2,
  "files": [ { "assetId": "…", "duplicate": false, "filename": "819581039_1820.jpg", … } ],
  "failed": [ { "url": "https://…", "error": "CDN が 403 を返しました (URL の期限切れ?)" } ]
}
```

1 件でも登録できれば 201、全部失敗なら 207。URL が 1 件も入っていなければ **400** で、
受け取った本文の先頭 300 字を `received` に返し、**同じものをジョブの `error` にも残す**
（端末を覗かずに「何が届いたか」を追えるようにするため）。

### POST /insta/media-urls

`jobId` を **知らない**呼び出し元のための口。`/insta/jobs/:id/media-urls` と同じことをするが、
宛先は **「いま `processing`（無ければ `dispatched`）のいちばん新しいジョブ」**（iPad は 1 台で同時に 1 件しか走らない）。

なぜ要るか: 「Instagram Download」は URL しか受け取らないので、その中に仕込んだ POST は jobId を持てない。
また Shortcuts の「ショートカットを実行」は**入れ子・自己再入で出力が呼び出し元に戻らない**ことがあり、
「URL を返してもらう」作りは実機で成立しなかった（2026-09-27〜28 実測: 出力点を 4 箇所に置き、自己呼び出し
直後の `exit` も出力に変えたが、常に空だった）。そこで **内側の Shortcut が自分でここに POST する**。

```json
{ "text": "curl -s -o ig_1.jpg 'https://scontent-....jpg'", "mark": "ashell" }
```

- `text` / `urls` の扱いは `/insta/jobs/:id/media-urls` と同じ（**curl のコマンド行でもそのまま渡せる**）
- `mark` は「どの仕込み位置から来たか」の目印。ジョブの `error` に `media-urls mark=ashell に N 件届きました`
  として残るので、実機でどこが通ったかを端末を覗かずに追える
- 処理中のジョブが無ければ **409**
- **1 件でも登録できたらジョブを完了にする**（Discord への通知と次のジョブの送信もここから）。
  ラッパーの `complete` が内側の POST より先に走ると 0 件で `failed` になってしまうため、完了の判断をこちらに寄せている。
  ラッパーは `start` → Run Shortcut → Pushcut に戻る、だけでよい

### POST /insta/jobs/:id/upload-url

Google Drive に **直接 PUT する URL** を発行する。Vercel の本文上限（4.5MB）を避ける経路で、動画はこちら。

```json
{ "filename": "story.mp4", "mimeType": "video/mp4" }
```
```json
{ "uploadUrl": "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=…", "mimeType": "video/mp4" }
```

`uploadUrl` にファイルをそのまま `PUT` すると Drive が `{ "id": "…", "name": "…" }` を返す。
その `id` を `result` に `driveFileId` として送る。URL は Drive のセッションで守られている（Authorization 不要・1 回きり）。
`mimeType` は `image/jpeg` `image/png` `image/webp` `image/heic` `image/heif` `video/mp4` `video/quicktime` のいずれか
（空や `application/octet-stream` なら拡張子 jpg / jpeg / png / webp / heic / heif / mp4 / m4v / mov から補う。それ以外は 415）。

### POST /insta/jobs/:id/result

落としたファイル **1 件** を登録する。ファイルの数だけ呼び、最後に `complete` を叩く。本文は 2 通り:

- `application/json` — `upload-url` で Drive に PUT した後

  ```json
  { "driveFileId": "1AbC…", "filename": "story.mp4", "mimeType": "video/mp4", "fileSize": 6712345 }
  ```

- `multipart/form-data` — `file` フィールド。**4MB まで**（超えると 413。動画は上の経路へ）

#### `GET /api/v1/insta/diagnostics`

permission: `read` または `insta_worker`。story の変換まわりが**実際に動くか**を返す。

```json
{ "ffmpeg": { "path": "/var/task/node_modules/.../ffmpeg", "exists": true,
              "version": "ffmpeg version 6.0 …", "error": null } }
```

ffmpeg はバンドルに含め忘れると実行時に初めて落ちるので、story を待たずに確かめる口を用意している (#206)。

**Instagram は動画を DASH で配る**ので、横取りした URL からは「映像だけの mp4」と「音声だけの mp4」が
別々に落ちてくる（実測: 到着順に映像→音声の繰り返し）。サーバ側で構成を見て**到着順に対にして結合**し、
1 コマ 1 アセットにする（相方がいなければ単独で登録。音声だけのものは `audio/mp4` として登録し「動画」にはしない）。
結合は再エンコードなし（原本の画質はそのまま。Discord 用の H.264 変換は別途）。

Drive 経路では **実体を落とさず Drive のメタデータ（`sha256Checksum` / `size`）で判定**し、本体を読むのは画像のサムネイルを作るときだけ。
また `driveFileId` は **`upload-url` で発行した先のもの**（このアプリの Drive フォルダ直下で、ジョブの開始後に作られたファイル）しか受け付けない（それ以外は 400）。

1 件ごとに Asset を作る（kind は MIME から、`status=inbox`、`sourceType=web`、`canonicalDate` はジョブ作成日（JST の日付のみ）、
タグ「日向坂46」+ source「日向坂46 Instagram」+ story URL の SourceRecord。**人物は付けない**ので /inbox で人が付ける）。
同じ実体が既にあれば（SHA256 が同じ、**または同じハンドルで同じファイル名** — Instagram Download は落とし直すたびに
バイト列が変わるので名前でも見る）新しい Asset は作らず `duplicate: true` で記録する（Drive に上げた実体は、どの Asset からも
参照されていなければゴミ箱へ。同じ `driveFileId` を再送しても直前に作った Asset の原本は消えない）。既存の Asset が
`internal` より上位なら 403。応答は 201 でジョブ全体 + 今回の `file`。

### POST /insta/jobs/:id/complete

完了の報告。ファイルが 1 件も届いていなければ `failed`（「ファイルが 1 件も届きませんでした」）。
`completed` になったら次の `pending` ジョブを iPad に送り、**応答を返してから**（`after()`）`DISCORD_INSTA_WEBHOOK_URL` に
新規ファイルを添付して 1 メッセージ流す。動画は Instagram の VP9 のままだと Discord で再生できないので、
**Discord 用に H.264 / AAC・幅 720 に変換してから添付**する（元の Asset は原本のまま）。
1 件の上限は `DISCORD_INSTA_MAX_ATTACHMENT_MB`（既定 10MB）で、**件数（10）と合計サイズ（上限の 9 割）で
小分けにして複数メッセージ**で送る（1 リクエストの合計上限を超えると 413 でメッセージ全体が落ちるため。
2 通目以降は「（続き 2/4）」）。本文の Asset リンクは全件載せ、文字数の枠に収まらないぶんは「…他 N 件」。
通知の失敗はジョブの `error` に残る（`completed` のまま）。
既に `completed` なら 200 を返すだけ（`notifyScheduled: false`）。`failed` には 409。

```json
{ "id": "…", "status": "completed", "notifyScheduled": true, "nextDispatchedId": null, … }
```

### POST /insta/jobs/:id/error

失敗の報告。`failed` にして次の `pending` を送る。本文は省略可（500 字を超えるぶんは切る）。終わったジョブには 409。

```json
{ "error": "Instagram Download が何も保存しなかった" }
```

## TikTok の監視 (#179)

tiktok-watch (bot) が公式 TikTok の新着を見張り、DL して登録し、Discord に流すための API。
**「どの動画を取ったか」の台帳は akashic が持つ。** bot は見えた動画を報告し、akashic が
「これを DL して」と返した分だけ DL する（bot の state を失っても二重登録・二重通知しない）。
設計は `docs/tiktok-design.md`。

流れ: `GET /tiktok/targets` → 対象ごとに `POST /tiktok/targets/{handle}/sightings` → 返った
`pending` を yt-dlp で DL → `POST /upload`（4MB 超は `/upload/initiate` → `/upload/complete`）→
`POST /tiktok/videos/{videoId}/register` → Discord → `POST /tiktok/videos/{videoId}/notified`。
1 周ごとに `POST /jobs/bot.tiktok_watch/runs`。

### GET /tiktok/targets

有効な監視対象。認証は API キー（読むだけなので read / write の別は問わない）。

```json
{ "targets": [ { "handle": "hinatazakanews", "intervalMinutes": 30, "secUid": "MS4wLjAB..." } ] }
```

| フィールド | 内容 |
|---|---|
| `handle` | `@` を除いた小文字のハンドル |
| `intervalMinutes` | 巡回間隔（分） |
| `secUid` | bot が報告した secUid（初回は `null`） |

対象は `/admin/tiktok`（admin のみ）から登録する。

### POST /tiktok/targets/{handle}/sightings

profile で見えた動画を報告し、DL すべき一覧を受け取る（**write 権限**）。

```json
{
  "videos": [
    { "videoId": "7687944101915823380", "createTime": "2026-09-21T10:29:38Z",
      "caption": "「IDOL RUNWAY COLLECTION」ありがとうございました💖 片山紗希🐰 #日向坂46",
      "durationSec": 33, "coverUrl": "https://p16-sign.tiktokcdn.com/..." }
  ],
  "secUid": "MS4wLjAB...",
  "videoCount": 1113,
  "backfill": false
}
```

| フィールド | 必須 | 内容 |
|---|---|---|
| `videos[]` | ○ | 見えた動画（最大 500）。`videoId` は URL 末尾の数字、`createTime` は ISO 8601（**タイムゾーン必須**: `Z` か `+09:00`）、`caption` は 5,000 字で切って受ける |
| `secUid` / `videoCount` | | プロフィールから取れたら付ける（対象に保存する） |
| `backfill` | | `true` なら過去分の取得。**初回接触扱いにせず**、`skipped_initial` の動画も `pending` に戻す（対象に「キャプションの絞り込み」があれば合うものだけ） |
| `skip` | | `true` なら見えた動画を**既知として載せるだけ**（新しい行は `skipped_initial`、既に `pending` の行も `skipped_initial` に戻す）。backfill の「この日より前は要らない」に使う。`backfill` より優先 |

- **台帳が空の対象への最初の報告（`backfill` なし）は初回接触**: 見えた動画を全件 `skipped_initial` にして `pending` は返さない（対象を足した瞬間に過去 1,000 本を落とし始めない）。この行は `notify: false` で、後で backfill / 画面の「取り込む」で `pending` に戻しても Discord には流さない
- 既に載っている動画は、変わったキャプション等だけ更新する（status・createTime は触らない。空のキャプションで上書きしない）
- 対象に**キャプションの絞り込み**（`/admin/tiktok` の「キャプションで絞る」、`|` 区切りでいずれかを含む）があれば、合わない動画は新着でも `skipped_initial` で載せる（通知もしない）。坂道グループ共通のチャンネル（`@lemino_sakamichi`）から日向坂の動画だけ拾う用
- 対象の `lastCheckedAt` を進め、`lastError` を消す
- `coverUrl` は TikTok の CDN（`*.tiktokcdn.com` 等）の https だけ受け付ける（それ以外は捨てる。サーバが取りに行くため）

**レスポンス:**

```json
{
  "initial": false,
  "added": 1,
  "counts": { "skipped_initial": 48, "pending": 1, "registered": 12, "failed": 0 },
  "pending": [
    { "videoId": "7687944101915823380", "url": "https://www.tiktok.com/@hinatazakanews/video/7687944101915823380",
      "createTime": "2026-09-21T11:09:38.000Z", "caption": "...", "notify": true }
  ]
}
```

`pending` は**今回見えた分に限らず**、その対象で `pending` のもの全部と、`failed` で試行回数が上限（3）未満かつ前回の失敗から 15 分経ったもの。新しい順に最大 20 件（backfill はこれを繰り返して減らす）。`notify` は登録できたら Discord に流すか（新着だけ `true`。bot はこれに従い、自分が backfill かどうかで判断しない）。

### POST /tiktok/targets/{handle}/report

巡回そのものの失敗（profile が開けない等）を対象に残す（**write 権限**）。次に成功した `sightings` で消える。

```json
{ "error": "playwright: timeout while loading profile" }
```

**レスポンス:** `{ "ok": true }`

### POST /tiktok/videos/{videoId}/register

`POST /upload` で作ったアセットを TikTok の動画として整える（**write 権限**）。

```json
{ "assetId": "cm..." }
```

akashic 側で付けるもの: `title`（ハッシュタグを除いて実のある最初の行を 80 字。無ければ `@handle YYYY/MM/DD`）/ `description`（キャプション全文）/ `canonicalDate`（投稿時刻）/ `sourceType: web` / `trustLevel: official`（対象が公式のとき）/ `SourceRecord`（`publisher: "TikTok"`、動画 URL）/ 出典エンティティ（対象の `sourceName`、既定 `TikTok @handle`）/ **キャプションにフルネームが含まれるメンバーの person エンティティ**（`src/lib/members.ts` の名簿）/ cover 画像からの R2 サムネイル（取れなければ `pnpm cli:thumbnails --kind=video` が後で埋める）。

**先に台帳の行を `pending` / `failed` → `registered` に取ってから整える。** daemon と `watch --once` / backfill が同じ動画を同時に持ってきても、整えるのは 1 回、`alreadyRegistered: false` が返るのも 1 回（通知も 1 回）。整える途中で失敗したら行を `failed` に戻す。

**レスポンス:**

```json
{ "assetId": "cm...", "title": "「IDOL RUNWAY COLLECTION」ありがとうございました💖 片山紗希🐰",
  "url": "https://www.tiktok.com/@hinatazakanews/video/7687944101915823380",
  "members": ["片山紗希", "佐藤優羽"], "highlight": false, "notify": true, "alreadyRegistered": false }
```

`highlight` は坂井新奈が入っているか（Discord で目立たせる用）。`notify` は台帳の値（`false` なら流さない）。`upload` の SHA256 dedup で既存アセットが返ったときも同じ `assetId` で呼んでよい（既に `registered` なら `alreadyRegistered: true` で何もしない。**その場合も通知しない**）。

- 409: その動画が**別のアセット**で登録済み、またはそのアセットが**別の動画**に紐づいている（dedup で同じファイルが返った）。再試行しても解決しないので bot は `failed` で残す

### POST /tiktok/videos/{videoId}/notified

Discord に送れたことを台帳に残す（**write 権限**）。本文なし。**レスポンス:** `{ "ok": true }`

### POST /tiktok/videos/{videoId}/failed

DL か登録の失敗（**write 権限**）。`attempts` が進み、3 回で `pending` に返さなくなる（`/admin/tiktok` の「再試行」で戻す）。

```json
{ "error": "yt-dlp: HTTP Error 403" }
```

**レスポンス:** `{ "ok": true, "attempts": 1, "willRetry": true }`。既に `registered` の行には効かない（bot 側のタイムアウトで実は登録が済んでいた行を壊さない。`willRetry: false` で返る）

### エラー

| 状態 | 意味 |
|---|---|
| 400 | 本文の形式（zod）/ `videoId` や `handle` の形式が不正 |
| 404 | `handle` が監視対象に無い / `videoId` が台帳に無い / `assetId` が見えない |
| 409 | `register` の台帳との食い違い（上記） |

## 典型的な利用パターン

### Discord Botからブログ更新を自動登録

```python
import requests

API = "http://localhost:3000/api/v1"
HEADERS = {"Authorization": "Bearer ak_your_key"}

# 1. エンティティ（タグ）を確保
entity = requests.post(f"{API}/entities", json={
    "type": "tag",
    "canonicalName": "ブログ"
}, headers=HEADERS).json()

# 2. アセットを作成
asset = requests.post(f"{API}/assets", json={
    "kind": "text",
    "title": "2024/01/15 ブログ更新",
    "sourceType": "web",
    "canonicalDate": "2024-01-15T00:00:00.000Z",
    "texts": [{
        "textType": "body",
        "content": "ブログの本文テキスト..."
    }],
    "entities": [{
        "entityId": entity["id"]
    }],
    "sourceRecords": [{
        "sourceKind": "url",
        "url": "https://ameblo.jp/example/entry-123",
        "title": "ブログタイトル",
        "publisher": "Ameba"
    }]
}, headers=HEADERS).json()
```

### 画像付きブログをアップロード

```python
# 1. 画像をアップロード
with open("photo.jpg", "rb") as f:
    upload = requests.post(f"{API}/upload",
        headers=HEADERS,
        files={"file": ("photo.jpg", f, "image/jpeg")},
        data={"title": "ブログ写真"}
    ).json()

# 2. アップロードされたアセットにエンティティを紐付け
#    (PATCH でメタデータも更新可能)
requests.patch(f"{API}/assets/{upload['id']}", json={
    "status": "organized",
    "trustLevel": "high"
}, headers=HEADERS)
```

### AI エージェントが記事の未反映の紐づけを本文に反映する

```python
# 1. 未反映の紐づけがある記事を探す
articles = requests.get(f"{API}/articles", params={"hasPending": "true"}, headers=HEADERS).json()["items"]

# 2. 本文と pending の抜粋を読む
article = requests.get(f"{API}/articles/{articles[0]['shortId']}", headers=HEADERS).json()
pending = next(s for s in article["sources"] if s["status"] == "pending")

# 3. 先に脚注番号を採る (公開判断。updatedAt は 2 で読んだ値)
applied = requests.post(
    f"{API}/articles/{article['shortId']}/sources/{pending['id']}/apply",
    json={"updatedAt": article["updatedAt"]}, headers=HEADERS,
).json()   # {"sourceNo": 3, "updatedAt": "<新しい値>", ...}

# 4. 本文に ^[n] を書いて保存 (updatedAt は 3 が返した値)
body = article["body"] + f"\n- {pending['excerpt']}^[{applied['sourceNo']}]\n"
requests.patch(f"{API}/articles/{article['shortId']}", json={
    "updatedAt": applied["updatedAt"],
    "body": body,
    "articleUpdatedAt": "2026-09-16",
}, headers=HEADERS)
```

### AI エージェントが記事を起こす

```python
# draft: true / publishedAt・articleUpdatedAt = 今日 (JST) で作られる。shortId / path はサーバ採番
created = requests.post(f"{API}/articles", json={
    "title": "好きな時間帯",
    "type": "attribute",
    "tags": ["生活"],
    "body": "## 概要\n\n…",
}, headers=HEADERS)
if created.status_code == 409:            # 同じ path の記事が既にある → そちらを PATCH する
    short_id = created.json()["shortId"]
    article = requests.get(f"{API}/articles/{short_id}", headers=HEADERS).json()
else:
    created.raise_for_status()            # 400 は入力の誤り (fieldErrors を見る)
    article = created.json()              # GET /articles/:shortId と同じ形

# 続けて直すときは (読み直さずに) 返った updatedAt を渡す
requests.patch(f"{API}/articles/{article['shortId']}", json={
    "updatedAt": article["updatedAt"],
    "body": article["body"] + "\n追記\n",
}, headers=HEADERS)
# 出典の紐づけと draft の解除は人が画面で行う (紐づけ API は #110)
```

### 他システム（facebench等）からアセットを検索・取得

```python
# キーワード検索
results = requests.get(f"{API}/assets/search",
    params={"q": "坂井新奈", "kind": "image"},
    headers=HEADERS
).json()

# 画像URLを取得して利用
for item in results["items"]:
    if item["thumbnailUrl"]:
        image_url = f"http://localhost:3000{item['thumbnailUrl']}"
        # image_url から画像をダウンロード（認証不要）
```

## 素材のクリップ進捗 (#233)

画面専用。「見返す」（`/look-back`・`/watch`・`/lives`）とアセット詳細で扱い、REST / MCP の操作は追加していない。`MaterialClipStatus` は既存の `ArticleProgress`（記事化）や `LensItemCheck`（観点のチェック）とは別の印。保存先・素材キー・RLS・本番未適用 migration は [clip-progress-design.md](./clip-progress-design.md) を参照。

### 記事化の共通画面（段階2）

`/dossiers/[id]/article` は一般ドシエに加え、ミーグリ・ライブの記事プレビュー／保存にも対応する。生成対象はServer Actionがドシエから解決し、ミーグリ・ライブはそれぞれの既存記事に追記する。開催情報・レポ・スケッチの編集は既存画面に残す。

これは画面の入口の統一であり、REST / MCP の契約は変更しない。既存のミーグリ・ライブの記事APIはそのまま使用できる。一般ドシエ向けAPIをミーグリ・ライブへ転用しない。詳細は [article-workflow-phase2-design.md](./article-workflow-phase2-design.md) を参照。

## 今日の発見 (Discoveries)

坂井新奈ブログの「今日の発見」を、発見 1 件ごとに返す（#432）。1 本のブログに発見が 2 つあれば 2 件。サイトの「今日の発見ノート」と一覧記事がビルド時に読む。
行は LLM の下書き（`pnpm cli:draft-discoveries`）が作り、人が確かめて直す。**返すのは人が確認ページで確定したものだけ**（下書きのままの発見はサイトに出さない）。読める範囲はキーの持ち主のクリアランスで決まる（RLS。親アセットの classification に従う）。人が確認ページで「発見なしで棄却」した下書きは返さない（通し番号も振らない。取り消すと戻る）。

### GET /discoveries

確定した発見を古い順に返す。数百件なのでページングしない。

**レスポンス:**

```json
{
  "items": [
    {
      "no": 24,
      "id": "cm…",
      "assetId": "cm…",
      "position": 0,
      "heading": "充電100%のときより78%くらいのほうが安心する",
      "excerpt": "充電100％のときより、78％くらいのほうがなんか安心する！",
      "isFood": false,
      "ingredients": [],
      "result": null,
      "confidence": "certain",
      "reviewed": true,
      "date": "2025-10-19",
      "blogTitle": "坂井新奈ブログ「きょう！」",
      "url": "https://www.hinatazaka46.com/s/official/diary/detail/…"
    }
  ],
  "total": 101,
  "foods": { "はちみつ": "seasoning", "バナナ": "fruit", "プリン": "sweet" },
  "foodIcons": { "バナナ": "https://r2.sekai-nina.com/discoveries/food-icons/3f2a…-1794453577000.webp" }
}
```

| フィールド | 説明 |
|---|---|
| `no` | 通し番号（1 始まり）。確定した発見の中で、ブログの日付（JST）→ 公式ブログの記事番号 → ブログ内の順（`position`）で振る。保存していないので、並びが変われば振り直る（確認ページの番号は下書きも含めて振るので、古いブログが下書きのままだとずれる） |
| `heading` | 一覧に出す見出し。発見が 1 件の回は bot の見出し（`annotation`）と同じ |
| `excerpt` | ブログ本文のうち、その発見の部分（改行込み） |
| `isFood` | 食べ物の発見か。`false` なら `ingredients` は空、`result` は `null` |
| `ingredients` | 材料。本人が書いたとおりの名前で、表記ゆれだけ揃える |
| `result` | 「〇〇になる」型の発見のできあがる味（例: バナナ＋マヨネーズ → `プリン`）。それ以外は `null` |
| `confidence` | `certain`（言い切り）/ `maybe`（かも）/ `hearsay`（らしい） |
| `reviewed` | 人が確かめたか。確定したものだけを返すので常に `true` |
| `date` | ブログの日付（JST, `YYYY-MM-DD`） |
| `url` | 公式ブログの URL。無ければ `null` |
| `foods` | 材料・できあがる味の名前 → 分類。`fruit`（果物）/ `vegetable`（野菜）/ `sweet`（甘いもの）/ `dish`（主食・おかず）/ `dairy`（乳製品）/ `seasoning`（調味料）/ `drink`（飲み物）。返した発見に出てくる名前だけ。分類がまだの名前は入らない |
| `foodIcons` | 名前 → イラストのアイコンの URL（#436。256px 四方の透過 webp）。`foods` に入る名前のうち、アイコンができたものだけ。作り直すと URL が変わる（前の URL もしばらく残す）。15 分 cron（`/api/cron/discovery-icons`）が OpenAI の画像 API で作り、人が確認ページ（`/discoveries` の「材料と分類」）で指示を付けて作り直す。外部 AI に出してよいブログ（internal 以下）に出てくる名前だけを作る |


## 坂井新奈辞典 (Dictionary)

本人が使う語の辞典（[nina-dictionary-design.md](./nina-dictionary-design.md)）。サイトの `/dictionary` がビルド時に読む。
**返すのは `/dictionary` の項目で「サイトに出す」にしたものだけ。** 回数・はじめて・さいごは毎日の cron（`/api/cron/dictionary-stats`）が本人のブログ・トークから数え直す。
**トークの文は返さない**（トークは有料の内容。回数と時期だけ）。トークの文字起こしもトークに数える。使用例は人が選んだもののうちブログと動画（YouTube の字幕。時刻つき）のものだけ。読める範囲はキーの持ち主のクリアランスで決まる（RLS。項目は `internal`）。

### GET /dictionary

```json
{
  "items": [
    {
      "shortId": "aB3dE5fG",
      "headword": "どめまして",
      "reading": "どめまして",
      "kind": "greeting",
      "kindLabel": "あいさつ",
      "meaning": "…",
      "frequency": 4,
      "stats": {
        "total": 42,
        "bySource": { "blog": 30, "talk": 12 },
        "monthly": { "2025-03": 2, "2025-04": 5 },
        "firstAt": "2025-03-14T11:02:00.000Z",
        "lastAt": "2026-12-20T13:40:00.000Z"
      },
      "first": { "at": "2025-03-14T11:02:00.000Z", "source": "blog", "title": "…", "url": "https://www.hinatazaka46.com/s/official/diary/detail/…", "text": "…どめまして…", "sec": null },
      "examples": [
        { "kind": "blog", "at": "2025-04-20T…", "title": "…", "url": "https://www.hinatazaka46.com/s/official/diary/detail/…", "text": "…どめまして…", "sec": null, "manual": false },
        { "kind": "video", "at": "2026-11-03T…", "title": "…", "url": "https://www.youtube.com/watch?v=XXXXXXXXXXX&t=754s", "text": "…どめまして〜 坂井新奈です", "sec": 754, "manual": false },
        { "kind": "other", "at": "2026-01-10T…", "title": "ラジオ「…」", "url": null, "text": "…", "sec": null, "manual": true }
      ],
      "partOfSpeech": "感動詞",
      "senses": [
        { "text": "…", "examples": [{ "kind": "blog", "…": "examples の 1 件と同じ形" }] },
        { "text": "…", "examples": [] }
      ],
      "supplement": { "text": "…", "examples": [] },
      "readingUnconfirmed": false,
      "aliases": ["にどめまして", "さんどめまして"],
      "symbolName": null,
      "related": ["Xy7…"],
      "articles": [{ "shortId": "…", "title": "…" }]
    }
  ],
  "total": 1
}
```

| フィールド | 説明 |
|---|---|
| `reading` | ひらがな。五十音の並びに使う。記号・絵文字の語は空 |
| `kind` / `kindLabel` | `coinage` 造語 / `nickname` 呼び名 / `greeting` あいさつ / `phrase` 言い回し / `symbol` 記号・絵文字 / `corner` コーナー / `favorite` 好きなもの。**種類を付けていない項目は、どちらも `null`**（サイトは札を出さず、種類で絞るボタンにも数えない） |
| `frequency` | よく使う度 1〜5（`total` が 100 以上で 5、30 以上 4、15 以上 3、7 以上 2）。`total` が 0（本人のブログ・トークに見つからず、使用例を手で足した項目）なら `0`。サイトは回数・月ごとのグラフを出さず「記録なし」と出す |
| `stats.monthly` | JST の月 → 回数。使っていない月は入らない |
| `first` | はじめて使ったところ。`source: "talk"` のときは `at` だけで、`title` / `url` / `text` は `null`。手で足した使用例の日付が数えた最初より前なら、その使用例を `source: "video"`（`url` は時刻つき・`sec` は秒）か `source: "other"`（`title` は出典の名前・`url` は無いことがある）で返し、`stats.firstAt` もその日付になる |
| `examples` | 人が選んだ使用例（選んだ順）。`kind: "blog"` は公式ブログの文（前後 30 字ほど・`sec: null`）。`kind: "video"` は YouTube の字幕から人が確かめて足したもので、`url` はその時刻から始まる YouTube の URL（`&t=<秒>s`）、`sec` は秒（サイトは「▶ 12:34」と出す）、`text` は前後の字幕を少し付けた行。`kind: "other"` は手で足したその他の出典（ラジオ・雑誌など。`title` が出典の名前、`url` は無いことがある、`sec: null`）。`manual: true` は手で足した使用例で、回数（`stats`）には入っていない（手で足した動画も `kind: "video"`。YouTube でなければ `url` に時刻は付かない）。トークの使用例は返さない。**どの語釈・補説に付けたものも全部入る**ので、`senses` があるときは `senses` と `supplement` の使用例だけを出せばよい（両方出すと重なる） |
| `partOfSpeech` | 品詞。人が書いた文字列（「感動詞」「品詞未詳」など）。書いていなければ `null` |
| `senses` | 語釈（①②…の順）。`text` と、その語釈に付けた使用例 `examples`（形は上の `examples` と同じ）。**1 つめの `text` は `meaning` と同じ文。** 意味がまだ空なら `[]` で、そのときは `examples` をそのまま並べる |
| `supplement` | 補説。`text` と、補説に付けた使用例。無ければ `null` |
| `readingUnconfirmed` | 読みが未確認なら `true` |
| `aliases` | 見出し語のほかに引ける言葉。「数える書き方」のうちふつうの文字のもの（正規表現の記号を使うものは入らない）と、検索だけに使う言葉。見出し語そのものは入らない |
| `symbolName` | 記号・顔文字を読み上げるときの名前。無ければ `null` |
| `related` | 関連する項目の `shortId`（「サイトに出す」の項目だけ） |
| `articles` | この語が出てくる記事（人が選んだもの。下書きは除く） |
## Sekai Nina Archive (Archive)

公開サイトの年鑑（sekai-nina-site#9）。1 巻は誕生日から誕生日まで（3/14 0:00 JST 〜 翌年 3/14 0:00 JST）で、翌年 3/14 0:00 に公開する。
巻の期間と、人が選ぶ章の企画（年表・名言・はじめて）の ID は `src/lib/archive/config.ts` の `ARCHIVE_VOLUMES` にある（毎年 1 巻足す）。

**公開する前提なので、キーのクリアランスに関わらず `internal` までしか返さない**（機密の聖地を地図に出さない、と同じ線）。年表・名言・はじめて（`timeline` / `quotes` / `firsts`）にはトークの文を載せない（下の表）。
0 章（その年の AI が 1 年を日本語 314 文字・英語 314 words にまとめる）の材料は有料・機密を含むので、この API では出さない。
材料は `pnpm cli:archive-corpus --year 2026 --until <締め> --out <path>` が 1 つの Markdown にまとめる（引数なしなら大きさだけ出す）。

### GET /archive

| パラメータ | 説明 |
|---|---|
| `year` | 巻（始まりの年。例 `2026` = 2026/3/14〜2027/3/13）。必須 |
| `until` | 締めの時刻（ISO 8601。例 `2027-03-13T23:45:00+09:00`）。この時刻を含まない。省くと期間の終わりまで |

1 年分のブログを形態素解析するので、応答に 10 秒ほどかかる。

```json
{
  "year": 2026,
  "period": { "from": "2026-03-14", "to": "2027-03-13" },
  "range": { "start": "2026-03-13T15:00:00.000Z", "end": "2027-03-13T14:45:00.000Z" },
  "generatedAt": "2027-03-13T14:45:30.000Z",
  "clearance": "internal",
  "numbers": {
    "blog": { "posts": 68, "chars": 135392 },
    "talk": { "messages": 2051, "chars": 63417 },
    "words": [{ "word": "楽曲", "score": 100.93 }],
    "lives": {
      "total": { "lives": 11, "performances": 24, "songsPerformed": 143, "distinctSongs": 56, "centers": 6 },
      "items": [
        {
          "name": "日向坂46 7回目のひな誕祭",
          "performances": [{ "date": "2026-04-04", "venue": "横浜スタジアム", "label": "" }],
          "songsPerformed": 23, "distinctSongs": 14, "centers": 0
        }
      ]
    },
    "tv": { "count": 2, "items": [{ "date": "2026-06-28", "title": "テレ東音楽祭 2026初夏(日向坂46 五期生)" }] }
  },
  "timeline": [
    {
      "id": "…", "kind": "asset_ref", "sortOrder": 0, "caption": "", "note": "…", "excerpt": "…", "date": "2026-04-04",
      "asset": { "id": "…", "title": "…", "kind": "text", "sourceType": "web", "url": "https://…" },
      "externalUrl": null, "imageUrl": null
    }
  ],
  "quotes": [],
  "firsts": [],
  "newWords": [{ "shortId": "…", "headword": "…", "addedAt": "2026-12-20T10:00:00.000Z", "…": "GET /dictionary の項目と同じ形" }],
  "places": [
    {
      "name": "東京ディズニーランド", "latitude": 35.633, "longitude": 139.881, "kind": "leisure", "area": "舞浜・幕張",
      "visits": [{ "date": "2026-04-20", "article": { "shortId": "iqNmRxt", "title": "大田美月とディズニー" } }]
    }
  ],
  "sketches": [
    { "kind": "meetgreet", "date": "2026-08-08", "name": "17thシングル「Kind of love」 通常", "sketchKey": "meetgreet/…/sketch/….png", "url": "https://r2.sekai-nina.com/…" }
  ]
}
```

| フィールド | 説明 |
|---|---|
| `numbers.blog` / `numbers.talk` | 本人のブログ（`sourceType=web`）・トーク（`import`）の本文の件数と文字数。`GET /stats` と同じ定義 |
| `numbers.words` | ブログだけのワードクラウド（`GET /stats/words` と同じ作り方。上位 80 語） |
| `numbers.lives` | ライブの公演数・延べ披露曲数（本人が出た曲）・異なり曲数・センター回数。公演の日付が期間内のもの |
| `numbers.tv` | 「外番組」タグと坂井新奈が付いたアセット 1 件 = 出演 1 回 |
| `timeline` / `quotes` / `firsts` | 1・3・4 章。章ごとの企画のアイテム（並び順どおり）。`asset.sourceType` が `import` ならトーク |
| 年表・名言・はじめてのトーク | **トーク（有料）の文は返さない**（坂井新奈辞典と同じ「回数と時期だけ」）。`timeline` / `quotes` / `firsts` とも、`asset.sourceType` が `import` の行は残し、`date` と出典の種類は返すが、`caption` / `note` / `excerpt` / `asset.title` を空文字、`asset.url` を `null` にする。行ごと外さないのは、トークの行が何件・いつあったかまで消さないため。サイトは文の無い行を本文として出さず「トークで」と出典の種類だけ出す。`pnpm cli:archive-corpus` も年表・はじめてのトークの行は日付と「(トーク)」だけ書く |
| `newWords` | 5 章。坂井新奈辞典の「サイトに出す」項目のうち、期間内に作った（`addedAt`）もの |
| `places` | 6 章。日付が期間内の記事（下書きを除く）に紐づく、確定した聖地。`visits` は記事ごと |
| `sketches` | 7 章。期間内のミーグリ・ライブのスケッチ |

## YouTube の字幕 (VideoCaption)

sakura の字幕ワーカー (`scripts/youtube-captions-worker.py`、cron で 1 時間おき) が使う。キーは `caption_worker` だけを持つ internal のユーザーに発行する。読み書きはキーの clearance で絞る (`classificationFilterSql`)。

### GET /captions/youtube

字幕がまだの YouTube 動画。出どころ (`SourceRecord.url`) が YouTube のアセットのうち、字幕が無いもの、または取れなかったもの (最初の試みから 14 日以内で、前の試みから 20 時間たったもの)。

```json
{ "videos": [{ "youtubeId": "XD0RAZz2BcE", "assetIds": ["cm…"] }] }
```

### POST /captions/youtube

```json
{ "youtubeId": "XD0RAZz2BcE", "source": "youtube_auto", "json3": { "events": [ … ] } }
{ "youtubeId": "XD0RAZz2BcE", "error": "YouTube に日本語の字幕が無い" }
```

- `source`: `youtube` (手動の字幕) / `youtube_auto` (自動字幕)。json3 はサーバーが行 `{ s, e, t }` に直す (`src/lib/video/captions.ts`)
- その動画を出どころに持つアセットのうち、字幕が無いか取れなかったものだけに書く (人が入れた・Whisper の字幕は上書きしない)
- 本文は 4 MB まで (413)。返り値 `{ "written": アセット数, "segments": 行数 }`
