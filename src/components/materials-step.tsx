"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Check, ChevronDown, ChevronRight, Image as ImageIcon, Maximize2, Video } from "lucide-react";
import type { CandidateAsset, CandidateGroup } from "@/lib/meetgreet/candidates";
import { MATERIAL_WINDOW_DAYS } from "@/lib/meetgreet/config";
import { formatDate, MEETGREET_CANDIDATE_GROUP_LABELS } from "@/lib/utils";
import type { MaterialCard, MaterialPreview } from "@/lib/material/preview";
import { Lightbox } from "./lightbox";
import { FoldingMaterial } from "./material-preview";
import { PickCount, PickImage, PickRow } from "./pick-image";
import { useMaterialCards } from "./use-material-cards";

/** 「ドシエに反映」の結果。ミーグリ / ライブの Server Action が同じ形で返す */
export type ApplyMaterialsResult =
  | { ok: true; added: number; skipped: number }
  | { ok: false; error: string };

/**
 * 素材候補のチェックリスト (ミーグリ #106 / ライブ #148 で共用)。既にドシエにあるものは固定表示。
 * 反映の Server Action は器ごとに違うので `onApply` で受け取る。
 *
 * **最初は何もチェックしない (#160)。** 以前は「おすすめ」を初期チェックにしていたが、
 * 選んだ状態はどこにも保存していないので、ページを開き直すたびに毎回そこから作り直され、
 * **外したはずのものが何度でも戻ってきた**。入れるものは人が決める。
 *
 * **中身を見て判断できることを優先する (#135)。** 題だけでは何のトークか分からないので
 * 本文の頭を出し、画像は並べて大きく見せる。チェックの付いていないテキストは数が多いので
 * 畳み、何も勧めていないグループ (別の話題のブログなど) はグループごと畳む。
 *
 * **反映するのは画面に出ているものだけ。** 畳んだ先のチェックは消さずに取っておくが、
 * 送らない (見えないものが黙ってドシエに入るのを防ぐ。開き直せばまた対象に戻る)。
 */
export function MaterialsStep({
  groups,
  topic,
  onApply,
}: {
  groups: CandidateGroup[];
  /** 「本文に○○の話」のラベル (ミーグリ / ライブ) */
  topic: string;
  onApply: (assetIds: string[]) => Promise<ApplyMaterialsResult>;
}) {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [showAllText, setShowAllText] = useState<Set<string>>(new Set());
  const [zoom, setZoom] = useState<{ url: string; title: string } | null>(null);
  // **最初は何もチェックしない (#160)。** 以前は「おすすめ」を初期チェックにしていたが、
  // ページを開き直すたびに毎回そこから作り直すので、**外したはずのものが何度でも戻ってきた**。
  // 入れるものは人が決める。おすすめは下の「おすすめ N 件を選ぶ」で一括で入れられる
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [closed, setClosed] = useState<Set<string>>(() => uninterestingKeys(groups));

  /** 「おすすめ」= まとめて入れる導線に使うだけ。**初期チェックには使わない** */
  const suggested = useMemo(() => suggestedIds(groups), [groups]);

  /**
   * 候補の顔ぶれ。**これが変わったときだけ**チェックと畳みを組み直す。
   * `groups` は RSC のたびに別のオブジェクトになるので、それを見て組み直すと
   * 「再収集」など無関係な `router.refresh()` で手で付けたチェックが飛ぶ
   */
  const signature = useMemo(
    () => groups.flatMap((g) => g.assets.map((a) => `${a.id}:${a.inDossier ? 1 : 0}`)).join(","),
    [groups]
  );
  const seen = useRef<{ signature: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    const prev = seen.current;
    if (prev?.signature === signature) return;
    const ids = new Set(groups.flatMap((g) => g.assets.map((a) => a.id)));
    seen.current = { signature, ids };
    if (!prev) return; // 初期値は useState の初期化で入れている

    setSelected((chosen) => {
      // **勝手に足さない。** ドシエに入ったものを外すだけ
      const next = new Set<string>();
      for (const g of groups) {
        for (const a of g.assets) {
          if (!a.inDossier && chosen.has(a.id)) next.add(a.id);
        }
      }
      return next;
    });
    // 新しく出てきたグループだけ畳む (開いたまま見ていたものを閉じ直さない)
    const fresh = uninterestingKeys(groups.filter((g) => g.assets.every((a) => !prev.ids.has(a.id))));
    if (fresh.size > 0) setClosed((c) => new Set([...c, ...fresh]));
  }, [signature, groups]);

  /** 表示の状態をグループごとに 1 回だけ決める (反映対象もここから採る) */
  const views = groups.map((g) => {
    const isClosed = closed.has(g.key);
    // チェックの付いていないテキストは数が多いので畳む (画像は常に出す)
    const hidden =
      showAllText.has(g.key) || isClosed
        ? []
        : g.assets.filter((a) => a.kind === "text" && !a.suggested && !a.inDossier);
    const hiddenIds = new Set(hidden.map((a) => a.id));
    const visible = isClosed ? [] : g.assets.filter((a) => !hiddenIds.has(a.id));
    const visibleIds = visible.filter((a) => !a.inDossier).map((a) => a.id);
    const allIds = g.assets.filter((a) => !a.inDossier).map((a) => a.id);
    return {
      g,
      isClosed,
      hiddenCount: hidden.length,
      canShowAll: showAllText.has(g.key) || hidden.length > 0,
      texts: visible.filter((a) => a.kind === "text"),
      media: visible.filter((a) => a.kind !== "text"),
      visibleIds,
      /** 畳んだ先に残っているチェック (件数にだけ出す) */
      parked: allIds.filter((id) => !visibleIds.includes(id) && selected.has(id)).length,
      onCount: visibleIds.filter((id) => selected.has(id)).length,
    };
  });

  // 画像に付いた文・説明は、開いているグループの分だけ後から引く
  const cards = useMaterialCards(views.flatMap((v) => v.media.map((a) => a.id)));

  // 送るのは「まだドシエに無く、いま画面に出ていてチェックされているもの」だけ
  const targetIds = views.flatMap((v) => v.visibleIds.filter((id) => selected.has(id)));
  const parkedTotal = views.reduce((n, v) => n + v.parked, 0);

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** 畳んでいる行は選ばない (見えないものが黙って追加されるのを防ぐ) */
  function toggleGroup(ids: string[]) {
    setSelected((s) => {
      const allOn = ids.length > 0 && ids.every((id) => s.has(id));
      const next = new Set(s);
      for (const id of ids) {
        if (allOn) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  function toggleIn(put: (fn: (s: Set<string>) => Set<string>) => void, key: string) {
    put((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function apply() {
    if (targetIds.length === 0) {
      setMsg("素材を選んでいません");
      return;
    }
    setMsg("反映中…");
    startTransition(async () => {
      // 通信ごと落ちたときに「反映中…」のまま固まらないようにする
      const res = await onApply(targetIds).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      setMsg(
        res.ok
          ? `${res.added} 件を企画に追加しました${res.skipped > 0 ? ` (${res.skipped} 件は追加済み)` : ""}`
          : `エラー: ${res.error}`
      );
    });
  }

  if (groups.length === 0) {
    return (
      <p className="text-sm text-slate-500">
        候補がありません (開催日〜{MATERIAL_WINDOW_DAYS} 日後に本人のブログ・トークが取り込まれていないか、まだ先の日付です)。
      </p>
    );
  }

  return (
    <div>
      <PickCount note="押して選ぶ・外す">選択中 {targetIds.length} 件</PickCount>
      <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
        {views.map((v) => {
          const g = v.g;
          return (
            <div key={g.key}>
              <div className="flex items-center gap-2 px-3 py-2 bg-slate-50">
                <button
                  type="button"
                  onClick={() => toggleIn(setClosed, g.key)}
                  className="-m-1.5 p-1.5 text-slate-400 hover:text-slate-700 shrink-0"
                  aria-expanded={!v.isClosed}
                  aria-label={`${groupName(g)} を${v.isClosed ? "開く" : "畳む"}`}
                >
                  {v.isClosed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
                <span className="text-[0.72rem] rounded-full border border-slate-200 bg-white px-2 py-0.5 text-slate-600 shrink-0">
                  {MEETGREET_CANDIDATE_GROUP_LABELS[g.kind]}
                </span>
                {g.title && (
                  <span className="text-sm font-medium text-slate-800 truncate">
                    {g.url ? (
                      <a href={g.url} target="_blank" rel="noreferrer" className="hover:underline">
                        {g.title}
                      </a>
                    ) : (
                      g.title
                    )}
                  </span>
                )}
                {g.matched && (
                  <span
                    title={`本文に${topic}の話がある`}
                    className="shrink-0 whitespace-nowrap rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[0.72rem] text-emerald-700"
                  >
                    {topic}の話
                  </span>
                )}
                <span className="ml-auto text-xs text-slate-500 tabular-nums shrink-0">
                  {v.isClosed ? `${g.assets.length} 件` : `${v.onCount}/${v.visibleIds.length}`}
                </span>
                {v.visibleIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(v.visibleIds)}
                    disabled={pending}
                    aria-label={`${groupName(g)} を${v.onCount === v.visibleIds.length ? "全部外す" : "全部選ぶ"}`}
                    className="-my-1 shrink-0 rounded-full px-2 py-1 text-xs text-blue-700 hover:underline disabled:opacity-50"
                  >
                    {v.onCount === v.visibleIds.length ? "全部外す" : "全部選ぶ"}
                  </button>
                )}
              </div>
              {v.parked > 0 && (
                <p className="bg-slate-50 px-3 pb-2 text-xs text-amber-700">
                  選んだ {v.parked} 件は畳んでいるので反映しません
                </p>
              )}

              {!v.isClosed && (
                <>
                  {v.texts.length > 0 && (
                    <ul className="space-y-1 p-1">
                      {v.texts.map((a) => (
                        <TextRow
                          key={a.id}
                          asset={a}
                          checked={selected.has(a.id)}
                          onToggle={() => toggle(a.id)}
                          talk={g.kind === "talk"}
                          showTime={g.kind === "talk"}
                        />
                      ))}
                    </ul>
                  )}

                  {v.media.length > 0 && (
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2 p-3">
                      {v.media.map((a) => (
                        <MediaTile
                          key={a.id}
                          asset={a}
                          card={cards[a.id]}
                          checked={selected.has(a.id)}
                          onToggle={() => toggle(a.id)}
                          showTime={g.kind === "talk"}
                          onZoom={() =>
                            a.thumbnailUrl && setZoom({ url: a.thumbnailUrl, title: a.title })
                          }
                        />
                      ))}
                    </ul>
                  )}

                  {v.canShowAll && (
                    <div className="px-3 py-1.5">
                      <button
                        type="button"
                        onClick={() => toggleIn(setShowAllText, g.key)}
                        className="text-xs text-slate-500 hover:text-slate-800 underline underline-offset-2"
                      >
                        {showAllText.has(g.key)
                          ? `${topic}の話が見つからなかったテキストを隠す`
                          : `${topic}の話が見つからなかったテキストも表示 (${v.hiddenCount} 件)`}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex items-center gap-3 flex-wrap">
        {suggested.size > 0 && (
          <button
            type="button"
            onClick={() => setSelected((s) => new Set([...s, ...suggested]))}
            disabled={pending}
            className="h-9 px-3 rounded-full border border-slate-200 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            おすすめ {suggested.size} 件を選ぶ
          </button>
        )}
        <button
          type="button"
          onClick={apply}
          disabled={pending || targetIds.length === 0}
          className="h-9 px-4 rounded-full bg-slate-900 text-white text-sm hover:bg-slate-800 disabled:opacity-50"
        >
          企画に反映 ({targetIds.length})
        </button>
        {msg && (
          <span role="status" className="text-xs text-slate-500">
            {msg}
          </span>
        )}
        {parkedTotal > 0 && (
          <span className="text-xs text-amber-700">
            畳んでいる所で選んだ {parkedTotal} 件は反映しません（開くと対象に戻ります）
          </span>
        )}
      </div>

      <Lightbox src={zoom?.url ?? null} alt={zoom?.title ?? ""} onClose={() => setZoom(null)} />
    </div>
  );
}

/** 「おすすめ」= 本文にその話題があるブログ / 開催日前後のトーク。**チェックはしない**、まとめて入れる導線に使うだけ */
function suggestedIds(groups: CandidateGroup[]): Set<string> {
  return new Set(
    groups.flatMap((g) =>
      g.assets.filter((a) => a.suggested && !a.inDossier).map((a) => a.id)
    )
  );
}

/** 何も勧めておらず、ドシエにも入っていない = 最初から畳んでおくグループ */
function uninterestingKeys(groups: CandidateGroup[]): Set<string> {
  return new Set(
    groups.filter((g) => g.assets.every((a) => !a.suggested && !a.inDossier)).map((g) => g.key)
  );
}

/** 候補の書き出し (切ってあれば末尾が …)。続きは開いたときに読む */
function candidatePreview(text: string | null, talk: boolean): MaterialPreview | null {
  if (!text) return null;
  const more = text.endsWith("…");
  return { talk, texts: [{ type: talk ? "message_body" : "body", text: more ? text.slice(0, -1) : text, more }] };
}

/** テキスト 1 件。題だけでは判断できないので本文の頭を出す */
function TextRow({
  asset,
  checked,
  onToggle,
  talk,
  showTime,
}: {
  asset: CandidateAsset;
  checked: boolean;
  onToggle: () => void;
  talk: boolean;
  showTime: boolean;
}) {
  const preview = useMemo(() => candidatePreview(asset.textPreview, talk), [asset.textPreview, talk]);
  const head = (
    <span className="flex min-h-6 items-center gap-2">
      <span className={"truncate text-sm " + (asset.inDossier ? "text-slate-400" : "text-slate-800")}>{asset.title}</span>
      <span className="ml-auto shrink-0 text-xs text-slate-500">
        {asset.canonicalDate ? formatDate(asset.canonicalDate, showTime) : ""}
      </span>
    </span>
  );
  const below = (
    <div className="-mt-2 pb-2.5 pl-[2.875rem] pr-3">
      <FoldingMaterial assetId={asset.id} preview={preview} bare dense />
    </div>
  );
  if (asset.inDossier) {
    return (
      <li>
        <div className="flex items-start gap-2.5 px-3 py-2.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center text-emerald-600">
            <Check size={16} aria-hidden />
            <span className="sr-only">企画に追加済み</span>
          </span>
          <div className="min-w-0 flex-1">{head}</div>
        </div>
        {below}
      </li>
    );
  }
  return (
    <li>
      <PickRow on={checked} onToggle={onToggle} below={below}>
        {head}
      </PickRow>
    </li>
  );
}

/** 画像 / 動画 1 件。何が写っているかで選ぶので、並べて大きく出す */
function MediaTile({
  asset,
  card,
  checked,
  onToggle,
  onZoom,
  showTime,
}: {
  asset: CandidateAsset;
  checked: boolean;
  onToggle: () => void;
  onZoom: () => void;
  showTime: boolean;
  card?: MaterialCard;
}) {
  const Icon = asset.kind === "video" ? Video : ImageIcon;
  const image = asset.thumbnailUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={asset.thumbnailUrl}
      alt=""
      className="aspect-square w-full bg-slate-100 object-cover"
      loading="lazy"
      decoding="async"
    />
  ) : (
    <span className="flex aspect-square w-full items-center justify-center bg-slate-100 text-slate-400">
      <Icon size={20} />
    </span>
  );
  return (
    <li>
      <div className="relative">
        {asset.inDossier ? (
          // 選び直せないので、丸ではなく文字の札で出す
          <div className="relative overflow-hidden rounded-lg">
            <div className="opacity-60">{image}</div>
            <span className="absolute left-1 top-1 inline-flex items-center gap-0.5 rounded bg-white px-1 py-0.5 text-[0.72rem] font-medium text-emerald-700 shadow-sm">
              <Check size={12} aria-hidden /> 追加済み
            </span>
          </div>
        ) : (
          <PickImage on={checked} onToggle={onToggle} label={asset.title} title={asset.title}>
            {image}
          </PickImage>
        )}
        {asset.thumbnailUrl && (
          <button
            type="button"
            onClick={onZoom}
            aria-label={`${asset.title} を拡大`}
            className="absolute bottom-1.5 left-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-slate-950/70 text-white hover:bg-slate-950"
          >
            <Maximize2 size={14} aria-hidden />
          </button>
        )}
        {asset.kind === "video" && (
          <span className="pointer-events-none absolute right-1.5 top-1.5 rounded bg-slate-950/70 p-1 leading-none text-white">
            <Video size={12} aria-hidden />
            <span className="sr-only">動画</span>
          </span>
        )}
      </div>
      <p
        className={
          "mt-1 text-[0.72rem] leading-tight line-clamp-2 " +
          (asset.inDossier ? "text-slate-400" : "text-slate-600")
        }
        title={asset.title}
      >
        {asset.title}
      </p>
      {asset.canonicalDate && (
        // 同じ題のスクショが並ぶので、時刻が無いと見分けられない
        <p className="text-[0.72rem] text-slate-400 tabular-nums">
          {formatDate(asset.canonicalDate, showTime)}
        </p>
      )}
      {card && <FoldingMaterial assetId={asset.id} preview={card.preview} bare dense />}
    </li>
  );
}

/** グループの読み上げ名 (ブログは題、トーク / その他は種別ラベル) */
function groupName(g: CandidateGroup): string {
  return g.title || MEETGREET_CANDIDATE_GROUP_LABELS[g.kind];
}
