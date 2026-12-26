-- ============================================================
-- ふぃたんのペーン 段階 1 (docs/fitan-pane-design.md)
-- 会話 (FitanThread / FitanMessage)・1 回の頼み (FitanRun)・した変更と前の値 (FitanOperation)・費用の台帳 (FitanLedger)。
-- 表を足すだけで、既存の行・列は変えない。
--
-- RLS: 会話・頼み・変更は、頼んだ本人 (ownerId = app.user_id) だけ。加えて classification が本人の今の
--      クリアランス以下のとき (会話には素材の文が入りうるので、権限が下がったら読めなくする)。
--      台帳は金額だけで中身を持たない。全体の合計で上限を見るので、ログイン中 (app.clearance あり) なら読める。
--      足す・直すのは自分の回だけ。app_runtime からは消せない (消すと上限をすり抜けられるため)。
--
-- ⚠ 本番適用後の手動 GRANT が必要:
--   GRANT SELECT, INSERT, UPDATE, DELETE ON "FitanThread", "FitanMessage", "FitanRun", "FitanOperation" TO app_runtime;
--   GRANT SELECT, INSERT, UPDATE ON "FitanLedger" TO app_runtime;
-- ============================================================

CREATE TABLE "FitanThread" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "classification" "ClearanceLevel" NOT NULL DEFAULT 'internal',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FitanThread_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FitanMessage" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "classification" "ClearanceLevel" NOT NULL DEFAULT 'internal',
    "runId" TEXT,
    "role" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FitanMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FitanRun" (
    "id" TEXT NOT NULL,
    "threadId" TEXT,
    "ownerId" TEXT NOT NULL,
    "classification" "ClearanceLevel" NOT NULL DEFAULT 'internal',
    "status" TEXT NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL DEFAULT '[]',
    "seen" JSONB NOT NULL DEFAULT '{}',
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "cachedTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "modelCalls" INTEGER NOT NULL DEFAULT 0,
    "firstTextMs" INTEGER,
    "error" TEXT,
    "stopRequested" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "FitanRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FitanOperation" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "classification" "ClearanceLevel" NOT NULL DEFAULT 'internal',
    "op" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "summary" TEXT NOT NULL DEFAULT '',
    "href" TEXT,
    "count" INTEGER NOT NULL DEFAULT 0,
    "before" JSONB NOT NULL DEFAULT '{}',
    "after" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),

    CONSTRAINT "FitanOperation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FitanLedger" (
    "runId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "reservedMicroUsd" INTEGER NOT NULL,
    "spentMicroUsd" INTEGER NOT NULL DEFAULT 0,
    "settledAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FitanLedger_pkey" PRIMARY KEY ("runId")
);

CREATE INDEX "FitanThread_ownerId_updatedAt_idx" ON "FitanThread"("ownerId", "updatedAt");

CREATE INDEX "FitanThread_updatedAt_idx" ON "FitanThread"("updatedAt");

CREATE INDEX "FitanMessage_threadId_createdAt_idx" ON "FitanMessage"("threadId", "createdAt");

CREATE INDEX "FitanMessage_ownerId_idx" ON "FitanMessage"("ownerId");

CREATE INDEX "FitanRun_ownerId_createdAt_idx" ON "FitanRun"("ownerId", "createdAt");

CREATE INDEX "FitanRun_threadId_createdAt_idx" ON "FitanRun"("threadId", "createdAt");

CREATE INDEX "FitanOperation_ownerId_createdAt_idx" ON "FitanOperation"("ownerId", "createdAt");

CREATE INDEX "FitanOperation_runId_idx" ON "FitanOperation"("runId");

CREATE INDEX "FitanLedger_month_idx" ON "FitanLedger"("month");

ALTER TABLE "FitanThread" ADD CONSTRAINT "FitanThread_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FitanMessage" ADD CONSTRAINT "FitanMessage_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "FitanThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FitanMessage" ADD CONSTRAINT "FitanMessage_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FitanRun" ADD CONSTRAINT "FitanRun_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "FitanThread"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "FitanRun" ADD CONSTRAINT "FitanRun_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FitanOperation" ADD CONSTRAINT "FitanOperation_runId_fkey" FOREIGN KEY ("runId") REFERENCES "FitanRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FitanOperation" ADD CONSTRAINT "FitanOperation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FitanThread" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FitanThread" FORCE  ROW LEVEL SECURITY;
CREATE POLICY fitanthread_select ON "FitanThread" FOR SELECT TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanthread_insert ON "FitanThread" FOR INSERT TO app_runtime WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanthread_update ON "FitanThread" FOR UPDATE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
) WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanthread_delete ON "FitanThread" FOR DELETE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);

ALTER TABLE "FitanMessage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FitanMessage" FORCE  ROW LEVEL SECURITY;
CREATE POLICY fitanmessage_select ON "FitanMessage" FOR SELECT TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanmessage_insert ON "FitanMessage" FOR INSERT TO app_runtime WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanmessage_update ON "FitanMessage" FOR UPDATE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
) WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanmessage_delete ON "FitanMessage" FOR DELETE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);

ALTER TABLE "FitanRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FitanRun" FORCE  ROW LEVEL SECURITY;
CREATE POLICY fitanrun_select ON "FitanRun" FOR SELECT TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanrun_insert ON "FitanRun" FOR INSERT TO app_runtime WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanrun_update ON "FitanRun" FOR UPDATE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
) WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanrun_delete ON "FitanRun" FOR DELETE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);

ALTER TABLE "FitanOperation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FitanOperation" FORCE  ROW LEVEL SECURITY;
CREATE POLICY fitanoperation_select ON "FitanOperation" FOR SELECT TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanoperation_insert ON "FitanOperation" FOR INSERT TO app_runtime WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanoperation_update ON "FitanOperation" FOR UPDATE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
) WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);
CREATE POLICY fitanoperation_delete ON "FitanOperation" FOR DELETE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(classification::text) <= clearance_rank(current_setting('app.clearance', true))
);

ALTER TABLE "FitanLedger" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FitanLedger" FORCE  ROW LEVEL SECURITY;
CREATE POLICY fitanledger_select ON "FitanLedger" FOR SELECT TO app_runtime USING (
    clearance_rank(current_setting('app.clearance', true)) >= 0
);
CREATE POLICY fitanledger_insert ON "FitanLedger" FOR INSERT TO app_runtime WITH CHECK (
    "userId" = current_setting('app.user_id', true)
);
CREATE POLICY fitanledger_update ON "FitanLedger" FOR UPDATE TO app_runtime USING (
    "userId" = current_setting('app.user_id', true)
) WITH CHECK (
    "userId" = current_setting('app.user_id', true)
);
