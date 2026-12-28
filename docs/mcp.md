# Akashic MCP サーバー

AI アシスタント（ふぃたん等）が Akashic を操作するための [Model Context Protocol](https://modelcontextprotocol.io/) サーバー。

Next.js 本体に同居する 1 本のエンドポイントで、REST API v1 と同じ API キーで認証する。クライアント側にインストールするものは無い。

```
POST /api/mcp     # Streamable HTTP
```

## クライアント設定

```json
{
  "mcpServers": {
    "akashic": {
      "type": "http",
      "url": "https://<host>/api/mcp",
      "headers": {
        "Authorization": "Bearer ak_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
      }
    }
  }
}
```

API キーの発行は REST API と共通。

```bash
pnpm cli:keygen <user-email> <key-name>
```

## 認証と権限

- 認証は `Authorization: Bearer ak_<64hex>`。キーが無効・未指定なら **401**、キーは有効だが `read` を持たないなら **403**（`{"error":"Missing permission: read"}`）
- **キーの `permissions` によって見えるツールが変わる。** `write` を持たないキーには書き込みツールが `tools/list` に出ない（呼んでも `Tool ... not found`）
- クリアランスは**キーの持ち主ユーザーのもの**が使われる。読み取りは RLS が、書き込みは `assertClearance` が上位機密の作成を止める
- **既存レコードの機密レベルは引き上げしかできない。** `akashic_update_asset` / `akashic_update_place` に現在より低い `classification` を渡すとエラーになる。`assertClearance` は「自分のクリアランスより上を付ける」操作しか止めず、引き下げ (例: `restricted` → `public`) は素通りするため。MCP は LLM がツールを呼ぶ経路なので、プロンプトインジェクション 1 回で機密アセットを公開扱いに落とせないようアプリ層で塞いでいる。引き下げは画面から人間が行う
  - **例外は `akashic_apply_article_source`。** 記事の紐づけを反映済みにする = その出典を公開リポジトリの frontmatter に載せる操作で、`ArticleSource` の classification を `public` に下げることがツールの目的。ただし **`internal` 以下の出典に限る**（`confidential` / `restricted` はエラー。画面から人間が行う）。→ [記事ツール](#記事ツール)
- 専用のクリアランスを与えたい場合は、AI 用のユーザーを作ってそのユーザーでキーを発行する

## ツール一覧

| ツール | 権限 | 用途 |
|---|---|---|
| `akashic_search` | read | アセットの全文検索（本文・タイトル・OCR・書き起こし）。`ninaAppearance` で坂井新奈の出演（出ている / 出ていない / 未確認）、`appearing` で顔認識で写っている人物（全員が同じ画像に写っている）を絞れる。結果の `appearing` に写っている人物 |
| `akashic_get_asset` | read | アセット 1 件の詳細（本文・エンティティ・出典・`ninaAppearance`・顔認識の `faces`） |
| `akashic_list_entities` | read | 人物・聖地・タグ・番組の検索 |
| `akashic_list_places` | read | 聖地一覧（緯度経度・住所・種類・エリアつき） |
| `akashic_create_asset` | write | アセットの下書き登録（`status` は必ず `inbox`） |
| `akashic_import_discord_memo` | write | 新奈メモ・フィールドワークの投稿そのものを `inbox` へ登録 |
| `akashic_update_asset` | write | メタデータ・ステータス・本文の更新 |
| `akashic_set_nina_appearance` | write | 坂井新奈が出ているかを `appears` / `absent` / `unchecked` に置く（#261） |
| `akashic_create_clip` | write | アセットの一節をクリップに残す（中身は `POST /api/v1/clips` と同じ `createClip`。viewer は不可） |
| `akashic_begin_upload` | write | ファイル本体の Drive アップロード URL を発行（重複なら発行せず既存 ID） |
| `akashic_complete_upload` | write | Drive に上げたファイルをアセットとして登録（`status` は必ず `inbox`） |
| `akashic_import_images` | write | 画像 URL（1 回 20 枚まで）をサーバーが取得してアセットにし、任意で親アセットの子につなぐ（`status` は必ず `inbox`。#385） |
| `akashic_create_place` | write | 聖地登録（Google Maps URL / 緯度経度） |
| `akashic_update_place` | write | 聖地更新 |
| `akashic_list_articles` | read | 記事一覧（`hasPending: true` で未反映の紐づけがある記事） |
| `akashic_get_article` | read | 記事 1 本の本文・frontmatter・出典 |
| `akashic_create_article` | write | 記事の新規作成（`shortId` / `path` はサーバ採番。既定 `draft: true`・AI 書きたて（未確認）） |
| `akashic_update_article` | write | 記事の部分更新（`updatedAt` 必須） |
| `akashic_add_article_source` | write | アセット（と抜粋）を記事に pending で紐づける（internal 以下のみ） |
| `akashic_apply_article_source` | write | 紐づけを反映済みにし脚注番号を採る（公開判断。internal 以下のみ） |

削除系のツールは意図的に用意していない。削除は画面から人間が行う。記事に出典を pending で紐づけるツールも無い（#110）。

### Discordメモの取り込み

ふぃたんは毎朝の候補提示をやめ、管理者がチャンネルで「入れて」と頼んだときだけ登録する。
そのときはチャンネルを遡って議論の流れを読み、フィールドワークなら結論の出た聖地を
`akashic_create_place`、新奈メモなら引用元のアセットを探して（無ければ `akashic_create_asset`）
`akashic_create_clip` でクリップを付ける。投稿そのものを残したいときだけ `akashic_import_discord_memo` を使う。

`akashic_import_discord_memo` の扱い:

- 保存するのは本文、投稿者、投稿日時、元メッセージ URL とチャンネル種別だけ。添付ファイルは初回対象外
- 新規アセットは `kind: text`、`status: inbox`、`sourceType: discord`。classification の既定は `internal`
- `guildId`・`channelId`・`messageId` と URL の対応を検証する。3値の一意制約により、同じ投稿を再承諾してもアセットを増やさない
- 投稿後の編集・削除には追従しない。Akashic に保存した承諾時点の本文を記録として扱う
- ツールは `write` 権限を持つ MCP キーでだけ公開される。誰が頼んだかの判断はふぃたん側で行う (書き込みは管理者の会話だけ)

### 検索語の区切り

`akashic_search` の `q` は **空白では分割されない。**「坂井新奈 渋谷」は 1 つの語として `ILIKE '%坂井新奈 渋谷%'` になる。複数語を OR で引くときは **`/` 区切り**（「坂井新奈/渋谷」）。URL を渡すと URL 一致で検索する。これは `src/lib/search/index.ts` の `splitQueryTerms` の仕様。

### `akashic_list_entities` のページング

聖地エンティティ（`type: "place"`）は、紐づく `Place` の `classification` がキーのクリアランスを超える場合に除外される。`akashic_get_asset` が返す `entities` も同条件で除外される。`Entity` テーブルの RLS ポリシーは素通しなので、アプリ層で絞っている。

`q` を省略したときだけ `page` / `perPage` によるページングが効き、`total`（総件数）を返す。`q` を指定すると上位 `perPage` 件までの打ち切りになり、総件数は分からないので `{ returned, perPage, hasMore, items }` を返す。

### 返却形式

domain 層の戻り値をそのまま返すのではなく、AI が使うフィールドだけに間引いた JSON を返す。`id` は後続ツールの入力になるので必ず含まれる。`url` は `AUTH_URL` を基点にした画面へのリンクで、Discord にそのまま貼れる。

```json
{
  "total": 42,
  "page": 1,
  "perPage": 20,
  "items": [
    {
      "id": "cm1abc",
      "kind": "image",
      "status": "organized",
      "title": "ブログ写真",
      "date": "2026-03-24",
      "matchedIn": "body",
      "snippets": ["…今日は渋谷に…"],
      "persons": ["坂井新奈"],
      "tags": ["ブログ"],
      "url": "https://…/assets/cm1abc"
    }
  ]
}
```

アセット詳細の本文は先頭 4000 文字で切り詰める（末尾に全文字数を付記）。

日付は用途で基準が違う。`date`（`canonicalDate`）は「YYYY-MM-DD の UTC 00:00」格納規約なので UTC 基準で切り出し、`sources[].publishedAt` と `createdAt` / `updatedAt` は実時刻なので **JST** に直してから返す。実時刻を UTC で切ると JST 0〜9 時のデータが前日にずれる。

## 設計上の決めごと

### 作成したアセットは必ず `inbox` に入る

`akashic_create_asset` に `status` パラメータは無い。AI が作ったものは必ず人間の仕分け（`/inbox`）を通る。仕分けを進めるときは `akashic_update_asset` で明示的に `status` を変える。

### エンティティは名前で受け、既存にしか紐づけない

AI は `entityId` を知らないので `entityNames` に名前を渡す。正規化名（`normalizeText`）で一致した既存エンティティだけが紐づき、**一致しなかった名前は作らずに返す。**

```json
{
  "id": "cm1abc",
  "linkedEntities": [{ "id": "cmmtp8…", "name": "坂井新奈", "type": "person" }],
  "unresolvedEntities": ["渋谷スクランブル"],
  "hint": "一致するエンティティが無い名前があります: … akashic_list_entities で類似名を探して正式名称で指定し直すか、本当に新規のタグでよければ createMissingEntities: true を付けて再実行してください。"
}
```

`createMissingEntities: true` を明示したときだけ、未解決の名前を **`tag` として**新規作成する。`person` / `place` は自動生成しない（メンバーは `cli:sync-members`、聖地は `akashic_create_place` の管轄）。

同名エンティティが複数の種別に存在する場合は紐づけず、`ambiguousEntities` に候補を返す。

この設計は `findOrCreateEntity` が `canonicalName` の完全一致 upsert であることに由来する。「坂井 新奈」のような表記ゆれをそのまま通すと重複エンティティが増える（`cli:merge-entities` が要るようになる）。

### ファイル本体は Drive に直接上げる（#84）

MCP サーバーは Vercel 上のリモート HTTP なので、**エージェントの手元のファイルパスは読めず、バイト列を引数で送ると 4.5MB の body 上限に当たる。** そのため本体はエージェントが Drive に直接 PUT し、MCP は前後の 2 手だけを担う。

```
1. akashic_begin_upload { filename, mimeType, sha256 }
   → { uploadUrl, command: "curl -sS --fail-with-body -X PUT -H 'Content-Type: video/mp4' --upload-file '<path>' '<uploadUrl>'" }
2. エージェントが command を実行 → Drive が {"id": "1AbC…", …} を返す
3. akashic_complete_upload { driveFileId: "1AbC…", sha256, title, canonicalDate, entityNames, … }
   → akashic_create_asset と同じ返却形 (+ duplicate: false)
```

- `sha256` はエージェントが `shasum -a 256 <path>` で求める。begin の時点で既存アセットと一致したら URL を出さず `existingId` を返す（アップロード不要）
- **重複時は既存アセットを書き換えない。** REST の `/api/v1/upload/*` は一致したアセットにメタデータを無言でマージするが、MCP では `existingId` を返すだけにして、追記は `akashic_update_asset` に寄せる。AI が仕分け済みのアセットを上書きしないため
- complete の引数は `akashic_create_asset` と同じ（`src/lib/mcp/asset-input.ts` で共有）。`kind` は省略すると Drive 上の MIME から決まる。サイズ・MIME・ファイル名は Drive のメタデータを正とする
- **保存先は `GOOGLE_DRIVE_FOLDER_ID` 固定。** `driveFolderId` は受けない
- **begin はファイルに `appProperties`（発行したキーの ID と申告された sha256）を刻み、complete はそれが呼び出し元のキー・引数の sha256 と一致するファイルしか受けない。** 加えて「そのフォルダにあり、ゴミ箱になく、作成から 8 日以内で、どのアセットの実体にもなっていない」ことも確かめる。`finalizeDriveUpload` はファイルを「リンクを知っていれば誰でも閲覧可」にするので、検証しないと任意の `driveFileId`（REST や iPad ワーカーが上げ途中のファイルを含む）を公開する口になる
- **sha256 は Drive が計算した `sha256Checksum` と突き合わせる。** Drive がまだ値を出していなければエラー（再実行を促す）。申告値だけを信じると、重複判定をすり抜けて上位機密と同じ中身を下位で登録できてしまう
- complete の時点で既存と重複していたら、送られた実体はゴミ箱に入れて（30 日は戻せる）`existingId` を返す。**ただし、どれかのアセットがその `driveFileId` を実体として指しているなら触らない**（同じ complete の並行リトライで、相手が作ったアセットの原本を消さないため）
- 既存がキーのクリアランスを超える場合は ID を返さない（「既に登録されている」とだけ伝える）
- 画像は REST と同じく R2 のサムネイルを作る。ただし MIME が `image/*` かつ 50MB 以下のときだけ（`kind` は上書きできるので、大きな動画を画像扱いで丸ごと読まない）。失敗してもアセットは残る
- `mimeType` は `type/subtype` の形に絞る。返す `command` に埋め込むので、シェルのメタ文字を通さない

### 画像は URL を渡せばサーバーが取りに行く（#385）

`akashic_begin_upload` / `complete_upload` は手元で curl を叩ける前提で、シェルを持たないふぃたんには使えない。`akashic_import_images` は URL を渡すだけで、取得 → Drive → アセット登録 → R2 サムネイル → 親の子としてつなぐ、までを **その場で（同期で）** 終え、1 枚ずつの成否を返す。

```
akashic_import_images {
  images: [{ url: "https://…/01.jpg" }, { url: "https://…/02.jpg", title: "…", position: 2 }],  // 1〜20 枚
  parentAssetId: "cm…",          // 任意
  title: "グラビアチャンピオン vol.10",  // 共通。images[].title が無ければ「title #position」
  sourceUrl: "https://…/article", // 画像が載っていたページ。無ければ画像 URL を出典にする
  …                               // 残りは akashic_create_asset と同じ (全枚共通)
}
→ {
  parent, classification,
  summary: { created, duplicate, duplicateHidden, failed, skipped },
  results: [{ index, imageUrl, position?, status, id?, title?, url?, link?, error? }],
  linkedEntities, …, next?
}
```

- `status`: `created`（作った）/ `duplicate`（同じ画像が既にあった）/ `duplicate_hidden`（あったがクリアランス外）/ `failed`（`error` に理由）/ `skipped`（時間切れで手を付けなかった）
- `link`（親があるとき）: `linked` / `already_linked` / `cycle`（その画像が親の親で、つなぐと循環する）/ `link_failed`（アセットは作れたがつなげなかった。呼び直すと `duplicate` 経由でつながる）
- **1 回 20 枚まで。同時に 4 枚ずつ。** `/api/mcp` は `maxDuration = 300`。200 秒を過ぎたら新しい画像には取りかからず `skipped` で返す（300 秒で切られると 1 枚分の結果も返らないため）。多いときは分けて、**前の呼び出しが返ってから**次を呼ぶ
- **並び順（`sortOrder`）は `images[].position`（1 始まり）。** 省略すると既存の子の後ろに渡した順で続く。結果の `position` を取り直しのときに渡せば元の位置に戻る（省略すると末尾に付く）。続き番号は呼び出しの最初に 1 回だけ数えるので、同じ親に並行して呼ぶと番号が重なる
- **sha256 が既存と一致したら作らず、既存を親の子としてつなぐ（`duplicate`）。** 既存の中身は書き換えない。既に子なら何もしない（`already_linked`）ので、同じ引数で呼び直しても増えない。同じ画像が見える所と見えない所の両方にあれば見える方を使う。見えない方しか無ければ ID を返さず、つながない（`duplicate_hidden`）
- 同じ呼び出しの中に同じ画像が 2 回あったら、2 つ目は `failed`（`images[n] と同じ画像です`）
- **`classification` を省略すると親の classification を引き継ぐ（親が無ければ `internal`）。親より下を明示したら拒否する。** 取り込み先のページに仕込まれた指示で、機密の雑誌のページを `public` で作らせないため（引き下げは画面から人間が行う、という MCP の原則と同じ）
- 中身は sharp で読んで JPEG / PNG / WebP / GIF / TIFF / HEIC / AVIF だけ通す。Content-Type は信じない（エラーページの HTML を画像として残さない）。**SVG は受けない**（スクリプトを含められる）
- 取得は `User-Agent` をブラウザに寄せ、`sourceUrl` があれば `Referer` に載せる（直リンク対策のサイト向け。日本語の URL はエスケープする）
- 子との関係は `AssetRelation`（`parent_child`）。監査ログは `asset_relation.create`（domain の `createAssetRelation` と同じ action）と `mcp.import_images`（作ったとき・既存をつないだとき）
- Drive のファイルは REST や `complete_upload` と同じく「リンクを知っていれば誰でも閲覧可」になる（classification によらない）

**SSRF 対策（`src/lib/net/safe-fetch.ts`）。** URL は LLM が組むので、プロンプトインジェクション 1 回でクラウドのメタデータ（`169.254.169.254`）や内部ホストを叩かせられる。そのため:

- https・443 番・認証情報なしの URL だけ。IP 直書きは名前解決を通らないので URL の段階で見る（`https://2130706433/` のような 10 進・8 進表記は URL パーサが `127.0.0.1` に直す）
- 名前解決の結果が 1 つでも内部向け（プライベート・ループバック・リンクローカル・CGNAT・マルチキャスト・IPv4 互換 / 射影・NAT64・6to4 など）なら接続しない。接続は検査を通した IP に張る（専用の `https.Agent` の `lookup` を差し替えるので、検査後に DNS が変わっても効く。グローバルの keep-alive プールは使わない）
- リダイレクトは自前で最大 5 回追い、毎回同じ検査を通す。3xx・エラー応答の本文は読まずに切る
- 30MB を超えたら途中で切る。全体で 30 秒
- 接続エラー（`ENOTFOUND`・TLS 証明書など）は理由つきの文言にする。内部に解決されたホスト名はエラーに載せない

### `sourceType` の決まり方

明示指定 > Discord 情報があれば `discord` > `manual`。

`web` を指定するとブログ扱いになり、`OPENAI_API_KEY` があれば口コミ抽出がバックグラウンドで走る。ブログのアーカイブ以外では指定しない。

### 入力は zod で検証する

MCP のツール引数はもともと zod で検証されるが、REST の `POST /api/v1/assets` は `body as CreateAssetData` の無検証キャストだった。リクエスト JSON の任意のキーが `createAsset` の `...assetFields` 経由で `asset.create` に流れるため、クライアントが `id` を指定できてしまう。

`src/lib/domain/asset-intake.ts` の `AssetIntakeSchema` を REST と共有し、**未知のキーは黙って除去**（拒否ではない）、既知のキーは型を検証する。既存クライアントを壊さないため `classification: ""` は未指定扱いとし、日付は `YYYY-MM-DD` と ISO 8601 の両方を受ける。

### 本文の更新は非破壊

`akashic_update_asset` が公開するのは `upsertTexts` のみで、`textType` 単位の置き換えになる。指定しない `textType`（`body` 等）は消えない。全置換する `texts` は MCP には出していない。

### 坂井新奈の出演は 3 状態（#261）

アセットに坂井新奈が出ているかは `ninaAppearance` で読み、`akashic_set_nina_appearance` で置く。`appears` = 坂井新奈のエンティティが紐づいている / `absent` = 確認して出ていない（`Asset.ninaAbsent`） / `unchecked` = どちらも無い。「出ていない」を `AssetEntity` に混ぜると `entityNames: ["坂井新奈"]` の絞り込みが壊れるので、列を分けて持つ。

### 写っている人物（顔認識。#396）

画像に誰が写っているかは顔認識（`docs/face-design.md`）の結果から返す。**`entities` の `role` では判断しない。** 1 つのアセットに同じエンティティは 1 行しか付かないので、ブログの書き手として `author` が先に付いていると、顔認識は `face` を付けない（`role` が `author` のまま写っていることがある）。

- `akashic_search` の `appearing: ["坂井新奈", "X"]`: `FaceDetection` で全員が同じ画像に写っているものに絞る（人物ごとに `EXISTS`）。`entityNames` と違い書き手のタグでは当たらない。名前が 1 人でもメンバーに一致しなければ、絞り込みを外さずに 0 件と `hint` を返す
- `akashic_search` の結果の `appearing`: その画像に写っている人物
- `akashic_get_asset` の `faces`: `appearing`（人物・顔の数・人が確定したか）と `pendingFaces`（確認待ちの顔の数）。ブログ本文・トークのように子アセット（`parent_child`）を持つものは、子の画像に写っている人物を `appearingInChildren` にまとめ、写っている子アセットの `id` / `url` を付ける。顔が 1 つも無ければ `faces` を省く
- 数えるのは自動（`auto`）の推定と、人が見た顔（`confirmed` / `rejected`）の正解。確認待ち（`pending`）は写っている人に入れない
- 顔認識は画像とトークの動画（#403）が対象。それ以外の動画・本文には当たらない（#394）

出演一覧を更新するときは `akashic_search` に `kinds: ["video"]`・`entityNames`（チャンネル名など）・日付と `ninaAppearance: "unchecked"` を渡し、確認が要るものだけを出す。ツールの説明で「実際に確認した結果だけを記録し、推測で absent にしない」と AI に伝えている。坂井新奈が著者（author）のアセットは `unchecked` にできない（著者の紐づけは外さない）。本人の投稿でも写っていなければ `absent` にできる。

### 聖地登録は Google Maps URL を受ける

`googleMapsUrl` を渡すと短縮 URL（`maps.app.goo.gl` 等）を展開して緯度経度と地点名を取り出す。`latitude` / `longitude` を直接渡してもよい。両方あれば明示指定が優先される。

解決ロジックは `src/lib/places/resolve-google-maps-url.ts` にあり、`GET /api/v1/places/resolve-url` と共有している。

**受け付けるのは `http(s)` かつ Google Maps のホストのみ**（`google.<tld>` 系と `maps.app.goo.gl` / `goo.gl` / `g.co`）。短縮 URL は展開後のホストも再検証する。これは戻り値が `Place.googleMapsUrl` に保存され、聖地詳細画面で `<a href>` として描画されるため — MCP 経由だと URL の出所が LLM（= 外部入力）になるので、`javascript:` / `data:` スキームや任意ホストを通すとフィッシング・XSS の入口になる。リダイレクトを追うのも短縮 URL のホストに限定している（任意の URL を fetch させない）。

`akashic_update_place` で `classification` を `confidential` 以上にすると、公開サイトの記事からもその場で取り除き、結果を `takedown` に返す（`docs/api.md` の `PATCH /places/:id` と同じ形）。

`akashic_update_place` で `googleMapsUrl` の解決に失敗した場合は**エラーを返して何も更新しない。** 素通しすると URL だけ新しい場所に差し替わり、緯度経度が古いまま残るため。

同名の聖地が既にある場合は作成せず、既存の `existingPlaceId` を返す。

`kind`（聖地の種類: `food` / `leisure` / `scenery` / `venue` / `shop`）は公開サイトの聖地マップでピンのアイコンと絞り込みに使う。`akashic_update_place` では `null` を渡すと未設定に戻る（未設定の場所はサイト側が名前・説明から推定する）。

`area`（エリア名。`東京` / `横浜・川崎` / `名古屋` など）は絞り込みと遠景でのまとまりに使う自由文字列。表記がブレると別エリアになるので、`akashic_list_places` で既存のエリア名を確認してから同じ表記で渡す。

### 記事ツール

公開サイト（世界新奈）の記事は akashic の DB が編集バッファで、書き込みは `dirty` になり `/articles/push`（画面。admin のみ）で GitHub にまとめて push されるまで公開サイトには出ない。REST の `/api/v1/articles` と同じ domain 関数・同じ検証スキーマを使う（[docs/api.md の記事節](./api.md#記事-articles)）。

想定する使い方は「未反映の紐づけ（pending）を見て、抜粋を本文に反映し、applied にする」で、**順番が決まっている**:

1. `akashic_list_articles { hasPending: true }` で対象を探す
2. `akashic_get_article` で本文と `sources`（`status: "pending"` の行の `excerpt` が根拠の抜粋）を読む
3. `akashic_apply_article_source` で **先に** 脚注番号 `sourceNo` を採る
4. 返った `sourceNo` で本文に `^[n]` を書き、`akashic_update_article { body, updatedAt }` で保存する（`updatedAt` は 3 が返した値）

3 → 4 の順にするのは、途中で止まっても「本文から参照されていない出典」になるだけで、本文に宛先の無い `^[n]` が残らないため。apply の応答には次に何をするかの `hint` が付く。

記事を起こすところから任せるときは、先に `akashic_create_article { title, type, … }` で作る（[docs/api.md の `POST /articles`](./api.md#post-articles) と同じ入力・採番規則）。作成の応答も `hint` 付き。

紐づけ（pending）がまだ無いアセットは、2 の前に `akashic_add_article_source { shortId, assetId, label?, excerpt?, … }` で紐づける（[docs/api.md の `POST /articles/:shortId/sources`](./api.md#post-articlesshortidsources) と同じ入力・規則）。返る `id` を apply の `sourceId` に渡す。公開はされず、記事の `updatedAt` も変わらない。`internal` より上のアセットは `reason: "above_limit"` のエラー（画面から人間が紐づける）。

つまり記事を一から任せるときの順番は「作成 → **紐づけ** → apply → 本文 → 人が push」。

- **`updatedAt` の楽観ロックが必須。** 直前に読んだ値を渡し、その間に別の保存・取り込み・apply が入っていれば `reason: "conflict"` のエラーになる（現在の `updatedAt` を添えて返すので、それで再実行するか読み直す）。apply 自身も `updatedAt` を進めるので、別の apply が割り込んで番号がズレる競合もこれで検出される。エラーの `reason` が `conflict` 以外（`not_pending` / `asset_missing` / `above_limit` / `not_found`）なら再試行しても解消しない。`asset_missing` は元のアセットが消えた出典で、画面のふぃたんがネットで見つけたページ (URL だけの出典) は反映できる
- `akashic_create_article` は `title` と `type` が必須で、残りは `akashic_update_article` と同じ項目を省略可。**省略時は `draft: true`**、かつ常に「AI 書きたて（未確認）」（`needsReview`。#327。人が編集画面で確認済みにするまで push 画面で選べない）で作られる（公開サイトの記事ページに出ない。ただし **ファイル自体は次の push で公開リポジトリに載る** ので、公開できない内容を本文に書かせない担保にはならない）、`publishedAt` / `articleUpdatedAt` は今日（JST。AI が UTC で計算した「今日」は JST 0〜9 時にずれるので省略してよい）。`shortId` は 7 桁 base62、`path` は `<type>/<title>.md`（ファイル名に使えない `/ \ : * ? " < > |` は全角に置換。タイトル自体は変えない）。同じ `path` の記事があれば `reason: "path_exists"` のエラーで既存の `shortId` と `title` を返すので、再試行せず、同じ題材ならそちらを更新し、別の記事ならタイトルを変える。公開リポジトリに未取り込みの同名ファイルがあるときは `reason: "path_exists_upstream"`（人に取り込みを依頼する）。出典は作成時には付かない
- `akashic_update_article` は編集 UI と同じ 12 項目を省略可で受ける（渡した項目だけ変わる）。`null` で消せるのは `type` / `date` / `publishedAt` / `articleUpdatedAt` / `dateDisplay` / `dateMode`。`tags` を空にするなら `[]`。変わっていなければ書かない（`changed` が空）。`path` / `shortId` / モデル外の frontmatter / 出典は変えられない。本文は 200,000 文字まで
- `akashic_apply_article_source` は **公開を決める操作**。`ArticleSource` が `public` になり、次の push で `label` / `ref` が公開リポジトリの frontmatter に出る。`internal` より上の出典（紐づけ時の値と Asset の現在の値の両方を見る）は反映できない（上の「引き上げのみ」の例外の範囲）。`excerpt` / `note` は残る
- 一覧・詳細の `sources` はキーの持ち主のクリアランスで見える行だけ（RLS）。加えて `internal` より上の `pending` 行は返さない（apply できない抜粋を本文に貼らせない）。`pendingCount` / `hasPending` も同じ範囲で数える
- 記事の `updatedAt` / `editedAt` / `lastPushedAt` と `sources[].asset.canonicalDate` は **UTC の ISO のまま**（[返却形式](#返却形式) の JST 変換の例外。`updatedAt` はロックの値なので手を加えない）。frontmatter の日付列は `YYYY-MM-DD`

### 監査ログ

書き込みツールは domain 層が出す `asset.create` などとは別に、`mcp.<tool>` を 1 本追記する。

```
action:     "mcp.create_asset"
targetType: "Asset"
targetId:   "cm1abc"
actorId:    <キーの持ち主>
metadata:   { apiKeyId, tool, args }
```

`actorId` だけでは人間の操作と区別できないため。読み取りツールは件数が多いので記録しない。

## 動作確認

```bash
pnpm cli:mcp-check <baseUrl> <apiKey> [--write] [--q <検索語>]

# ローカル
pnpm cli:mcp-check http://localhost:3000 ak_xxxx

# 本番（読み取りのみ）
pnpm cli:mcp-check https://<host> ak_xxxx --q 坂井新奈
```

`initialize` → `tools/list` → 読み取りツール一周を実行する。`--write` を付けたときだけ書き込みツールも叩く（テスト用アセットが `inbox` に残るので、確認後に画面から削除する）。

curl で直接叩く場合:

```bash
curl -X POST http://localhost:3000/api/mcp \
  -H "Authorization: Bearer ak_xxxx" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2025-06-18" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## 実装

| ファイル | 役割 |
|---|---|
| `src/app/api/mcp/route.ts` | エンドポイント。`requireApiAuth` で認証し `authInfo` に載せて渡す |
| `src/lib/mcp/server.ts` | `createMcpHandler` の組み立て。リクエストごとに `McpServer` を作る |
| `src/lib/mcp/tools.ts` | ツール定義（アセット・エンティティ・聖地）。権限で登録するツールを出し分ける |
| `src/lib/mcp/tools-articles.ts` | 記事ツール。REST と `src/lib/articles/patch.ts` / `create.ts`（検証・採番）/ `src/lib/domain/article-api.ts`（射影）を共有する |
| `src/lib/mcp/result.ts` | `ok` / `fail` / `toToolError` などツール結果の共通ヘルパー |
| `src/lib/mcp/format.ts` | 返却用の射影・URL 組み立て |
| `src/lib/mcp/entity-resolution.ts` | エンティティ名の解決 |
| `src/lib/mcp/audit.ts` | `mcp.<tool>` の監査ログ |
| `src/lib/domain/asset-intake.ts` | REST / MCP 共通のアセット作成経路 |
| `src/cli/mcp-check.ts` | スモークテスト |

SDK は [`@modelcontextprotocol/server`](https://www.npmjs.com/package/@modelcontextprotocol/server) v2。ハンドラは web 標準の `fetch` 形なので App Router にそのまま挿さる。ステートレス（セッション・Redis なし）。

Vercel 製の `mcp-handler` は使っていない。あれは factory に `McpRequestContext`（`authInfo` / `requestInfo`）を渡さないので、キーの権限に応じた `tools/list` の出し分けができない。

`src/middleware.ts` の MFA ガードは `/api/mcp` を `/api/v1/` と同様に素通しする。
