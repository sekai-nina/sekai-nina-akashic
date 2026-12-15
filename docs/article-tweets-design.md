# 新しい記事の告知ツイート (#463)

記事を初めてサイトに出したら、世界新奈の X アカウントで自動で告知する。複数の記事をまとめて出したときは、キューに並べて **3 時間おき** に 1 件ずつ出す。

## 流れ

1. **キューに入る**: `pushDirtyArticles` (`src/lib/domain/articles.ts`) が GitHub にコミットした後、`enqueueArticleTweets` が push した記事のうち **公開状態 (draft でも unlisted でもない) で、まだ `ArticleTweet` の行が無いもの** を `queued` で入れる。push の入口はここだけなので、画面の push・bot の 📤 (`discord-bot-articles` キー)・「サイトに公開する」(#327) のどれでも入る
2. **出す**: `GET /api/cron/article-tweets` (`vercel.json` で `5,20,35,50 * * * *`。他の 15 分 cron と重ねない) が `processArticleTweetQueue` を呼ぶ
   - 前の投稿 (`status = posted` の最新 `postedAt`) から 3 時間たっていなければ何もしない。夜間も止めない
   - 古い順 (`createdAt`) に最大 5 件見て (サイトの確認は並べて 1 件 5 秒まで)、記事ページが 200 を返す (Cloudflare Pages のビルドが終わった) 最初の 1 件を投稿する。まだ出ていない記事は飛ばして次を見る
   - 確認は `https://sekai-nina.com/articles/{shortId}/` を見て、通らなければ `https://sekai-nina-site.pages.dev/articles/{shortId}/` (同じデプロイの別名) を見る。sekai-nina.com はボット対策で Vercel (AWS) からの取得を弾くことがあるため (2026-12-16、手元と sakura からは 200 なのに cron だけが「ビルド待ち」のままだった)。どちらもキャッシュよけのクエリを付けて `no-store` で取る。見えなかったときは各ホストのステータスを `[article-tweets]` のログに出す
   - 1 回の呼び出しで投稿を試すのは 1 件だけ。行を取るのは 1 文の `UPDATE` で、「まだ queued・文面が読んだときのまま・投稿中の行が無い・3 時間以内に投稿していない」を同時に確かめる。cron が重なっても (手で叩いても) 2 件目は出ない
   - X がはっきり断った (4xx) ときだけ 15 分後に試し直す (3 回まで)。時間切れ・通信エラー・5xx は X に載ったか分からないので、二重に出さないよう `failed` で止めて人に確かめてもらう
3. **知らせ**: 未設定でも cron はハートビートを `ok` で残す (メッセージが「未設定」)。投稿した・失敗した・止めたを `DISCORD_TWEET_WEBHOOK_URL` に流す。止まった (`failed`) ものは `/status` の「止まった告知ツイート」(`articles.tweet_failed`) に出る。cron のハートビートは `cron.article_tweet`

## 文面

`src/lib/article-tweets/compose.ts` の `composeTweetText`。ハッシュタグは付けない。

```
【言葉】記事を追加しました
「タイトル」
https://sekai-nina.com/articles/xxxxxxx
```

- 種類は `ARTICLE_TYPE_LABELS` (サイトの表記と同じ)。type が無ければ【】を省き、タイトルが無ければその行を省く
- `ArticleTweet.text` が null の間は投稿の時点で型から作る (投稿前にタイトルを直せば反映される)。`/articles/tweets` で直すと `text` に入る
- 長さは X の重み (日本語 2・URL 23・上限 280) で数え、長すぎるタイトルは「…」で切る

## 状態 (`ArticleTweetStatus`)

| 状態 | 意味 | 画面でできること |
|---|---|---|
| `queued` | 投稿待ち | 文面を直す・取り消す |
| `posting` | cron が取った。10 分以上残っていたら投稿できたか分からないので `failed` にする (二重投稿を避けるため自動で再投稿しない) | — |
| `posted` | 投稿した (`tweetId` / `postedAt`) | ツイートを開く |
| `failed` | 3 回失敗した / 24 時間たってもサイトにページが出ない / 文面が長すぎる / 投稿の途中で止まった | 文面を直す・取り消す・もう一度 |
| `canceled` | 人が取り消した / キューに入った後で非公開にされた (公開し直して push したら自動でキューに戻る) | もう一度 |
| `skipped` | 告知しない (この仕組みより前からある記事・GitHub から取り込んだ記事) | 画面に出さない |

1 記事 1 行 (`@unique articleId`)。行がある記事はもうキューに入らないので、公開後に直して push しても二度は告知しない。

## 既存の記事

- マイグレーション (`20261216000000_article_tweets`) で、**draft でない既存記事を全部 `skipped`** で入れた。今の下書き (2026-12-16 時点で 17 本) は行が無いので、後で公開したら新しい記事として告知する。ただし「サイトから隠す」(#327) で一度公開してから下書きに戻した記事 (監査ログ `article.visibility`。「年表」1 本) は `skipped`
- **本番はマイグレーションと GRANT を先に当ててからデプロイする。** 先にデプロイすると、その間に push した記事はキューに入らず (ログだけ)、画面と cron が 500 になる
- `pnpm cli:import-articles --apply` で入った draft でない記事も `skipped` にする (Obsidian などで書かれ、もうサイトに出ているため)

## X の認証

- 投稿は POST `https://api.x.com/2/tweets` を OAuth 1.0a (HMAC-SHA1) のユーザー署名で叩く (`src/lib/x/oauth1.ts` / `src/lib/x/post.ts`)。検索の `X_BEARER_TOKEN` (アプリ単位) では投稿できない
- 開発者アプリは世界新奈とは別のアカウントのもの。そのため Developer Portal の Access Token では世界新奈として書けず、**`pnpm cli:x-authorize` (PIN 方式) で世界新奈がアプリを許可して** トークンを取る
- 環境変数: `X_API_KEY` / `X_API_KEY_SECRET` (アプリの Consumer Keys) と `X_ACCESS_TOKEN` / `X_ACCESS_TOKEN_SECRET` (世界新奈のトークン)。4 つ揃っていなければ投稿しない (キューに並ぶだけ。cron はハートビートも残さない)
- アプリの App permissions は **Read and Write**。権限を後から変えたら、トークンを取り直す (古いトークンは読み取りのまま)

## データ

`ArticleTweet` は `Article` と同じく公開記事の情報しか持たないので **非保護** (RLS なし)。素の `prisma` で読み書きする。本番では `GRANT SELECT, INSERT, UPDATE, DELETE ON "ArticleTweet" TO app_runtime;` が要る。

## 告知されないまま終わる経路 (知っておくこと)

- push の後のキューへの登録が失敗した (ログだけ残る) 記事は、次に `cli:import-articles --apply` を流すと `skipped` になり、もう告知されない。気づいたら `/articles/tweets` ではなく DB で行を `queued` にする
- GitHub の記事ファイルを直接書き換えて公開した記事も、取り込みで `skipped` になる (akashic の push を通らないため)
