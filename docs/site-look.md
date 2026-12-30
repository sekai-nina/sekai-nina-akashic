# 画面の見た目 (公開サイトとそろえる)

Akashic の色・字・角・部品は公開サイト (sekai-nina.com) と同じにする。**値の正は sekai-nina-site の `DESIGN.md`。** Akashic 側は `src/app/site-theme.css` だけが持つ。

## 仕組み

1. **`@theme` で Tailwind の色そのものを入れ替えている。** `bg-blue-600`・`text-emerald-700` と書いてもサイトの緑 (teal) になる。画面のコードを直さなくても全画面に効く
2. **部品**はサイトと同じ名前のクラス: `.btn` `.btn-secondary` `.chip` `.tab-row` `.tab` `.card` `.label` `.meta` `.section-link` `.empty` `.input` `.page-header`

## 書くときの決まり

- **Akashic のアイコンと「Akashic」の文字は変えない・染めない・描き直さない** (2026-12-30 オーナー)。上のメニューの左にいつも出す。スマホの下の階層では「戻る + アイコン + 今いる所の名前」
- 色の意味: teal = 操作・リンク・済み / sun (amber) = 注意・確認待ち / coral (red) = 失敗・戻せない / purple = 人・言葉
- **青・藍・空色・緑は全部同じ teal になる。** 「途中・待ち」と「済み」を青と緑で分けない。まだのものは白地に枠 (`bg-white ring-1 ring-inset ring-slate-300`)、済んだものは塗り。必ず文字も添える
- `bg-slate-700`〜`900` は「塗りのボタン・選んだ札」として teal になる。写真の下地・知らせの帯に紺が要るときは `bg-slate-950`
- 選んだ写真は太い枠と丸いチェックのまま (`src/components/pick-image.tsx`)
- 画面の高さいっぱいに取るときは `calc(100dvh - var(--site-header))`。`h-dvh` は上のメニューの分だけはみ出す
- 太さは 400 / 600 / 700、影は 2 種類だけ。いちばん小さい字は 0.72rem (`text-[10px]`・`text-[11px]` は使わない)
- **押すボタンは丸い形 (`rounded-full`)。** 角のある形は、入力欄・カード・写真・一覧の 1 行だけ
- 絞り込みの札は `.chip` か、白地に細い枠。塗りは「いま選んでいる」だけに使う (操作のボタンを同じ塗りで並べない)
- 見出し (`h1`) に飾りの絵を付けない
- ギャラリーは写真に浸る画面。飾り・枠・説明を足さない

## 戻る

- **スマホの幅では「戻る」は上の帯の 1 つだけ** (2026-12-30 オーナー)。本文の上の「← 〇〇へ」は `PageBackLink` (`src/components/page-back-link.tsx`) で書く。スマホでは隠れ、PC だけに出る。ふつうの `Link` で書くと 2 つ並ぶ
- 帯の「戻る」は、画面にある `PageBackLink` の行き先を読む (`src/lib/back-stack.ts`)
  - 直前の画面が一覧 (検索・ギャラリーも) か、`PageBackLink` と同じ画面なら、履歴で戻る。条件が残る
  - ほかの詳細や編集から来たとき・URL を直接開いたときは、`PageBackLink` と同じ所へ行く
  - `PageBackLink` の無い画面は直前の画面へ。直前が無ければメニューの一覧
- 帯に「戻る」が出ない画面 (一覧・進捗・今日の発見) の「← 〇〇」は、スマホでも残す
- 戻ると、見ていた位置に戻る (`docs/scroll-return.md`)

## 失敗・見つからない・読み込み中

`src/app/(main)/error.tsx`・`not-found.tsx` が全画面の受け皿 (上のメニューは残る)。詳細ページには自前の `loading.tsx` を置き、出来上がりと同じ並びにする。
