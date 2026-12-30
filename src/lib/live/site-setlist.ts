/**
 * 記事の「セットリスト」を、公開サイトと同じ並べ方で組む (作業台・記事の詳細に出す下見)。
 *
 * **公開サイト (sekai-nina-site) の `src/utils/live-setlist.ts` の写し。** サイトを直したら、ここにも写し、
 * `SITE_DIR=<sekai-nina-site のパス> pnpm test site-setlist` で同じ結果かを確かめる。
 * 見た目はサイトを写さず、ライブを見返す画面と同じ部品 (`components/live/setlist-block.tsx`) で出す
 */

export interface LiveOutfit {
  id: string;
  order: number;
  name?: string;
  note?: string;
  image?: string;
  /** false なら、絵があっても出さない */
  picture?: boolean;
  /** 絵なしの行の見出し (「アンコール」) */
  scene?: string;
}

export interface LiveInfo {
  performances: { date: string; label?: string; setlist?: SetlistItem[]; setlist_source?: { label: string; url?: string } }[];
  outfits: LiveOutfit[];
}

const hasPicture = (o: LiveOutfit): o is LiveOutfit & { image: string } => !!o.image && o.picture !== false;

/** 「7/15」。同じ日に 2 公演あれば呼び分けを付ける (1 日だけのライブなら呼び分けだけ) */
function showNames(shows: { date: string; label?: string }[]): string[] {
  const dates = new Set(shows.map((p) => p.date));
  return shows.map((p) => {
    const [, m, d] = p.date.split("-");
    const day = `${Number(m)}/${Number(d)}`;
    if (!p.label) return day;
    return dates.size === 1 ? p.label : `${day} ${p.label}`;
  });
}

/** 描いた HTML を、サイトがセットリストを置く所 (最初の h2 の手前) で分ける */
export function splitAtFirstH2(html: string): [string, string] {
  const at = html.search(/<h2[\s>]/);
  return at < 0 ? [html, ""] : [html.slice(0, at), html.slice(at)];
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 記事の設定欄 (`frontmatterExtra`) から、セットリストに使う分を読む。ライブの記事でなければ null */
export function readArticleLive(extra: unknown): LiveInfo | null {
  const live = isObject(extra) ? extra.live : null;
  if (!isObject(live)) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isObject) : []);
  return {
    performances: list(live.performances).map((p) => ({
      ...(p as { date: string }),
      setlist: list(p.setlist).map((s) => ({ ...(s as { title: string }), center: s.center === true, outfit_unsure: s.outfit_unsure === true })),
    })),
    outfits: list(live.outfits) as unknown as LiveOutfit[],
  };
}


export interface SetlistItem {
  title: string;
  /** 「アンコール」「Wアンコール」。無ければ本編 */
  section?: string;
  /** 坂井新奈が出たか。**欄が無ければ分からない** (「出ていない」と見せない) */
  participated?: boolean;
  center: boolean;
  /** 着ていた衣装 (live.outfits[].id) */
  outfit?: string;
  outfit_unsure: boolean;
}

export interface SetSong {
  /** 曲番。2 公演で曲の位置がずれるときは、どちらの番号か決められないので付けない */
  no?: number;
  title: string;
  participated?: boolean;
  center: boolean;
  /** この曲の衣装に自信がない */
  unsure: boolean;
  /** 一部の公演だけのときの「7/15のみ」「この日だけ」 */
  when?: string;
}

export interface SetBlock {
  section?: string;
  /** 絵を出す衣装。`no` は絵を出す衣装だけで 1 から数えた番号、`again` は前に出た衣装に戻ったところ */
  picture?: { outfit: LiveOutfit & { image: string }; no: number; again: boolean };
  /** 絵を出さない衣装の見出し (セトリの区切りがあればそちらを使う) */
  scene?: string;
  /** 絵を出さない衣装の名前 */
  names: { name: string; when?: string }[];
  /** 出たが、衣装がまだ分からない曲のまとまり */
  outfitUnknown: boolean;
  songs: SetSong[];
}

export interface SetCount {
  name: string;
  total: number;
  sung: number;
  unknown: number;
}

export interface SetView {
  name: string;
  counts: SetCount[];
  blocks: SetBlock[];
  sources: { name: string; label: string; url?: string }[];
  /** セトリがまだ無い公演 */
  missing: string[];
}

export interface Setlist {
  /** 公演ごとに切り替えるか。false なら views は 1 つ */
  switchable: boolean;
  views: SetView[];
}

/** 1 本にまとめる公演の数の上限。3 公演からは日付だらけになるので切り替えにする */
const MERGE_MAX = 2;

interface Row {
  item: SetlistItem;
  /** まとまりの鍵。出ていない曲は null (着替えの区切りにしない) */
  group: string | null;
  /** 歌った公演 → その公演の中の位置と衣装 */
  at: Map<number, { index: number; outfit?: string }>;
}

const titleKey = (item: SetlistItem) => `${item.section ?? ""}\n${item.title.normalize("NFKC").trim()}`;

/** 2 公演の曲の列を 1 本に (最長共通部分列)。片方だけの曲は、同じ場所なら先の公演の曲が先 */
function mergeShows(a: Row[], b: Row[]): Row[] {
  const same = (x: Row, y: Row) =>
    titleKey(x.item) === titleKey(y.item) && x.item.participated === y.item.participated && x.item.center === y.item.center && x.group === y.group;
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i][j] = same(a[i], b[j]) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
    }
  }
  const out: Row[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(a[i], b[j])) {
      const item = { ...a[i].item, outfit_unsure: a[i].item.outfit_unsure || b[j].item.outfit_unsure };
      out.push({ ...a[i], item, at: new Map([...a[i].at, ...b[j].at]) });
      i += 1;
      j += 1;
    } else if (j >= b.length || (i < a.length && best[i + 1][j] >= best[i][j + 1])) {
      out.push(a[i++]);
    } else {
      out.push(b[j++]);
    }
  }
  return out;
}

export function buildSetlist(live: LiveInfo | undefined): Setlist | undefined {
  const shows = live?.performances ?? [];
  if (!live || !shows.some((p) => p.setlist?.length)) return undefined;

  const outfits = [...live.outfits].sort((a, b) => a.order - b.order);
  const byId = new Map(outfits.map((o) => [o.id, o]));
  const pictured = outfits.filter(hasPicture);
  const names = showNames(shows);

  const groupOf = (item: SetlistItem): string | null => {
    if (item.participated === false || outfits.length === 0) return null;
    const outfit = item.outfit ? byId.get(item.outfit) : undefined;
    // 出たかどうかも分からない曲は、衣装の区切りにもしない
    if (!outfit) return item.participated ? "unknown" : null;
    // 絵を出さない衣装は、日によって違っても (T シャツの色など) 1 つのまとまりにする
    return hasPicture(outfit) ? `picture ${outfit.id}` : `text ${outfit.scene ?? ""}`;
  };
  const rowsOf = shows.map((p, show) =>
    (p.setlist ?? []).map((item, index): Row => ({ item, group: groupOf(item), at: new Map([[show, { index, outfit: item.outfit }]]) })),
  );
  // その区切りでその曲をやった公演の数 (「のみ」と書いてよいか)
  const sungIn = (row: Row) => rowsOf.filter((rows) => rows.some((r) => titleKey(r.item) === titleKey(row.item))).length;

  const view = (name: string, own: number[], rows: Row[]): SetView => {
    const withSetlist = own.filter((k) => rowsOf[k].length > 0);
    const aligned = rows.every((r) => new Set([...r.at.values()].map((v) => v.index)).size === 1);
    const whenOf = (row: Row): string | undefined => {
      if (own.length === 1) {
        if (shows.length < 2 || sungIn(row) > 1) return undefined;
        return shows.filter((p) => p.date === shows[own[0]].date).length > 1 ? "この公演だけ" : "この日だけ";
      }
      if (row.at.size === withSetlist.length) return undefined;
      return [...row.at.keys()].map((k) => names[k]).join("・") + (sungIn(row) === row.at.size ? "のみ" : "");
    };

    const groups: { section?: string; group: string | null; rows: Row[] }[] = [];
    for (const row of rows) {
      const last = groups[groups.length - 1];
      if (last && last.section === row.item.section && (row.group === null || last.group === null || last.group === row.group)) {
        last.rows.push(row);
        last.group ??= row.group;
      } else {
        groups.push({ section: row.item.section, group: row.group, rows: [row] });
      }
    }

    const seen = new Set<string>();
    const blocks = groups.map(({ section, group, rows: inGroup }): SetBlock => {
      const worn = [...new Set(inGroup.flatMap((r) => (r.group === null ? [] : [...r.at.values()].map((v) => v.outfit))))]
        .flatMap((id) => (id && byId.has(id) ? [byId.get(id)!] : []));
      const first = worn[0];
      const picture = group?.startsWith("picture") && first && hasPicture(first)
        ? { outfit: first, no: pictured.indexOf(first) + 1, again: seen.has(first.id) }
        : undefined;
      if (picture) seen.add(first.id);
      return {
        section,
        picture,
        scene: picture ? undefined : first?.scene,
        names: picture ? [] : worn.flatMap((o) => {
          const on = withSetlist.filter((k) => inGroup.some((r) => r.at.get(k)?.outfit === o.id));
          return o.name ? [{ name: o.name, ...(on.length < withSetlist.length ? { when: on.map((k) => names[k]).join("・") } : {}) }] : [];
        }),
        outfitUnknown: group === "unknown",
        songs: inGroup.map((r) => ({
          no: aligned ? [...r.at.values()][0].index + 1 : undefined,
          title: r.item.title,
          participated: r.item.participated,
          center: r.item.center,
          unsure: r.item.outfit_unsure && r.group !== null && r.group !== "unknown",
          when: whenOf(r),
        })),
      };
    });

    return {
      name,
      counts: withSetlist.map((k) => ({
        name: names[k],
        total: rowsOf[k].length,
        sung: rowsOf[k].filter((r) => r.item.participated).length,
        unknown: rowsOf[k].filter((r) => r.item.participated === undefined).length,
      })),
      blocks,
      sources: withSetlist.flatMap((k) => (shows[k].setlist_source ? [{ name: names[k], ...shows[k].setlist_source! }] : [])),
      missing: own.filter((k) => rowsOf[k].length === 0).map((k) => names[k]),
    };
  };

  const all = shows.map((_, k) => k);
  if (shows.length > MERGE_MAX) return { switchable: true, views: all.map((k) => view(names[k], [k], rowsOf[k])) };
  return { switchable: false, views: [view("", all, rowsOf.length === 2 ? mergeShows(rowsOf[0], rowsOf[1]) : rowsOf[0])] };
}

/** 「19曲のうち16曲」。分からない曲があれば、出た曲の数が少なく見えないように添える */
const countText = (c: SetCount) =>
  (c.sung === c.total ? `全${c.total}曲` : `${c.total}曲のうち${c.sung}曲`) + (c.unknown > 0 ? `（未確認${c.unknown}曲）` : "");

/** 出た曲の数の言い方。公演ごとの切れ目で折り返せるように分けて返す */
export function countParts(counts: SetCount[]): string[] {
  const texts = counts.map(countText);
  if (counts.length < 2) return texts;
  if (new Set(texts).size === 1) return [`${counts[0].name.includes("/") ? "両日とも" : "両公演とも"}${texts[0]}`];
  return counts.map((c, i) => `${c.name}は${texts[i]}`);
}
