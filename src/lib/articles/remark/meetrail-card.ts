// sekai-nina-site の src/utils/remark-meetrail-card.ts と同じファイル。片方を直したら、もう片方も直す
// (SITE_DIR を付けた site-parity.test.ts が、同じかを見る)。

import type { Paragraph, PhrasingContent, Root, RootContent } from 'mdast';

/** この URL だけをカードにする。下のページ (sellout-table.html など) は普通のリンク・画像のまま */
export const MEETRAIL_URL = /^https:\/\/sekai-nina\.github\.io\/meetrail-site\/?$/;

export const MEETRAIL_APP_STORE_URL = 'https://apps.apple.com/jp/app/id6763825934';
export const MEETRAIL_GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.sekainina.meetgreet';
const SITE_URL = 'https://sekai-nina.github.io/meetrail-site/';

/** App Store の公開画像を縮めたもの (public/meetrail/)。ホーム画面はジャケット写真が写るので使わない */
const SHOTS = [
  ['plan', '計画の画面。メンバーと部ごとに、申し込む枚数を組み立てる'],
  ['soldout', '完売表の画面。完売しそうな枠が色で分かる'],
  ['report', 'レポの画面。メモ・レポ・レターを種類ごとに残す'],
  ['record', '話した時間の画面。メンバー別・シングル別に振り返る'],
];

const link = (href: string, name: string, body: string) =>
  `<a class="meetrail-link" href="${href}" target="_blank" rel="noopener noreferrer" data-umami-event="ミトレルリンク" data-umami-event-source="article-card" data-umami-event-store="${name}">${body}</a>`;

const CARD = `<div class="meetrail-head"><img class="meetrail-icon" src="/meetrail-icon.webp" alt="" width="52" height="52" loading="lazy" /><div><div class="meetrail-name">ミトレル</div><div class="meetrail-lead">世界新奈の運営が開発した<span class="meetrail-nobr">ミーグリ管理</span><span class="meetrail-nobr">アプリ（無料・iOS / Android）</span></div></div></div>
<div class="meetrail-shots">${SHOTS.map(([name, alt]) => `<img src="/meetrail/${name}.webp" alt="${alt}" width="450" height="978" loading="lazy" />`).join('')}</div>
<div class="meetrail-links">${link(MEETRAIL_APP_STORE_URL, 'app-store', '<img src="/app-store-badge-ja.svg" alt="App Store でダウンロード" width="109" height="40" loading="lazy" />')}${link(MEETRAIL_GOOGLE_PLAY_URL, 'google-play', '<img src="/google-play-badge-ja.png" alt="Google Play で手に入れよう" width="136" height="40" loading="lazy" />')}${link(SITE_URL, 'site', '公式サイト →')}</div>`;

/**
 * Remark plugin: 1 行に `![](https://sekai-nina.github.io/meetrail-site/)` だけを書くと、アプリ「ミトレル」の紹介カードにする。
 *
 * - 文のすぐ次の行に書いて同じ段落になっていても、前後の文を段落に分けてカードを間に置く
 * - 文と同じ行にあるもの・リンク (`[ミトレル](…)`) は触らない
 * - 図 (remark-figure-caption) に畳まれる前・改行が break になる前に置く
 *
 * akashic の記事のプレビューも同じファイルを使う。直したら両方にそろえる
 */
export function remarkMeetrailCard() {
  return (tree: Root) => replaceIn(tree as Parent);
}

type Parent = { children: RootContent[] };

function replaceIn(parent: Parent) {
  parent.children = parent.children.flatMap((node): RootContent[] => {
    if (node.type === 'paragraph') return splitAtCards(node);
    if ('children' in node) replaceIn(node as Parent);
    return [node];
  });
}

function splitAtCards(p: Paragraph): RootContent[] {
  // リスト項目の文は、更新箇所の印 (remark-update-diff) の span に包まれている。中を行に分け、文だけを包み直す
  const only = p.children[0] as unknown as { type: string; data?: Paragraph['data']; children: PhrasingContent[] } | undefined;
  const mark = p.children.length === 1 && only?.type === 'updatedMark' ? only : undefined;
  const inline = mark?.children ?? p.children;
  if (!inline.some((c) => c.type === 'image' && MEETRAIL_URL.test(c.url))) return [p];
  // 行ごとに分ける。改行は break か、text の中の \n
  const lines: PhrasingContent[][] = [[]];
  for (const c of inline) {
    if (c.type === 'break') lines.push([]);
    else if (c.type === 'text') {
      c.value.split('\n').forEach((value, i) => {
        if (i > 0) lines.push([]);
        if (value) lines[lines.length - 1].push({ type: 'text', value });
      });
    } else lines[lines.length - 1].push(c);
  }
  if (!lines.some(isCard)) return [p];

  const parts: { card: boolean; lines: PhrasingContent[][] }[] = [];
  for (const line of lines) {
    const last = parts[parts.length - 1];
    if (!isCard(line) && last && !last.card) last.lines.push(line);
    else parts.push({ card: isCard(line), lines: [line] });
  }
  // 「最後の更新で変わったところ」の印を引き継ぐ。飛び先の id は最初の 1 つだけ
  const { id, ...marks } = ((mark ?? p).data?.hProperties ?? {}) as Record<string, unknown>;
  return parts.map((part, i) => {
    const hProperties = i === 0 && id ? { ...marks, id } : marks;
    if (part.card) {
      return {
        type: 'meetrailCard',
        // カードの文字は記事の文ではないので、サイト内検索に入れない
        data: { hName: 'div', hProperties: { ...hProperties, className: ['meetrail-card'], dataPagefindIgnore: '' } },
        children: [{ type: 'html', value: CARD }],
      } as unknown as RootContent;
    }
    const children = part.lines.flatMap((line, j): PhrasingContent[] => (j > 0 ? [{ type: 'text', value: '\n' }, ...line] : line));
    if (mark) return { ...p, children: [{ ...mark, data: { ...mark.data, hProperties }, children }] } as unknown as Paragraph;
    return { type: 'paragraph', children, data: { ...p.data, hProperties } } as Paragraph;
  });
}

/** 画像 1 つだけの行か */
function isCard(line: PhrasingContent[]): boolean {
  const rest = line.filter((c) => !(c.type === 'text' && c.value.trim() === ''));
  return rest.length === 1 && rest[0].type === 'image' && MEETRAIL_URL.test(rest[0].url);
}
