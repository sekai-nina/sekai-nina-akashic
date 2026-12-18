-- FaceScan の autovacuum を早める (20261112130000_asset_autovacuum と同じ理由)。
--
-- 顔認識の queue (20261219030000_face_queue_covering_idx) は FaceScan の (modelVersion, assetId) を Index Only Scan で読む。
-- FaceScan は挿入だけのテーブルで、既定の閾値 (行数の 20% ≒ 5 万行) になかなか届かず、2026-11-18 から autovacuum されて
-- いなかった。visibility map が埋まらず、queue 1 回で本体を 2.2 万回読みに行っていた (2026-12-19 の EXPLAIN ANALYZE)。
-- 挿入だけの場合の閾値を 2% (約 5 千行) にする。設定を変えるだけで、テーブルは書き換えない。GRANT は要らない。
ALTER TABLE "FaceScan" SET (autovacuum_vacuum_insert_scale_factor = 0.02, autovacuum_vacuum_scale_factor = 0.02);
