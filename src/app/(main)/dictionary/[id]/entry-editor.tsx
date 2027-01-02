"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import type { DictionaryKind } from "@prisma/client";
import { lookupWords, mergeSenses, placeOf, senseMark, SUPPLEMENT, type Sense } from "@/lib/dictionary/senses";
import { DICTIONARY_SOURCE_LABELS, escapeRegExp, type DictionarySource } from "@/lib/dictionary/text";
import type { ChosenExample, EntryStats } from "@/lib/domain/dictionary";
import type { SiteChange } from "@/lib/site/change";
import { DraftOffer } from "@/components/kept-draft/draft-offer";
import { useKeptDraft } from "@/components/kept-draft/use-kept-draft";
import { formatTime } from "@/lib/video/watch";
import { DICTIONARY_KIND_LABELS, formatDate } from "@/lib/utils";
import { deleteEntryAction, placeExampleAction, recountEntryAction, removeExampleAction, saveEntryAction, toggleExampleAction } from "../actions";
import { RebuildPanel } from "../../discoveries/rebuild-panel";
import { ManualExampleForm } from "./manual-example-form";
import { MonthlyBars } from "../monthly-bars";
import { SenseFields } from "./sense-fields";
import { SitePreview } from "./site-preview";
import { VideoCaptionSearch } from "./video-caption-search";

interface EntryProps {
  id: string;
  shortId: string;
  headword: string;
  reading: string;
  kind: DictionaryKind | null;
  meaning: string;
  patterns: string[];
  published: boolean;
  relatedIds: string[];
  articleIds: string[];
  readingUnconfirmed: boolean;
  partOfSpeech: string | null;
  /** ②以降の語釈。①は meaning */
  moreSenses: Sense[];
  supplement: string;
  aliases: string[];
  symbolName: string | null;
  firstAt: string | null;
  statsAt: string | null;
  examples: ChosenExample[];
  /** はじめて (手で足した使用例の日付が数えた最初より前ならそちら) */
  first: { at: string; manual: boolean; title: string } | null;
}

const OCC_PAGE = 30;
const PARTS_OF_SPEECH = ["名詞", "代名詞", "動詞", "形容詞", "形容動詞", "副詞", "感動詞", "助詞", "接尾語", "連語", "記号", "品詞未詳"];
const toLines = (s: string) => s.split("\n").map((p) => p.trim()).filter(Boolean);
const keyOf = (o: { assetId: string | null; text: string }) => `${o.assetId ?? ""}\n${o.text}`;

const formOf = (entry: EntryProps) => ({
  headword: entry.headword,
  reading: entry.reading,
  kind: entry.kind,
  meaning: entry.meaning,
  patterns: entry.patterns.join("\n"),
  published: entry.published,
  relatedIds: entry.relatedIds,
  articleIds: entry.articleIds,
  readingUnconfirmed: entry.readingUnconfirmed,
  partOfSpeech: entry.partOfSpeech ?? "",
  moreSenses: entry.moreSenses,
  supplement: entry.supplement,
  aliases: entry.aliases.join("\n"),
  symbolName: entry.symbolName ?? "",
});
type Form = ReturnType<typeof formOf>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function EntryEditor({
  entry,
  stats,
  others,
  articles,
  canEdit,
}: {
  entry: EntryProps;
  stats: EntryStats;
  others: { id: string; headword: string }[];
  articles: { id: string; shortId: string; title: string }[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const saved = formOf(entry);
  const [form, setForm] = useState(saved);
  // ふぃたんのペーンなど、この欄の外で保存された値に合わせる (古い値のまま「保存」すると元に戻してしまう)。
  // 書きかけの欄はそのまま残す
  const [base, setBase] = useState(saved);
  if (!same(base, saved)) {
    setBase(saved);
    setForm((f) => ({
      ...(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, same(v, base[k as keyof Form]) ? saved[k as keyof Form] : v])) as Form),
      moreSenses: mergeSenses(base.moreSenses, saved.moreSenses, f.moreSenses),
    }));
  }
  const patch = Object.fromEntries(Object.entries(form).filter(([k, v]) => !same(v, saved[k as keyof Form]))) as Partial<Form>;
  const draft = useKeptDraft<Partial<Form>>({
    storageKey: canEdit ? `akashic:draft:dictionary:${entry.id}` : null,
    // 項目の版。使用例や回数だけが変わっても、書きかけとはぶつからない
    base: JSON.stringify(saved),
    patch: Object.keys(patch).length ? patch : null,
    isSaved: (p) => Object.entries(p).every(([k, v]) => same(v, saved[k as keyof Form])),
  });
  const [msg, setMsg] = useState<string | null>(null);
  // この画面でサイトの中身を変えたので、再ビルドが要る (show = 載せる / hide = 消す)
  const [stale, setStale] = useState<SiteChange | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [shown, setShown] = useState(OCC_PAGE);
  const [srcFilter, setSrcFilter] = useState<"all" | DictionarySource>("all");
  const [relatedQuery, setRelatedQuery] = useState("");
  const chosen = useMemo(() => new Set(entry.examples.map(keyOf)), [entry.examples]);
  const [pane, setPane] = useState<"text" | "video" | "site">("text");
  const paneRef = useRef<HTMLElement>(null);

  // 使用例を付ける先。語釈を足していない項目では①しか無く、選ぶ欄は出さない
  const places: { id: string | null; name: string }[] = [
    { id: null, name: senseMark(1) },
    ...entry.moreSenses.map((s, i) => ({ id: s.id, name: senseMark(i + 2) })),
    ...(entry.supplement ? [{ id: SUPPLEMENT, name: "補説" }] : []),
  ];
  const split = places.length > 1;
  const [picked, setPicked] = useState<string | null>(null);
  const target = placeOf(picked, entry);
  const examples = split ? places.flatMap((p) => entry.examples.filter((x) => placeOf(x.senseId, entry) === p.id)) : entry.examples;
  const words = lookupWords({ headword: form.headword.trim(), patterns: toLines(form.patterns), aliases: toLines(form.aliases) });

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const toggleIn = (k: "relatedIds" | "articleIds", id: string) =>
    setForm((f) => ({ ...f, [k]: f[k].includes(id) ? f[k].filter((x) => x !== id) : [...f[k], id] }));

  /** `change` は、うまくいったときのサイトの変わり方 (null = 変わらない) */
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, okMsg: string, change: SiteChange | null = entry.published ? "show" : null) =>
    startTransition(async () => {
      const res = await fn();
      setMsg(res.ok ? okMsg : `エラー: ${res.error}`);
      if (res.ok && change) setStale(change);
    });
  const markStale = () => entry.published && setStale("show");

  const save = () => {
    // 保存すると落ちる空白・空行を先に落とす (欄と保存した値がずれたままだと、書きかけに見える)
    const clean = {
      ...form,
      headword: form.headword.trim(),
      reading: form.reading.trim(),
      meaning: form.meaning.trim(),
      // 空なら、保存する側と同じく見出し語を数える
      patterns: toLines(form.patterns).join("\n") || escapeRegExp(form.headword.trim()),
      partOfSpeech: form.partOfSpeech.trim(),
      moreSenses: form.moreSenses.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text),
      supplement: form.supplement.trim(),
      aliases: [...new Set(toLines(form.aliases))].filter((a) => a !== form.headword.trim()).join("\n"),
      symbolName: form.symbolName.trim(),
    };
    setForm(clean);
    run(
      () => draft.save(() => saveEntryAction(entry.id, { ...clean, patterns: clean.patterns.split("\n"), aliases: toLines(clean.aliases), partOfSpeech: clean.partOfSpeech || null, symbolName: clean.symbolName || null }), (r) => r.ok),
      "保存しました。数える書き方を変えたときは数秒後に数え直します (開き直すと出ます)",
      // 出すのをやめた語も、再ビルドするまでサイトに残る
      clean.published ? "show" : entry.published ? "hide" : null,
    );
  };

  const occurrences = stats.occurrences.filter((o) => srcFilter === "all" || o.src === srcFilter).slice().reverse();
  const relatedShown = others.filter((o) => form.relatedIds.includes(o.id) || (relatedQuery && o.headword.includes(relatedQuery)));

  return (
    <div className="space-y-4 pb-10">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-3xl font-bold text-slate-900 break-all">{entry.headword}</h1>
        <span className="text-sm text-slate-500">{entry.reading}</span>
        <span className="text-xs text-slate-400">#{entry.shortId}</span>
      </div>

      <DraftOffer offer={draft.offer} text={draft.offer?.patch.meaning} onTake={() => draft.take((p) => setForm({ ...saved, ...p }))} onDiscard={draft.discard} />
      {msg && <div className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm text-teal-800">{msg}</div>}

      <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        {/* 左: 書くところ */}
        <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <Field label="見出し語">
            <input className={inputCls} value={form.headword} onChange={(e) => set("headword", e.target.value)} disabled={!canEdit} />
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="読み (ひらがな)">
              <input className={inputCls} value={form.reading} onChange={(e) => set("reading", e.target.value)} disabled={!canEdit} />
              <label className="mt-1 flex items-center gap-1.5 py-1 text-xs text-slate-600">
                <input type="checkbox" checked={form.readingUnconfirmed} onChange={(e) => set("readingUnconfirmed", e.target.checked)} disabled={!canEdit} />
                読みは未確認
              </label>
            </Field>
            <Field label="種類">
              <select className={inputCls} value={form.kind ?? ""} onChange={(e) => set("kind", (e.target.value || null) as DictionaryKind | null)} disabled={!canEdit}>
                <option value="">種類なし</option>
                {Object.entries(DICTIONARY_KIND_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="品詞 (任意)">
              <input className={inputCls} aria-label="品詞" list="parts-of-speech" placeholder="例: 感動詞" maxLength={40} value={form.partOfSpeech} onChange={(e) => set("partOfSpeech", e.target.value)} disabled={!canEdit} />
              <datalist id="parts-of-speech">
                {PARTS_OF_SPEECH.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </Field>
          </div>
          <SenseFields
            meaning={form.meaning}
            more={form.moreSenses}
            savedIds={entry.moreSenses.map((s) => s.id)}
            onMeaning={(v) => set("meaning", v)}
            onMore={(v) => set("moreSenses", v)}
            disabled={!canEdit}
          />

          <details className="rounded-md border border-slate-200 px-3 py-2" open={!!entry.supplement || entry.aliases.length > 0 || !!entry.symbolName}>
            <summary className="cursor-pointer text-xs text-slate-600">補説・検索だけに使う言葉・記号の読み上げ用の名前 (要るときだけ)</summary>
            <div className="mt-3 space-y-3">
              <Field label="補説 (語源など、意味とは別に添える説明)">
                <textarea aria-label="補説" className={`${inputCls} min-h-16`} value={form.supplement} onChange={(e) => set("supplement", e.target.value)} disabled={!canEdit} />
                {entry.supplement && !form.supplement.trim() && <p className="text-xs text-slate-500">空で保存すると、補説に付けた使用例は①に移ります</p>}
              </Field>
              <Field label="検索だけに使う言葉 (1 行に 1 つ。回数には数えない)">
                <textarea aria-label="検索だけに使う言葉" className={`${inputCls} min-h-16`} value={form.aliases} onChange={(e) => set("aliases", e.target.value)} disabled={!canEdit} />
                <p className="mt-1 break-all text-xs text-slate-500">見出し語のほかに、サイトで引ける言葉: {words.length ? words.join("、") : "なし"}</p>
              </Field>
              <Field label="記号・顔文字の読み上げ用の名前 (画面には出ません)">
                <input aria-label="読み上げ用の名前" className={inputCls} placeholder="例: 笑った顔の顔文字" maxLength={60} value={form.symbolName} onChange={(e) => set("symbolName", e.target.value)} disabled={!canEdit} />
              </Field>
            </div>
          </details>

          <Field label="数える書き方 (1 行に 1 つ。正規表現。表記ゆれは行を足す。ふつうの文字ならサイトの検索でも引ける)">
            <textarea className={`${inputCls} min-h-16 font-mono text-xs`} value={form.patterns} onChange={(e) => set("patterns", e.target.value)} disabled={!canEdit} />
          </Field>

          <Field label="関連する項目">
            <input className={inputCls} placeholder="見出し語で探す" value={relatedQuery} onChange={(e) => setRelatedQuery(e.target.value)} disabled={!canEdit} />
            <div className="mt-1 flex flex-wrap gap-1.5">
              {relatedShown.slice(0, 30).map((o) => (
                <Chip key={o.id} on={form.relatedIds.includes(o.id)} onClick={() => canEdit && toggleIn("relatedIds", o.id)}>
                  {o.headword}
                </Chip>
              ))}
              {relatedShown.length === 0 && <span className="text-xs text-slate-400">まだ選んでいません</span>}
            </div>
          </Field>

          <Field label="この語が出てくる記事 (選んだものをサイトに出す)">
            <div className="flex flex-wrap gap-1.5">
              {articles.map((a) => (
                <Chip key={a.id} on={form.articleIds.includes(a.id)} onClick={() => canEdit && toggleIn("articleIds", a.id)}>
                  {a.title}
                </Chip>
              ))}
              {articles.length === 0 && <span className="text-xs text-slate-400">本文にこの語が出てくる記事はありません</span>}
            </div>
          </Field>

          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.published} onChange={(e) => set("published", e.target.checked)} disabled={!canEdit} />
            サイトに出す
            {form.published && !form.meaning.trim() && <span className="text-xs text-amber-700">意味がまだ空です</span>}
          </label>

          <div>
            <span className="mb-1 block text-xs text-slate-500">選んだ使用例 (サイトに出るのはブログ・動画・その他。トークは出ません。「手で」は回数に入りません)</span>
            {entry.examples.length === 0 ? (
              <p className="text-xs text-slate-400">まだありません。右の「例に選ぶ」「使用例に足す」か、下の「使用例を手で足す」で足します</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {examples.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-start gap-2 py-1.5 sm:flex-nowrap">
                    {split && (
                      <select
                        aria-label="付ける語釈"
                        className="shrink-0 rounded border border-slate-300 bg-white px-1 py-0.5 text-xs"
                        value={placeOf(x.senseId, entry) ?? ""}
                        disabled={!canEdit || pending}
                        onChange={(e) => {
                          const to = e.target.value || null;
                          run(() => placeExampleAction(entry.id, x.id, to), `使用例を${places.find((p) => p.id === to)?.name}に付けました`, entry.published && x.kind !== "talk" ? "show" : null);
                        }}
                      >
                        {places.map((p) => (
                          <option key={p.id ?? ""} value={p.id ?? ""}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <ExampleBadge x={x} />
                    <span className="shrink-0 text-xs text-slate-500">{x.at ? formatDate(x.at) : ""}</span>
                    <span className="order-last w-full min-w-0 break-all text-slate-800 sm:order-none sm:w-auto sm:flex-1">
                      {x.manual && x.title && <span className="mr-1 text-xs text-slate-500">{x.title}:</span>}
                      {x.text}
                    </span>
                    {canEdit && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => run(() => removeExampleAction(entry.id, x.id), "例から外しました", entry.published && x.kind !== "talk" ? "show" : null)}
                        className="ml-auto shrink-0 rounded-full border border-slate-300 px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                      >
                        外す
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {canEdit && <ManualExampleForm entryId={entry.id} senseId={target} placeName={split ? places.find((p) => p.id === target)!.name : null} onAdded={markStale} />}

          {canEdit && (
            <div className="flex flex-wrap gap-2 pt-2">
              <button type="button" onClick={save} disabled={pending} className="rounded-full bg-teal-600 px-4 py-2 font-medium text-white hover:bg-teal-700 disabled:opacity-50">
                保存
              </button>
              <button
                type="button"
                onClick={() => {
                  setPane("site");
                  paneRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className="rounded-full border border-slate-300 px-4 py-2 text-slate-700 hover:bg-slate-50"
              >
                見え方を確かめる
              </button>
              <button
                type="button"
                onClick={() => run(() => recountEntryAction(entry.id), "数え直しました")}
                disabled={pending}
                className="rounded-full border border-slate-300 px-4 py-2 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                数え直す
              </button>
              <span className="ml-auto">
                {confirmDelete ? (
                  <span className="inline-flex flex-wrap items-center justify-end gap-2">
                    <span className="text-xs text-slate-500">候補は「外した」に戻ります{entry.published && "。サイトからは再ビルドで消えます"}</span>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() =>
                        startTransition(async () => {
                          const res = await deleteEntryAction(entry.id);
                          if (res.ok) router.push("/dictionary?tab=entries");
                          else setMsg(`エラー: ${res.error}`);
                        })
                      }
                      className="rounded-full bg-rose-600 px-3 py-2 text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      消す
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(false)} className="px-2 py-2 text-slate-500">
                      やめる
                    </button>
                  </span>
                ) : (
                  <button type="button" onClick={() => setConfirmDelete(true)} className="rounded-full px-3 py-2 text-rose-600 hover:bg-rose-50">
                    項目を消す
                  </button>
                )}
              </span>
            </div>
          )}

          {canEdit && (
            <RebuildPanel change={stale} onRequested={() => setStale(null)} unit="語">
              {!same(form, saved) && <span className="text-xs text-amber-700">保存していない変更は載りません</span>}
            </RebuildPanel>
          )}
        </section>

        {/* 右: 数え (本人の文) と、動画の字幕から探す */}
        <section ref={paneRef} className="min-w-0 scroll-mt-4 space-y-4 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <div className="flex flex-wrap gap-1 text-xs">
            {(
              [
                ["text", "本人の文 (ブログ・トーク)"],
                ["video", "動画の字幕から探す"],
                ["site", "サイトでの見え方"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setPane(k)}
                className={`rounded-full px-2.5 py-1 ${pane === k ? "bg-slate-800 text-white" : "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:text-teal-600 hover:ring-teal-500"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {split && canEdit && pane !== "site" && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600" role="group" aria-label="例を付ける先">
              例を付ける先:
              {places.map((p) => (
                <Chip key={p.id ?? ""} on={p.id === target} onClick={() => setPicked(p.id)}>
                  {p.name}
                </Chip>
              ))}
            </div>
          )}
          {pane === "site" ? (
            <SitePreview form={form} examples={entry.examples} total={stats.total} />
          ) : pane === "video" ? (
            <VideoCaptionSearch entryId={entry.id} headword={entry.headword} chosen={chosen} senseId={target} canEdit={canEdit} onChanged={markStale} />
          ) : (
          <>
          <dl className="grid grid-cols-3 gap-3">
            <div>
              <dt className="text-xs text-slate-500">回数</dt>
              <dd className="text-lg font-bold tabular-nums">{stats.total}</dd>
              <dd className="text-xs text-slate-500 tabular-nums">
                {(Object.entries(stats.bySource) as [DictionarySource, number][]).map(([s, n]) => `${DICTIONARY_SOURCE_LABELS[s]} ${n}`).join(" / ")}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">はじめて</dt>
              <dd className="font-medium">{entry.first ? formatDate(entry.first.at) : "—"}</dd>
              {entry.first?.manual ? (
                <dd className="text-xs text-amber-700">手で足した使用例{entry.first.title ? ` (${entry.first.title})` : ""}</dd>
              ) : (
                stats.first && <dd className="text-xs text-slate-500">{DICTIONARY_SOURCE_LABELS[stats.first.src]}</dd>
              )}
            </div>
            <div>
              <dt className="text-xs text-slate-500">さいご</dt>
              <dd className="font-medium">{stats.lastAt ? formatDate(stats.lastAt) : "—"}</dd>
              {entry.statsAt && <dd className="text-xs text-slate-400">数えた日 {formatDate(entry.statsAt)}</dd>}
            </div>
          </dl>
          <MonthlyBars monthly={stats.monthly} height={64} />

          <div>
            <div className="mb-1 flex items-center gap-2">
              <h3 className="text-xs font-medium text-slate-500">見つかった使用例 (新しい順。「例に選ぶ」とサイトに出す。トークのものはサイトに出ません)</h3>
            </div>
            <div className="mb-2 flex gap-1 text-xs">
              {(["all", "blog", "talk", "talk_voice"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setSrcFilter(s);
                    setShown(OCC_PAGE);
                  }}
                  className={`rounded-full px-2 py-0.5 ${srcFilter === s ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-600"}`}
                >
                  {s === "all" ? "すべて" : DICTIONARY_SOURCE_LABELS[s]}
                </button>
              ))}
            </div>
            <ul className="space-y-2">
              {occurrences.slice(0, shown).map((o) => {
                const on = chosen.has(keyOf(o));
                return (
                  <li key={keyOf(o) + o.at} className={`rounded border p-2 ${on ? "border-teal-300 bg-teal-50" : "border-slate-100 bg-slate-50"}`}>
                    <div className="mb-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>{o.at ? formatDate(o.at) : "日付なし"}</span>
                      <span>{DICTIONARY_SOURCE_LABELS[o.src]}</span>
                      <Link href={`/assets/${o.assetId}`} className="max-w-[16rem] truncate text-teal-700 hover:underline">
                        {o.title}
                      </Link>
                      {o.src !== "blog" && <span className="rounded bg-slate-200 px-1 text-[0.72rem]">サイトに出ない</span>}
                      {canEdit && (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => run(() => toggleExampleAction(entry.id, { assetId: o.assetId, text: o.text, at: o.at, senseId: target }, !on), on ? "例から外しました" : "例に選びました", entry.published && o.src === "blog" ? "show" : null)}
                          className={`ml-auto rounded-full px-2 py-0.5 ${on ? "bg-teal-600 text-white" : "border border-slate-300 bg-white text-slate-600"}`}
                        >
                          {on ? "例に選んだ" : "例に選ぶ"}
                        </button>
                      )}
                    </div>
                    <p className="break-all text-slate-800">{o.text}</p>
                  </li>
                );
              })}
            </ul>
            {occurrences.length > shown && (
              <button type="button" onClick={() => setShown((n) => n + OCC_PAGE)} className="mt-2 text-xs text-teal-700 underline">
                もっと見る (あと {occurrences.length - shown} 件)
              </button>
            )}
            {stats.total > stats.occurrences.length && (
              <p className="mt-1 text-xs text-slate-400">多い語なので、はじめての 1 件と新しい {stats.occurrences.length - 1} 件だけ持っています</p>
            )}
          </div>
          </>
          )}
        </section>
      </div>
    </div>
  );
}

const inputCls = "w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-teal-500 focus:outline-none disabled:bg-slate-50";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="mb-1 block text-xs text-slate-500">{label}</span>
      {children}
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-2 py-0.5 text-xs ${on ? "border-teal-600 bg-teal-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}
    >
      {children}
    </button>
  );
}

function ExampleBadge({ x }: { x: ChosenExample }) {
  const hand = x.manual ? <span className="shrink-0 rounded bg-amber-50 px-1.5 py-0.5 text-[0.72rem] text-amber-700">手で</span> : null;
  if (x.kind === "video")
    return (
      <>
        {hand}
        <a href={x.url ?? undefined} target="_blank" rel="noreferrer" className="shrink-0 rounded-full bg-rose-50 px-2 py-0.5 text-[0.72rem] text-rose-700 hover:underline">
          動画 ▶ {formatTime(x.sec ?? 0)}
        </a>
      </>
    );
  if (x.kind === "other")
    return (
      <>
        {hand}
        {x.url ? (
          <a href={x.url} target="_blank" rel="noreferrer" className="shrink-0 rounded-full bg-violet-50 px-2 py-0.5 text-[0.72rem] text-violet-700 hover:underline">
            その他 ↗
          </a>
        ) : (
          <span className="shrink-0 rounded bg-violet-50 px-1.5 py-0.5 text-[0.72rem] text-violet-700">その他</span>
        )}
      </>
    );
  if (x.kind === "blog") return <span className="shrink-0 rounded bg-sky-50 px-1.5 py-0.5 text-[0.72rem] text-sky-700">ブログ</span>;
  return <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[0.72rem] text-slate-600">トーク (出ない)</span>;
}
