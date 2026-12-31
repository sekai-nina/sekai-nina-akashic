# パフォーマンスの鉄則

画面の表示・ボタン操作を遅くしないためのルール。**新しく書くコードはこれに従い、レビュー (`/review` の performance 観点) でもこれを基準にする。**

akashic の遅さは、ほぼ次の 4 つから来ている (2026-11 の棚卸しで実測)。

| 原因 | 典型 | 効き方 |
|---|---|---|
| 同じ画面を 2 回描く | Server Action の後に `router.refresh()` | ボタン 1 回の待ち時間がほぼ倍 |
| DB の往復を 1 つずつ待つ | `withClearance` を `await` で縦に並べる・ループの中で `await` | 往復の数だけ足し算で遅くなる |
| RLS 越しに大きな表を数える | `_count` / `count` / `groupBy` を `withClearance` の中で | 数秒〜十数秒 (AssetEntity 約 37 万行) |
| 画面が全部そろうまで何も出さない | 脇のパネルの問い合わせを本体と一緒に `await` | いちばん遅い問い合わせが画面全体の待ち時間になる |

## 書くときのルール

### 1. Server Action の後に `router.refresh()` を重ねない

Next 16 では、Server Action の中で `revalidatePath()` / `updateTag()` / `refresh()` (`next/cache`) を呼ぶと、**Action の応答に今の画面の描き直しが入って返ってくる**。クライアントでさらに `router.refresh()` を呼ぶと、同じ画面をもう一度最初から描く。

- Action で `revalidatePath` しているなら、クライアントの `router.refresh()` は書かない
- `invalidateAssets()` などの `revalidateTag(tag, "max")` は**描き直しを応答に入れない**。ただし**クライアントは Action が終わった後に、今の画面を裏でもう 1 回取り直す** (応答の `x-action-revalidated` を見て、`server-action-reducer.js` が普通の遷移と同じ取り直しをする)。つまり描き直しは 2 往復目で必ず来る
  - **裏の取り直しで部品が作り直されると、手元の状態が数秒後に消える。** Action の結果で手元の状態を差し替える画面では、ページ側の `key` に取り直しで変わる値 (一覧の id など) を入れない。前例: `/faces` の `FaceReviewBoard` (保存後に付けたチェックが数秒後に消えていた)
  - 保存直後に画面へ反映したいときは、クライアントの `router.refresh()` ではなく Action の中で次のどちらかを呼ぶ。描き直しが Action の応答に入り、往復が 1 回で済む
  - 画面が**そのタグのキャッシュを読んでいて、保存した値をすぐ見せたい** → `updateTag(tag)` (すぐ捨てて描き直しも返す。前例: `src/lib/cache.ts` の `expireEntities`)。`"max"` + `refresh()` だと、描き直しはしても**キャッシュは古いまま**なので保存前の値が出る
  - 画面がキャッシュを通さずに読んでいる (または件数バッジなど少し古くてよい) → `refresh()` (`next/cache`)。前例: `src/app/(main)/faces/actions.ts` の `submitFaceReview`
- 小さなトグル (チェック・既読など) は、Action が返した値で手元の状態を更新する (`useOptimistic` / `useState`)。画面全体の描き直しは要らない
- **`src/lib/perf-rules.test.ts` が見張っている。** 許可した場所以外で `router.refresh()` を書くと `pnpm test` が落ちる。要るなら理由を添えて許可の表に足す
- 根拠: `node_modules/next/dist/server/app-render/action-handler.js` (`pathWasRevalidated` が立っていると描き直しを返す)、`.../spec-extension/revalidate.js` (`revalidateTag` に `"max"` などの profile を渡すと立てない)

### 2. DB の往復を縦に並べない

`withClearance` / `withSession` は 1 回ごとに `BEGIN`・`set_config`・本体・`COMMIT` の往復がある。手元から本番へは 1 往復 70ms 前後 (2026-11-10 実測)。Vercel (hnd1) からは短いが 0 ではなく、本数が増えれば足し算で効く。

- **互いに依存しない読み取りは `Promise.all` で同時に投げる。** 前の結果の ID が要るものだけ後ろに回す (詳細ページで「本体 → 関連」を待つとき、関連が本体の `id` だけで引けるなら、URL の `id` で最初から並べる)
- **1 つのトランザクションの中の `Promise.all` は並列にならない** (接続が 1 本なので順番に流れる)。軽い問い合わせ数本ならまとめて 1 本のトランザクションに入れて `BEGIN`/`COMMIT` を節約し、重い問い合わせ同士は別のトランザクションにして `Promise.all` で並べる
- **ループの中で `await` しない (N+1)。** `findMany({ where: { id: { in } } })`・`createMany`・`updateMany`・`groupBy` でまとめる。値が行ごとに違う一括更新は `UPDATE … FROM (VALUES …)` の生 SQL 1 本にする
- **書き込みの前の確認 (`requireClearanceForAsset` など) は、書き込みと同じトランザクションの中で行う。** 確認だけのためにトランザクションを 1 本増やさない
- 1 画面で同時に張るトランザクションは数本に抑える。接続プールは 1 インスタンス 10 本 (`src/lib/db.ts` の `RUNTIME_CONNECTION_LIMIT`) で、**同じインスタンスに来た同時リクエスト (プリフェッチを含む) と分け合う**。超えた分は空き待ちで並ぶ

### 3. RLS 越しに大きな表を数えない

`_count` / `count()` / `groupBy` / `aggregate` を `withClearance` の中で `Asset` / `AssetEntity` / `SourceRecord` / `AssetText` / `FaceDetection` などの大きな表に当てると、行ごとに RLS の判定が走って数秒かかる。

- 件数は `prismaInternal` + `classificationFilter` / `classificationFilterSql` で数えて `unstable_cache` に置く (前例: `src/lib/cache.ts` の `getCachedEntityAssetCounts`)
- **bot の取り込みのたびに消えるタグ (`assets` など) を、重い集計のキャッシュに付けない。** 付けるとほぼ毎回ミスになる。`revalidate` の秒数だけで更新する (前例: 同じく `getCachedEntityAssetCounts` のコメント)
- **期限切れの `unstable_cache` は古い値をすぐ返して裏で作り直す。** 呼ぶ側で同時実行を絞っても (`mapWithConcurrency`)、作り直しは一斉に走る。`/coverage` は 11 ソースの導出が同時に走って接続 10 本を使い切り、すぐ開き直した画面が接続待ち 10 秒で落ちていた (2026-12-27)。同じ画面の集計は控えを 1 つにまとめ、作り直しは接続 1 本で順番に流し、リクエストをまたぐ重複は自分で防ぐ (1 インスタンスの中だけ。前例: `src/lib/domain/coverage.ts` の `getSourceItemStats`)
- 一覧の件数バッジのために詳細ページで `_count` を取らない。キャッシュ済みの件数を `withAssetCount` で埋める
- **全エンティティを数える `getCachedEntityAssetCounts` を、数件の件数のために使わない。** RLS を通さなくても AssetEntity 44 万行と Asset を読み切るので、冷えると本番で 6〜10 秒かかる。`/api/v1/places` はこれで p50 8.8 秒だった (2026-12)。1 件なら `countEntityAssets`、種類ごと (聖地・イベント) なら `countAssetsByEntityType` で、その行だけを索引で引く (`src/lib/domain/entities.ts`。数十ミリ秒〜1.5 秒)
- 紐づきの先頭 n 件 (`/entities/[id]` の新しい 20 件) も、RLS 越しだと紐づき全件に RLS を当ててから並べる (坂井新奈で 2.5〜4 秒)。`prismaInternal` + 親 Asset の区分で絞り、`(entityId, createdAt)` の索引をたどらせる (0.05〜0.4 秒)
- **一覧の「一致するものを探して数える」ところも RLS を通さない。** 検索 (`src/lib/search/index.ts`) は `count(*) OVER ()` で総数を出すので、一致した数万件の全部に RLS の判定が走り、件数の見積もりも外れて 1 件ずつ引く計画になる。画像・動画を五期生で絞ると本番で 13〜108 秒かかり、15 秒の上限で画面ごと落ちていた (2026-12-29)。ID と総数は `prismaInternal` + `classificationFilterSql` で引き、画面に出す分 (一覧は 20 件・写真の並びは 60 件) の中身は `withClearance` の中で ID から引き直す
  - 一致元が 1 つなら、ID を束ねてから同じ表をもう 1 度引かない。読むページが 10 倍になる (使い捨て DB で 10.1 万 → 1.06 万ページ)
- **温まった 2 回目だけを見て「速くなった」と言わない。** 本番の DB はメモリが小さく、数分で追い出される。同じ問い合わせが、載っていれば 0.2 秒、載っていなければ 12 秒だった。読むページ数 (`EXPLAIN (ANALYZE, BUFFERS)` を使い捨て DB で) を減らしたかで判断する
- 関係の件数 (`_count: { relationsAsSource }` など) は、対象の ID で絞った `groupBy` にする (`/graph`。2.6 秒 → 0.7 秒)
- **数件のアセットに付ける `_count: { 関係: { where } }` も同じ。** Prisma は「関係の表を条件で全部 `GROUP BY` してから JOIN する」SQL を出すので、絞りたい数件ではなく条件に合う全行 (坂井新奈の `AssetEntity` なら 8,000 行超) に RLS が当たる。作業台の出典の読み込み (企画のアイテム 4 件) がこれで 0.8〜7.6 秒かかり、混んでいると withSession の 15 秒を超えて失敗した (2026-12-26)。有無だけなら `関係: { where, select: { id: true } }` で行を引けば、`assetId IN (…)` で絞った行だけを読む (`dossier-materials.ts` の `ASSET_SELECT`。前例は `ocr.ts` の `getOcrStates`)
- **待ち行列を「`Asset` 全体に条件 + `ORDER BY "createdAt" DESC LIMIT n`」で探さない。** 未処理の行がほとんど無いと、プランナは「すぐ n 件たまる」と見積もって `Asset_createdAt_idx` を新しい順にたどる。実際は全 16.5 万行を 1 行ずつ確かめて読み切る。15 分おきの cron やワーカーのポーリングでは、空振りのたびに 6〜12 秒かかっていた (2026-12-16。顔認識・文字起こし・場面の候補探し)。候補が小さい集合 (本人の紐づき・頼まれた行) から引けるならその ID を先に集めて主キーで絞り、並べ替えは手元でする (`pendingTranscribeTargets`)。RLS 越しだと、先に集めるつもりの ID も「動画 1.65 万本を 1 本ずつ区分を確かめて突き合わせる」計画になり、10 分おきに 8〜13 秒かかった (2026-12-30)。そのときは `prismaInternal` + `classificationFilterSql` の 1 文にし、集める・絞る・並べるの順を `MATERIALIZED` で固定する (`nextDiscoverAsset`)。対象が大きいなら `WITH … AS MATERIALIZED` で未処理の集合を先に作ってから並べる (`pendingQueueSql`)。頼まれた行だけを拾うなら部分索引を張る (`Asset_ocr_pending_idx`)

### 4. 要る列・要る行だけを引く

- 一覧で本文 (`AssetText.content`・`Article.body`)・全版 (`AssetTextRevision`)・深い `include` を引かない。`select` で画面に出す列だけにする。抜粋が要るなら SQL の `substring` で切る
- `findMany` には `take` を付ける。件数が増え続ける表 (ツイート・ヒット・ジョブ履歴) はページングする
- Client Component に渡す props はそのままブラウザに送られる。全文を渡さない
- `ILIKE` / `contains` / `mode: "insensitive"` を保護テーブルに当てない (RLS 下では必ず全件走査。CLAUDE.md の PGroonga の節)。並び替えに使う列には索引を張る
  - 題名の一致は PGroonga の `&@` で ID を引いてから主キーで読み、正確な一致は TypeScript で確かめる (前例: `src/lib/domain/show-progress.ts` の `loadEpisodes`)。LIKE の全件走査は、表が DB のメモリに載っている間は 0.3 秒でも、載っていないと 8〜15 秒かかる。**手元で続けて測ると速く見える** ので、`EXPLAIN` で `Seq Scan` が無いことを確かめる (2026-12-27、`/progress/hinaai`)
- **日の一覧・種類の一覧だけが欲しいときに、全件を JOIN して `GROUP BY` しない。** 索引をたどって 1 つにつき 1 件だけ読む (再帰 CTE で「その日より前で、いちばん新しいもの」を拾う)。トークのある 657 日を出すのに約 12 万件を読んで 11〜22 秒かかっていたのが、20 ミリ秒ほどになった (前例: `src/lib/domain/coverage.ts` の `allTalkDaysSql`)
- **行の件数を足すために、行に属するアセットを全部読まない。** 数えたいもの (企画に入っている千件あまり) の側から引く (前例: `material-clip-progress.ts` の `talkRowAssets`。50 日ぶん 1 万件近くを読んで 3〜4 秒かかっていた)
- **人物に紐づく素材 (坂井新奈で約 8,000 件) から少しだけ選ぶとき**、RLS 越しに関係の条件を重ねると 1 件ずつ素材と出どころを読む。候補の ID を `prismaInternal` + 部分索引で引き、`withClearance` の中で主キーで引き直す (見えないものはそこで落ちる。前例: `blog-quotes.ts` の `ownBlogAssetIds`)

**生 SQL で日付の列を比べるときは `${date}::timestamp` と書く。** Prisma は `Date` を timestamptz で送る。列 (timestamp) との比較が leakproof でなくなり、RLS の下では日付の索引が使われず、`Asset` 16 万件を全部読む (2026-12-27。`dateRangeCondition` の期間の絞り込みとふぃたんの新しい順の検索がこれだった)。

### 5. 画面の本体を先に出す

- ページの `await` は「見出しと本体」に要るものだけにする。脇のパネル (企画・クリップ・顔・件数・おすすめなど) は **async の Server Component に切り出して `<Suspense>` で包む**。届いた順に埋まる
- **詳細ページ (`[id]` など) には自前の `loading.tsx` を置く。** 無いと一覧の骨組みが出たり、前後の詳細へ移るときに何も反応しなかったりする
- `(main)/layout.tsx` (サイドバー) で DB を待たない。全ページの待ち時間に乗る

### 6. ブラウザに送る JS を太らせない

- CodeMirror・Leaflet・recharts のような重いライブラリは `next/dynamic` で読み込む (前例: `places-map.tsx`)
- サイドバーなど全ページで読み込むクライアント部品から、`@prisma/client` などサーバー向けのモジュールを値として import しない (型だけなら `import type`)
- `<Link prefetch>` を一覧の全リンクに付けない。プリフェッチは 1 本ごとにサーバーで描画が走り、接続プールを食う (`src/components/sidebar.tsx` の `NavLink` の方針)
- **並べて見せるスケッチは `SketchImage` (`src/components/sketch-image.tsx`) で出す。** 原本の PNG は 1 枚 1〜2.4MB。長辺 960px の WebP (約 60KB。`….png` の隣の `…-s.webp`) を読み、無ければ原本に戻る。スケッチを R2 に置く経路は `uploadSketch` を通す。原本は、作り直しの参照・公開サイト・大きく見る画面で使うので残す

### 7. 押したあとに画面を作り直させない (Next の版)

保存のボタンを押したあと、「骨組みが一瞬出て一番上に戻る」「『保存中…』のまま変わらない」の 2 つが、Next 16.1.6 の不具合として本番だけで起きた (2026-12-31)。どちらも画面側の書き方ではなく、Action の応答の当て方の不具合で、サーバーは 2 秒ほどで正常に返していた。

- 先読みしたリンクから開いた画面では、描き直しの応答で画面の本体が作り直され、`<main>` の高さが縮んで位置が 0 になった (16.2 で直った)
- 応答が届いても画面に当たらず、別の操作をするまで古い表示のまま残った (16.2.12 でも出る。16.5.3 では出ない)
- **`next dev` では出ない。** 保存・画面の遷移の不具合と、Next の版上げは、本番ビルドで確かめる: `node .claude/skills/verify/verify.mjs up --prod` → `node .claude/skills/verify/verify.mjs after-save` (CI の「押したあとの画面」が WebKit で同じものを回す。16.1.6 では Chrome でも WebKit でも落ちる)
- 見た目だけ先に変えて隠さない。`useTransition` の `pending` が戻らないときは、まずここを疑う

## 計り方

勘で直さず、直す前と後に計る。

### 本番の所要時間 (Vercel metrics)

```bash
# リポジトリの外で実行する (worktree では --project を受け付けない)
cd /tmp && vercel metrics vercel.function_invocation.function_duration_ms \
  --scope root2116s-projects --all --prod -s 14d -a p90 --group-by route -l 300 --json \
  -f "project_name eq 'sekai-nina-akashic' and request_method eq 'GET'"
```

- 出力の先頭に CLI の表示が付くので、最初の `{` から JSON として読む
- **`request_method` で分ける。** `GET` がページ表示、`POST` が Server Action (ボタン操作)。分けないと混ざる
- **p50 は当てにならない。** ページの GET の大半はプリフェッチ (`loading.tsx` までの軽い描画) なので 10ms 前後に潰れる。**p90 / p99 を見る**
- `--group-by function_start_type` でコールドスタート (`cold`) とそれ以外を分けられる
- `server_action_name` で Action ごとに分けられるが、名前が付かない Action が多い

### 遅いトランザクションのログ

`withClearance` / `withSession` が 1 秒を超えると `[slow-tx] <ms> <呼び出し元>` をログに出す (`src/lib/db.ts` の `logIfSlow`)。本番ではスタックがまとめられたファイル名になって読みにくいので、**どのページかはログの行に付くリクエストのパスで見る**。手元の `pnpm dev` ではソースの場所が出る

```bash
cd /tmp && vercel logs --scope root2116s-projects -p sekai-nina-akashic --environment production \
  --since 1d -q "slow-tx" -n 100 --json
```

### 手元から本番 DB で計る

読み取りだけのスクリプトを `npx tsx ./.tmp-x.ts` で流す。**ガードのフックは存在しないファイルを止めるので、先に Write で作ってから別のコマンドで実行する。** 計り終えたら消す (コミットしない)。

- 手元から本番への 1 往復は 70ms 前後で、Vercel からより大きい。**往復の多さは手元だと大きく見える。** 改善前後の比で判断する
- 書き込みを含むスクリプトは流さない

#### 本番で `EXPLAIN ANALYZE` を手で流さない

**計画を見るときは `ANALYZE` を付けない `EXPLAIN` にする。** `EXPLAIN ANALYZE` は問い合わせを本当に最後まで実行する。本番の DB は小さく (メモリ 1 GB 相当・共有バッファ 224 MB)、重い問い合わせが 5〜6 本重なると全部が遅くなる。2026-12-16 23:41 には、手で流した `EXPLAIN (ANALYZE …)` (RLS 越しのギャラリーの問い合わせ、52 秒と 13 秒) が /dashboard のキャッシュ切れの集計と重なった。その結果、同じ時間帯のページが 37〜73 秒待たされた。

- 計画とコストの見比べは `EXPLAIN` (ANALYZE なし) で足りる。見積もりの行数が外れていそうなら、条件ごとの `count(*)` を別に (軽いものから) 確かめる
- 実際の時間が要るときは、使い捨てのローカル Postgres (`docker run postgres:17`。`prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script` で表を作る) に本番に近い件数のデータを入れて計る
- どうしても本番で実行時間を取るなら、同じトランザクションで `SET LOCAL statement_timeout = '5s'` を先に流し、1 本ずつ、人の少ない時間に流す。数秒で終わらないと分かっている問い合わせ (RLS 越しの `Asset` / `AssetEntity` / `FaceDetection` の全件をたどるもの) には使わない
- 本番の実際の所要時間は pg_stat_statements と Supabase の postgres_logs (auto_explain が 10 秒以上の計画を残す) で見る。新しく流す必要は無いことが多い
