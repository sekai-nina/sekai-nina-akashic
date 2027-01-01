/** 収集元 (`DataSource.key`) → 見返す画面の一覧。前の `/progress/materials/<収集元>` の転送先も兼ねる (next.config.ts から読むので、ほかを import しない) */
export const SOURCE_LISTS: Record<string, string> = {
  blog: "/look-back/blog",
  talk: "/look-back/talk",
  hinaai: "/watch/hinaai",
  ninarimashou: "/watch/hinanari",
  hinachan: "/watch/hinachan",
  official_ch: "/watch/official",
  showroom: "/watch/showroom",
  tiktok: "/watch/tiktok",
  magazine: "/look-back/more/magazine",
  radio: "/look-back/more/radio",
  instagram: "/look-back/more/instagram",
  x_official: "/look-back/more/x_official",
};

/** 前の「進捗」の URL の転送 (2027-01 に「見返す」へ移した)。Next の `redirects` の形 */
export const MOVED_PAGES = [
  { source: "/progress/materials/blog", has: [{ type: "query" as const, key: "author", value: "others" }], destination: "/look-back/blog?who=mention", permanent: false },
  { source: "/progress/materials/talk/:day", destination: "/look-back/talk/day/:day", permanent: false },
  ...Object.entries(SOURCE_LISTS).map(([key, destination]) => ({ source: `/progress/materials/${key}`, destination, permanent: false })),
  { source: "/progress/materials/:rest*", destination: "/look-back", permanent: false },
];
