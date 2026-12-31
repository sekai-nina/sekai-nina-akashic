-- ============================================================
-- 見返す (docs/look-back-design.md)
-- ReadingMark       … どこまで読んだか。1 人・1 素材に 1 行。本人だけ
-- ClipViewpoint     … クリップの観点 (名言・辞典の言葉 など)
-- ClipViewpointMark … 「この観点ではクリップし切った」の印。行がある = 済み
-- 表を足すだけで、既存の表・列・行は変えない。
--
-- 今までの「クリップし切った」(MaterialClipStatus.done) は写さない。観点「記事の素材」(id = material) の印として
-- アプリがそのまま読み書きする (写すと、食い違う 2 つの印ができるため)。
-- ブログの「クリップし切った」は、付けた人がその日に読んだものとして ReadingMark の最初の値に使う。
--
-- RLS: ReadingMark は本人 (userId = app.user_id) だけ。ほかの 2 つは classification (ほかの保護テーブルと同じ)。
-- ============================================================

-- CreateTable
CREATE TABLE "ReadingMark" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "shelf" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3),
    "position" INTEGER NOT NULL DEFAULT 0,
    "via" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReadingMark_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClipViewpoint" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMP(3),
    "classification" "ClearanceLevel" NOT NULL DEFAULT 'internal',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClipViewpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClipViewpointMark" (
    "id" TEXT NOT NULL,
    "viewpointId" TEXT NOT NULL,
    "dataSourceKey" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "classification" "ClearanceLevel" NOT NULL DEFAULT 'internal',
    "markedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClipViewpointMark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReadingMark_userId_updatedAt_idx" ON "ReadingMark"("userId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReadingMark_userId_shelf_itemKey_key" ON "ReadingMark"("userId", "shelf", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "ClipViewpoint_name_key" ON "ClipViewpoint"("name");

-- CreateIndex
CREATE INDEX "ClipViewpoint_classification_idx" ON "ClipViewpoint"("classification");

-- CreateIndex
CREATE INDEX "ClipViewpointMark_dataSourceKey_itemKey_idx" ON "ClipViewpointMark"("dataSourceKey", "itemKey");

-- CreateIndex
CREATE INDEX "ClipViewpointMark_classification_idx" ON "ClipViewpointMark"("classification");

-- CreateIndex
CREATE UNIQUE INDEX "ClipViewpointMark_viewpointId_dataSourceKey_itemKey_key" ON "ClipViewpointMark"("viewpointId", "dataSourceKey", "itemKey");

-- AddForeignKey
ALTER TABLE "ReadingMark" ADD CONSTRAINT "ReadingMark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipViewpointMark" ADD CONSTRAINT "ClipViewpointMark_viewpointId_fkey" FOREIGN KEY ("viewpointId") REFERENCES "ClipViewpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipViewpointMark" ADD CONSTRAINT "ClipViewpointMark_dataSourceKey_fkey" FOREIGN KEY ("dataSourceKey") REFERENCES "DataSource"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- 今までの「クリップし切った」を、観点の 1 つとして見せる (名前は画面で直せる)
INSERT INTO "ClipViewpoint" ("id", "name", "updatedAt") VALUES ('material', '記事の素材', now());

-- ブログは「クリップし切った」を付けた日に読んだ扱い (付けた人の分だけ)
INSERT INTO "ReadingMark" ("id", "userId", "shelf", "itemKey", "lastReadAt", "updatedAt")
SELECT gen_random_uuid()::text, s."updatedById", 'blog', substr(s."itemKey", 7), s."updatedAt", s."updatedAt"
FROM "MaterialClipStatus" s JOIN "User" u ON u.id = s."updatedById"
WHERE s."dataSourceKey" = 'blog' AND s.done AND s."itemKey" LIKE 'asset:%';

ALTER TABLE "ReadingMark" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ReadingMark" FORCE ROW LEVEL SECURITY;
CREATE POLICY readingmark_select ON "ReadingMark" FOR SELECT TO app_runtime USING (
    "userId" = current_setting('app.user_id', true)
);
CREATE POLICY readingmark_insert ON "ReadingMark" FOR INSERT TO app_runtime WITH CHECK (
    "userId" = current_setting('app.user_id', true)
);
CREATE POLICY readingmark_update ON "ReadingMark" FOR UPDATE TO app_runtime USING (
    "userId" = current_setting('app.user_id', true)
) WITH CHECK (
    "userId" = current_setting('app.user_id', true)
);
CREATE POLICY readingmark_delete ON "ReadingMark" FOR DELETE TO app_runtime USING (
    "userId" = current_setting('app.user_id', true)
);

ALTER TABLE "ClipViewpoint" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClipViewpoint" FORCE ROW LEVEL SECURITY;
CREATE POLICY clipviewpoint_select ON "ClipViewpoint" FOR SELECT TO app_runtime USING (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY clipviewpoint_insert ON "ClipViewpoint" FOR INSERT TO app_runtime WITH CHECK (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY clipviewpoint_update ON "ClipViewpoint" FOR UPDATE TO app_runtime USING (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
) WITH CHECK (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY clipviewpoint_delete ON "ClipViewpoint" FOR DELETE TO app_runtime USING (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);

ALTER TABLE "ClipViewpointMark" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClipViewpointMark" FORCE ROW LEVEL SECURITY;
CREATE POLICY clipviewpointmark_select ON "ClipViewpointMark" FOR SELECT TO app_runtime USING (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY clipviewpointmark_insert ON "ClipViewpointMark" FOR INSERT TO app_runtime WITH CHECK (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY clipviewpointmark_update ON "ClipViewpointMark" FOR UPDATE TO app_runtime USING (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
) WITH CHECK (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY clipviewpointmark_delete ON "ClipViewpointMark" FOR DELETE TO app_runtime USING (
    clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);

-- 新しい表の app_runtime の権限は自動では付かない
GRANT SELECT, INSERT, UPDATE, DELETE ON "ReadingMark", "ClipViewpoint", "ClipViewpointMark" TO app_runtime;
