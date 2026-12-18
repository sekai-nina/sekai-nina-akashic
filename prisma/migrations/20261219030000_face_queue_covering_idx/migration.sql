-- 顔認識の queue (`/api/v1/faces/queue`) と顔の確認 (`/faces`) を、Asset の本体を読まずに索引だけで引けるようにする。
--
-- queue: 本番で 1 回 12〜20 秒 (pg_stat_statements の平均 12.5 秒、Vercel の p90 13〜20 秒。2026-12-18)。
-- 未処理を探すのに gdrive の画像 約 8 万行・動画 約 1.6 万行の本体 (Asset 72 MB) を読み、classification を見ていた。
-- 本番の DB は共有バッファ 224 MB と小さく CPU も遅いので、5 分ごとに Asset の本体を読み直して他のページを追い出していた。
-- 画像・動画の対象を id 順に並べ、createdAt / classification (動画は fileSize も) を INCLUDE した覆い索引にして、
-- FaceScan の (modelVersion, assetId) 索引と索引どうしで突き合わせる (本体は読まない)。
--
-- 動画のうち Instagram の動画はタイトルで見分ける (src/lib/domain/faces.ts の FACE_INSTA_VIDEO_TITLE)。
-- タイトルを見るのに本体を読まないよう、当てはまる動画だけの部分索引を張る。問い合わせの側も同じ式を定数で書く
-- (パラメータにすると汎用の実行計画で部分索引の条件を証明できない)。文字列を変えたら索引も張り直す。
--
-- /faces: 確認待ちの顔を似ている順に 40 個出すのに 1 回 7 秒前後 (最大 46 秒)。RLS 越しで status (enum) の比較が
-- leakproof でないため索引の条件に使えず、顔 1 つずつ親 Asset の classification を確かめていた。
-- 一覧は RLS をバイパスして classification を明示で絞る生 SQL にし (src/lib/domain/face-review.ts)、並び順の索引を張る。
-- 索引の先頭は status (+ predictedEntityId) で、似ている順に 40 個たまったところで止まる。
--
-- FaceScan_modelVersion_idx は新しい (modelVersion, assetId) が前方一致で代わるので消す。
--
-- 部分索引・INCLUDE 付きの索引は schema.prisma に書けないので migration だけで張る。`migrate diff` の出力に
-- これらの DROP が出ても捨てる。新しいテーブルではないので GRANT は要らない。
-- 張るときは Asset (約 16.5 万行)・FaceDetection (約 14 万行) を 1 回ずつ読み、その間は SHARE ロックで書き込みが待たされる。
-- cron や bot の少ない時間に当てる。

DROP INDEX "FaceScan_modelVersion_idx";
CREATE INDEX "FaceScan_modelVersion_assetId_idx" ON "FaceScan"("modelVersion", "assetId");

CREATE INDEX "Asset_face_image_idx" ON "Asset"(id) INCLUDE ("createdAt", classification)
  WHERE kind = 'image' AND "storageProvider" = 'gdrive' AND "storageKey" IS NOT NULL;
CREATE INDEX "Asset_face_video_idx" ON "Asset"(id) INCLUDE ("createdAt", classification, "fileSize")
  WHERE kind = 'video' AND "storageProvider" = 'gdrive' AND "storageKey" IS NOT NULL;
CREATE INDEX "Asset_insta_video_idx" ON "Asset"(id)
  WHERE kind = 'video' AND strpos(title, ' video 20') > 0;

CREATE INDEX "FaceDetection_review_entity_idx" ON "FaceDetection"(status, "predictedEntityId", similarity, id)
  WHERE "frameSec" IS NULL;
CREATE INDEX "FaceDetection_review_all_idx" ON "FaceDetection"(status, similarity, id)
  WHERE "frameSec" IS NULL AND "predictedEntityId" IS NOT NULL;
