-- 記事の種類 (Dossier.articleTemplate) に「コラム」を足す。人が白紙から書く記事 (/studio/new)。
-- 選択肢を 1 つ足すだけで、既存の行・列・権限・RLS は変わらない。
-- 値を足すときは DB が先、コードが後 (コードが先だと、選んだときに保存できない)。
ALTER TYPE "ArticleTemplate" ADD VALUE IF NOT EXISTS 'column';
