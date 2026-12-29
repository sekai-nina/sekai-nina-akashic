-- ============================================================
-- ライブ映像から切り出した衣装のコマ (docs/live-frames.md)
-- スケッチの参照専用。アセットにも企画の素材にもしない。
-- 表を 1 つ足すだけで、既存の表・行・列は変えない。
--
-- RLS: 親の Live の機密レベルで 4 操作とも判定する (LivePerformance と同じ)。
-- Prisma は新しい表への権限を付けないので、最後に app_runtime への GRANT も入れる (手作業は要らない)。
-- ============================================================

-- CreateTable
CREATE TABLE "LiveFrame" (
    "id" TEXT NOT NULL,
    "liveId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "atMs" INTEGER NOT NULL,
    "song" TEXT NOT NULL DEFAULT '',
    "videoAssetId" TEXT,
    "outfit" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "unsure" BOOLEAN NOT NULL DEFAULT false,
    "rejected" BOOLEAN NOT NULL DEFAULT false,
    "isRef" BOOLEAN NOT NULL DEFAULT false,
    "rect" JSONB NOT NULL,
    "cropKey" TEXT NOT NULL,
    "fullKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveFrame_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LiveFrame_liveId_date_atMs_key" ON "LiveFrame"("liveId", "date", "atMs");

-- AddForeignKey
ALTER TABLE "LiveFrame" ADD CONSTRAINT "LiveFrame_liveId_fkey" FOREIGN KEY ("liveId") REFERENCES "Live"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LiveFrame" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LiveFrame" FORCE  ROW LEVEL SECURITY;

CREATE POLICY liveframe_select ON "LiveFrame" FOR SELECT TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveFrame"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveframe_insert ON "LiveFrame" FOR INSERT TO app_runtime WITH CHECK (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveFrame"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveframe_update ON "LiveFrame" FOR UPDATE TO app_runtime
  USING (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveFrame"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  WITH CHECK (EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveFrame"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY liveframe_delete ON "LiveFrame" FOR DELETE TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Live" l WHERE l.id = "LiveFrame"."liveId"
    AND clearance_rank(l.classification::text) <= clearance_rank(current_setting('app.clearance', true))));

GRANT SELECT, INSERT, UPDATE, DELETE ON "LiveFrame" TO app_runtime;
