-- ============================================================
-- Discord から公開・削除を押すための記録 (docs/discord-fitan-design.md の 6)
-- 押すための設定 (FitanRemote: 6 桁の登録・一時停止) と、見せた・押した記録 (FitanPress: 1 回だけの番号・1 日の件数)。
-- 表を 2 つ足すだけで、既存の行・列は変えない。
--
-- RLS: どちらも本人 (ownerId = app.user_id) だけ。app_runtime からは消せない (消すと、止めた印と件数の上限をすり抜けられるため)。
-- Prisma は新しい表への権限を付けないので、最後に app_runtime への GRANT も入れる (手作業は要らない)。
-- ============================================================

CREATE TABLE "FitanRemote" (
    "ownerId" TEXT NOT NULL,
    "otpSecret" TEXT,
    "otpSetAt" TIMESTAMP(3),
    "otpPending" TEXT,
    "otpPendingAt" TIMESTAMP(3),
    "otpLastStep" INTEGER NOT NULL DEFAULT 0,
    "otpFails" INTEGER NOT NULL DEFAULT 0,
    "otpLockedUntil" TIMESTAMP(3),
    "stoppedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FitanRemote_pkey" PRIMARY KEY ("ownerId")
);

CREATE TABLE "FitanPress" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "shownHash" TEXT NOT NULL,
    "shownAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tokenHash" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "pressedAt" TIMESTAMP(3),
    "day" TEXT,
    "outcome" TEXT,

    CONSTRAINT "FitanPress_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FitanPress_tokenHash_key" ON "FitanPress"("tokenHash");

CREATE INDEX "FitanPress_ownerId_day_idx" ON "FitanPress"("ownerId", "day");

CREATE INDEX "FitanPress_operationId_idx" ON "FitanPress"("operationId");

ALTER TABLE "FitanRemote" ADD CONSTRAINT "FitanRemote_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FitanPress" ADD CONSTRAINT "FitanPress_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FitanRemote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FitanRemote" FORCE  ROW LEVEL SECURITY;
CREATE POLICY fitanremote_select ON "FitanRemote" FOR SELECT TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(current_setting('app.clearance', true)) >= 0
);
CREATE POLICY fitanremote_insert ON "FitanRemote" FOR INSERT TO app_runtime WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(current_setting('app.clearance', true)) >= 0
);
CREATE POLICY fitanremote_update ON "FitanRemote" FOR UPDATE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(current_setting('app.clearance', true)) >= 0
) WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(current_setting('app.clearance', true)) >= 0
);

ALTER TABLE "FitanPress" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FitanPress" FORCE  ROW LEVEL SECURITY;
CREATE POLICY fitanpress_select ON "FitanPress" FOR SELECT TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(current_setting('app.clearance', true)) >= 0
);
CREATE POLICY fitanpress_insert ON "FitanPress" FOR INSERT TO app_runtime WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(current_setting('app.clearance', true)) >= 0
);
CREATE POLICY fitanpress_update ON "FitanPress" FOR UPDATE TO app_runtime USING (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(current_setting('app.clearance', true)) >= 0
) WITH CHECK (
    "ownerId" = current_setting('app.user_id', true)
    AND clearance_rank(current_setting('app.clearance', true)) >= 0
);

GRANT SELECT, INSERT, UPDATE ON "FitanRemote", "FitanPress" TO app_runtime;
