"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { DraftOffer } from "./draft-offer";
import { useKeptDraft } from "./use-kept-draft";

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** 欄の名前 → 値。チェックは "on" / "" */
export type FormValues = Record<string, string>;

const SKIP = new Set(["hidden", "file", "submit", "button", "password"]);
const fieldsOf = (form: HTMLFormElement) => ([...form.elements] as Field[]).filter((e) => e.name && "value" in e && (!SKIP.has(e.type) || "draft" in e.dataset));
const isCheck = (e: Field): e is HTMLInputElement => e.type === "checkbox";
const valuesOf = (form: HTMLFormElement): FormValues => Object.fromEntries(fieldsOf(form).map((e) => [e.name, isCheck(e) ? (e.checked ? "on" : "") : e.value]));
const clean = (s: string | undefined) => (s ?? "").replace(/\r\n/g, "\n").trim();

/** 欄に値を入れる。React が値を持つ欄にも伝わるよう、素の setter と本物のイベントで入れる */
function fill(form: HTMLFormElement, values: FormValues) {
  for (const e of fieldsOf(form)) {
    const v = values[e.name];
    if (v === undefined) continue;
    if (isCheck(e)) {
      if (e.checked !== (v === "on")) e.click();
      continue;
    }
    if (e.value === v) continue;
    const proto = e instanceof HTMLSelectElement ? HTMLSelectElement : e instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(e, v);
    e.dispatchEvent(new Event(e instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  }
}

/**
 * ふつうの `<form action>` の書きかけを控える。欄は名前で見分ける。
 * 画面の状態を映すだけの hidden は、`data-draft` を付けると控え、戻すのは `onTake` に任せる
 */
export function useFormDraft(name: string, version: string, onTake?: (values: FormValues) => void) {
  const ref = useRef<HTMLFormElement>(null);
  const first = useRef<FormValues | null>(null);
  const [patch, setPatch] = useState<FormValues | null>(null);
  /** 送った中身と、できたか。React は送り終えると、失敗でも欄を元に戻す */
  const sent = useRef<{ values: FormValues; ok: boolean } | null>(null);

  /** 開いたとき (か、保存して欄が新しくなったとき) の版 */
  const [base, setBase] = useState(version);
  const versionNow = useRef(version);
  versionNow.current = version;

  /** React が欄を戻してから、書いた分を入れ直すまで。空の欄を控えない */
  const resetting = useRef(false);
  const read = useCallback(() => {
    if (!ref.current || !first.current || resetting.current) return;
    const from = first.current;
    const changed = Object.entries(valuesOf(ref.current)).filter(([k, v]) => v !== (from[k] ?? ""));
    const next = changed.length ? Object.fromEntries(changed) : null;
    setPatch((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, []);
  useEffect(() => {
    const form = ref.current;
    if (!form) return;
    first.current ??= valuesOf(form);
    const onReset = () => {
      // このイベントのあとで欄が戻る。送っているあいだに書き足した分も、ここで拾う
      const typed = valuesOf(form);
      const last = sent.current;
      sent.current = null;
      resetting.current = true;
      window.setTimeout(() => {
        if (last && !last.ok) fill(form, typed);
        else {
          first.current = valuesOf(form);
          setBase(versionNow.current);
          if (last) fill(form, Object.fromEntries(Object.entries(typed).filter(([k, v]) => v !== last.values[k])));
        }
        resetting.current = false;
        read();
      });
    };
    form.addEventListener("input", read);
    form.addEventListener("change", read);
    form.addEventListener("reset", onReset);
    return () => {
      form.removeEventListener("input", read);
      form.removeEventListener("change", read);
      form.removeEventListener("reset", onReset);
    };
  }, [read]);
  // 画面の裏で別の保存が入って描き直されたとき (ふぃたんの操作など)。触っていない欄は、新しい値を「開いたときの値」にする
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    if (!ref.current || !first.current || sent.current || resetting.current) return;
    seen.current = version;
    for (const [k, v] of Object.entries(valuesOf(ref.current))) if (!patch || !(k in patch)) first.current[k] = v;
    if (!patch) setBase(version);
  }, [version, patch]);
  // 店の検索のように、打たずに欄が埋まったとき
  useEffect(read);

  const draft = useKeptDraft<FormValues>({
    storageKey: `akashic:draft:${name}`,
    base,
    patch,
    isSaved: (p) => Object.entries(p).every(([k, v]) => clean(v) === clean(first.current?.[k])),
  });
  return {
    ref,
    /** Server Action を包む。エラーを返したら、書いた中身を欄に戻す */
    save: <R,>(run: () => Promise<R>) => {
      const mine = { values: ref.current ? valuesOf(ref.current) : {}, ok: false };
      sent.current = mine;
      return draft.save(run, (r) => (mine.ok = !(r as { error?: unknown } | null | undefined)?.error));
    },
    offer: (
      <DraftOffer
        offer={draft.offer}
        text={draft.offer ? Object.values(draft.offer.patch).join("\n") : undefined}
        onTake={() =>
          draft.take((p) => {
            // チェックで開く欄があるので、先に入れてから、開いた欄にもう一度入れる
            const all = { ...first.current, ...p };
            onTake?.(all);
            if (ref.current) fill(ref.current, all);
            window.setTimeout(() => {
              if (ref.current) fill(ref.current, all);
              read();
            });
          })
        }
        onDiscard={draft.discard}
      />
    ),
  };
}

/** 書きかけを控えるフォーム。サーバーが描いた欄をそのまま包める */
export function DraftForm({ name, version, action, className, children }: { name: string; version: string; action: (formData: FormData) => Promise<void>; className?: string; children: ReactNode }) {
  const draft = useFormDraft(name, version);
  return (
    <form ref={draft.ref} action={(fd) => draft.save(() => action(fd))} className={className}>
      {draft.offer}
      {children}
    </form>
  );
}
