-- スナップ (type: attribute) の「ひとこと」。公開サイトで題に添えて出す短い言葉。
--
-- - hitokoto: null = まだ書いていない / '' = なし (短くすると誤解になるので出さない) / それ以外 = ひとこと
-- - hitokotoBodyHash: 人が確認したときの題と本文の指紋。null = 未確認。今の題・本文の指紋と違えば「古いかもしれない」
--
-- **コードのデプロイより先に当てる。** 新しいコードは Article の全列を読むので、列が無いと落ちる。
-- 列を足すだけ。既定値は無く、今ある行は書き換えない (Article は非保護テーブルなので RLS・GRANT も要らない)
ALTER TABLE "Article" ADD COLUMN "hitokoto" TEXT;
ALTER TABLE "Article" ADD COLUMN "hitokotoBodyHash" TEXT;
