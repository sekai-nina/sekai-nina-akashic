import { deleteAssetsOp, editAssetOp, recognizeOp, setClassificationOp, setNinaOp } from "./assets";
import { deleteClipsOp, editClipNoteOp, listClipsOp, moveClipsOp } from "./clips";
import { hideArticleOp, listPushOp, pushArticlesOp } from "./article";
import { setHitokotoOp } from "./article-hitokoto";
import { reviewArticleOp } from "./article-review";
import { addSourcesOp, removeSourcesOp } from "./article-sources";
import { changeTweetOp, listTweetsOp } from "./article-tweets";
import type { Op } from "./define";
import { addLinkOp, deleteDossierOp, editDossierOp, reorderDossierOp, setDossierClassificationOp, shareDossierOp } from "./dossiers";
import { addWordOp, deleteWordOp, editPublishedWordOp, editWordOp, publishWordOp, searchWords } from "./dictionary";
import { chooseExamplesOp, listWordCandidatesOp, readWordOp, setCandidatesOp, shapeWordOp } from "./dictionary-more";
import { editAliasesOp, setCertaintyOp, unlinkPlaceOp } from "./places-more";
import { deletePlaceOp, editPlaceOp, linkPlaceOp, registerPlaceOp, searchMapOp, searchPlacesOp } from "./places";
import { listDossiers, readArticle, readAsset, readCaptions, readDossier, searchAssets, searchCaptions } from "./read";
import { deleteAnnouncementOp, listAnnouncementsOp, publishAnnouncementOp, saveAnnouncementOp } from "./announcements";
import { deleteAnniversaryOp, listAnniversariesOp, saveAnniversaryOp } from "./anniversaries";
import { changeFoodOp, listDiscoveriesOp, retryDiscoveryOp, reviewDiscoveryOp } from "./discoveries";
import { cutScenesOp, listSceneVideosOp, readScenesOp, setSceneAbsentOp } from "./scenes";
import { composeArticleOp, deleteEventOp } from "./events";
import { readLivesOp, saveLiveOp, setSetlistOp } from "./lives";
import { readMeetGreetsOp, saveMeetGreetOp } from "./meetgreets";
import { addListRowOp, readProgressOp, setProgressOp, startQuoteOp } from "./progress";
import { readCollectedOp, setCollectedOp } from "./collected";
import { changeWatchOp, excludeUsersOp, readMentionsOp, runMentionsOp } from "./mentions";
import { deleteReportsOp, fetchReportsOp, pickReportsOp, readReportsOp, renameReportsOp } from "./reports";
import { editSongOp, mergeSongsOp, readSongsOp } from "./songs";
import { editTestimonialOp, readTestimonialsOp, reviewTestimonialsOp } from "./testimonials";
import { rebuildSiteOp } from "./site";
import { addTagsOp, removeTagsOp } from "./tags";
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
  editDossierOp,
  addLinkOp,
  reorderDossierOp,
  shareDossierOp,
  setDossierClassificationOp,
  deleteDossierOp,
  createClipOp,
  listClipsOp,
  moveClipsOp,
  editClipNoteOp,
  deleteClipsOp,
  addTagsOp,
  removeTagsOp,
  editAssetOp,
  setNinaOp,
  recognizeOp,
  setClassificationOp,
  deleteAssetsOp,
  searchWords,
  addWordOp,
  editWordOp,
  editPublishedWordOp,
  publishWordOp,
  deleteWordOp,
  searchPlacesOp,
  searchMapOp,
  registerPlaceOp,
  linkPlaceOp,
  editPlaceOp,
  deletePlaceOp,
  listPushOp,
  pushArticlesOp,
  hideArticleOp,
  reviewArticleOp,
  setHitokotoOp,
  addSourcesOp,
  removeSourcesOp,
  listTweetsOp,
  changeTweetOp,
  listDiscoveriesOp,
  reviewDiscoveryOp,
  changeFoodOp,
  listAnnouncementsOp,
  saveAnnouncementOp,
  publishAnnouncementOp,
  deleteAnnouncementOp,
  listAnniversariesOp,
  saveAnniversaryOp,
  deleteAnniversaryOp,
  rebuildSiteOp,
  // ここから下は、その話のときだけ渡す道具 (`area`)
  listSceneVideosOp,
  readScenesOp,
  cutScenesOp,
  setSceneAbsentOp,
  editAliasesOp,
  unlinkPlaceOp,
  setCertaintyOp,
  readWordOp,
  listWordCandidatesOp,
  setCandidatesOp,
  chooseExamplesOp,
  shapeWordOp,
  readMeetGreetsOp,
  saveMeetGreetOp,
  readLivesOp,
  saveLiveOp,
  setSetlistOp,
  composeArticleOp,
  deleteEventOp,
  readProgressOp,
  setProgressOp,
  startQuoteOp,
  addListRowOp,
  readReportsOp,
  pickReportsOp,
  renameReportsOp,
  fetchReportsOp,
  deleteReportsOp,
  readMentionsOp,
  changeWatchOp,
  excludeUsersOp,
  runMentionsOp,
  readSongsOp,
  editSongOp,
  mergeSongsOp,
  readTestimonialsOp,
  editTestimonialOp,
  reviewTestimonialsOp,
  readCollectedOp,
  setCollectedOp,
  retryDiscoveryOp,
];

export function findOp(name: string): Op | undefined {
  return OPS.find((o) => o.name === name);
}
