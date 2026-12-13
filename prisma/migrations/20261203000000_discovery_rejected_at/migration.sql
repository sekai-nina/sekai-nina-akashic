-- 今日の発見の下書きを人が棄却できるようにする。
-- bot の抜き出しミスなどで載せる発見が無いブログを、確認待ち・一覧・API・サイトから外すための印。
-- 行は消さずに印だけ立てるので、外せば元の下書きに戻る (間違えて棄却しても戻せる)。
-- 既存の列を足すだけなので RLS・GRANT の変更は要らない (Discovery の既存ポリシーがそのまま効く)。

ALTER TABLE "Discovery" ADD COLUMN "rejectedAt" TIMESTAMP(3);
