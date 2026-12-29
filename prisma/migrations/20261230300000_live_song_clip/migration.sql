-- ============================================================
-- ライブを曲ごとに見返すための、1 曲ずつに切った動画の行 (docs/live-songs.md)
--
-- 足すだけ: 表 LiveSongClip。今ある表と行は変えない。
--
-- RLS: 親の Live の機密レベルで 4 操作とも判定する (LiveFrame / LiveOutfit と同じ)。
-- Prisma は新しい表への権限を付けないので、最後に app_runtime への GRANT も入れる (手作業は要らない)。
-- ============================================================

-- CreateTable
CREATE TABLE "LiveSongClip" (
    "id" TEXT NOT NULL,
    "liveId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "position" INTEGER NOT NULL,
    "songId" TEXT,
    "title" TEXT NOT NULL,
    "videoAssetId" TEXT,
    "startMs" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "headMs" INTEGER NOT NULL,
    "endMs" INTEGER NOT NULL,
    "unsure" BOOLEAN NOT NULL DEFAULT false,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveSongClip_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LiveSongClip_songId_idx" ON "LiveSongClip"("songId");
CREATE UNIQUE INDEX "LiveSongClip_liveId_date_label_position_key" ON "LiveSongClip"("liveId", "date", "label", "position");

-- AddForeignKey
ALTER TABLE "LiveSongClip" ADD CONSTRAINT "LiveSongClip_liveId_fkey" FOREIGN KEY ("liveId") REFERENCES "Live"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveSongClip" ADD CONSTRAINT "LiveSongClip_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "LiveSongClip" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LiveSongClip" FORCE  ROW LEVEL SECURITY;

CREATE POLICY livesongclip_select ON "LiveSongClip" FOR SELECT TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveSongClip"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY livesongclip_insert ON "LiveSongClip" FOR INSERT TO app_runtime WITH CHECK (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveSongClip"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY livesongclip_update ON "LiveSongClip" FOR UPDATE TO app_runtime
  USING (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveSongClip"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  WITH CHECK (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveSongClip"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY livesongclip_delete ON "LiveSongClip" FOR DELETE TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveSongClip"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));

GRANT SELECT, INSERT, UPDATE, DELETE ON "LiveSongClip" TO app_runtime;
