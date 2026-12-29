# スマホで画面を横に動かさない

スマホで開いたとき、画面の中身が指で左右に動いてはいけない (オーナーの希望。ネイティブアプリのような操作感)。

## なぜ動いていたか (2026-12-29)

検索のフィルタの「イベント」「タグ」「場所」の `select` に、長い名前の選択肢があった。**閉じた `select` は、いちばん長い選択肢の幅になる。** 画面より広い `select` が 1 つあると、縦に送るための `main` (`overflow: auto`) が横にも動くようになり、上の帯と下のタブを残して中身だけがずれる。

## 仕組み

`src/app/globals.css` にまとめてある。

| 何 | 何のため |
|---|---|
| `input` / `select` / `textarea` の `max-width: 100%` | 長い選択肢・日付の欄を、入れ物の幅で止める |
| `.grid > *` の `min-width: 0` | 列の幅を決めていない grid が、`truncate` した文の元の長さまで広がるのを止める |
| `.flex-wrap > *` の `max-width: 100%` | 折り返す並びの中の 1 つが、行より長くならない |
| `.page-scroll` (`main`) の `overflow-x: hidden` と `.page-frame` (中の箱) の `overflow-x: clip` | 最後の備え。スマホだけ。`clip` は送る入れ物を作らないので `sticky` は効く |
| `.overflow-y-auto` の `overflow-x: hidden` | 縦に送る窓・ペーンが横にも動くのを止める。スマホだけ |

隠すだけだと、右が切れて押せない所ができる。**はみ出す要素は元から直す。**

## 書くとき

- 横に送るのが正しい所 (表・横並びのタブ・ギャラリーの絞り込み) は、その部分だけを `overflow-x-auto overscroll-x-contain` で包む。縦横どちらにも送る `overflow-auto` は使わない。表を `overflow-hidden` で包むと、右の列のボタンが切れて押せない
- `flex-1` の `input` には `min-w-0` を付ける (付けないと 200px ほどより縮まない)
- 横幅を数で決めたら (`w-96` など) `max-w-full` を添える。読み込み中の骨組み (`loading.tsx`) も同じ
- 押すと出る小さな窓は、`absolute right-0` のままだとスマホで左の外に出て押せなくなる。スマホでは `fixed inset-x-3` にする (例: `assets/[id]/meetgreet-preview-button.tsx`)

## 調べる

```bash
node .claude/skills/verify/verify.mjs up
node .claude/skills/verify/verify.mjs sideways /search /studio/kikaku_item   # 渡さなければ主な画面を全部
node .claude/skills/verify/verify.mjs sideways --click /search               # ボタンを 1 つずつ押した後も見る (遅い)
node .claude/skills/verify/verify.mjs down
```

320 / 375 / 390 / 430px で、たたんだ欄を開き、`select` に長い選択肢を足してから、画面の端を越えた要素と、横に動く入れ物を探す。`--webkit` を付けると Safari と同じ系統のエンジンで見る。画面に関わる PR では、CI の「スマホの横幅」が WebKit で全部の画面を見る。

新しい画面を足したら `.claude/skills/verify/sideways.mjs` の `PATHS` に足す。
