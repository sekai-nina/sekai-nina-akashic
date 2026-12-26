import type { Op } from "./define";
import { listDossiers, readArticle, readAsset, readCaptions, readDossier, searchAssets, searchCaptions } from "./read";
import { addAssetsOp, createClipOp, createDossierOp, removeAssetsOp } from "./write";

/**
 * ふぃたんに渡している操作の一覧。**ここに無いものは、頼まれても動かない。**
 * 書き込む画面の操作・API を増やしたら、`coverage.ts` にどう扱うかを必ず書く (書かないとテストが落ちる)。
 */
export const OPS: readonly Op[] = [
  searchAssets,
  searchCaptions,
  readCaptions,
  readAsset,
  listDossiers,
  readDossier,
  readArticle,
  createDossierOp,
  addAssetsOp,
  removeAssetsOp,
  createClipOp,
];

export function findOp(name: string): Op | undefined {
  return OPS.find((o) => o.name === name);
}
