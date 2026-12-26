-- ふぃたんのペーンの 5 表 (20261227000000_fitan_pane) を、アプリの app_runtime ロールから読み書きできるようにする。
-- Prisma は新しい表への権限を付けないので、SQL Editor での手作業の代わりにここで付ける。表・行は変えない。
-- FitanLedger には DELETE を付けない (消すと費用の上限をすり抜けられるため)。
GRANT SELECT, INSERT, UPDATE, DELETE ON "FitanThread", "FitanMessage", "FitanRun", "FitanOperation" TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON "FitanLedger" TO app_runtime;
