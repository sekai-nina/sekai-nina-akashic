-- 新しい記事を世界新奈の X アカウントで告知する (#463)
--
-- 記事が初めて公開状態 (draft でも unlisted でもない) で push されたら ArticleTweet に queued で入り、
-- /api/cron/article-tweets が古い順に、前の投稿から 3 時間空けて 1 件ずつ出す。1 記事 1 行で、
-- 行があればもう二度とキューに入らない。
--
-- サイトに出ている記事 (draft でないもの。unlisted も含む) は skipped で入れておく。入れないと、
-- 既存の記事を直して push しただけで告知が出る。今の下書き (draft) には行を作らないので、
-- 後で公開したときに新しい記事として告知される。ただし「サイトから隠す」(#327、監査ログ
-- article.visibility) で一度公開してから下書きに戻した記事は、出し直しても新しい記事ではないので skipped にする
-- (2026-12-16 時点で「年表」1 本)。
--
-- ArticleTweet は Article と同じく公開記事の情報しか持たないので非保護 (RLS なし)。
--
-- ⚠ 本番はこの SQL と GRANT を先に当ててからコードをデプロイする。先にデプロイすると、
--   その間に push した記事はキューに入らず (エラーはログだけ)、/articles/tweets と cron が 500 になる。
--
-- ⚠ 本番適用後の手動 GRANT が必要 (RLS 対象外だが app_runtime で読み書きするので権限は要る):
--   GRANT SELECT, INSERT, UPDATE, DELETE ON "ArticleTweet" TO app_runtime;

-- CreateEnum
CREATE TYPE "ArticleTweetStatus" AS ENUM ('queued', 'posting', 'posted', 'failed', 'canceled', 'skipped');

-- CreateTable
CREATE TABLE "ArticleTweet" (
    "id" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "status" "ArticleTweetStatus" NOT NULL DEFAULT 'queued',
    "text" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT NOT NULL DEFAULT '',
    "tweetId" TEXT,
    "postedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArticleTweet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ArticleTweet_articleId_key" ON "ArticleTweet"("articleId");

-- CreateIndex
CREATE INDEX "ArticleTweet_status_createdAt_idx" ON "ArticleTweet"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "ArticleTweet" ADD CONSTRAINT "ArticleTweet_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 保護しないテーブルも anon / authenticated からは剥がす (docs/security-dev.md)
REVOKE ALL ON TABLE "ArticleTweet" FROM anon, authenticated;

-- サイトに出ている (出ていた) 既存の記事は告知しない
INSERT INTO "ArticleTweet" ("id", "articleId", "status", "updatedAt")
SELECT 'atw_' || a."id", a."id", 'skipped', CURRENT_TIMESTAMP
FROM "Article" a
WHERE a."draft" = false
   OR EXISTS (
     SELECT 1 FROM "AuditLog" l
     WHERE l."action" = 'article.visibility' AND l."targetId" = a."shortId"
   );
