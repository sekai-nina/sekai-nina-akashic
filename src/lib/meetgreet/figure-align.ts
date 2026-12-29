/**
 * 縦長の衣装スケッチ (1 体・白い背景) の、頭のてっぺんと靴の底の高さをそろえる (docs/live-outfits.md)。
 *
 * 記事では何着も横や縦に並ぶので、AI の描いた大きさのばらつきをここで消す。
 * 画素を 1 回なめて拡大・縮小するだけ (1 枚 0.5 秒ほど)。生成の直後に 1 度だけ動く。
 * **測れない絵・直しすぎになる絵は、そのまま返す** (壊すより、そろわないほうがまし)
 */
import sharp from "sharp";

/** 高さに対する、頭のてっぺんと靴の底の位置 */
export const HEAD_AT = 18 / 286;
export const FOOT_AT = 272 / 286;

const LINE = 170; // 線・髪・靴の濃さ
const INK = 225; // 薄い塗りまで含めた、描いてある所
const MARGIN = 6;

export interface FigureBox {
  width: number;
  height: number;
  /** 頭のてっぺん (上げた手は数えない) と靴の底 */
  head: number;
  foot: number;
  /** 頭の左右の中心 */
  headX: number;
  /** 描いてある範囲 (上げた手も含む) */
  top: number;
  left: number;
  right: number;
  /** 背景の明るさ */
  paper: number;
}

/** 絵の中の体の位置を測る。白い背景に 1 体と読めなければ null */
export async function measureFigure(image: Buffer): Promise<FigureBox | null> {
  const { data, info } = await sharp(image).flatten({ background: "#fff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels: C } = info;
  const at = (x: number, y: number) => data[(y * W + x) * C];
  const corners = [[4, 4], [W - 5, 4], [4, H - 5], [W - 5, H - 5]].map(([x, y]) => at(x, y));
  const paper = Math.min(...corners);
  if (paper < 240) return null;

  const columns = new Array<number>(W).fill(0);
  let top = -1, foot = -1, left = W, right = -1, total = 0;
  for (let y = 0; y < H; y++) {
    let lines = 0;
    for (let x = 0; x < W; x++) {
      const v = at(x, y);
      if (v < LINE) lines++;
      if (v >= INK) continue;
      columns[x]++;
      total++;
      if (x < left) left = x;
      if (x > right) right = x;
    }
    if (lines >= 3) {
      if (top < 0) top = y;
      foot = y;
    }
  }
  if (top < 0 || total === 0) return null;

  // 体の中心 = 描いてある画素の、左右の真ん中。頭はその近くの列だけで探すので、横や斜めに上げた手は数えない
  let bodyX = 0;
  for (let sum = 0; bodyX < W && sum < total / 2; bodyX++) sum += columns[bodyX];
  const near = (part: number): [number, number] => [Math.max(0, Math.round(bodyX - W * part)), Math.min(W, Math.round(bodyX + W * part))];
  const [a, b] = near(0.12);
  let head = top;
  for (; head < foot; head++) {
    let n = 0;
    for (let x = a; x < b; x++) if (at(x, head) < LINE) n++;
    if (n >= 3) break;
  }
  const [c, d] = near(0.16);
  let l = W, r = -1;
  for (let y = head; y < Math.min(foot, head + H * 0.07); y++)
    for (let x = c; x < d; x++)
      if (at(x, y) < LINE) {
        l = Math.min(l, x);
        r = Math.max(r, x);
      }
  if (r < 0) return null;
  return { width: W, height: H, head, foot, headX: Math.round((l + r) / 2), top, left, right, paper };
}

/** 大きさは変えずに、頭と足元を決まった高さに、頭を左右の中央に置く。背景は白にする */
export async function alignFigure(image: Buffer): Promise<Buffer> {
  try {
    const m = await measureFigure(image);
    if (!m) return image;
    const { width: W, height: H } = m;
    const foot = Math.round(H * FOOT_AT);
    const wanted = (foot - Math.round(H * HEAD_AT)) / (m.foot - m.head);
    // 広げた腕と上げた手がはみ出すときは、頭を下げてでも全身を入れる
    const scale = Math.min(wanted, (W - MARGIN * 2) / (m.right - m.left + 1), (foot - MARGIN) / (m.foot - m.top + 1));
    if (scale < 0.75 || scale > 1.35) return image;

    const w = Math.round(W * scale), h = Math.round(H * scale);
    const figure = await sharp(image).flatten({ background: "#fff" }).linear(255 / m.paper, 0).resize(w, h).toBuffer();
    const x = Math.min(Math.max(Math.round(W / 2 - m.headX * scale), Math.ceil(MARGIN - m.left * scale)), Math.floor(W - MARGIN - m.right * scale));
    const y = Math.round(foot - m.foot * scale);
    // 大きめの白い台に置いてから切る (はみ出す余白を気にせずに済む)
    const board = await sharp({ create: { width: w + W * 2, height: h + H * 2, channels: 3, background: "#fff" } })
      .composite([{ input: figure, left: W, top: H }])
      .png({ compressionLevel: 1 })
      .toBuffer();
    return await sharp(board).extract({ left: W - x, top: H - y, width: W, height: H }).png().toBuffer();
  } catch {
    return image;
  }
}
