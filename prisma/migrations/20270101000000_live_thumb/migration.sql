-- ============================================================
-- ライブの一覧と曲の行に出す、小さい絵の候補 (docs/live-thumbs.md)
--
-- 足すだけ: 表 LiveThumb。今ある表と行は変えない。
--
-- 順番: この移行を先に当ててから、コードをデプロイする (`/lives` がこの表を読むため)。
--
-- RLS: 親の Live の機密レベルで 4 操作とも判定する (LiveFrame / LiveSongClip と同じ)。
-- Prisma は新しい表への権限を付けないので、最後に app_runtime への GRANT も入れる (手作業は要らない)。
-- ============================================================

-- CreateTable
CREATE TABLE "LiveThumb" (
    "id" TEXT NOT NULL,
    "liveId" TEXT NOT NULL,
    "songClipId" TEXT,
    "caption" TEXT NOT NULL DEFAULT '',
    "key" TEXT,
    "videoAssetId" TEXT,
    "atMs" INTEGER,
    "assetId" TEXT,
    "focusY" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "chosenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveThumb_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LiveThumb_songClipId_idx" ON "LiveThumb"("songClipId");

-- CreateIndex
CREATE INDEX "LiveThumb_assetId_idx" ON "LiveThumb"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "LiveThumb_liveId_key_key" ON "LiveThumb"("liveId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "LiveThumb_liveId_assetId_key" ON "LiveThumb"("liveId", "assetId");

-- AddForeignKey
ALTER TABLE "LiveThumb" ADD CONSTRAINT "LiveThumb_liveId_fkey" FOREIGN KEY ("liveId") REFERENCES "Live"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LiveThumb" ADD CONSTRAINT "LiveThumb_songClipId_fkey" FOREIGN KEY ("songClipId") REFERENCES "LiveSongClip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LiveThumb" ADD CONSTRAINT "LiveThumb_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LiveThumb" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LiveThumb" FORCE  ROW LEVEL SECURITY;

CREATE POLICY livethumb_select ON "LiveThumb" FOR SELECT TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveThumb"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY livethumb_insert ON "LiveThumb" FOR INSERT TO app_runtime WITH CHECK (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveThumb"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY livethumb_update ON "LiveThumb" FOR UPDATE TO app_runtime
  USING (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveThumb"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  WITH CHECK (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveThumb"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY livethumb_delete ON "LiveThumb" FOR DELETE TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveThumb"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));

GRANT SELECT, INSERT, UPDATE, DELETE ON "LiveThumb" TO app_runtime;
