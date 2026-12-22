-- 坂井新奈辞典: 使用例を手で足せるようにする (動画の URL と時刻・その他の出典)。docs/nina-dictionary-design.md の 12
-- 手で足した使用例はアセットを持たないことがあるので assetId を空でよくし、出典名・URL・手で足した印を足す。
-- 今の行は書き換えない (manual は false、source / url は空)。
-- RLS: アセットのある使用例は今までどおり親の項目とアセットの両方に従い、アセットの無い使用例は親の項目だけに従う。
-- 新しいテーブルは無いので GRANT は要らない。

-- AlterTable
ALTER TABLE "DictionaryExample" ADD COLUMN     "manual" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "source" TEXT,
ADD COLUMN     "url" TEXT,
ALTER COLUMN "assetId" DROP NOT NULL;

-- RLS: アセットが空なら親の項目だけを見る
DROP POLICY dictionary_example_select ON "DictionaryExample";
DROP POLICY dictionary_example_insert ON "DictionaryExample";
DROP POLICY dictionary_example_update ON "DictionaryExample";
DROP POLICY dictionary_example_delete ON "DictionaryExample";

CREATE POLICY dictionary_example_select ON "DictionaryExample" FOR SELECT TO app_runtime USING (
  ("DictionaryExample"."assetId" IS NULL OR EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));

CREATE POLICY dictionary_example_insert ON "DictionaryExample" FOR INSERT TO app_runtime WITH CHECK (
  ("DictionaryExample"."assetId" IS NULL OR EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));

CREATE POLICY dictionary_example_update ON "DictionaryExample" FOR UPDATE TO app_runtime USING (
  ("DictionaryExample"."assetId" IS NULL OR EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))))
WITH CHECK (
  ("DictionaryExample"."assetId" IS NULL OR EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));

CREATE POLICY dictionary_example_delete ON "DictionaryExample" FOR DELETE TO app_runtime USING (
  ("DictionaryExample"."assetId" IS NULL OR EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
