/**
 * 画面から呼ぶ操作 (Server Action) と書き込む API の全部を、ふぃたんにどう扱わせるかの表。
 *
 * **新しい操作を足したら、ここに 1 行足さないとテストが落ちる** (`coverage.test.ts`)。渡し忘れと、
 * 危ない操作が勝手に渡ることの両方を防ぐ。分け方は docs/fitan-pane-design.md の 3:
 *
 * - `op`      … 渡している。値は `OPS` の操作の名前
 * - `read`    … 変えない操作 (読む・見積もる)。渡すなら読む道具として足す
 * - `undo`    … すぐ戻せる変更。まだ渡していない
 * - `confirm` … 戻しにくい・外に出る・お金がかかる。まだ渡していない。渡すなら確認カードにする
 * - `never`   … 渡さない。画面で人がする (権限・機密・「確認済み」・目で見て決める作業)
 * - `machine` … bot・cron・外部のしくみのための API。人の操作ではないので渡さない
 *
 * 迷ったら `confirm` か `never`。キーは `src/` からのパスで、名前は空白で区切る。
 */
export type Treatment = "read" | "undo" | "confirm" | "never" | "machine";

export interface FileCoverage extends Partial<Record<Treatment, string>> {
  op?: Record<string, string>;
}

const MACHINE_POST: FileCoverage = { machine: "POST" };

export const COVERAGE: Record<string, FileCoverage> = {
  // --- 素材 ---
  "lib/actions.ts": {
    // 聖地の公開範囲 (サイトに出すか) は渡さない。place.create は internal だけで作り、place.edit は触らない
    op: {
      addEntityToAsset: "asset.addTags",
      removeEntityFromAsset: "asset.removeTags",
      // 画面の編集は 1 つの操作だが、機密 (asset.setClassification) は確認カードに分けてある
      updateAsset: "asset.edit",
      deleteAsset: "asset.delete",
      createPlaceAction: "place.create",
      updatePlaceAction: "place.edit",
      deletePlaceAction: "place.delete",
      // 別名を渡すのは聖地だけ。人・タグの別名は、素材の紐づけと検索の全体に効くので画面でする
      updateEntityAliases: "place.aliases",
      addEntityAlias: "place.aliases",
      removeEntityAlias: "place.aliases",
      updateTestimonialCategory: "testimonial.edit",
      updateTestimonialTrait: "testimonial.edit",
      reviewTestimonial: "testimonial.review",
    },
    read: "materialTextsAction materialCardsAction",
    undo:
      "createAsset quickCreateAsset updateAssetStatus addAssetRelation removeAssetRelation " +
      "addAssetText updateAssetText addSourceRecord addAnnotation updateEntityTagGroup",
    confirm: "deleteAssetText deleteSourceRecord deleteAnnotation",
    never: "createUser updateUser deleteUser createInvitationAction deleteInvitationAction",
  },
  "app/(main)/assets/[id]/nina-appearance-actions.ts": { op: { setAssetNinaAppearance: "asset.setNina", markUncheckedChildrenAbsent: "asset.setNina" } },
  "app/(main)/assets/[id]/ocr-actions.ts": { op: { ocrAsset: "asset.recognize", requestChildrenOcrAction: "asset.recognize" } },
  "app/(main)/assets/[id]/transcribe-actions.ts": { op: { transcribeAsset: "asset.recognize" } },
  "app/(main)/assets/[id]/watch-group-actions.ts": { op: { setAssetWatchGroup: "asset.addTags" } },
  "app/(main)/gallery/actions.ts": { op: { markGalleryNinaAbsent: "asset.setNina", undoGalleryNinaAbsent: "asset.setNina", setGalleryClipNinaAbsent: "scene.setAbsent" } },
  "app/(main)/video-scenes/actions.ts": { op: { generateVideoScenes: "scene.cut", exportVideoScene: "scene.cut" } },
  "app/(main)/faces/actions.ts": { never: "submitFaceReview submitFaceReviewAndNext" },
  "app/api/quick-create/route.ts": { undo: "POST" },
  "app/api/upload/route.ts": { never: "POST" },

  // --- クリップ・企画 ---
  "app/(main)/clips/actions.ts": {
    op: { createClipAction: "clip.create", createMessageClipAction: "clip.create", moveClipsAction: "clip.move", updateClipNoteAction: "clip.editNote", deleteClipsAction: "clip.delete" },
    // 動画を見ている画面で、時刻を直す
    undo: "updateMediaClipAction",
  },
  "app/(main)/dossiers/actions.ts": {
    op: {
      createDossierAction: "dossier.create",
      createDossierWithAssetAction: "dossier.create",
      addAssetToDossierAction: "dossier.addAssets",
      removeAssetFromDossierAction: "dossier.removeAssets",
      addPlaceCandidateAction: "place.link",
      adoptAssetPlaceAction: "place.link",
      updatePlaceCandidateAction: "place.certainty",
      removePlaceCandidateAction: "place.unlink",
      // 画面では 1 つの操作だが、共有 (dossier.setSharing) と機密 (dossier.setClassification) は分けてある
      updateDossierMetaAction: "dossier.edit",
      addExternalLinkAction: "dossier.addLink",
      reorderItemsAction: "dossier.reorder",
      deleteDossierAction: "dossier.delete",
    },
    read: "listAssetDossiersAction",
    undo: "updateItemAction removeItemAction",
    confirm: "promotePlaceCandidateAction",
    never: "updateCandidatePlaceClassificationAction",
  },
  "app/(main)/dossiers/[id]/article/actions.ts": {
    read: "previewDossierArticleAction previewDossierDraftAction",
    undo: "setTemplateAction restoreDossierExclusionsAction",
    confirm: "saveDossierArticleAction proposeMergeAction saveMergeAction",
  },
  // 人が白紙に書いた本文から、非公開の記事と企画を作る。ふぃたんは本文への提案で書く
  "app/(main)/studio/new/actions.ts": { confirm: "startArticleAction" },
  "app/(main)/studio/[dossierId]/actions.ts": {
    read:
      "studioSearchAction studioClipsAction studioCandidatesAction studioQuotesAction studioReportsAction studioNextBlogAction " +
      "studioWatchAction studioWatchNotesAction",
    undo: "studioSkipMaterialAction studioAddExcerptAction studioAddWatchNoteAction studioUpdateWatchNoteAction studioRemoveWatchNoteAction studioImportWatchNotesAction",
    confirm: "studioAssistAction",
  },
  "app/(main)/quotes/actions.ts": { undo: "setQuoteSelectionsAction" },
  "app/(main)/look-back/material-actions.ts": { op: { setMaterialClipProgressAction: "progress.set" }, undo: "setVideoClipProgressAction" },
  // 観点の名前はオーナーが決め、「今の観点」は端末ごと。印の付け外し (progress.set) は「記事の素材」だけを渡している
  "app/(main)/look-back/viewpoint-actions.ts": { never: "chooseViewpointAction createViewpointAction renameViewpointAction archiveViewpointAction" },
  // 本人が読んだときに画面が付ける記録
  "app/api/look-back/read/route.ts": { never: "POST" },
  // 読む・見る画面の保存。中身はクリップ・進捗の Server Action と同じ関数で、頼む入口はそちらの操作
  "app/api/look-back/write/route.ts": { never: "POST" },
  "app/(main)/progress/show-actions.ts": { op: { setShowProgressAction: "progress.set", addShowListRowAction: "progress.listRow" } },
  "app/(main)/progress/blog/actions.ts": { op: { startBlogQuoteAction: "progress.quote", setBlogQuoteExcludedAction: "progress.set" } },

  // --- 記事 ---
  "app/(main)/articles/actions.ts": {
    op: {
      setSiteVisibilityAction: "article.hide",
      addAssetToArticleAction: "article.addSources",
      removeArticleSourceAction: "article.removeSources",
      removeUnreferencedSourcesAction: "article.removeSources",
    },
    read: "reviewArticleImagesAction",
    undo: "addWebSourceToArticleAction ensureArticleDossierAction",
    // 反映済みにする = サイトに出すと決める操作。本文を見ながら人がする
    never: "applyArticleSourceAction",
  },
  // updateArticleAction は公開の設定と本文も変えられるので渡さない。「確認済み」の印だけは article.review (確認カード) に分けて渡している
  "app/(main)/articles/[shortId]/edit/actions.ts": {
    read: "previewArticleAction getSourceContentAction getArticlePeekAction",
    // 保存はしない。ひとことの保存は updateArticleAction の中で、ふぃたんには article.setHitokoto だけを渡す
    op: { suggestHitokotoAction: "article.setHitokoto" },
    never: "updateArticleAction",
  },
  // 誰でも見られる所に画像を置く。何をサイトに出すかは、人が選んで入れる
  "app/(main)/articles/[shortId]/edit/image-actions.ts": { read: "imageChoicesAction", never: "placeAssetImageAction" },
  "app/api/articles/images/route.ts": { never: "POST" },
  "app/(main)/articles/push/actions.ts": { op: { pushArticlesAction: "article.push" } },
  "app/(main)/articles/tweets/actions.ts": { op: { updateTweetTextAction: "tweet.change", cancelTweetAction: "tweet.change", requeueTweetAction: "tweet.change" } },

  // --- サイトに出るもの ---
  "app/(main)/dictionary/actions.ts": {
    read: "searchVideoCaptionsAction previewTermAction",
    // saveEntryAction はサイトに出す・下げるも兼ねる。ふぃたんでは dictionary.edit (出ていないもの) / editPublished / publish に分けてある
    op: { addTermAction: "dictionary.add", adoptCandidateAction: "dictionary.add", saveEntryAction: "dictionary.edit", deleteEntryAction: "dictionary.delete", setCandidateStatusAction: "dictionary.setCandidates", toggleExampleAction: "dictionary.examples", addManualExampleAction: "dictionary.examples", removeExampleAction: "dictionary.examples", placeExampleAction: "dictionary.examples" },
    // 数え直しは、数え方を変えたときと毎日の cron が自動でする
    undo: "recountEntryAction",
  },
  "app/(main)/discoveries/actions.ts": {
    op: {
      saveBlogAction: "discovery.review",
      rejectBlogAction: "discovery.review",
      restoreRejectedBlogAction: "discovery.review",
      setFoodCategoryAction: "discovery.changeFood",
      renameFoodAction: "discovery.changeFood",
      rebuildSiteAction: "site.rebuild",
      retryGivenUpAction: "discovery.retry",
    },
    // アイコンは OpenAI の画像生成 (費用がかかり、出来は目で見て決める)
    confirm: "regenerateFoodIconAction",
  },
  "app/(main)/announcements/actions.ts": {
    // updateAnnouncementAction は公開・下書きに戻すも兼ねる。ふぃたんでは announcement.save / publish に分けてある
    op: { createAnnouncementAction: "announcement.save", updateAnnouncementAction: "announcement.save", deleteAnnouncementAction: "announcement.delete" },
  },
  "app/(main)/anniversaries/actions.ts": {
    op: { createAnniversaryAction: "anniversary.save", updateAnniversaryAction: "anniversary.save", deleteAnniversaryAction: "anniversary.delete" },
  },
  "app/(main)/songs/actions.ts": { op: { updateSongAction: "song.edit", mergeSongsAction: "song.merge" } },

  // --- ライブ・ミーグリ ---
  "app/(main)/lives/actions.ts": {
    op: {
      createLiveAction: "live.save", updateLiveAction: "live.save", loadSuSetlistAction: "live.setlist", replacePerformanceSetlistAction: "live.setlist",
      applyMaterialsAction: "dossier.addAssets", previewArticleAction: "event.article", saveArticleAction: "event.article", deleteLiveAction: "event.delete",
      refetchReportsAction: "repo.fetch",
    },
    undo: "applyExcerptsAction restoreExclusionsAction",
    // 件数だけ数えるのも 1 回約 $0.01 かかる
    confirm: "proposeExcerptsAction countReportsAction",
    // 共通披露曲・追加曲の手入力 (replaceSetlistAction) は、公演ごとのセットリスト (live.setlist) に置き換わっている
    // スケッチは、写真の切り抜きと出来を目で見て決める
    never: "replaceSetlistAction saveSketchCropsAction saveExtraSketchPromptAction selectSketchAction generateSketchAction",
  },
  "app/(main)/meetgreets/actions.ts": {
    op: {
      createMeetGreetAction: "meetgreet.save", updateMeetGreetAction: "meetgreet.save", setMeetGreetPreviewAction: "meetgreet.save", setPreviewsFromAssetAction: "meetgreet.save",
      applyMaterialsAction: "dossier.addAssets", previewArticleAction: "event.article", saveArticleAction: "event.article", deleteMeetGreetAction: "event.delete",
      refetchReportsAction: "repo.fetch",
    },
    undo: "updateReportSearchAction linkReportCollectionAction saveReportPresetAction applyExcerptsAction restoreExclusionsAction linkArticlesAction",
    confirm: "deleteReportPresetAction proposeExcerptsAction importMeetGreetsAction",
    // スケッチは目で見て決める。サイトに出すファンのレポは、人が 1 件ずつ読んで選ぶ
    never: "saveSketchCropsAction saveExtraSketchPromptAction selectSketchAction generateSketchAction setReportFeaturedAction",
  },
  // 映像の衣装のコマは、本人か・どの衣装かを目で見て選ぶ。画像は AI に見せない (docs/live-frames.md)
  "app/(main)/lives/[id]/frames/actions.ts": { never: "setFrameRefsAction removeFrameRefAction rejectFrameAction mergeOutfitAction splitOutfitAction" },
  // 衣装の絵と曲も、コマと絵を目で見て決める (docs/live-outfits.md)
  "app/(main)/lives/[id]/outfits/actions.ts": {
    never: "startOutfitsAction addOutfitAction updateOutfitAction moveOutfitAction deleteOutfitAction saveOutfitSongsAction uncheckOutfitSongsAction generateOutfitSketchAction selectOutfitSketchAction",
  },
  // 曲の頭と終わりは聞いて、一覧の絵は見て決める。動画の保存は、押した端末に入るもの (docs/live-songs.md・docs/live-thumbs.md)
  "app/(main)/lives/[id]/watch/actions.ts": { never: "saveSongClipRangeAction songClipDownloadAction chooseLiveThumbAction" },
  "app/api/lives/[id]/sketch-refs/route.ts": { never: "POST DELETE" },
  "app/api/meetgreets/[id]/sketch-refs/route.ts": { never: "POST DELETE" },
  // 手元のファイルを選ぶ操作なので、画面でする
  "app/api/lives/[id]/sketch-upload/route.ts": { never: "POST" },
  "app/api/meetgreets/[id]/sketch-upload/route.ts": { never: "POST" },

  // --- 集める ---
  "app/(main)/repo/actions.ts": {
    read: "exportCollectionAction",
    op: { setTweetStatusAction: "repo.pick", bulkSetStatusAction: "repo.pick", renameCollectionAction: "repo.rename", createCollectionAction: "repo.fetch", fetchCollectionAction: "repo.fetch", deleteCollectionAction: "repo.delete" },
  },
  "app/(main)/mentions/actions.ts": {
    op: { createWatchAction: "mention.watch", updateWatchAction: "mention.watch", deleteWatchAction: "mention.watch", setExcludedUsernamesAction: "mention.exclude", runNowAction: "mention.run", backfillAction: "mention.run" },
  },
  "app/(main)/coverage/actions.ts": {
    op: { setCollectedUntilAction: "collected.set" },
    // 何を素材と数えるかの規則まで変えるので、画面でする
    never: "createDataSourceAction updateDataSourceAction",
  },

  // --- 分析・運用・管理 ---
  "app/(main)/analysis/actions.ts": { read: "analyzeWords analyzeVolume" },
  "app/(main)/status/actions.ts": { confirm: "evaluateNowAction testNotificationAction" },
  "app/(main)/costs/actions.ts": { never: "addCreditSnapshotAction ingestCostsNowAction" },
  "app/(main)/admin/ai/actions.ts": { never: "toggleAi" },
  "app/(main)/admin/discord/actions.ts": { never: "startOtpAction finishOtpAction stopAction resumeAction" },
  "app/(main)/admin/article-prompts/actions.ts": { never: "saveArticlePrompt resetArticlePrompt" },
  "app/(main)/admin/sketch/actions.ts": { never: "saveSketchPrompt resetSketchPrompt pickStyleReference resetStyleReference" },
  "app/(main)/admin/tiktok/actions.ts": {
    never: "addTiktokTargetAction toggleTiktokTargetAction deleteTiktokTargetAction requeueTiktokVideoAction requeueFailedTiktokVideosAction",
  },
  "app/(main)/admin/insta/actions.ts": {
    never: "addInstaTargetAction toggleInstaTargetAction deleteInstaTargetAction setInstaAccountAction createInstaJobAction tickInstaJobsAction",
  },
  "app/api/admin/sketch-style-reference/route.ts": { never: "POST" },
  "app/api/auth/register/route.ts": { never: "POST" },

  // --- ふぃたんのペーン自身。「元に戻す」と確認カードは人だけが押す ---
  "app/api/fitan/chat/route.ts": { never: "POST" },
  "app/api/fitan/confirm/route.ts": { never: "POST" },
  "app/api/fitan/proposal/route.ts": { never: "POST" },
  "app/api/fitan/stop/route.ts": { never: "POST" },
  "app/api/fitan/undo/route.ts": { never: "POST" },

  // --- API キーで呼ぶもの (bot・ワーカー・Discord のふぃたん)。ペーンは同じ中身を操作の一覧から呼ぶ ---
  "app/api/mcp/route.ts": MACHINE_POST,
  "app/api/v1/ai-questions/route.ts": MACHINE_POST,
  "app/api/v1/anniversaries/[id]/route.ts": { machine: "PATCH DELETE" },
  "app/api/v1/anniversaries/route.ts": MACHINE_POST,
  "app/api/v1/announcements/[id]/route.ts": { machine: "PATCH DELETE" },
  "app/api/v1/announcements/route.ts": MACHINE_POST,
  "app/api/v1/articles/[shortId]/append/route.ts": MACHINE_POST,
  "app/api/v1/articles/[shortId]/push/route.ts": MACHINE_POST,
  "app/api/v1/articles/[shortId]/route.ts": { machine: "PATCH" },
  "app/api/v1/articles/[shortId]/sources/[sourceId]/apply/route.ts": MACHINE_POST,
  "app/api/v1/articles/[shortId]/sources/route.ts": MACHINE_POST,
  "app/api/v1/articles/route.ts": MACHINE_POST,
  "app/api/v1/assets/[id]/nina-appearance/route.ts": { machine: "PUT" },
  "app/api/v1/assets/[id]/relations/[relationId]/route.ts": { machine: "DELETE" },
  "app/api/v1/assets/[id]/relations/route.ts": MACHINE_POST,
  "app/api/v1/assets/[id]/revisions/route.ts": MACHINE_POST,
  "app/api/v1/assets/[id]/blog-version/route.ts": MACHINE_POST,
  "app/api/v1/assets/[id]/route.ts": { machine: "PATCH DELETE" },
  "app/api/v1/assets/[id]/thumbnail/route.ts": MACHINE_POST,
  "app/api/v1/assets/batch/route.ts": MACHINE_POST,
  "app/api/v1/assets/lookup/route.ts": MACHINE_POST,
  "app/api/v1/assets/route.ts": MACHINE_POST,
  "app/api/v1/captions/youtube/route.ts": MACHINE_POST,
  "app/api/v1/clips/route.ts": MACHINE_POST,
  "app/api/v1/coverage/checks/bulk/route.ts": MACHINE_POST,
  "app/api/v1/coverage/checks/route.ts": { machine: "PUT" },
  "app/api/v1/coverage/route.ts": { machine: "PUT" },
  "app/api/v1/datasources/[id]/route.ts": { machine: "PATCH" },
  "app/api/v1/datasources/route.ts": MACHINE_POST,
  "app/api/v1/dossiers/[id]/article/route.ts": MACHINE_POST,
  "app/api/v1/dossiers/[id]/external-image/route.ts": MACHINE_POST,
  "app/api/v1/entities/route.ts": MACHINE_POST,
  "app/api/v1/faces/assets/[id]/route.ts": { machine: "PUT" },
  "app/api/v1/faces/reviews/route.ts": MACHINE_POST,
  "app/api/v1/fitan/ask/route.ts": MACHINE_POST,
  "app/api/v1/fitan/decide/route.ts": MACHINE_POST,
  "app/api/v1/fitan/detail/route.ts": MACHINE_POST,
  "app/api/v1/fitan/press/route.ts": MACHINE_POST,
  "app/api/v1/insta/account/route.ts": MACHINE_POST,
  "app/api/v1/insta/jobs/[id]/complete/route.ts": MACHINE_POST,
  "app/api/v1/insta/jobs/[id]/error/route.ts": MACHINE_POST,
  "app/api/v1/insta/jobs/[id]/media-urls/route.ts": MACHINE_POST,
  "app/api/v1/insta/jobs/[id]/result/route.ts": MACHINE_POST,
  "app/api/v1/insta/jobs/[id]/start/route.ts": MACHINE_POST,
  "app/api/v1/insta/jobs/[id]/upload-url/route.ts": MACHINE_POST,
  "app/api/v1/insta/jobs/route.ts": MACHINE_POST,
  "app/api/v1/insta/media-urls/route.ts": MACHINE_POST,
  "app/api/v1/jobs/[key]/runs/route.ts": MACHINE_POST,
  "app/api/v1/lenses/[id]/route.ts": { machine: "PATCH" },
  "app/api/v1/lenses/route.ts": MACHINE_POST,
  "app/api/v1/lives/[id]/article/route.ts": MACHINE_POST,
  "app/api/v1/lives/[id]/materials/route.ts": MACHINE_POST,
  "app/api/v1/lives/[id]/performances/[performanceId]/setlist/route.ts": { machine: "PUT" },
  "app/api/v1/lives/[id]/reports/route.ts": MACHINE_POST,
  "app/api/v1/lives/[id]/route.ts": { machine: "PATCH DELETE" },
  "app/api/v1/lives/[id]/setlist/route.ts": { machine: "PUT" },
  "app/api/v1/lives/[id]/sketch/crops/route.ts": MACHINE_POST,
  "app/api/v1/lives/[id]/sketch/route.ts": MACHINE_POST,
  "app/api/v1/lives/[id]/sketch/select/route.ts": MACHINE_POST,
  "app/api/v1/lives/route.ts": MACHINE_POST,
  "app/api/v1/meetgreets/[id]/article/route.ts": MACHINE_POST,
  "app/api/v1/meetgreets/[id]/materials/route.ts": MACHINE_POST,
  "app/api/v1/meetgreets/[id]/reports/route.ts": MACHINE_POST,
  "app/api/v1/meetgreets/[id]/route.ts": { machine: "PATCH" },
  "app/api/v1/meetgreets/[id]/sketch/crops/route.ts": MACHINE_POST,
  "app/api/v1/meetgreets/[id]/sketch/route.ts": MACHINE_POST,
  "app/api/v1/meetgreets/[id]/sketch/select/route.ts": MACHINE_POST,
  "app/api/v1/meetgreets/route.ts": MACHINE_POST,
  "app/api/v1/places/[id]/route.ts": { machine: "PATCH DELETE" },
  "app/api/v1/places/route.ts": MACHINE_POST,
  "app/api/v1/testimonials/extract/route.ts": MACHINE_POST,
  "app/api/v1/testimonials/route.ts": { machine: "PATCH" },
  "app/api/v1/texts/[id]/route.ts": { machine: "PATCH" },
  "app/api/v1/tiktok/targets/[handle]/report/route.ts": MACHINE_POST,
  "app/api/v1/tiktok/targets/[handle]/sightings/route.ts": MACHINE_POST,
  "app/api/v1/tiktok/videos/[videoId]/failed/route.ts": MACHINE_POST,
  "app/api/v1/tiktok/videos/[videoId]/notified/route.ts": MACHINE_POST,
  "app/api/v1/tiktok/videos/[videoId]/register/route.ts": MACHINE_POST,
  "app/api/v1/upload/complete/route.ts": MACHINE_POST,
  "app/api/v1/upload/initiate/route.ts": MACHINE_POST,
  "app/api/v1/upload/route.ts": MACHINE_POST,
  "app/api/v1/usage/route.ts": MACHINE_POST,
  "app/api/v1/video-scenes/tasks/route.ts": MACHINE_POST,
};
