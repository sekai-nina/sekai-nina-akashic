import sharp from "sharp";
import { deleteFromR2, uploadToR2 } from "@/lib/r2";
import { smallSketch } from "./sketch-small";

/** 候補の一覧は PC で 1 枚 600px 弱まで。線がつぶれず、選ぶのに足りる大きさ */
const SMALL_SIDE = 960;

export function makeSmallSketch(png: Buffer): Promise<Buffer> {
  return sharp(png)
    .resize(SMALL_SIDE, SMALL_SIDE, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .webp({ quality: 86, smartSubsample: true })
    .toBuffer();
}

/**
 * スケッチの原本 (PNG) と小さい版を R2 に置く。
 * 小さい版が作れなくても止めない (画面は原本を読む。`SketchImage`)
 */
export async function uploadSketch(key: string, png: Buffer): Promise<void> {
  // 原本が置けてから。逆だと、原本に失敗したとき、誰も参照しない小さい版だけが公開の置き場に残る
  await uploadToR2(key, png, "image/png");
  const small = smallSketch(key);
  if (!small) return;
  try {
    await uploadToR2(small, await makeSmallSketch(png), "image/webp");
  } catch (e) {
    console.error("[sketch] 小さい版を置けませんでした", key, e);
  }
}

/** 候補に足せなかったスケッチを、小さい版ごと消す */
export async function deleteSketch(key: string): Promise<void> {
  const small = smallSketch(key);
  await Promise.all([key, ...(small ? [small] : [])].map(deleteFromR2));
}
