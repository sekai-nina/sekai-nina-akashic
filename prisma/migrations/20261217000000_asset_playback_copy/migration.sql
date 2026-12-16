-- 動画をビューアの中で再生するためのコピー (720p・faststart の mp4) を、非公開の R2 バケットに置く。
-- Drive の元動画はそのまま残し、置いた key をアセットに持たせる。null の動画は従来どおり Drive で再生する。
-- 列を足すだけで、既存の行・RLS・権限は変わらない (Asset の既存の GRANT がそのまま効く)。
-- 詳細は docs/video-playback-design.md
--
-- ⚠ 本番にはコードより先に当てる。ギャラリー (/gallery・/api/gallery) が playbackKey を select するので、
--   列が無いままコードを出すと P2022 で 500 になる。列を足すだけなので、先に当てても今のコードは困らない

ALTER TABLE "Asset" ADD COLUMN     "playbackAt" TIMESTAMP(3),
ADD COLUMN     "playbackError" TEXT,
ADD COLUMN     "playbackKey" TEXT;
