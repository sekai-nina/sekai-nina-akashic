-- ギャラリーで、切り抜き 1 本だけを「坂井新奈は写っていない」にできるようにする (オーナーの依頼、2026-12-19)。
-- 切り抜きは顔認識の結果 (FaceDetection) を持たず、既存の「出ていない」(Asset.ninaAbsent) はアセット単位なので、
-- 切り抜き (VideoSceneFile の mp4) ごとに印を置く。ギャラリー・スライドショーは印のある切り抜きを出さない。
-- 場面の分析をやり直してファイルが差し替わったら、アプリが playbackKey と同じく外す。
--
-- 既存のテーブルに nullable の列を足すだけ (既存の行は書き換えない)。RLS は親の動画の classification で既に効いている。
-- app_runtime はこのテーブルへの SELECT / UPDATE を既に持つので、新しい GRANT は要らない。

ALTER TABLE "VideoSceneFile" ADD COLUMN "ninaAbsentAt" TIMESTAMP(3),
ADD COLUMN "ninaAbsentById" TEXT;
