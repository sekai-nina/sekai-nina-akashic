# CLAUDE.md — sekai-nina-akashic

坂井新奈（日向坂46）に関する内部向けアーカイブ・検索システム。Next.js 16 App Router + Prisma + Supabase (Postgres/Auth)。**クリアランス（機密レベル）ベースの RLS** が設計の核。

親ディレクトリの `hnt42-project/CLAUDE.md` の共通ルールも適用される。

## 最重要の 4 つ

0. **`.env` の `DATABASE_URL` / `DIRECT_URL` は本番の Supabase。DB を作り直す Prisma コマンドに渡さない。**
   2026-10-24 に `prisma migrate diff --from-migrations … --shadow-database-url "$DIRECT_URL"` を実行し、本番の `public` スキーマが消えた。
   シャドウ DB は Prisma が DROP して作り直すため。PITR は契約していないので、日次バックアップ（JST 05:30 ごろ）に戻し、約 1 日分を失った
   - **禁止**: 本番 URL を `--shadow-database-url` / `shadowDatabaseUrl` に渡すこと、`prisma migrate dev` / `migrate reset` / `db push --force-reset` / `--from-migrations` を本番に向けること
   - 本番に向けてよいのは、読み取りと `prisma migrate status`、それとユーザーの了承を得た `prisma migrate deploy` だけ
   - マイグレーションの差分確認は、DB の要らない `prisma migrate diff --from-schema-datamodel <旧> --to-schema-datamodel <新> --script` か、自分で立てた使い捨てのローカル Postgres で行う
   - DB の URL を取るコマンドは、実行前にどの URL かを確かめる。本番を書き換え・削除しうるなら止めてユーザーに聞く
   - **手元の `.env` の `DIRECT_URL` は `akashic_cli` ロール** (2026-10-25〜)。行の読み書きと RLS バイパスはできるが、テーブル・スキーマの作成・変更・削除・TRUNCATE は DB が拒否する。マイグレーションを当てるときだけ、Git の外の `~/.config/sekai-nina-akashic/migrate.env` (`postgres`) をそのコマンドに読み込む (`/db-migration` ステップ 6)。新しい worktree に `.env` をコピーしても、この 2 段は崩れない
   - **機械的にも止めている**: `.claude/settings.json` の PreToolUse フック (`.claude/hooks/guard-prod-db.py`) が、コマンドを構文として分解し、接続先 (コマンド内の `DATABASE_URL=` / `DIRECT_URL=`、`source` した env ファイル、`.env`) を解決して判定する。本番宛てなら `migrate status` は通し、`migrate deploy` は毎回ユーザーに確認、それ以外の書き込み (`migrate dev/reset/resolve`・`db push/execute`・`db:seed`・psql の書き込み) は拒否する。ローカル宛ては通す。`tsx` / `node` で流すスクリプトはリポジトリ内の import 先まで読み、空条件の `deleteMany` / `updateMany`・`WHERE` の無い `DELETE` / `UPDATE`・`TRUNCATE` / `DROP` があれば止める (スクリプトの SQL は大文字で書く。小文字は拾わない)。
     **ユーザーへの確認は本番への `migrate deploy` だけ。** コードを見せられてもユーザーは安全か判定できないので、スクリプトの中身・接続先を解決できない・psql を対話でつなぐ、といった迷うものは Claude に差し戻す (review)。差し戻されたら、ユーザーには聞かずに接続先と消える・書き換わる行 (テーブル・条件・`SELECT count` の件数) を自分で確かめ、意図どおりで取り返しがつくなら先頭に `AKASHIC_GUARD_REVIEWED=1` を付けて再実行する。確かめずに印を付けない。印は拒否 (deny) には効かない。`gh` / `echo` などの引数の文字列は見ない。同じ禁止コマンドは `permissions.deny` にも書いてある。フックを外したり迂回したりしない。フックを変えたら `python3 -m unittest discover -s .claude/hooks` (CI でも回る)

1. **保護テーブルへのアクセスは必ず `withClearance` / `withSession` を通す。** 素の `prisma` で触ると **エラーではなく無言で 0 行**が返る。認可まわりのテストは無いので本番まで気づけない
2. **静的ゲートは `pnpm typecheck` と `pnpm test` の 2 つ。** lint 設定は無く、`next.config.ts` は `typescript.ignoreBuildErrors: true`。**ビルドが通っても型は壊れうる**。テストは記事の frontmatter 往復 (`src/lib/articles/`) しか無いので、それ以外は依然として実 DB で確かめるしかない
3. **`pnpm db:migrate` は必ず失敗する。** マイグレーションは `/db-migration` スキルの手順で行う

## パフォーマンス

**画面・ボタンを重くするコードを書かない。ルールの正は `docs/performance.md`。** 特に次のもの:

- **大きいファイルを Vercel の関数で中継しない。** 関数が返したバイトは Fast Origin Transfer として課金される (約 $0.27/GB)。sekai などのワーカーには Drive のファイル ID を渡し、自分の `drive.readonly` の認証で直接取らせる (場面の元動画 #454・顔の元ファイル #465)。毎日 `/api/cron/vercel-transfer` が見張り、Vercel の支出上限は $50
- Server Action で `revalidatePath` しているなら、クライアントで `router.refresh()` を重ねない (同じ画面を 2 回描く)。`invalidate*()` (タグの `"max"`) だけなら描き直しは返らないので、Action の中で `updateTag` (保存した値をすぐ見せる) か `refresh()` (`next/cache`) を呼ぶ
- Next の版を上げるとき・「押したあと画面が飛ぶ / 止まる」を調べるときは、本番ビルドで見る (`verify.mjs up --prod` → `after-save`)。`next dev` では出ない
- `withClearance` / `withSession` を `await` で縦に並べない・ループの中で `await` しない。独立なら `Promise.all`、まとめられるなら 1 トランザクション・`in` / `createMany` / `updateMany`
- RLS 越しに大きな表を `_count` / `count` / `groupBy` しない。`prismaInternal` + `classificationFilterSql` + `unstable_cache`
- 脇のパネルは `<Suspense>` で後から出す。詳細ページには自前の `loading.tsx`
- **本番で `EXPLAIN ANALYZE` を手で流さない。** 計画を見るなら `ANALYZE` なしの `EXPLAIN`。ANALYZE は本当に実行するので、RLS 越しの重い問い合わせは 1 本で 50 秒 DB を占め、他のページを巻き込む (2026-12-16 に /faces・/inbox が 37〜73 秒待った)。実時間が要るならローカルの使い捨て Postgres で計る
- 待ち行列を `Asset` 全体への `ORDER BY "createdAt" LIMIT` で探さない (空のとき全件を読み切る)。小さい候補の集合から ID を引くか、部分索引を張る

直す前後は本番の Vercel metrics (GET / POST を分けて p90) と `[slow-tx]` ログで計る (手順は同じ文書)。

## 開発フロー

実装は **Issue → worktree → 設計合意 → 実装 → レビュー → PR** の順で進む。各段階にスキルがある。

| 段階 | スキル |
|---|---|
| 起票 | `/issue` |
| ブランチ作成 | `/worktree create` |
| 設計合意 (3 ステップ以上のタスクは必須) | `/grill-me` |
| DB 変更 | `/db-migration` |
| 画面の動作確認 | `/verify` (使い捨ての DB と見本データ。本番につながない) |
| コミット | `/commit` |
| レビュー | `/review` |
| PR 作成 | `/create-pr` |

- **worktree で作業する。** メインのワーキングツリー (`main`) を汚さない。`.claude/worktrees/` 配下、`origin/main` から分岐
- ブランチ: `feature/` / `fix/` / `chore/` + ケバブケース英語
- マージは **squash merge**。マージ済み判定に `git branch --merged` は使えない

## コマンド

パッケージマネージャは **pnpm** (`pnpm@10.28.2` 固定)。Node 22.12+。

```bash
pnpm dev              # 開発サーバー
pnpm typecheck        # 型チェック — 変更後は必ず実行
pnpm build            # prisma generate && next build
pnpm db:generate      # Prisma Client 再生成（schema 変更後に必須）
pnpm db:studio        # Prisma Studio
pnpm db:seed
pnpm test             # vitest。変更後は typecheck とあわせて実行
```

`pnpm cli:*` は運用スクリプト群（`import` / `thumbnails` / `keygen` 等）。`src/cli/` 参照。

一度きりの後片付けスクリプトは既定が下見で、`--apply` を付けたときだけ書く（`cli:import-articles` / `cli:fix-insta-dash` 等）。

**lint スクリプトは存在しない。** 検証は `pnpm typecheck` + `pnpm test` + 実 DB への手動確認（`npx tsx -e '...'` で実データを叩く）。

テストは **vitest**（`vitest.config.mts`）。現状の対象は記事の frontmatter 往復のみ:

```bash
pnpm test                                                    # 合成ケースのみ
ARTICLES_DIR=<sekai-nina-public のパス> pnpm test              # 実記事 332 件も検証
```

記事の実体は別リポジトリなので、`ARTICLES_DIR` が未設定なら実記事のテストは skip される（CI はこの状態で回る）。**記事の push まわり（`src/lib/articles/`、`src/lib/domain/articles.ts`、`src/cli/import-articles.ts`）を触ったら `ARTICLES_DIR` 付きで緑にし、`pnpm cli:verify-article-push --dir <path>` で DB から生成した Markdown が実ファイルと食い違っていないことも確認する**（frontmatter に載るのは `pending` 以外かつ `public` の `ArticleSource` と、`Place` が `public` / `internal` の `ArticlePlace` だけ。詳細は `docs/security-dev.md`）。

- **初めて公開状態で push された記事は告知ツイートのキュー (`ArticleTweet`) に入る** (#463)。1 記事 1 行で、行がある記事は二度と入らない → `docs/article-tweets-design.md`
- **動画の時刻つきの脚注は `^[n@27:39]`** (出典は動画 1 本につき 1 行・時刻は本文が持つ)。本文の `^[n]` を読む・付け替える所は `src/lib/articles/footnotes.ts` の `footnoteRe` / `renumberFootnotes` を使い、時刻を落とさない。公開サイトが対応するまで push は `^[n]` に戻して書く (`ARTICLE_FOOTNOTE_TIMES=1` で時刻ごと) → `docs/article-footnote-times.md`
- **記事のプレビューは公開サイトの変換を写したもの** (`src/lib/articles/remark/`・`article-content.site.css`)。サイトの remark の変換や本文の CSS を変えたら、こちらにも写し、`SITE_DIR=<sekai-nina-site のパス> pnpm test site-parity` で同じかを確かめる (サイトは非公開なので CI では見られない。違うと分かっているものは同じファイルの `KNOWN_GAPS`)。ライブの記事のセットリストの並べ方も写し (`src/lib/live/site-setlist.ts`。`pnpm test site-setlist`)。お知らせの本文は HTML のままサイトの `/news` に載るので、記事ページに合わせた変換を足すときは `announcement` (`renderArticleBody`) で切る。本文に直接書いた HTML のうち、iframe は Google マップだけ、div の style は中央寄せだけを通す (`sanitize-schema.ts`。広げない)
- **聖地を限定にする・消す・記事につなぐ経路は、コミットのあとに `takeDownIfHidden` / `takeDownRemovedPlace` (`src/lib/domain/`) を呼ぶ。** 公開リポジトリの今のファイルから、その聖地だけをすぐ抜く (`dirty` を立てるだけだと、人が push するまでサイトに残る)。点検は `pnpm cli:takedown-places` (既定は下見)。書き出しに載るのは登録済みで公開の聖地だけで、企画の候補は登録するまで出ない → `docs/security-dev.md` の「聖地」
- **push の出力に影響する書き込みは `Article.dirty = true` を立てる。** `dirty` は「DB の出力 ≠ GitHub」の意味で、`/articles/push` はこれと `draft` を見る
- **非公開 (`draft: true`) の記事は公開リポジトリに送らない** (2026-12-22 オーナー確定)。まとめて送る push・記事 1 本の push API とも飛ばし (`PUSHABLE_WHERE`)、送るのは「公開する」/「隠す」(`setArticleSiteVisibility`) を押したときと、push 画面の「非公開」の欄でチェックを入れたとき (公開にしてから一緒に送る。`pushArticlesPublishing`) だけ。作業台から作る記事は非公開で作る。前から公開リポジトリに載っていた非公開の記事 17 本は、2026-12-22 にファイルだけ消した (DB の記事は非公開で残す)
- **記事の文を AI に書かせる経路は `generateWithoutTalkCopies` (`src/lib/article-workflow/talk-guard.ts`) を通し、写しが残った案は入れさせない。** トーク (有料) の文は引用しない決まり。検査は `findTalkCopies` (`src/lib/domain/talk-copy.ts`)。ふぃたんのペーンの提案は `src/lib/fitan/studio.ts` が同じ検査を通す。人が書いた本文の保存は止めないが、**トークと同じ文がある記事の push・公開は `pushDirtyArticles` が一度止め**、「直す / それでも出す」を選ばせる (`src/lib/domain/article-talk-stop.ts`。push の経路を足しても、印 `allowed` を勝手に作って渡さない) → `docs/article-studio-design.md` の「トークの文を写さない」
- **タグが空のスナップ (`type: attribute`) は、新しくサイトに出せない** (2026-12-29 オーナー確定。「それでも出す」は無い)。止めるのは `pushDirtyArticles` の 1 か所で、判定は `findUntaggedSnaps` (`src/lib/domain/article-tag-stop.ts`)。公開中のスナップの更新と隠すのは止めない → `docs/article-studio-design.md` の「タグが空のスナップは公開しない」
- **本文の画像 (`articles/` の写し) は、置く前と公開の直前にサーバーで確かめる** (2026-12-30 オーナー確定)。限定・極秘・トークは入れられず、端末の写真は「自分で撮った・作った / 引用」を選ぶまで公開できない。止めるのは `pushDirtyArticles` の 1 か所 (`src/lib/domain/article-image-stop.ts`)。画像を置く経路を足すときも `src/lib/domain/article-images.ts` を通す (公開用の R2 なので、置いた時点で URL を知っていれば見られる) → `docs/article-studio-design.md` の「本文の画像」
- **スナップの「ひとこと」(`Article.hitokoto`) は、確認済みで古くないものだけが frontmatter の `hitokoto` に載る** (2026-12-29 オーナー確定)。`null` = まだ書いていない / `""` = なし。確認したときの題と本文の指紋 (`hitokotoBodyHash`) が今と違えば「古いかもしれない」で出さない。規則は `src/lib/articles/hitokoto.ts` だけに置き、書く経路は `planHitokoto` を通す (`dirty` は送る中身が変わるときだけ立てる)。まとめて書くのは `pnpm cli:snap-hitokoto` → `docs/article-studio-design.md` の「スナップのひとこと」
- **Server Action や書き込む API を足したら `src/lib/ops/coverage.ts` に分け方を書く** (ふぃたんに頼める操作か・渡さない理由)。無いと `coverage.test.ts` が落ちる。外に出る・戻せない操作は `risk: "confirm"` にする (AI は確認カードを出すだけで、実行は人が押した `/api/fitan/confirm` だけ) → `docs/fitan-pane-design.md`
- **辞典・記念日・ミーグリ・聖地は、保存しただけではサイトに出ない。** 直す画面と一覧に `RebuildPanel` (`src/app/(main)/discoveries/rebuild-panel.tsx`) を置く。1 件の画面では、いまサイトに出ているものにだけ出す。限定・極秘や、公開中の記事に載っていない聖地には出さない (聖地の名前と記事の地図のカードは push で変わる)
- **`Article.githubSha` は取り込みが埋める git blob SHA。** push の衝突検出に使う。`pnpm cli:import-articles --apply` は checkout が origin/main と一致しないと止まる（pull し忘れで DB が巻き戻るのを防ぐ）
- GitHub への書き込みは `ARTICLES_GITHUB_TOKEN`（fine-grained PAT）。`src/lib/github/` は素の `fetch`。1 push = 1 コミット
- **素材の無い URL だけの出典は `addWebSourceToArticle` で足す** (ふぃたんがネットで見つけたページ。`note` の印が無いと、消されたアセットの出典とみなして反映を断る)
- **記事の出典 (`ArticleSource`) を足す・外す経路は、コミット後に `src/lib/domain/article-dossier-sync.ts` の `afterArticleSourcesAdded` / `afterArticleSourcesRemoved` を呼ぶ** (#337)。呼ばないと記事の企画とずれ、企画の素材が欠けたり「入れていない素材」に居座ったりする。渡すのは足した・外した出典だけ (全部を突き合わせると、人が企画から消したアイテムが復活する)。取りこぼしは `pnpm cli:sync-article-dossiers` (既定は下見)

## 認可モデル（このリポジトリの肝）

### 2 本の Prisma クライアント（`src/lib/db.ts`）

| export | 接続 | RLS |
|---|---|---|
| `prisma` | `DATABASE_URL`（`app_runtime` ロール, pooler:6543） | **適用**（`app.clearance` 未設定なら 0 行） |
| `prismaInternal` | `DIRECT_URL`（Vercel は `app_internal`、手元は `akashic_cli` ロール, 5432。どちらも DDL 不可） | **バイパス** |

```ts
withClearance(clearance, tx => …)          // set_config('app.clearance')
withSession({ id, clearance }, tx => …)    // 上記 + app.user_id — Dossier 系に必須
```

| 状況 | 使うもの |
|---|---|
| ユーザーへのデータ返却 / CRUD | `withClearance` |
| Dossier 系（所有者判定が要る） | `withSession` |
| CLI・全体統計 | `prismaInternal` |
| `User` / `Entity` など非保護テーブル | 素の `prisma` |
| `Entity` を**一覧・検索で返す**とき | `listEntities` / `searchEntities` / `getEntityById`（後述） |

- トランザクションの既定タイムアウトは **15,000ms**（Prisma 既定 5s だと重い集約が P2028 になるため引き上げ済み）
- RLS は読みを守るが、**自分より上のクリアランスを付けて書く操作はアプリ層で止める** → `src/lib/classification.ts` の `assertClearance`
- 生 SQL・重い集計は **`prismaInternal` + `classificationFilter` / `classificationFilterSql`** の明示フィルタで絞る
  - 素の `prisma` は `app.clearance` 未設定で **RLS が全行を落とす**（明示フィルタを足しても無駄。RLS は別に効く）
  - `withClearance` で包むとインタラクティブトランザクションの **15,000ms 上限**に当たる（`/analysis` の集計は実測 21 秒で P2028）
  - つまり「RLS に任せる」か「RLS をバイパスして明示フィルタ」の二択で、中間は無い
- **アセットの Drive バックアップ・全体統計は `prismaInternal`（CLI なら `DIRECT_URL` を明示）。** 素の `prisma` だと無言の 0 行で「バックアップしたつもり」になる
  - `new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } })` は **`DIRECT_URL` 未設定でも型エラーにならず `DATABASE_URL` に無言でフォールバックする**ので、スクリプト冒頭で存在チェックして `process.exit(1)` する

#### `Entity` の place だけはクリアランスで絞る

`Entity` の RLS ポリシーは `USING (true)` の素通しなので、`type: "place"` のエンティティは**紐づく `Place` が上位機密でも名前と説明が誰にでも列挙できる**（`Place` 側の RLS は Place 行しか守らない）。

`Entity` は 30 箇所以上から素の `prisma` で触られており、DB 側のポリシーを締めると `app.clearance` 未設定の経路が無言で 0 行になる。加えて索引も効かなくなる。そのため**アプリ層で塞いでいる** → `src/lib/domain/entities.ts` の `entityClearanceWhere()`。

ユーザーに Entity を返す経路（`listEntities` / `searchEntities` / `getEntityById` / `src/lib/cache.ts` の `getCachedEntity*`）はすべてこれを通す。**アセットに紐づくエンティティの include も同様**（`AssetEntity` の RLS は親 Asset の classification にしか依存しないので、`internal` のアセットに `confidential` の聖地が紐づいていると名前が漏れる）→ `entities: { where: { entity: entityClearanceWhere(clearance) }, … }`。アセットの Drive バックアップ（`src/lib/drive/`）は**絞ってはいけない**。`entityClearanceWhere` は **`withClearance` の中でしか使えない**（素の `prisma` から使うと `Place` の RLS で全 place エンティティが消える）。

### 保護テーブル

`Asset`, `AssetText`, `AssetTextRevision`, `AssetEntity`, `AssetRelation`, `SourceRecord`, `Annotation`, `Testimonial`, `Dossier`, `DossierItem`, `DossierPlaceCandidate`, `Place`, `RepoCollection`, `RepoTweet`, `RepoTweetMedia`, `RepoQueryPreset`, `Lens`, `DataSource`, `Coverage`, `LensItemCheck`, `ArticleSource`, `ArticlePlace`, `MeetGreet`, `InstaWatchTarget`, `InstaAccount`, `InstaStoryJob`, `SketchSetting`, `ArticlePromptSetting`, `Anniversary`, `XMentionWatch`, `XMentionSetting`, `XMentionHit`, `Live`, `LivePerformance`, `LiveSong`, `LiveSetlistItem`, `LiveFrame`, `LiveOutfit`, `LiveOutfitSong`, `LiveSongClip`, `LiveThumb`, `TiktokWatchTarget`, `TiktokVideo`, `ArticleProgress`, `MaterialClipStatus`, `FaceDetection`, `FaceScan`, `Discovery`, `DiscoveryDraftAttempt`, `VideoCaption`, `DossierWatchNote`, `WordCandidate`, `DictionaryEntry`, `DictionaryExample`, `FitanThread`, `FitanMessage`, `FitanRun`, `FitanOperation`, `FitanLedger`, `FitanRemote`, `FitanPress`, `ReadingMark`（本人だけ。`withSession` で触る）, `ClipViewpoint`, `ClipViewpointMark`

RLS は `clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))`。`clearance_rank()` は未知/未設定を `-1` にして **fail-closed**。全テーブル `ENABLE` + `FORCE ROW LEVEL SECURITY`。

### 認証

- Supabase Auth（`@supabase/ssr`）。招待制。**MFA 全ユーザー必須**（`src/middleware.ts` が未登録/未検証をリダイレクト）
- `auth()` は `React.cache` でリクエスト内 1 回、DB 引きは 5 分キャッシュ。JWT の署名と MFA (`aal2`) を毎回確かめる
- **Cookie のセッションは `src/lib/auth/verify-session.ts` の `getVerifiedSession` で読む。** `supabase.auth.getSession()` の `session.user` や引数なしの `getAuthenticatorAssuranceLevel()` は、確かめていない値なのでサーバーの判断に使わない
- 外部システム向けは API キー認証（`Authorization: Bearer ak_<64hex>`）。`requireApiAuth(request, "read"|"write")` は **`ApiKeyUser | NextResponse` を返すので分岐が必須**
- iPad の story ワーカー（`/api/v1/insta/jobs/*`）は permission `insta_worker` だけのキーで叩く（read / write を持たせない）。ジョブの状態遷移は `src/lib/insta/jobs.ts`（純粋）、Pushcut への送信は `src/lib/insta/dispatch.ts` に閉じる → `docs/ipad-instagram-worker.md`
- AI アシスタント向けは MCP サーバー（`POST /api/mcp`）。認証は同じ API キーで、**キーの `permissions` によって `tools/list` に出るツールが変わる** → `docs/mcp.md`

## 構成

```
src/
├── app/
│   ├── (auth)/     # login, invite/[token], mfa/*
│   ├── (main)/     # 認証済みレイアウト（PC は上のメニュー、スマホは下のタブ。項目の定義は src/lib/nav.ts → docs/sidebar-nav-design.md）
│   └── api/        # 内部用 + api/v1/ (公開 REST, API キー認証)
├── components/     # 共通 + components/ui (shadcn 相当を手写し)
├── lib/
│   ├── db.ts, auth.ts, api-auth.ts, classification.ts, cache.ts
│   ├── actions.ts          # 汎用 Server Actions
│   ├── domain/             # ビジネスロジック（coverage, dossiers, assets, …）
│   ├── search/index.ts     # 検索サービス層
│   ├── ops/                # ふぃたんに頼める操作の一覧と、全操作の分け方
│   ├── fitan/              # ふぃたんのペーン（会話・費用の台帳・元に戻す）
│   ├── mcp/                # MCP サーバー（ツール定義・射影・エンティティ解決）
│   └── r2/, drive/, thumbnails/, twitter/, supabase/, …
├── cli/            # tsx 実行スクリプト
└── middleware.ts
```

主要ページ: `/search`（既定）, `/look-back`（見返す。続き・ブログ・トーク・番組・ライブ・ほか。ブログは 1 本ずつ、トークは 1 か月ずつ順に読み、動画は見ながら時刻つきでクリップし、観点ごとに「クリップし切った」を付ける → `docs/look-back-design.md`）, `/watch`（動画。番組・YouTube・配信・MV・Blu-ray を見返す。タブで `/lives` と行き来する → `docs/watch-design.md`）, `/gallery`, `/assets`, `/inbox`, `/entities`, `/faces`（顔の確認。顔認識の確認待ちを人が確定・却下）, `/places`（聖地マップ）, `/anniversaries`（記念日）, `/announcements`（お知らせ。公開サイトのトップ / `/news` の正）, `/studio`（記事の作業台の一覧 = 企画の一覧。上のタブ 企画 | 記事 | 記事化 で `/articles`・`/progress` と行き来する。上のメニューとスマホの下のタブに入口）, `/studio/new`（白紙から記事を書く。最初の保存で企画と記事を裏で作る）, `/studio/[dossierId]`（記事の作業台。企画の素材・本文・出典・AI を 1 画面で。ミーグリ・ライブも。企画のアイテム整理・共有設定は `/studio/[dossierId]/materials`。旧 `/dossiers`・`/dossiers/[id]`・企画の記事化・企画のある記事の編集画面はここへ転送 → `docs/article-studio-design.md`）, `/testimonials`, `/repo`, `/mentions`（X 言及監視）, `/meetgreets`（ミーグリ記事ワークフロー）, `/lives`（ライブを曲ごとに見返す。1 本のライブは `/lives/[id]/watch` → `docs/live-songs.md`）, `/lives/work`（ライブ記事ワークフロー。準備画面は `/lives/[id]`）, `/progress`（作業台の「記事化」。まだ記事にしていないブログと、ひなあい・まだまだ・ひななり。クリップがどこまで済んだかは `/look-back`）, `/quotes`（名言の下書き。1 本ずつ、名言集に載せる所を選んでそのまま公開する）, `/songs`（曲マスタ）, `/discoveries`（今日の発見。Claude の下書きを人が確かめて直す・材料名と分類の整理）, `/dictionary`（坂井新奈辞典。週 1 回 sekai が出す候補を採る・外す、項目の意味・使用例を書く → `docs/nina-dictionary-design.md`）, `/coverage`, `/graph`, `/analysis`, `/dashboard`, `/status`（パイプライン監視）, `/costs`（LLM コスト・admin のみ）, `/admin`（設定。admin の管理ページの一覧。「すべてのページ」の一番下の ⚙）, `/admin/*`（`/admin/article-prompts` は企画 → 記事の AI のルール文、`/admin/discord` は Discord からの公開・削除の 6 桁の登録・再開・記録）

## コード規約

- TypeScript `strict: true`、パスエイリアス **`@/* → ./src/*`**
- ファイル名は **kebab-case**（`coverage-panel.tsx`, `dossier-permissions.ts`）
- **コメント・UI 文言・コミットメッセージは日本語。** コード識別子は英語
- Server Actions: 汎用は `src/lib/actions.ts`、ページ固有は **コロケーション**（`(main)/coverage/actions.ts` 等）
- クライアント部品もページディレクトリ内に置く（`search/entity-filter.tsx` 等）
- 各ページに `loading.tsx` を置く
- 日本語ラベルは `src/lib/utils.ts` の `*_LABELS`（`ASSET_KIND_LABELS` 等）に集約する。画面に直書きしない
- キャッシュ無効化は `src/lib/cache.ts` の `invalidateAssets/Entities/Places/Dossiers` + `CACHE_TAGS`
- **日付は JST 基準で扱う。** UTC 起因のズレでバグを繰り返している（「今日まで反映」「アイテム導出の日付バケット」）

## データモデル

`prisma/schema.prisma`（86 モデル）。`Asset` がハブ。

- `Entity` は `type`（person/place/source/event/tag）で 1 テーブル統合、`@@unique([type, canonicalName])`
- `DossierItem` は `kind` で `asset_ref` / `external_link` / `external_image` の多態。**意図的に `@@unique([dossierId, assetId])` を持たない**（同一アセットを抜粋ごとに複数回追加できる）
- `/coverage` は `DataSource` ごとの収集済みの日付（bot のハートビート `Job.lastOkAt` の前日か手入力の `DataSource.collectedUntil`。#253）。素材は `DataSource.itemRule` から SourceRecord/Asset を**導出**（実体化しない）。`Lens` / `Coverage` / `LensItemCheck` は #253 でやめ、テーブルだけ残る
- `ClearanceLevel` = public / internal / confidential / restricted
- **`Collection` は `Dossier` に置き換え済み。** 旧名が RLS migration 等に残っている
- **`Dossier` の画面上の名前は「企画」**（旧表示名「特定支援」「ドシエ」）。コード・DB・API・AI プロンプトは `Dossier` / ドシエのまま。UI 文言を足すときは「企画」と書く
- **ドシエ → 記事はテンプレート (`Dossier.articleTemplate`) で組む (#169)。** 入口は `src/lib/domain/article-generate.ts` の `previewArticle` / `saveArticle` 1 つで、器 (`MeetGreet` / `Live`) は `ArticleTarget` の kind。テンプレートの章立ては `src/lib/article-workflow/templates/`（純粋関数）、共通コアは `render.ts`。未実装のテンプレートは登録簿に無い

検索は **PGroonga**（`&@` 演算子）。トークナイザは `TokenNgram`（`unify_alphabet` / `unify_digit` / `unify_symbol` をすべて無効）、ノーマライザは `NormalizerNFKC130`。

- **ILIKE は RLS 下でインデックスが効かない。** `texticlike` が leakproof でないため RLS ポリシーより先に評価できず、必ず Seq Scan になる。PGroonga のマッチ演算子は leakproof なので RLS を保ったまま索引が使える（`20260807000000_add_pgroonga_indexes`）
- **PGroonga 索引を張った列では `ILIKE` も PGroonga 経由になる。** トークナイザ設定を誤ると `&@` だけでなく既存の ILIKE クエリまで取りこぼす。索引を張った列に ILIKE を当てる箇所（`getTextMatches` 等）は列を `(col || '')` で包んで素の ILIKE に落としてある
- 索引がある列: `Asset.title` / `.description` / `.messageBodyPreview`、`AssetText.normalizedContent`。`Entity` は 441 行しかないので pg_trgm + ILIKE のまま
  - `20260807010000_drop_trgm_indexes` のコメントは「`Entity` は RLS 対象外」と書いているが**誤り**。`Entity` にも RLS は張られていて、ポリシーが `USING (true)` なので security qual が実質消えて索引が効いているだけ。ポリシーを非自明な条件に締めた瞬間、ILIKE は無言で Seq Scan に戻る
- **PGroonga 索引は `pg_relation_size` が 0 bytes、`pg_stat_user_indexes.idx_scan` も増えない。** 実体を Groonga がヒープ外に持つため。未使用インデックスの棚卸しで誤って削除候補に挙げないこと
- ILIKE との一致は `pnpm cli:verify-pgroonga` で突き合わせる

## 外部サービス

| サービス | 用途 | 備考 |
|---|---|---|
| Supabase | Auth + Postgres | `src/lib/supabase/{client,server,admin}.ts` |
| Cloudflare R2 | サムネイル・記事の本文の画像 (公開バケット)・動画の再生用コピー (非公開バケット `R2_VIDEO_BUCKET_NAME`、署名付き URL) | S3 互換。`isR2Configured()` / `isVideoPlaybackConfigured()` で任意化 → `docs/video-playback-design.md` |
| Google Drive | 画像ソース | OAuth2（個人）/ サービスアカウント（共有ドライブ）の 2 方式 |
| X (Twitter) | レポ収集は full-archive search (`/2/tweets/search/all`・全期間)、言及監視は recent search (直近 7 日) | 従量課金。取得したポスト数で課金 (同じ日の重複は 1 件) |
| OpenAI | 口コミ抽出（Structured Outputs）・ミーグリのスケッチ・今日の発見の食べ物アイコン（画像 API）・音声・動画の文字起こし（gpt-transcribe。`internal` 以下だけ送る） | 利用量は `/costs` に自己申告する（文字起こしは課金秒数） |

環境変数は `.env.example` 参照。必須は `DATABASE_URL` / `DIRECT_URL` / `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_SECRET_KEY`。

ローカル DB は `docker-compose.yml`（MeCab ユーザー辞書同梱）。

## デプロイ

- **Web: Vercel**。`vercel.json` で **region `hnd1` 固定**（Supabase ap-northeast-1 とのコロケーション。既定の iad1 だとページ読み込みが 5-8 秒かかった）
- **CI**: `.github/workflows/ci.yml` が push to `main` で `pnpm typecheck` を回すだけ（Discord bot は撤去済み）
- **PR の Discord 通知**: `.github/workflows/pr-discord.yml` が PR の作成・下書き解除を #akashic に流す (マージは流さない)（secret `DISCORD_WEBHOOK_URL`、Webhook 名「Akashic PR」）
- **Vercel Cron**: `vercel.json` の `7,22,37,52 * * * *` が `GET /api/cron/status`（他の 15 分 cron と重ねない。#433）、`*/10 * * * *` が `GET /api/cron/insta-jobs`（story ジョブの失効回収と再送）、`*/15 * * * *` が `GET /api/cron/nina-mentions`（本文が新奈に言及しているアセットに `Asset.mentionsNina` を付け外し）、`*/15 * * * *` が `GET /api/cron/transcribe`（坂井新奈のトークを OpenAI の gpt-transcribe で文字起こし。`docs/transcribe-design.md`）、`*/15 * * * *` が `GET /api/cron/ocr`（子アセット一覧の「選択して OCR」で頼まれた画像だけを Claude で OCR。`docs/ocr-design.md`）、`11,26,41,56 * * * *` が `GET /api/cron/discoveries`（登録から 30 日以内の今日の発見のブログに、発見ごとの行 (`Discovery`) と食べ物の分類を Claude で下書きする。3 回試してだめなブログは `DiscoveryDraftAttempt` に残して外し、`/status` に出す。他の 15 分 cron と重ねない。#432）、`9,24,39,54 * * * *` が `GET /api/cron/video-durations`（長さが空の動画に Google Drive の videoMediaMetadata から `Asset.durationSec` を埋める。取れなければ 1 日おきに 3 回まで。`/video-scenes` の長さの絞り込み用）、`3,18,33,48 * * * *` が `GET /api/cron/discovery-icons`（今日の発見の食べ物のうちアイコンがまだの名前に、OpenAI の画像 API でイラストのアイコンを 4 枚ずつ作る。3 回作れない名前は外して `/status` に出す。#436）、`5,20,35,50 * * * *` が `GET /api/cron/article-tweets`（初めて公開した記事を世界新奈の X アカウントで古い順に 1 件ずつ告知する。前の投稿から 3 時間空け、サイトにページが出てから出す。`docs/article-tweets-design.md`。#463）、`1-56/5 * * * *` が `GET /api/cron/gallery-ids`（ギャラリーの id の一覧のキャッシュを温める。デプロイ直後などで一覧が無いと、開いた人が 2〜8 秒待つため → `docs/video-playback-design.md`）、`40 16 * * *`（01:40 JST）が `GET /api/cron/vercel-transfer`（前の日の Vercel の Fast Origin Transfer を経路ごとに取り、1 GB を超えたら `/status` を error にして Discord に流す。2026-11 に顔認識ワーカーの中継で 280 GB 課金された。`VERCEL_API_TOKEN` / `VERCEL_TEAM_ID` / `VERCEL_PROJECT_ID`）、`45 17 * * *`（02:45 JST）が `GET /api/cron/dictionary-stats`（坂井新奈辞典の項目の回数・はじめて・使用例を本人のブログ・トークから数え直す）、`0 3 * * *`（UTC = 12:00 JST）が `GET /api/cron/costs`、`0 0 * * *`（09:00 JST）が `GET /api/cron/mentions` を呼ぶ（すべて `CRON_SECRET` 必須。未設定なら 503 で何もしない。認証は `src/lib/cron/auth.ts`）
- `instrumentation.ts` が起動時に Prisma を事前接続（pooler の ~800ms コールドコネクト回避）

## ドキュメント

| ファイル | 内容 |
|---|---|
| `docs/security-dev.md` | **開発者向け鉄則。認可まわりはこれが正** |
| `docs/performance.md` | **表示・操作を遅くしないための鉄則と計り方** |
| `docs/site-look.md` | **画面の見た目の決まり** (公開サイトとそろえる。色は `src/app/site-theme.css` で入れ替えているので、青と緑で意味を分けない・`h-dvh` を使わない) |
| `docs/kept-drafts.md` | **書きかけを消さない決まり** (編集画面を足したら `useKeptDraft` / `useFormDraft` / `DraftForm` で控える) |
| `docs/scroll-return.md` | **一覧に戻ると見ていた位置に戻る仕組み** (レイアウトに 1 つ。リンクでない件には `data-scroll-key`、画面の中の絞り込み・続きの一覧は `useReturnState`) |
| `docs/mobile-width.md` | **スマホで画面の中身を横に動かさない決まりと調べ方** (CI の「スマホの横幅」が見張る。画面を足したら `sideways.mjs` の `PATHS` に足す) |
| `docs/api.md` | REST API v1 の完全仕様 |
| `docs/mcp.md` | MCP サーバー（`/api/mcp`）の仕様と設計判断 |
| `docs/coverage-design.md` | 収集カバレッジ設計書 |
| `docs/status-design.md` | パイプライン監視（`/status`・ハートビート API・Cron 評価・Discord 通知）設計書 |
| `docs/mentions-design.md` | X 言及監視（`/mentions`・日次 cron・除外ユーザー・Discord 通知）設計書 |
| `docs/ipad-instagram-worker.md` | Instagram story を iPad（Pushcut + Shortcuts）で取る仕組みと、ラッパー Shortcut の作り方 |
| `docs/transcribe-design.md` | 音声・動画の文字起こし（OpenAI gpt-transcribe・15 分 cron・アセット詳細のボタン・機密は送らない）設計書 |
| `docs/ocr-design.md` | 画像の OCR（Claude・15 分 cron・アセット詳細のボタン・子アセットの子アセット一覧の「選択して OCR」・機密は送らない）設計書 |
| `docs/look-back-design.md` | **見返す** (`/look-back`・ブログとトークと動画・読んだ記録は本人だけ・観点ごとの「クリップし切った」は共有で、「記事の素材」だけは `MaterialClipStatus` を使う) 設計書 |
| `docs/watch-design.md` | **動画のページ** (`/watch`・まとまりの決まり・Drive の埋め込みは `DriveFrame` を使う・`pnpm cli:watch-marks`) 設計書 |
| `docs/video-playback-design.md` | 動画のビューア内再生（720p のコピーを非公開 R2 に置き署名付き URL で直接再生・100 MB 以下だけ・`pnpm cli:video-playback`）設計書 |
| `docs/live-outfits.md` | ライブの衣装ごとの絵（縦長）と着ていた曲（作業台の「スケッチ」・確かめた衣装だけ記事の `live.outfits` に出る）の設計と、公開サイトへ渡す形 |
| `docs/live-songs.md` | ライブを曲ごとに見返す（1 曲ずつに切った動画・非公開 R2・`pnpm cli:live-songs`）の仕組みと、ライブを足す手順 |
| `docs/live-thumbs.md` | ライブの一覧と曲の行の絵（映像から選んだ 1 枚・画面で替えられる・非公開 R2・`pnpm cli:live-thumbs`）の仕組みと、ライブを足す手順 |
| `docs/live-frames.md` | ライブ映像の衣装のコマ（`/lives/[id]/frames`・スケッチの参照専用・非公開 R2・`pnpm cli:live-frames`）の仕組みと、ライブを足す手順 |
| `docs/face-design.md` | 顔認識（推論ワーカー sekai-nina-omokage・`/api/v1/faces/*`・閾値以上は `AssetEntity` を自動で付与・人の確認を優先する規則）設計書 |
| `docs/tiktok-design.md` | TikTok 監視（`/admin/tiktok`・tiktok-watch bot・台帳 API・Discord 通知）設計書 |
| `docs/article-tweets-design.md` | 新しい記事の告知ツイート（`/articles/tweets`・3 時間おきのキュー・OAuth 1.0a・`pnpm cli:x-authorize`）設計書 |
| `docs/article-studio-design.md` | 記事の作業台（`/studio`・素材 / 本文 / 出典・AI の 3 枚・スマホの下タブ・AI の案をエディタに差し込む・段階分け）設計書 |
| `docs/fitan-pane-design.md` | どの画面でも開けるふぃたんのペーン（見ているものを渡す・操作を 3 つに分ける・権限・記録・上限）設計書。段階 1 (探す・企画に入れる・クリップ)・2 (作業台で調べて本文への提案を出す)・3 (確認カードで公開・push、辞典、タグ) とネット検索 (13)・聖地マップ (14)・記事まわり・クリップ・素材・企画・サイトに出すもの (15)・動画の場面・ミーグリ・ライブ・進捗・レポ・X 言及監視・曲・口コミ・収集日 (16。話のときだけ道具を渡す) を実装済み。admin だけ |
| `docs/discord-fitan-design.md` | Discord のふぃたんからペーンと同じ操作を頼む（`/api/v1/fitan/*`・権限 `fitan_relay`・発言した管理者として動く・チャンネルに出す文は Akashic が決める）設計書。段階 1・2（読む・すぐ戻せる操作は自動で使える。渡さないものだけ `src/lib/fitan/relay-ops.ts` の `HELD` と確認カードの `exposes` に書く。下書きの案・Discord の写真）を実装済み。段階 3（公開・push・隠す・削除を Discord で押す。`/api/v1/fitan/decide`・権限 `fitan_publish` の鍵の持ち主だけ・削除は 6 桁・登録と再開は `/admin/discord`）も実装済み。確認カードの操作を Discord で押せるようにするときは `relay-ops.ts` の `DECIDES` に足す |
| `docs/nina-dictionary-design.md` | 坂井新奈辞典（`/dictionary`・週 1 回の候補出し・毎日の数え直し・API はトークの文を返さない）設計書 |
| `docs/costs-design.md` | LLM コスト管理（`/costs`・利用量の自己申告・プロバイダ取り込み・残クレジット判定）設計書 |
| `docs/security.md` / `docs/security-admin.md` | 非エンジニア / 管理者向け |
| `docs/architecture.md` | 設計の「なぜ」（RLS を中心に据えた理由、Asset/AssetText の分離、PGroonga 採用の理由） |

機能追加時は `docs/api.md` と該当設計書を **同じ PR で更新する**のが慣習。

## コミット

絵文字プレフィックス必須。詳細は `/commit` スキル。

| 絵文字 | 用途 |
|---|---|
| `:dog2:` | 機能追加・改善 |
| `:fish:` | バグ修正・挙動修正 |
| `:balloon:` | パフォーマンス改善・インフラ/設定変更・リファクタ |
| `:icecream:` | ドキュメント更新 |
| `:ballet_shoes:` | DB スキーマ・マイグレーション |

`:bug:` は過去の表記。現在は `:fish:` に統一。
