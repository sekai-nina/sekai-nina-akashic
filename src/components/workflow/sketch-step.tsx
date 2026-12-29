"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { Check, Crop, Maximize2, Sparkles, X } from "lucide-react";
import type { SketchCandidate, SketchSourceAsset } from "@/lib/meetgreet/types";
import type { CropMap, CropRect } from "@/lib/meetgreet/crop";
import { maxReferencePhotos } from "@/lib/meetgreet/config";
import { isUploadedSketchKey } from "@/lib/meetgreet/sketch-refs";
import { CropEditor } from "./crop-editor";
import { PickImage } from "@/components/pick-image";
import { ImageViewer } from "./image-viewer";
import { RefUpload } from "./ref-upload";
import { SketchUpload } from "./sketch-upload";
import { ownerApiPath, WORKFLOW_OWNER_THIS, type WorkflowOwner } from "./owner";

type Fail = { ok: false; error: string };

/**
 * 器ごとの Server Action (bind 済み)。ミーグリとライブで返りの形は同じ
 */
export interface SketchStepActions {
  /** 生成前に追加指示を保存する */
  saveExtraPrompt: (extra: string) => Promise<{ ok: true } | Fail>;
  generate: (options: {
    assetIds: string[];
    refKeys: string[];
    frameIds?: string[];
    revisionOf?: string;
    revisionNote?: string;
  }) => Promise<{ ok: true; candidates: { key: string; url: string }[] } | Fail>;
  saveCrops: (changes: Record<string, CropRect | null>) => Promise<{ ok: true } | Fail>;
  select: (key: string) => Promise<{ ok: true } | Fail>;
  /** 映像のコマを参照から外す (ライブだけ) */
  removeFrame?: (frameId: string) => Promise<{ ok: true } | Fail>;
}

/** ライブ映像の衣装のコマ (docs/live-frames.md)。コマを入れていないライブには渡さない */
export interface SketchFrames {
  /** 選ぶ画面。null なら入口を出さない */
  href: string | null;
  /** 登録してある衣装とコマの数 */
  outfits: number;
  total: number;
  /** 参照に入れたコマ */
  refs: { id: string; title: string; url: string | null; thumbUrl: string | null }[];
}

interface Props {
  owner: WorkflowOwner;
  /** ライブの衣装 1 着のスケッチ (docs/live-outfits.md)。縦長で、記事のサムネではない */
  outfitId?: string;
  actions: SketchStepActions;
  sources: SketchSourceAsset[];
  candidates: SketchCandidate[];
  selectedKey: string | null;
  extraPrompt: string;
  /** 参照写真の切り抜き枠 (#136) */
  crops: CropMap;
  /** 画風の見本。何を参考にしているかを見せる (#136) */
  styleReference: { url: string | null; isDefault: boolean; canEdit: boolean };
  /** その回だけの参考画像 (#159)。ドシエには入っていない */
  refs: { key: string; name: string; url: string }[];
  frames?: SketchFrames | null;
  /** 生成の前に「費用がかかります」の確認を挟む (作業台から押すとき) */
  confirmCost?: boolean;
}

/** 参照に使える 1 枚。ドシエの画像とアップロードした参考画像を同じ形で扱う */
interface PickItem {
  id: string;
  title: string;
  url: string | null;
  /** 企画の画像 / アップロードした参考画像 (#159) / 映像のコマ。切り抜きの元と消せるかが変わる */
  from: "dossier" | "upload" | "frame";
  /** 映像のコマだけ。並べるときの小さい画像 (拡大と切り抜きは `url`) */
  thumbUrl?: string | null;
}

const textareaCls =
  "w-full px-3 py-2 rounded-md border border-slate-200 bg-white text-sm text-slate-900 outline-none focus:border-slate-400";

/**
 * スケッチ。手元の絵をそのまま入れる (SketchUpload) か、AI で作る。どちらも同じ候補の一覧に並ぶ。
 * AI は、ドシエの画像から参照を選び、候補を 2 枚作って 1 枚を確定する。
 * 気に入らなければ候補を 1 枚選んで修正指示を書き、それを元に作り直す。
 */
export function SketchStep({
  owner,
  outfitId,
  actions,
  sources,
  candidates,
  selectedKey,
  extraPrompt,
  crops,
  styleReference,
  refs,
  frames = null,
  confirmCost = false,
}: Props) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [cropping, setCropping] = useState<PickItem | null>(null);
  /** 拡大表示している写真 (viewable の何番目か) */
  const [viewing, setViewing] = useState<number | null>(null);
  /** 衣装 1 着のとき、描く道具は候補があればたたんでおく (絵を決めて曲へ進めるように) */
  const [toolsOpen, setToolsOpen] = useState(candidates.length === 0);

  // 映像のコマは、選ぶ画面で選んであるので最初から選んだ状態で出す
  const [picked, setPicked] = useState<Set<string>>(() => new Set(frames?.refs.slice(0, maxReferencePhotos(false)).map((f) => f.id)));
  /** × で外したコマ。保存を待たずに一覧から消し、失敗したら戻す */
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [, startRemove] = useTransition();
  const [extra, setExtra] = useState(extraPrompt);
  const extraId = useId();
  const [revisionOf, setRevisionOf] = useState<string | null>(null);
  const [revisionNote, setRevisionNote] = useState("");

  // 作り直しでは直す候補で 1 枚使うので、写真の上限がその分下がる
  const limit = maxReferencePhotos(!!revisionOf);
  /** 映像のコマ + ドシエの画像 + アップロードした参考画像 (#159) */
  const items = useMemo<PickItem[]>(
    () => [
      ...(frames?.refs ?? []).filter((f) => !removing.has(f.id)).map((f) => ({ ...f, from: "frame" as const })),
      ...sources.map((a) => ({ id: a.id, title: a.title, url: a.thumbnailUrl, from: "dossier" as const })),
      ...refs.map((r) => ({ id: r.key, title: r.name, url: r.url, from: "upload" as const })),
    ],
    [frames, removing, sources, refs]
  );
  const sourceIds = useMemo(() => new Set(items.map((a) => a.id)), [items]);
  const refKeys = useMemo(() => new Set(refs.map((r) => r.key)), [refs]);
  const frameIds = useMemo(() => new Set(frames?.refs.map((f) => f.id)), [frames]);
  // 開いたまま選び直したとき、増えたコマも選んだ状態にする
  const seenFrames = useRef(frameIds);
  useEffect(() => {
    const added = [...frameIds].filter((id) => !seenFrames.current.has(id));
    seenFrames.current = frameIds;
    if (added.length > 0) setPicked((s) => new Set([...s, ...added]));
    // 保存できて一覧から無くなったら印を消す (選び直したときに、また出せるように)
    setRemoving((s) => (s.size === 0 ? s : new Set([...s].filter((id) => frameIds.has(id)))));
  }, [frameIds]);
  // ドシエから外された画像が選ばれたままにならないようにする
  useEffect(() => {
    setPicked((s) => {
      const next = new Set([...s].filter((id) => sourceIds.has(id)));
      return next.size === s.size ? s : next;
    });
  }, [sourceIds]);
  const overLimit = picked.size > limit;
  /** 拡大して見られる写真 (画像のあるものだけ) */
  const viewable = useMemo(
    () => items.flatMap((a) => (a.url ? [{ id: a.id, url: a.url, title: a.title }] : [])),
    [items]
  );

  function togglePhoto(id: string) {
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function generate() {
    if (picked.size === 0) {
      setMsg("参照にする写真を選んでください");
      return;
    }
    if (overLimit) {
      setMsg(
        revisionOf
          ? `作り直しでは直す候補で 1 枚使うので、写真は ${limit} 枚までです`
          : `参照にできる写真は ${limit} 枚までです`
      );
      return;
    }
    setMsg("生成中… 1 分ほどかかります");
    startTransition(async () => {
      // 追加指示は生成の前に保存する。**失敗したら生成しない**
      // (サーバーは保存済みの指示を読むので、古い内容で 1 分かけて作ってしまう)
      if (extra !== extraPrompt) {
        const saved = await actions.saveExtraPrompt(extra).catch(
          (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "保存に失敗しました" })
        );
        if (!saved.ok) {
          setMsg(`追加指示を保存できませんでした: ${saved.error}`);
          return;
        }
      }
      const res = await actions.generate({
        // アセットと参考画像は別々に渡す (サーバー側の検査が違う)
        assetIds: [...picked].filter((id) => !refKeys.has(id) && !frameIds.has(id)),
        refKeys: [...picked].filter((id) => refKeys.has(id)),
        ...(frameIds.size > 0 ? { frameIds: [...picked].filter((id) => frameIds.has(id)) } : {}),
        ...(revisionOf ? { revisionOf, revisionNote } : {}),
      }).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      setMsg(`${res.candidates.length} 枚できました`);
      if (candidates.length === 0) setToolsOpen(false);
      setRevisionOf(null);
      setRevisionNote("");
    });
  }

  /** 切り抜き枠を保存する。`null` で枠を外す */
  function saveCrop(assetId: string, rect: CropRect | null) {
    setMsg(rect ? "切り抜きを保存中…" : "切り抜きを外しています…");
    startTransition(async () => {
      const res = await actions.saveCrops({ [assetId]: rect }).catch(
        (e: unknown) => ({
          ok: false as const,
          error: e instanceof Error ? e.message : "通信に失敗しました",
        })
      );
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      setMsg(rect ? "切り抜きを保存しました" : "切り抜きを外しました");
      setCropping(null);
    });
  }

  /** 参考画像を消す (#159)。R2 の実体ごと消える */
  function removeRef(key: string, name: string) {
    if (!confirm(`参考画像「${name}」を消しますか？`)) return;
    setMsg("消しています…");
    startTransition(async () => {
      const res = await fetch(`${ownerApiPath(owner)}/sketch-refs?key=${encodeURIComponent(key)}`, {
        method: "DELETE",
      })
        .then((r) => r.json().then((j: { error?: string }) => ({ ok: r.ok, ...j })))
        .catch(() => ({ ok: false, error: "通信に失敗しました" }));
      if (!res.ok) {
        setMsg(`エラー: ${res.error ?? "消せませんでした"}`);
        return;
      }
      setPicked((p) => {
        const next = new Set(p);
        next.delete(key);
        return next;
      });
      setMsg("消しました");
      router.refresh();
    });
  }

  /** 映像のコマを参照から外す。コマは選ぶ画面に残る */
  function removeFrame(id: string) {
    const remove = actions.removeFrame;
    if (!remove) return;
    const wasPicked = picked.has(id);
    setRemoveError(null);
    setRemoving((s) => new Set([...s, id]));
    startRemove(async () => {
      const res = await remove(id).catch(() => ({ ok: false as const, error: "通信に失敗しました" }));
      if (res.ok) {
        setMsg("参照から外しました（映像の衣装を選ぶ画面で戻せます）");
        return;
      }
      setRemoving((s) => new Set([...s].filter((x) => x !== id)));
      if (wasPicked) setPicked((s) => new Set([...s, id]));
      setRemoveError(`外せなかったので元に戻しました: ${res.error}`);
    });
  }

  function select(key: string) {
    startTransition(async () => {
      const res = await actions.select(key).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      setMsg(res.ok ? (outfitId ? "この絵に確定しました" : "確定しました (記事のサムネになります)") : `エラー: ${res.error}`);
    });
  }

  const canUseAi = sources.length > 0 || (frames?.refs.length ?? 0) > 0;
  const frameEntry = frames?.href && (
    // Link にしない。作業台の本文が未保存のとき、ブラウザの確認 (beforeunload) を出すため
    <a
      href={frames.href}
      className="flex min-h-11 w-full items-center justify-center rounded-full border border-slate-900 px-4 text-sm font-semibold text-slate-900 hover:bg-slate-50 sm:w-fit"
    >
      {frames.refs.length > 0 ? outfitId ? "この衣装のコマを選び直す" : "映像の衣装を選び直す" : outfitId ? `この衣装のコマを選ぶ（${frames.total} 枚）` : `映像の衣装を見る（${frames.outfits} 着・${frames.total} 枚）`}
    </a>
  );
  const ownUpload = (
    <SketchUpload owner={owner} outfitId={outfitId} candidates={candidates} selectedKey={selectedKey} select={actions.select} />
  );
  const candidateList = candidates.length > 0 && (
    <div>
      <span className="block text-xs font-medium text-slate-600 mb-1.5">
        候補（新しい順）
      </span>
      <ul className={outfitId ? "grid grid-cols-2 gap-3" : "grid grid-cols-1 sm:grid-cols-2 gap-3"}>
        {candidates.map((c, i) => {
          const isSelected = c.key === selectedKey;
          return (
            <li
              key={c.key}
              className={
                "relative rounded-md border overflow-hidden " +
                (isSelected ? "border-emerald-500 ring-1 ring-emerald-200" : "border-slate-200")
              }
            >
              <a href={c.url} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={c.url}
                  alt={`スケッチ候補 ${i + 1}${isSelected ? "（確定済み）" : ""}`}
                  className="w-full bg-white"
                />
              </a>
              {isUploadedSketchKey(c.key) && (
                <span className="absolute left-1 top-1 rounded bg-slate-950/80 px-1.5 py-0.5 text-[0.72rem] text-white">手元の絵</span>
              )}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap px-2 py-1.5 border-t border-slate-100">
                {isSelected ? (
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-700">
                    <Check size={12} /> 確定済み
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => select(c.key)}
                    disabled={pending}
                    className={outfitId ? "min-h-10 w-full rounded-full bg-slate-900 px-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50" : "text-xs text-slate-700 hover:text-slate-900 underline underline-offset-2 disabled:opacity-50"}
                  >
                    {outfitId ? "この絵に決める" : "これにする"}
                  </button>
                )}
                {canUseAi && (
                  <button
                    type="button"
                    onClick={() => {
                      setRevisionOf(c.key);
                      setToolsOpen(true);
                      setMsg(null);
                    }}
                    disabled={pending}
                    className="ml-auto text-xs text-slate-500 hover:text-slate-800 disabled:opacity-50"
                  >
                    {isUploadedSketchKey(c.key) ? "AI で直す" : "これを直す"}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );

  if (!canUseAi) {
    return (
      <div className="space-y-4">
        {ownUpload}
        {frameEntry}
        <p className="text-xs text-slate-500">
          {frames
            ? "AI で作るには、企画の画像か、映像の衣装のコマが要ります。"
            : "AI で作るには、企画の画像が要ります。先に素材を反映してください。"}
        </p>
        <p role="status" className="text-xs text-slate-500">{msg}</p>
        {candidateList}
      </div>
    );
  }

  const tools = (
    <>
      {ownUpload}
      {frameEntry}

      {/* 列の数は画面ではなく、この欄の幅で決める (作業台は欄の幅を変えられる) */}
      <div className="@container">
        {/* 写真を送っても、選んだ枚数が見えるように上に残す */}
        <div className="sticky top-0 z-10 mb-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span role="status" className={"text-sm font-semibold tabular-nums " + (overLimit ? "text-red-700" : "text-slate-900")}>
              選択中 {picked.size} / 最大 {limit} 枚
            </span>
            <span className="text-[0.72rem] text-slate-500">{outfitId ? "この衣装だけを選ぶ（足元まで見えるものを 1 枚以上）" : "その日の服装・髪型が分かるものを選ぶ"}</span>
          </div>
          {frames && overLimit && (
            <p role="alert" className="text-xs font-medium text-red-700">
              {picked.size - limit} 枚多く選んでいます。写真を押して外してください（映像のコマと企画の写真を合わせて {limit} 枚まで）
            </p>
          )}
          {removeError && <p role="alert" className="text-xs font-medium text-red-700">{removeError}</p>}
        </div>
        <ul className={"grid grid-cols-3 gap-2 sm:@[19rem]:grid-cols-5" + (frames ? " items-start" : "")} role="group" aria-label="参照にする写真">
          {items.map((a) => {
            const on = picked.has(a.id);
            const crop = crops[a.id];
            return (
              <li key={a.id} className={"relative" + (a.from === "frame" ? " mb-3" : "")}>
                <PickImage on={on} onToggle={() => togglePhoto(a.id)} label={`${a.title} を参照にする`} title={a.title}>
                  {a.url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={a.thumbUrl ?? a.url}
                      alt=""
                      className={"w-full h-20 object-cover bg-slate-100" + (a.from === "frame" ? " object-top" : "")}
                      loading="lazy"
                      decoding="async"
                    />
                  ) : (
                    <span className="flex h-20 items-center justify-center bg-slate-100 text-[0.72rem] text-slate-400 px-1 text-center">
                      {a.title}
                    </span>
                  )}
                </PickImage>
                {a.url && (
                  <button
                    type="button"
                    onClick={() => setViewing(viewable.findIndex((v) => v.id === a.id))}
                    aria-label={`${a.title} を拡大`}
                    title="拡大して見る"
                    className="absolute bottom-1 left-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-slate-600 shadow-sm hover:bg-white"
                  >
                    <Maximize2 size={12} aria-hidden />
                  </button>
                )}
                {a.url && (
                  <button
                    type="button"
                    onClick={() => setCropping(a)}
                    disabled={pending}
                    aria-label={`${a.title} を切り抜く${crop ? "（切り抜き済み）" : ""}`}
                    title={crop ? "切り抜き済み（押すと直せます）" : "切り抜く"}
                    className={
                      "absolute bottom-1 right-1 inline-flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-full px-2 text-[0.72rem] shadow-sm disabled:opacity-50 " +
                      (crop
                        ? "bg-emerald-600 text-white hover:bg-emerald-700"
                        : "bg-white/90 text-slate-600 hover:bg-white")
                    }
                  >
                    <Crop size={12} aria-hidden />
                    {/* 小さい写真では、左の拡大ボタンに重なるので色だけにする (読み上げ・title には出る) */}
                    {crop && <span className="sm:hidden sm:@[23rem]:inline">済</span>}
                  </button>
                )}
                {(a.from === "frame" ? !!actions.removeFrame : a.from !== "dossier") && (
                  <button
                    type="button"
                    onClick={() => (a.from === "frame" ? removeFrame(a.id) : removeRef(a.id, a.title))}
                    disabled={pending}
                    aria-label={`${a.title} を${a.from === "frame" ? "参照から外す" : "消す"}`}
                    title={a.from === "frame" ? "参照から外す" : "この参考画像を消す"}
                    className="absolute top-1 right-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-white/90 text-slate-500 shadow-sm hover:bg-white hover:text-rose-600 disabled:opacity-50"
                  >
                    <X size={11} aria-hidden />
                  </button>
                )}
                {a.from === "frame" && (
                  // 作業台の幅では写真が小さく、上に重ねるとボタンに隠れる
                  <p className="absolute inset-x-0 top-full text-center text-[0.72rem] leading-4 text-slate-600">{a.title.split(" ").slice(0, 2).join(" ")}</p>
                )}
              </li>
            );
          })}
        </ul>
        <p className="mt-1.5 text-[0.72rem] text-slate-500">
          写真の左下で拡大して見られます。ツーショットは右下の切り抜きで本人だけにしてください（隣の人の髪型や服がスケッチに混ざります）
        </p>
      </div>

      <div className="flex items-start gap-3 rounded-md border border-slate-200 bg-slate-50 p-3">
        {styleReference.url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={styleReference.url}
            alt="画風の見本"
            className="w-24 shrink-0 rounded border border-slate-200 bg-white"
          />
        ) : (
          <span className="flex h-16 w-24 shrink-0 items-center justify-center rounded border border-slate-200 bg-white text-[0.72rem] text-slate-400">
            見本なし
          </span>
        )}
        <div className="min-w-0 text-xs text-slate-600">
          <p className="font-medium text-slate-700">画風の見本</p>
          <p className="mt-0.5 leading-relaxed">
            毎回この 1 枚を参考に描かせています（直前の結果を参照し続けると、コピーのコピーで
            画風がずれていくため）。
            {styleReference.isDefault ? "いまは既定の見本です。" : "差し替え済みの見本です。"}
          </p>
          {styleReference.canEdit && (
            <a href="/admin/sketch" className="mt-1 inline-block text-slate-500 hover:underline">
              見本とプロンプトを変える
            </a>
          )}
        </div>
      </div>

      {!outfitId && <RefUpload owner={owner} />}

      <div>
        <label className="block text-xs font-medium text-slate-600 mb-1.5" htmlFor={extraId}>
          {outfitId
            ? "この衣装だけの追加指示 (任意。動きや、間違えやすい所)"
            : `${WORKFLOW_OWNER_THIS[owner.kind]}だけの追加指示 (任意。どの${owner.kind === "live" ? "" : "髪型・"}衣装を中央にするか、配置の希望など)`}
        </label>
        <textarea
          id={extraId}
          className={textareaCls}
          rows={2}
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          placeholder={
            outfitId
              ? "例: 動き：Tシャツ。片手を肩の横で軽く振る。靴下は黒、靴は黒"
              : owner.kind === "live"
                ? "例: 中央は 1 曲目のワンピース、左右にアンコールの T シャツとユニット曲の衣装を置いてほしい"
                : "例: 中央はハーフアップ、左右に帽子ありと後ろ姿を置いてほしい"
          }
        />
        <p className="mt-1 text-[0.72rem] text-slate-500">
          顔を描かない・写真のポーズや背景を写さない・服の絵柄やロゴを細かく写さない、の 3 つは、ここや修正指示より優先されます
        </p>
      </div>

      {revisionOf && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
          <p className="text-xs text-amber-800 mb-1.5">
            選んだ候補をもとに作り直します。直したいところを書いてください。
          </p>
          <textarea
            className={textareaCls}
            rows={2}
            value={revisionNote}
            onChange={(e) => setRevisionNote(e.target.value)}
            placeholder="例: 袖のふくらみをもっと大きく、中央の髪をもう少し明るく"
            aria-label="修正指示"
            autoFocus={!!outfitId}
          />
          <button
            type="button"
            onClick={() => setRevisionOf(null)}
            className="mt-1.5 text-[0.72rem] text-amber-700 hover:underline"
          >
            作り直しをやめる
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {confirming ? (
          <span role="group" aria-label="生成の確認" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            画像の生成は費用がかかります (1 回で候補 2 枚)。生成しますか？
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                generate();
              }}
              className="inline-flex h-7 items-center gap-1 rounded-full bg-slate-900 px-3 text-white hover:bg-slate-800"
            >
              <Sparkles size={12} /> 生成する
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="h-7 rounded-full border border-amber-300 px-3 hover:bg-amber-100">
              やめる
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => (confirmCost && picked.size > 0 && !overLimit ? setConfirming(true) : generate())}
            disabled={pending || picked.size === 0 || overLimit}
            className="inline-flex items-center gap-1 h-9 px-4 rounded-full bg-slate-900 text-white text-sm hover:bg-slate-800 disabled:opacity-50"
          >
            <Sparkles size={14} /> {revisionOf ? "作り直す" : "候補を生成"}
          </button>
        )}
        {msg && <span className="text-xs text-slate-500">{msg}</span>}
      </div>

      {cropping && (
        <CropEditor
          // **サムネイルではなく、サーバーが実際に切る画像**の上で枠を引く
          // (サムネイルは出どころで向きが変わり、座標系が揃わない)
          // 参考画像は R2 の実体 (保存時に正立にしてある)、ドシエの画像は
          // 「サーバーが実際に切る画像」を返す route。どちらも正立で座標系が揃う (映像のコマも実体そのもの)
          src={
            cropping.from !== "dossier"
              ? (cropping.url ?? "")
              : `${ownerApiPath(owner)}/sketch-reference/${cropping.id}`
          }
          title={cropping.title}
          value={crops[cropping.id] ?? null}
          saving={pending}
          onSave={(rect) => saveCrop(cropping.id, rect)}
          onClear={() => saveCrop(cropping.id, null)}
          onClose={() => setCropping(null)}
        />
      )}

      {viewing !== null && viewing >= 0 && (
        <ImageViewer
          images={viewable}
          index={viewing}
          onIndex={setViewing}
          onClose={() => setViewing(null)}
          picked={(id) => picked.has(id)}
          onToggle={togglePhoto}
          status={`選択中 ${picked.size} / ${limit} 枚`}
        />
      )}
    </>
  );

  if (outfitId) {
    // 候補の有無で枠の形を変えない。変えると、最初の 1 枚を入れたときに SketchUpload が作り直され、完了の知らせが消える
    return (
      <div className="space-y-3">
        {candidateList}
        {!toolsOpen && msg && <p role="status" className="text-xs text-slate-500">{msg}</p>}
        <details open={toolsOpen} onToggle={(e) => setToolsOpen(e.currentTarget.open)} className="rounded-md border border-slate-200 px-3">
          <summary className="min-h-11 cursor-pointer py-3 text-sm text-slate-700">{candidates.length > 0 ? "描き直す・候補を足す" : "絵を描く・手元の絵を入れる"}</summary>
          <div className="space-y-4 pb-3">{tools}</div>
        </details>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {tools}
      {candidateList}
    </div>
  );
}
