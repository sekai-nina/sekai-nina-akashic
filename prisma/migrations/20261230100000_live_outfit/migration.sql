-- ============================================================
-- ライブの衣装ごとに、スケッチと着ていた曲を持てるようにする (docs/live-outfits.md)
--
-- 足すだけ: 表 LiveOutfit / LiveOutfitSong と、列 LiveFrame.outfitId (null 可)。
-- 既存の行の値は変えない。今の「1 ライブに確定 1 枚」(Live.sketchKey) もそのまま残る。
--
-- RLS: 親の Live の機密レベルで 4 操作とも判定する (LiveFrame と同じ)。
-- Prisma は新しい表への権限を付けないので、最後に app_runtime への GRANT も入れる (手作業は要らない)。
-- ============================================================

-- AlterTable
ALTER TABLE "LiveFrame" ADD COLUMN "outfitId" TEXT;

-- CreateTable
CREATE TABLE "LiveOutfit" (
    "id" TEXT NOT NULL,
    "liveId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "sketchCandidates" JSONB NOT NULL DEFAULT '[]',
    "sketchKey" TEXT,
    "extraSketchPrompt" TEXT NOT NULL DEFAULT '',
    "songsCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveOutfit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LiveOutfitSong" (
    "id" TEXT NOT NULL,
    "liveId" TEXT NOT NULL,
    "outfitId" TEXT,
    "date" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "position" INTEGER NOT NULL,
    "songId" TEXT,
    "title" TEXT NOT NULL,
    "unsure" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "LiveOutfitSong_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LiveOutfit_liveId_idx" ON "LiveOutfit"("liveId");
CREATE INDEX "LiveOutfitSong_liveId_idx" ON "LiveOutfitSong"("liveId");
CREATE INDEX "LiveOutfitSong_outfitId_idx" ON "LiveOutfitSong"("outfitId");
CREATE INDEX "LiveOutfitSong_songId_idx" ON "LiveOutfitSong"("songId");
CREATE INDEX "LiveFrame_outfitId_idx" ON "LiveFrame"("outfitId");

-- AddForeignKey
ALTER TABLE "LiveFrame" ADD CONSTRAINT "LiveFrame_outfitId_fkey" FOREIGN KEY ("outfitId") REFERENCES "LiveOutfit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "LiveOutfit" ADD CONSTRAINT "LiveOutfit_liveId_fkey" FOREIGN KEY ("liveId") REFERENCES "Live"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveOutfitSong" ADD CONSTRAINT "LiveOutfitSong_liveId_fkey" FOREIGN KEY ("liveId") REFERENCES "Live"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveOutfitSong" ADD CONSTRAINT "LiveOutfitSong_outfitId_fkey" FOREIGN KEY ("outfitId") REFERENCES "LiveOutfit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "LiveOutfitSong" ADD CONSTRAINT "LiveOutfitSong_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "LiveOutfit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LiveOutfit" FORCE  ROW LEVEL SECURITY;

CREATE POLICY liveoutfit_select ON "LiveOutfit" FOR SELECT TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfit"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveoutfit_insert ON "LiveOutfit" FOR INSERT TO app_runtime WITH CHECK (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfit"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveoutfit_update ON "LiveOutfit" FOR UPDATE TO app_runtime
  USING (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfit"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  WITH CHECK (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfit"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveoutfit_delete ON "LiveOutfit" FOR DELETE TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfit"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));

ALTER TABLE "LiveOutfitSong" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LiveOutfitSong" FORCE  ROW LEVEL SECURITY;

CREATE POLICY liveoutfitsong_select ON "LiveOutfitSong" FOR SELECT TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfitSong"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveoutfitsong_insert ON "LiveOutfitSong" FOR INSERT TO app_runtime WITH CHECK (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfitSong"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveoutfitsong_update ON "LiveOutfitSong" FOR UPDATE TO app_runtime
  USING (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfitSong"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  WITH CHECK (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfitSong"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveoutfitsong_delete ON "LiveOutfitSong" FOR DELETE TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveOutfitSong"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));

GRANT SELECT, INSERT, UPDATE, DELETE ON "LiveOutfit", "LiveOutfitSong" TO app_runtime;
