-- 長い動画の切り抜き (VideoSceneFile の mp4) と表紙の縮小画像を、ギャラリーで見せるために非公開の R2 バケットへ写す。
-- 置いた key をファイルの行に持たせる。null のあいだ、その動画はギャラリーで元動画のまま出る。
-- 列を足すだけで、既存の行・RLS・権限は変わらない (VideoSceneFile の既存の GRANT とポリシーがそのまま効く)。
-- 詳細は docs/video-scenes-design.md「ギャラリーで切り抜きを見せる」
--
-- ⚠ 本番にはコードより先に当てる。ギャラリー (/gallery・/api/gallery) が playbackKey を select するので、
--   列が無いままコードを出すと P2022 で 500 になる。列を足すだけなので、先に当てても今のコードは困らない

ALTER TABLE "VideoSceneFile" ADD COLUMN     "playbackAt" TIMESTAMP(3),
ADD COLUMN     "playbackError" TEXT,
ADD COLUMN     "playbackKey" TEXT;
