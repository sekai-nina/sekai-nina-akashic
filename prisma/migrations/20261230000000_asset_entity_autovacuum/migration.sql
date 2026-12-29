-- AssetEntity の autovacuum を早める (20261112130000_asset_autovacuum と同じ理由)。
--
-- 次の migration で張る覆い索引 (AssetEntity_entityId_assetId_cover_idx) を Index Only Scan で読めるようにするため。
-- AssetEntity は一度も autovacuum されておらず (2026-12-29: autovacuum_count 0、死んだ行 16,001 / 生きている行 444,257)、
-- all-visible が 2,540 / 7,325 ページしか無い。このままでは索引だけで済まず、本体を読みに行く。
-- 閾値を 2% (約 8,900 行) にする。もう超えているので、当てるとまもなく 1 回走る。
-- 設定を変えるだけで、テーブルは書き換えない。GRANT は要らない。
ALTER TABLE "AssetEntity" SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_vacuum_insert_scale_factor = 0.02);
