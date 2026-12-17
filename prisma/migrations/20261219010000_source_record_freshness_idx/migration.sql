-- /status の取り込みの鮮度チェック (`collect.*`) 用の索引 2 本。
--
-- 鮮度チェックは DataSource ごとに `SELECT MAX(sr."createdAt") FROM "SourceRecord" sr WHERE sr.publisher LIKE '<前方一致>%' …`
-- を流す (src/lib/status/checks.ts の sourceFreshnessChecks)。publisher にも createdAt にも索引が無く、毎回
-- SourceRecord (約 14 万行) を全部読んでいた。本番で 1 回平均 2.1 秒、15 分おきに 10 本前後
-- (2026-12-16、pg_stat_statements で 6,222 回)。
--
-- 1. "createdAt": Postgres は MAX(col) を「col の索引を新しい順にたどり、条件に合う最初の 1 行」に書き換える。
--    Talk (全体の約 6 割)・ブログのように行が多くて新しいものは、数行読むだけで終わる。
-- 2. publisher (text_pattern_ops) + "createdAt": 行が少ないもの (雑誌・Lemino・SHOWROOM など) は、新しい順にたどると
--    遠くまで読むことになるので、publisher の範囲で絞る。DB の照合順序が en_US.UTF-8 なので、普通の btree は
--    LIKE の前方一致に使えない。DataSource の publisherPattern はすべて前方一致 (先頭に % が無い)。
--    どちらを使うかはプランナが件数の見積もりで選ぶ (使い捨てのローカル Postgres で確認。14 万行で
--    Talk は 1,728 → 4 ページ、該当なしは 3 ページ)。同じ条件を使う /coverage の集計 (sourcePatternConds) にも効く。
--
-- 2 は schema.prisma では btree の演算子クラスを書けないので migration だけで張る。`migrate diff` の出力に
-- この索引の DROP が出ても捨てる。1 は schema.prisma の @@index([createdAt])。
-- 新しいテーブルではないので GRANT は要らない。SourceRecord に普通の CREATE INDEX を張るので、数秒だけ書き込みが待たされる。
CREATE INDEX "SourceRecord_createdAt_idx" ON "SourceRecord"("createdAt");
CREATE INDEX "SourceRecord_publisher_pattern_idx" ON "SourceRecord"("publisher" text_pattern_ops, "createdAt");
