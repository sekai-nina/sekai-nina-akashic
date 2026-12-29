-- 種類で絞る検索 (/search) の件数と並び替えを、Asset の本体 (73 MB) を読まずに索引だけで済ませる。
--
-- 検索は総数を出すので、画像・動画なら約 9.9 万件の区分と日付を見る。件数・並びに要る列を全部載せる。
-- 大きさは約 12 MB。効き目は 20261230000100 のコメント。
--
-- CONCURRENTLY・1 ファイル 1 文・失敗したときの直し方・schema.prisma に書かない理由も同じ。GRANT は要らない。
CREATE INDEX CONCURRENTLY "Asset_kind_search_cover_idx" ON "Asset"(kind, id) INCLUDE (classification, "canonicalDate", "createdAt");
