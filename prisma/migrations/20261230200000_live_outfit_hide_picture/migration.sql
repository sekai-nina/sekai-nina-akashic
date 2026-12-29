-- ============================================================
-- ライブの衣装ごとに「絵を出さない」と、その行の見出し (「アンコール」など) を持てるようにする (docs/live-outfits.md)
--
-- 足すだけ: 列 2 つ。どちらも既定値つきで、既存の衣装は「絵を出す・見出しなし」のまま (今と同じ)。
-- RLS と app_runtime への GRANT は表 LiveOutfit に付いているものがそのまま効く (手作業は要らない)。
-- ============================================================

-- AlterTable
ALTER TABLE "LiveOutfit" ADD COLUMN "hidePicture" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "scene" TEXT NOT NULL DEFAULT '';
