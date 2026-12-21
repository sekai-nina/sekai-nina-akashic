-- ============================================================
-- 企画の見返しメモ (DossierWatchNote)
-- 作業台の「見返す」で動画を止めて書いた、時刻つきのメモを企画に残す。
-- これまでは端末の localStorage にしか残らず、別の端末・後日に見られなかった (2026-12-22 オーナー)。
-- 字幕の文は持たない (表示のたびに VideoCaption から時刻で引く)。
--
-- RLS: 見るのは、親の企画が見えて (Dossier の select ポリシー) 動画のアセットがクリアランス内のとき。
--      書く・直す・消すのは、企画を編集できる (持ち主か editMode = clearance) ときで、アセットもクリアランス内。
--      企画の他の人 (member) にも見える (オーナーの方針)。
--
-- ⚠ 本番適用後の手動 GRANT が必要:
--   GRANT SELECT, INSERT, UPDATE, DELETE ON "DossierWatchNote" TO app_runtime;
-- ============================================================

CREATE TABLE "DossierWatchNote" (
    "id" TEXT NOT NULL,
    "dossierId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "sec" INTEGER NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DossierWatchNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DossierWatchNote_dossierId_assetId_sec_idx" ON "DossierWatchNote"("dossierId", "assetId", "sec");
CREATE INDEX "DossierWatchNote_assetId_idx" ON "DossierWatchNote"("assetId");

ALTER TABLE "DossierWatchNote" ADD CONSTRAINT "DossierWatchNote_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "Dossier"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DossierWatchNote" ADD CONSTRAINT "DossierWatchNote_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DossierWatchNote" ADD CONSTRAINT "DossierWatchNote_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DossierWatchNote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DossierWatchNote" FORCE  ROW LEVEL SECURITY;

CREATE POLICY dossierwatchnote_select ON "DossierWatchNote" FOR SELECT TO app_runtime USING (
  EXISTS (SELECT 1 FROM "Dossier" WHERE id = "DossierWatchNote"."dossierId")
  AND EXISTS (
    SELECT 1 FROM "Asset" a
    WHERE a.id = "DossierWatchNote"."assetId"
      AND clearance_rank(a.classification::text)
          <= clearance_rank(current_setting('app.clearance', true))
  )
);
CREATE POLICY dossierwatchnote_insert ON "DossierWatchNote" FOR INSERT TO app_runtime WITH CHECK (
  EXISTS (
    SELECT 1 FROM "Dossier" d
    WHERE d.id = "DossierWatchNote"."dossierId"
      AND (
        d."ownerId" = current_setting('app.user_id', true)
        OR (
          d."editMode" = 'clearance'
          AND clearance_rank(d.classification::text)
              <= clearance_rank(current_setting('app.clearance', true))
        )
      )
  )
  AND EXISTS (
    SELECT 1 FROM "Asset" a
    WHERE a.id = "DossierWatchNote"."assetId"
      AND clearance_rank(a.classification::text)
          <= clearance_rank(current_setting('app.clearance', true))
  )
);
CREATE POLICY dossierwatchnote_update ON "DossierWatchNote" FOR UPDATE TO app_runtime
  USING (
  EXISTS (
    SELECT 1 FROM "Dossier" d
    WHERE d.id = "DossierWatchNote"."dossierId"
      AND (
        d."ownerId" = current_setting('app.user_id', true)
        OR (
          d."editMode" = 'clearance'
          AND clearance_rank(d.classification::text)
              <= clearance_rank(current_setting('app.clearance', true))
        )
      )
  )
  )
  WITH CHECK (
  EXISTS (
    SELECT 1 FROM "Dossier" d
    WHERE d.id = "DossierWatchNote"."dossierId"
      AND (
        d."ownerId" = current_setting('app.user_id', true)
        OR (
          d."editMode" = 'clearance'
          AND clearance_rank(d.classification::text)
              <= clearance_rank(current_setting('app.clearance', true))
        )
      )
  )
  AND EXISTS (
    SELECT 1 FROM "Asset" a
    WHERE a.id = "DossierWatchNote"."assetId"
      AND clearance_rank(a.classification::text)
          <= clearance_rank(current_setting('app.clearance', true))
  )
  );
CREATE POLICY dossierwatchnote_delete ON "DossierWatchNote" FOR DELETE TO app_runtime USING (
  EXISTS (
    SELECT 1 FROM "Dossier" d
    WHERE d.id = "DossierWatchNote"."dossierId"
      AND (
        d."ownerId" = current_setting('app.user_id', true)
        OR (
          d."editMode" = 'clearance'
          AND clearance_rank(d.classification::text)
              <= clearance_rank(current_setting('app.clearance', true))
        )
      )
  )
);
