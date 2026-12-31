-- 動画・音声のクリップの時刻 (docs/look-back-design.md「動画」)。元の動画の頭からの秒。
-- 空でもよい列を足すだけなので、今ある行・RLS・GRANT は変わらない (権限は表ごとに付いている)。
-- 終わりは付けないこともある
ALTER TABLE "DossierItem" ADD COLUMN "mediaStartSec" INTEGER,
ADD COLUMN "mediaEndSec" INTEGER;
