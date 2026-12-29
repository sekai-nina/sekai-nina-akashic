"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ArticleTemplate } from "@prisma/client";
import { GUIDE_ROWS, openRows, pressRow, type GuideEdit, type GuideFacts, type GuideRow, type HumanRow, type MachineRow } from "@/lib/article-workflow/shape-guide";
import { autoPlaceCards, type PlaceCardPlan } from "@/lib/article-workflow/place-cards";
import { cn } from "@/lib/utils";
import { useStudio } from "../studio-context";

const hiddenKey = (dossierId: string, template: ArticleTemplate) => `studio-guide-hidden:${dossierId}:${template}`;

function readHidden(key: string): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * 記事の形の案内。エディタの箱の中、本文の下に並べる (`MarkdownEditor` の `footer`)。
 *
 * **本文の文字ではない。** 編集できる領域 (contenteditable) の外に描くので、保存・控え・プレビュー・公開・ふぃたんに
 * 渡す本文のどれにも入らない。本文の上の文も動かさない。変換中 (IME) は並びを止める
 */
export function ShapeGuide({
  dossierId,
  template,
  body,
  facts,
  onPress,
  disabled = false,
  skipCards = [],
  onSkipCards,
}: {
  dossierId: string;
  template: ArticleTemplate;
  body: string;
  /** Akashic が入れる行の状態。null = 記事がもうある (灰色の行は本文にあるので出さない) */
  facts: GuideFacts | null;
  /** 行を押したとき。null = まだ本文が無い種類 (記事を作ってから書ける) */
  onPress: ((edit: GuideEdit) => void) | null;
  disabled?: boolean;
  /** 「入れない」にした場所のカード (場所の名前) */
  skipCards?: string[];
  onSkipCards?: (next: string[]) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const key = hiddenKey(dossierId, template);
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => setHidden(readHidden(key)), [key]);
  /** 押して書き始めた行 (押す前の本文)。書かずに離れたら、また出す */
  const [pressed, setPressed] = useState<Record<string, string>>({});
  useEffect(() => setPressed({}), [template]);
  const bodyRef = useRef(body);
  bodyRef.current = body;

  // 変換中は、案内の行を増やしも減らしもしない
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    const editor = box.current?.closest<HTMLElement>("[data-editor-box]");
    if (!editor) return;
    const start = () => setComposing(true);
    const end = () => setComposing(false);
    const leave = (e: FocusEvent) => {
      if (editor.contains(e.relatedTarget as Node | null)) return;
      setComposing(false);
      setPressed((p) => Object.fromEntries(Object.entries(p).filter(([, before]) => before.trim() !== bodyRef.current.trim())));
    };
    editor.addEventListener("compositionstart", start);
    editor.addEventListener("compositionend", end);
    editor.addEventListener("focusout", leave);
    return () => {
      editor.removeEventListener("compositionstart", start);
      editor.removeEventListener("compositionend", end);
      editor.removeEventListener("focusout", leave);
    };
  }, []);

  const open = new Set(openRows(template, body).map((r) => r.id));
  const now = GUIDE_ROWS[template].filter((r) => (r.kind === "machine" ? facts !== null : open.has(r.id) && !hidden.includes(r.id) && !(r.id in pressed)));
  const last = useRef<{ template: ArticleTemplate; rows: GuideRow[] }>({ template, rows: now });
  if (!composing || last.current.template !== template) last.current = { template, rows: now };
  const rows = last.current.rows;
  const hiddenOpen = hidden.filter((id) => open.has(id)).length;

  function hide(next: string[]) {
    setHidden(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // 覚えられなくても、いまの画面では隠れる
    }
  }

  function press(r: HumanRow) {
    if (!onPress) return;
    setPressed((p) => ({ ...p, [r.id]: body }));
    onPress(pressRow(r.kind, body));
  }

  if (!rows.length && !hiddenOpen) return <div ref={box} hidden />;
  return (
    <div ref={box} role="group" aria-label="記事の形の案内（本文には入りません）" className="select-none space-y-1.5 px-2.5 pb-3 pt-1 text-[13px] leading-snug text-slate-500">
      {rows.map((r) =>
        r.kind === "machine" ? (
          facts && (
            <MachineLine key={r.id} row={r} facts={facts}>
              {r.id === "places" && (facts.places.length > 0 || facts.hiddenPlaces > 0) && (
                <PlacePlan body={body} facts={facts} skip={skipCards} onSkip={onSkipCards} disabled={disabled} />
              )}
            </MachineLine>
          )
        ) : (
          <div key={r.id} className="flex items-stretch gap-1 rounded-md border border-dashed border-slate-300">
            <button
              type="button"
              onClick={() => press(r)}
              disabled={disabled || !onPress}
              className={cn("min-h-11 min-w-0 flex-1 rounded-md px-2.5 py-1.5 text-left", onPress && "hover:bg-slate-50 disabled:opacity-60")}
            >
              <span className="font-semibold text-slate-600">{r.label}</span>
              {r.optional && "（無くてもよい）"}
              <span className="block text-xs">{onPress ? r.example : `記事を作ったあとに、本文に書けます。${r.example}`}</span>
            </button>
            {onPress && (
              <button type="button" onClick={() => hide([...hidden, r.id])} aria-label={`${r.label}を使わない`} className="min-w-14 shrink-0 rounded-full px-2 text-xs hover:bg-slate-50 hover:text-slate-700">
                使わない
              </button>
            )}
          </div>
        ),
      )}
      <p className="flex flex-wrap items-center gap-x-3 px-1 text-xs">
        <span>{facts ? "点線と灰色の行は案内です。本文には入らず、公開もされません。" : "点線の行は案内です。本文には入らず、公開もされません。"}</span>
        {hiddenOpen > 0 && (
          <button type="button" onClick={() => hide([])} className="min-h-8 font-semibold text-indigo-700 hover:underline">
            使わない {hiddenOpen} 行を戻す
          </button>
        )}
      </p>
    </div>
  );
}

/** Akashic が記事を作るときに入れる行と、足りない準備を開くボタン */
function MachineLine({ row, facts, children }: { row: MachineRow; facts: GuideFacts; children?: ReactNode }) {
  const studio = useStudio();
  const { text, missing } = row.state(facts);
  const example = row.example(facts);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5">
      <p className="min-w-0 flex-1 basis-40">
        <span className="font-semibold text-slate-600">{row.label}</span>
        {example && <span className="block break-words text-xs">{example}</span>}
      </p>
      <span className={cn("shrink-0 text-xs", missing ? "font-semibold text-amber-800" : "text-emerald-700")}>{text}</span>
      {missing && row.open && studio && (
        <button type="button" onClick={() => studio.openTab(row.open!.tab)} className="min-h-8 shrink-0 text-xs font-semibold text-indigo-700 hover:underline">
          {row.open.label}
        </button>
      )}
      {children}
    </div>
  );
}

/** 場所のカードがどこに入るか。保存と同じ関数 (`autoPlaceCards`) で、いまの本文から出す */
function PlacePlan({
  body,
  facts,
  skip,
  onSkip,
  disabled,
}: {
  body: string;
  facts: GuideFacts;
  skip: string[];
  onSkip?: (next: string[]) => void;
  disabled: boolean;
}) {
  const plan = useMemo(() => autoPlaceCards(body, facts.places, skip).plan, [body, facts.places, skip]);
  const empty = !body.trim();
  return (
    <div className="basis-full text-xs">
      <ul aria-label="場所のカードが入る所" className="divide-y divide-slate-200 border-t border-slate-200">
        {plan.map((p, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-2">
            <p className="min-w-0 flex-1 basis-40 break-words py-1.5">
              <span className="font-semibold text-slate-600">{p.name}</span>
              <span className={cn("block", (p.where === "none" || p.where === "map") && "text-amber-800")}>{whereText(p, empty)}</span>
              {!facts.places[i].placeId && <span className="block text-amber-800">聖地に登録するまで、サイトには出ません</span>}
            </p>
            {onSkip && (p.where === "chapter" || p.where === "end" || p.where === "own" || p.where === "skip") && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSkip(p.where === "skip" ? skip.filter((n) => n !== p.name) : [...skip, p.name])}
                aria-label={`${p.name}のカードを${p.where === "skip" ? "入れる" : "入れない"}`}
                className="min-h-11 min-w-14 shrink-0 rounded-full px-2 font-semibold text-indigo-700 hover:bg-white disabled:opacity-60"
              >
                {p.where === "skip" ? "入れる" : "入れない"}
              </button>
            )}
          </li>
        ))}
      </ul>
      {facts.hiddenPlaces > 0 && <p className="border-t border-slate-200 py-1.5 text-amber-800">ほかに {facts.hiddenPlaces} 件は、機密が高いか名前が無いので、記事に入りません</p>}
      {plan.some((p) => p.no !== null) && <p className="border-t border-slate-200 pt-1.5">置く所を自分で決めるなら、その行に {"{{場所:番号}}"} と書く（番号: {plan.flatMap((p) => (p.no === null ? [] : [`${p.no} ${p.name}`])).join("、")}）</p>}
    </div>
  );
}

function whereText(p: PlaceCardPlan, empty: boolean): string {
  switch (p.where) {
    case "chapter":
      return `「${p.heading}」の章の下に入る`;
    case "end":
      return empty ? "本文を書くと、その場所の話が出る章の下に入る" : "本文の最後に入る";
    case "own":
      return "どの章の話か決められないので、最後に「場所」の章を作って入れる";
    case "body":
      return "本文にあるので、足さない";
    case "skip":
      return "入れない";
    case "map":
      return "本文に地図の埋め込みがあるので、足さない";
    case "none":
      return "カードにできない（座標・住所・Google マップの URL のどれも無い）";
  }
}
