-- 動画の時刻つきの字幕 (作業台の「見返す」で、言葉から場面の時刻に飛ぶ)。2026-12-22 オーナーの了承済み。
-- VideoCaption: 1 アセットに 1 行。segments に [{s, e, t}] (開始秒・終了秒・文)、text につないだ本文。
-- 出どころは YouTube の字幕 / 自動字幕 / Whisper。取れなかった動画も行を作り、error に理由を残す (取り直しの対象から外す)。
-- 保護テーブル。自前の classification は持たず、親 Asset の classification で RLS を効かせる (Discovery と同じ形)。
-- ⚠ 本番適用後の手動 GRANT が必要:
--   GRANT SELECT, INSERT, UPDATE, DELETE ON "VideoCaption" TO app_runtime;

-- CreateEnum
CREATE TYPE "VideoCaptionSource" AS ENUM ('youtube', 'youtube_auto', 'whisper');

-- CreateTable
CREATE TABLE "VideoCaption" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "source" "VideoCaptionSource" NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'ja',
    "segments" JSONB NOT NULL DEFAULT '[]',
    "text" TEXT NOT NULL DEFAULT '',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoCaption_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VideoCaption_assetId_key" ON "VideoCaption"("assetId");

-- AddForeignKey
ALTER TABLE "VideoCaption" ADD CONSTRAINT "VideoCaption_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS: 親 Asset の classification に従う
ALTER TABLE "VideoCaption" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "VideoCaption" FORCE ROW LEVEL SECURITY;

CREATE POLICY video_caption_select ON "VideoCaption" FOR SELECT TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Asset" WHERE id = "VideoCaption"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY video_caption_insert ON "VideoCaption" FOR INSERT TO app_runtime WITH CHECK (
  EXISTS (SELECT 1 FROM "Asset" WHERE id = "VideoCaption"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY video_caption_update ON "VideoCaption" FOR UPDATE TO app_runtime
  USING (EXISTS (SELECT 1 FROM "Asset" WHERE id = "VideoCaption"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))))
  WITH CHECK (EXISTS (SELECT 1 FROM "Asset" WHERE id = "VideoCaption"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
CREATE POLICY video_caption_delete ON "VideoCaption" FOR DELETE TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Asset" WHERE id = "VideoCaption"."assetId"
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))));
