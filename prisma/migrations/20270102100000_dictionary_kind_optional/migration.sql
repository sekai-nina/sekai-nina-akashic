-- 辞典の項目の「種類」を、付けなくてもよくする (docs/nina-dictionary-design.md)。
-- NOT NULL を外すだけ。今ある行・enum・ほかの列・RLS・GRANT は変わらない。
ALTER TABLE "DictionaryEntry" ALTER COLUMN "kind" DROP NOT NULL;
