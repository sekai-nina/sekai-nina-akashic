-- 坂井新奈辞典 (docs/nina-dictionary-design.md)。
-- WordCandidate: 候補出しの CLI (sekai の週 1 回) が作る候補。外した・採った語は状態を保つ。トークの文を持つので internal。
-- DictionaryEntry: 辞典の 1 項目 (見出し語・読み・意味・数える正規表現・回数の結果)。
-- DictionaryExample: 人が選んだ使用例 (親の項目と Asset の classification に従う)。
-- どれも保護テーブル。
-- ⚠ 本番適用後の手動 GRANT が必要:
--   GRANT SELECT, INSERT, UPDATE, DELETE ON "WordCandidate", "DictionaryEntry", "DictionaryExample" TO app_runtime;

-- CreateEnum
CREATE TYPE "DictionaryKind" AS ENUM ('coinage', 'nickname', 'greeting', 'phrase', 'symbol', 'corner', 'favorite');

-- CreateEnum
CREATE TYPE "WordCandidateStatus" AS ENUM ('pending', 'later', 'adopted', 'dismissed');

-- CreateTable
CREATE TABLE "WordCandidate" (
    "id" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "pattern" TEXT NOT NULL,
    "kind" "DictionaryKind",
    "score" DOUBLE PRECISION NOT NULL,
    "count" INTEGER NOT NULL,
    "docCount" INTEGER NOT NULL,
    "otherCount" INTEGER NOT NULL,
    "otherMembers" INTEGER NOT NULL,
    "firstAssetId" TEXT,
    "firstAt" TIMESTAMP(3),
    "monthly" JSONB NOT NULL DEFAULT '{}',
    "bySource" JSONB NOT NULL DEFAULT '{}',
    "examples" JSONB NOT NULL DEFAULT '[]',
    "status" "WordCandidateStatus" NOT NULL DEFAULT 'pending',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "entryId" TEXT,
    "classification" "ClearanceLevel" NOT NULL DEFAULT 'internal',
    "computedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WordCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DictionaryEntry" (
    "id" TEXT NOT NULL,
    "shortId" TEXT NOT NULL,
    "headword" TEXT NOT NULL,
    "reading" TEXT NOT NULL DEFAULT '',
    "kind" "DictionaryKind" NOT NULL,
    "meaning" TEXT NOT NULL DEFAULT '',
    "patterns" TEXT[],
    "firstAssetId" TEXT,
    "firstAt" TIMESTAMP(3),
    "firstPinned" BOOLEAN NOT NULL DEFAULT false,
    "stats" JSONB NOT NULL DEFAULT '{}',
    "statsAt" TIMESTAMP(3),
    "published" BOOLEAN NOT NULL DEFAULT false,
    "relatedIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "articleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "classification" "ClearanceLevel" NOT NULL DEFAULT 'internal',
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DictionaryEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DictionaryExample" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "at" TIMESTAMP(3),
    "sec" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DictionaryExample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WordCandidate_term_key" ON "WordCandidate"("term");

-- CreateIndex
CREATE UNIQUE INDEX "WordCandidate_entryId_key" ON "WordCandidate"("entryId");

-- CreateIndex
CREATE INDEX "WordCandidate_status_score_idx" ON "WordCandidate"("status", "score");

-- CreateIndex
CREATE UNIQUE INDEX "DictionaryEntry_shortId_key" ON "DictionaryEntry"("shortId");

-- CreateIndex
CREATE UNIQUE INDEX "DictionaryEntry_headword_key" ON "DictionaryEntry"("headword");

-- CreateIndex
CREATE INDEX "DictionaryExample_assetId_idx" ON "DictionaryExample"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "DictionaryExample_entryId_assetId_text_key" ON "DictionaryExample"("entryId", "assetId", "text");

-- AddForeignKey
ALTER TABLE "WordCandidate" ADD CONSTRAINT "WordCandidate_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "DictionaryEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DictionaryExample" ADD CONSTRAINT "DictionaryExample_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "DictionaryEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DictionaryExample" ADD CONSTRAINT "DictionaryExample_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS: 自前の classification に従う
ALTER TABLE "WordCandidate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WordCandidate" FORCE ROW LEVEL SECURITY;
CREATE POLICY word_candidate_select ON "WordCandidate" FOR SELECT TO app_runtime USING (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)));
CREATE POLICY word_candidate_insert ON "WordCandidate" FOR INSERT TO app_runtime WITH CHECK (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)));
CREATE POLICY word_candidate_update ON "WordCandidate" FOR UPDATE TO app_runtime USING (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))) WITH CHECK (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)));
CREATE POLICY word_candidate_delete ON "WordCandidate" FOR DELETE TO app_runtime USING (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)));

ALTER TABLE "DictionaryEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DictionaryEntry" FORCE ROW LEVEL SECURITY;
CREATE POLICY dictionary_entry_select ON "DictionaryEntry" FOR SELECT TO app_runtime USING (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)));
CREATE POLICY dictionary_entry_insert ON "DictionaryEntry" FOR INSERT TO app_runtime WITH CHECK (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)));
CREATE POLICY dictionary_entry_update ON "DictionaryEntry" FOR UPDATE TO app_runtime USING (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))) WITH CHECK (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)));
CREATE POLICY dictionary_entry_delete ON "DictionaryEntry" FOR DELETE TO app_runtime USING (clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)));

-- RLS: DictionaryExample は親の項目と Asset の両方に従う
ALTER TABLE "DictionaryExample" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DictionaryExample" FORCE ROW LEVEL SECURITY;
CREATE POLICY dictionary_example_select ON "DictionaryExample" FOR SELECT TO app_runtime USING (EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY dictionary_example_insert ON "DictionaryExample" FOR INSERT TO app_runtime WITH CHECK (EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY dictionary_example_update ON "DictionaryExample" FOR UPDATE TO app_runtime USING (EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)))) WITH CHECK (EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY dictionary_example_delete ON "DictionaryExample" FOR DELETE TO app_runtime USING (EXISTS (SELECT 1 FROM "Asset" WHERE id = "DictionaryExample"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true)))
  AND EXISTS (SELECT 1 FROM "DictionaryEntry" WHERE id = "DictionaryExample"."entryId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
