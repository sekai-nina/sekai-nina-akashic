-- 坂井新奈辞典: 辞典らしく組むための欄を足す (品詞・②以降の語釈・補説・読み未確認・検索だけに使う言葉・記号の読み上げ用の名前)。
-- docs/nina-dictionary-design.md の 13
-- 語釈の①は今までの "meaning" のまま (二重に持たない)。使用例は "senseId" が空なら①に付く。
-- 足すだけで、今の行は書き換えない。どの列も空か既定値で始まる。
-- 新しいテーブルは無いので GRANT は要らない。RLS は行ごとなので、今のポリシーがそのまま効く。

-- AlterTable
ALTER TABLE "DictionaryEntry" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "moreSenses" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "partOfSpeech" TEXT,
ADD COLUMN     "readingUnconfirmed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "supplement" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "symbolName" TEXT;

-- AlterTable
ALTER TABLE "DictionaryExample" ADD COLUMN     "senseId" TEXT;
