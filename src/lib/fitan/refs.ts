/**
 * 返事の文に混ぜる印 (純粋関数)。AI は URL も題名も書かず、`[[asset:ID]]` のように ID だけを書く。
 * リンクと題名はサーバーが作るので、文に外の URL を紛れ込ませられない。
 */
export interface Ref {
  type: "asset" | "dossier" | "article" | "web" | "place" | "spot";
  id: string;
  sec: number | null;
}

const MARK = /\[\[(asset|dossier|article|web|place|spot):([A-Za-z0-9_-]{1,40})(?:@(\d{1,6}))?\]\]/g;
const CHOICE = /\[\[choice:([^\[\]\n]{1,60})\]\]/g;
const MAX_REFS = 12;
const MAX_CHOICES = 4;

export function parseReply(raw: string): { text: string; refs: Ref[]; choices: string[] } {
  const refs: Ref[] = [];
  const keys = new Set<string>();
  for (const m of raw.matchAll(MARK)) {
    if (keys.has(m[0]) || refs.length >= MAX_REFS) continue;
    keys.add(m[0]);
    refs.push({ type: m[1] as Ref["type"], id: m[2], sec: m[3] ? Number(m[3]) : null });
  }
  const choices = [...new Set([...raw.matchAll(CHOICE)].map((m) => m[1].trim()).filter(Boolean))].slice(0, MAX_CHOICES);
  return { text: cleanText(raw), refs, choices };
}

function cleanText(raw: string): string {
  return raw
    .replace(/\[\[[^\]]*\]\]/g, "")
    // 印だけの行・箇条書きの残りを消す
    .split("\n")
    .filter((line, i, all) => line.trim() !== "" || (i > 0 && all[i - 1].trim() !== ""))
    .filter((line) => !/^\s*(?:[-・*]|\d+[.)])\s*$/.test(line))
    .join("\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 流している途中の文から、印 (書きかけも) を隠す */
export function hideMarks(partial: string): string {
  const cut = partial.replace(/\[\[[^\]]*\]\]/g, "");
  const open = cut.lastIndexOf("[");
  if (open >= 0 && /^\[(?:$|\[[^\]]*\]?$)/.test(cut.slice(open - (cut[open - 1] === "[" ? 1 : 0)))) {
    return cut.slice(0, open - (cut[open - 1] === "[" ? 1 : 0));
  }
  return cut;
}

/** 画面に出す URL (`example.com/news/123`)。長ければ後ろを切る */
export function shortUrl(url: string, max = 60): string {
  let s = url.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");
  try {
    s = decodeURI(s);
  } catch {
    // 壊れた %.. はそのまま出す
  }
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
