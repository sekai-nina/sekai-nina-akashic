import { Annotation, ChangeSet, EditorSelection, EditorState, StateEffect, StateField, Transaction, type ChangeSpec, type Extension, type Text, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import {
  findFigures,
  figureMarkdown,
  imageSpot,
  insertBlock,
  moveFigure,
  placedImageOf,
  removeFigure,
  smallImageUrl,
  withCaption,
  type BodyFigure,
} from "@/lib/articles/body-images";

/**
 * 本文のエディタで、画像の行を絵で見せる (CodeMirror 6 の拡張)。
 *
 * - **本文の文字は Markdown のまま。** 画像の行と説明の行を、絵・説明の欄・上へ・下へ・消すのカードに置き換えて見せるだけ
 * - 文を打つ所をカードに隣り合わせない。カーソルは必ずカードの前か後ろの行に置く (`guard`)。カードの端で打つと、
 *   画像の行に文字が混ざって図が壊れるうえ、変換中の文字を直すと日本語入力が切れるため
 * - 上げている途中の画像は、本文に入れずにカードだけを出す (`Uploads`)。終わったら本文に入れるので、失敗しても文は変わらない
 */

const cache = new WeakMap<Text, BodyFigure[]>();
function figuresOf(doc: Text): BodyFigure[] {
  let found = cache.get(doc);
  if (!found) cache.set(doc, (found = findFigures(doc.toString())));
  return found;
}

/** カードからの書き換え。カードの前後を直す `guard` を通さない */
const byCard = Annotation.define<true>();

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
};

const ICONS = {
  up: "m18 15-6-6-6 6",
  down: "m6 9 6 6 6-6",
  remove: "M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6",
};
function iconButton(icon: keyof typeof ICONS, label: string, onClick: () => void) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[icon]);
  svg.append(path);
  const button = el("button", { type: "button", title: label, className: `cm-figure-button cm-figure-${icon}` }, svg);
  button.setAttribute("aria-label", label);
  button.addEventListener("click", onClick);
  return button;
}

/** 絵。小さいほうが無ければ元の絵を、それも無ければ文字を出す */
function picture(small: string, full: string) {
  const img = el("img", { alt: "", draggable: false, decoding: "async", loading: "lazy" });
  const box = el("div", { className: "cm-figure-picture" }, img);
  img.addEventListener("error", () => {
    if (img.src !== full && small !== full) img.src = full;
    else box.replaceChildren("画像を読み込めません");
  });
  img.src = small;
  return box;
}

/** カードの中を押しても、本文の選択を動かさない */
function card(className: string) {
  const dom = el("div", { className: `cm-figure ${className}` });
  dom.addEventListener("mousedown", (e) => {
    if (!(e.target as Element).closest("input, button")) e.preventDefault();
  });
  return dom;
}

// --- 本文にある画像 ---

function figureAt(view: EditorView, dom: HTMLElement): BodyFigure | null {
  if (!view.state.facet(EditorView.editable) || !dom.isConnected) return null;
  const pos = view.posAtDOM(dom);
  return figuresOf(view.state.doc).find((f) => f.from <= pos && pos <= f.to) ?? null;
}

class FigureCard extends WidgetType {
  constructor(
    readonly figure: BodyFigure,
    readonly first: boolean,
    readonly last: boolean,
    readonly selected: boolean,
  ) {
    super();
  }
  eq(o: FigureCard) {
    return o.figure.url === this.figure.url && o.figure.caption === this.figure.caption && o.first === this.first && o.last === this.last && o.selected === this.selected;
  }
  get estimatedHeight() {
    return 330;
  }
  ignoreEvent() {
    return true;
  }
  toDOM(view: EditorView) {
    const { url } = this.figure;
    const dom = card("cm-figure-placed");
    dom.dataset.url = url;
    dom.setAttribute("role", "group");
    dom.setAttribute("aria-label", "画像");
    const input = el("input", { type: "text", placeholder: "説明", className: "input", autocomplete: "off" });
    input.setAttribute("aria-label", "画像の説明");
    input.addEventListener("input", () => {
      input.defaultValue = input.value;
      const f = figureAt(view, dom);
      if (!f) return;
      const insert = withCaption(f, input.value);
      if (insert !== view.state.sliceDoc(f.from, f.to)) {
        view.dispatch({ changes: { from: f.from, to: f.to, insert }, annotations: byCard.of(true), userEvent: "input.type" });
      }
    });
    input.addEventListener("blur", () => {
      const f = figureAt(view, dom);
      if (f) input.defaultValue = input.value = f.caption;
    });
    // 説明を書き終えて Enter を押したら、画像の下で続きを書く (Safari は変換の確定の Enter が keyCode 229 で来る)
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      const f = figureAt(view, dom);
      if (!f) return;
      view.focus();
      view.dispatch({ selection: { anchor: f.to }, scrollIntoView: true });
    });
    const move = (dir: -1 | 1) => () => {
      const f = figureAt(view, dom);
      const r = f && moveFigure(view.state.doc.toString(), f, dir);
      if (!r) return;
      view.dispatch({
        changes: r.change,
        annotations: [byCard.of(true), isolateHistory.of("full")],
        effects: EditorView.scrollIntoView(r.at, { y: "nearest", yMargin: 80 }),
        userEvent: "move.image",
      });
      // カードは作り直されることがある。続けて押せるように、動いた先の同じボタンへ戻す
      requestAnimationFrame(() => {
        const next = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-figure-placed")].find((d) => view.posAtDOM(d) === r.at);
        const button = next?.querySelector<HTMLButtonElement>(dir === -1 ? ".cm-figure-up" : ".cm-figure-down");
        (button?.disabled ? next?.querySelector<HTMLButtonElement>(dir === -1 ? ".cm-figure-down" : ".cm-figure-up") : button)?.focus({ preventScroll: true });
      });
    };
    const from = placedImageOf(url)?.kind;
    dom.append(
      picture(smallImageUrl(url), url),
      el(
        "div",
        { className: "cm-figure-row" },
        input,
        el(
          "div",
          { className: "cm-figure-buttons" },
          iconButton("up", "画像を上へ", move(-1)),
          iconButton("down", "画像を下へ", move(1)),
          iconButton("remove", "画像を消す", () => {
            const f = figureAt(view, dom);
            if (!f) return;
            view.dispatch({
              changes: removeFigure(view.state.doc.toString(), f),
              annotations: [byCard.of(true), isolateHistory.of("full")],
              userEvent: "delete.image",
            });
          }),
        ),
      ),
    );
    if (from) dom.append(el("p", { className: "cm-figure-note" }, from === "device" ? "端末の写真" : "素材の画像"));
    this.fill(dom);
    return dom;
  }
  private fill(dom: HTMLElement) {
    const input = dom.querySelector("input")!;
    // 打っている途中の欄は書き換えない (変換が切れる)
    // 記事のフォームは保存のあとに欄を初めの値へ戻すので、初めの値も合わせておく
    if (document.activeElement !== input) input.defaultValue = input.value = this.figure.caption;
    dom.querySelector<HTMLButtonElement>(".cm-figure-up")!.disabled = this.first;
    dom.querySelector<HTMLButtonElement>(".cm-figure-down")!.disabled = this.last;
    dom.classList.toggle("cm-figure-selected", this.selected);
  }
  updateDOM(dom: HTMLElement) {
    if (dom.dataset.url !== this.figure.url) return false;
    this.fill(dom);
    return true;
  }
}

const figureCards = StateField.define<DecorationSet>({
  create: drawFigures,
  update: (deco, tr) => (tr.docChanged || tr.selection ? drawFigures(tr.state) : deco),
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => view.state.field(f))],
});
function drawFigures(state: EditorState): DecorationSet {
  const { doc, selection } = state;
  const figures = figuresOf(doc);
  if (!figures.length) return Decoration.none;
  const { from, to, empty } = selection.main;
  const text = doc.toString();
  return Decoration.set(
    figures.map((f) =>
      Decoration.replace({
        widget: new FigureCard(f, !text.slice(0, f.from).trim(), !text.slice(f.to).trim(), !empty && from <= f.from && f.to <= to),
        block: true,
      }).range(f.from, f.to),
    ),
  );
}

/** カードの端にカーソルを置かない・カードの行に文をくっつけない */
const guard = EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
  if (!tr.docChanged && !tr.selection) return tr;
  const before = figuresOf(tr.startState.doc);
  if (!before.length && !(tr.docChanged && figuresOf(tr.newDoc).length)) return tr;
  const start = tr.startState.selection.main;

  // 行を上下に動かすキー (Alt+↑↓) は、画像と説明の間に行を割り込ませるので、画像にかかるときは動かさない
  if (tr.docChanged && tr.isUserEvent("move.line")) {
    let hit = false;
    tr.changes.iterChangedRanges((fromA, toA) => {
      hit ||= before.some((f) => fromA <= f.to && toA >= f.from);
    });
    if (hit) return [];
  }

  // 画像のすぐ隣の改行を消そうとしたら、まず画像を選ぶ。もう一度消すと、画像が消える
  if (tr.docChanged && start.empty && tr.isUserEvent("delete") && !tr.annotation(byCard)) {
    let hit: BodyFigure | undefined;
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      if (fromB === toB && toA - fromA === 1) hit ??= before.find((f) => fromA === f.to || toA === f.from);
    });
    if (hit) return { selection: EditorSelection.range(hit.from, hit.to), userEvent: "select" };
  }

  const specs: TransactionSpec[] = [];
  let doc = tr.newDoc;
  let selection = tr.newSelection;
  if (tr.docChanged && !tr.annotation(byCard)) {
    const apart: ChangeSpec[] = [];
    for (const f of before) {
      const from = tr.changes.mapPos(f.from, 1);
      const to = tr.changes.mapPos(f.to, -1);
      if (to <= from) continue;
      if (doc.lineAt(from).from !== from) apart.push({ from, insert: "\n" });
      if (doc.lineAt(to).to !== to) apart.push({ from: to, insert: "\n" });
    }
    if (apart.length) {
      const changes = ChangeSet.of(apart, doc.length);
      doc = changes.apply(doc);
      selection = selection.map(changes);
      specs.push({ changes, sequential: true });
    }
  }

  const { head, empty } = selection.main;
  const figures = figuresOf(doc);
  const i = empty ? figures.findIndex((f) => f.from <= head && head <= f.to) : -1;
  if (i !== -1 && tr.startState.facet(EditorView.editable)) {
    const f = figures[i];
    const back = !tr.docChanged && head < start.head;
    const quiet = tr.docChanged ? {} : { annotations: Transaction.addToHistory.of(false) };
    if (back) {
      if (f.from > 0 && figures[i - 1]?.to !== f.from - 1) specs.push({ selection: { anchor: f.from - 1 }, sequential: true });
      else specs.push({ changes: { from: f.from, insert: "\n" }, selection: { anchor: f.from }, sequential: true, ...quiet });
    } else if (f.to < doc.length && figures[i + 1]?.from !== f.to + 1) {
      specs.push({ selection: { anchor: f.to + 1 }, sequential: true });
    } else {
      specs.push({ changes: { from: f.to, insert: "\n" }, selection: { anchor: f.to + 1 }, sequential: true, ...quiet });
    }
  }
  return specs.length ? [tr, ...specs] : tr;
});

// --- 上げている途中の画像 ---

export type ImageResult = { ok: true; url: string; caption?: string } | { ok: false; error: string };

export interface ImageJob {
  name: string;
  /** 途中で見せる絵 (端末の写真は手元の URL、素材はサムネイル) */
  preview: string | null;
  /** 画像を置いて、URL を返す。`onProgress` は 0〜1 */
  run(onProgress: (rate: number) => void): Promise<ImageResult>;
  /** 入れ終わった・消した・画面を閉じた */
  done?(): void;
}

interface Waiting {
  id: number;
  job: ImageJob;
  /** 0〜1。null は順番待ち・準備中 */
  rate: number | null;
  error: string | null;
}
interface Spot {
  at: Waiting;
  pos: number;
  side: -1 | 1;
  /** 頼んだあとに、本文やカーソルを触ったか (触っていなければ、入れたあとカーソルを画像の下へ移す) */
  touched: boolean;
}

const addWaiting = StateEffect.define<Spot[]>();
const setWaiting = StateEffect.define<Waiting>();
const dropWaiting = StateEffect.define<number>();

const waitingImages = StateField.define<{ list: Spot[]; deco: DecorationSet }>({
  create: () => ({ list: [], deco: Decoration.none }),
  update(value, tr) {
    let { list } = value;
    if (tr.docChanged && list.length) {
      // 先に頼んだ画像が入った所より、後ろに並べる
      const done = tr.effects.find((e) => e.is(dropWaiting))?.value;
      const doneAt = list.findIndex((s) => s.at.id === done);
      list = list.map((s, i) => {
        const pos = tr.changes.mapPos(s.pos, doneAt === -1 ? s.side : i < doneAt ? -1 : 1);
        const line = tr.newDoc.lineAt(pos);
        // 入った画像の下が、次の文の行の頭になることがある。そのときは、その行の上に並べる
        return { ...s, pos, side: i > doneAt && doneAt !== -1 && pos === line.from && line.length ? -1 : s.side, touched: s.touched || doneAt === -1 };
      });
    }
    if (tr.selection && !tr.newSelection.eq(tr.startState.selection) && !tr.annotation(byCard) && list.some((s) => !s.touched)) list = list.map((s) => ({ ...s, touched: true }));
    for (const e of tr.effects) {
      if (e.is(addWaiting)) list = [...list, ...e.value];
      else if (e.is(setWaiting)) list = list.map((s) => (s.at.id === e.value.id ? { ...s, at: e.value } : s));
      else if (e.is(dropWaiting)) list = list.filter((s) => s.at.id !== e.value);
    }
    if (list === value.list) return value;
    const { doc } = tr.state;
    return {
      list,
      deco: Decoration.set(
        list.map((s) => {
          const line = doc.lineAt(Math.min(s.pos, doc.length));
          return Decoration.widget({ widget: new WaitingCard(s.at), block: true, side: s.side }).range(s.side === -1 ? line.from : line.to);
        }),
        true,
      ),
    };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

class WaitingCard extends WidgetType {
  constructor(readonly at: Waiting) {
    super();
  }
  eq(o: WaitingCard) {
    return o.at === this.at;
  }
  get estimatedHeight() {
    return 300;
  }
  ignoreEvent() {
    return true;
  }
  toDOM(view: EditorView) {
    const { id, job } = this.at;
    const dom = card("cm-figure-waiting");
    dom.dataset.id = String(id);
    if (job.preview) dom.append(picture(job.preview, job.preview));
    const status = el("p", { className: "cm-figure-status" });
    status.setAttribute("role", "status");
    const again = el("button", { type: "button", className: "chip" }, "もう一度");
    again.addEventListener("click", () => view.plugin(uploads)?.retry(id));
    const drop = el("button", { type: "button", className: "chip" }, "消す");
    drop.addEventListener("click", () => view.plugin(uploads)?.drop(id));
    dom.append(status, el("progress", { max: 1 }), el("div", { className: "cm-figure-row" }, again, drop));
    this.updateDOM(dom);
    return dom;
  }
  updateDOM(dom: HTMLElement) {
    const { id, job, rate, error } = this.at;
    if (dom.dataset.id !== String(id)) return false;
    const status = dom.querySelector<HTMLElement>(".cm-figure-status")!;
    const text = error ? `${job.name}: ${error}` : rate === null ? "画像を用意しています…" : rate < 1 ? `画像を送っています… ${Math.round(rate * 100)}%` : "画像を置いています…";
    if (status.textContent !== text) status.textContent = text;
    dom.classList.toggle("cm-figure-failed", !!error);
    const bar = dom.querySelector("progress")!;
    bar.hidden = !!error;
    if (rate === null || rate >= 1) bar.removeAttribute("value");
    else bar.value = rate;
    dom.querySelector<HTMLElement>(".cm-figure-row")!.hidden = !error;
    return true;
  }
}

let lastId = 0;

/** 画像を 1 枚ずつ順に置く */
class Uploads {
  private queue: number[] = [];
  private running = false;
  private gone = false;
  constructor(readonly view: EditorView) {}
  destroy() {
    this.gone = true;
    for (const s of this.view.state.field(waitingImages).list) s.at.job.done?.();
  }
  private spot(id: number) {
    return this.view.state.field(waitingImages).list.find((s) => s.at.id === id);
  }
  private set(id: number, patch: Partial<Waiting>) {
    const now = this.spot(id);
    if (!this.gone && now) this.view.dispatch({ effects: setWaiting.of({ ...now.at, ...patch }) });
  }
  add(jobs: ImageJob[], pos: number) {
    if (!jobs.length) return;
    const spot = imageSpot(this.view.state.doc.toString(), pos);
    const spots = jobs.map((job): Spot => ({ at: { id: ++lastId, job, rate: null, error: null }, ...spot, touched: false }));
    this.queue.push(...spots.map((s) => s.at.id));
    this.view.dispatch({ effects: [addWaiting.of(spots), EditorView.scrollIntoView(spot.pos, { y: "center" })] });
    void this.run();
  }
  retry(id: number) {
    this.set(id, { rate: null, error: null });
    this.queue.push(id);
    void this.run();
  }
  drop(id: number) {
    this.queue = this.queue.filter((q) => q !== id);
    this.spot(id)?.at.job.done?.();
    this.view.dispatch({ effects: dropWaiting.of(id) });
  }
  private async run() {
    if (this.running) return;
    this.running = true;
    for (let id = this.queue.shift(); id !== undefined && !this.gone; id = this.queue.shift()) {
      const at = this.spot(id)?.at;
      if (!at) continue;
      let shown = -1;
      const result = await at.job
        .run((rate) => {
          // 1% ごとに描き直す
          if (Math.floor(rate * 100) === shown) return;
          shown = Math.floor(rate * 100);
          this.set(id, { rate });
        })
        .catch((e: unknown): ImageResult => {
          console.error("[image-cards]", e);
          return { ok: false, error: "通信に失敗しました" };
        });
      if (this.gone) break;
      if (result.ok) this.place(id, result);
      else this.set(id, { rate: null, error: result.error });
    }
    this.running = false;
  }
  private place(id: number, { url, caption }: { url: string; caption?: string }) {
    const spot = this.spot(id);
    if (!spot) return;
    const { doc } = this.view.state;
    const text = doc.toString();
    // 上げている間に、そこが表や図になっていてもよいように、切れ目を取り直す
    const { change, cursor } = insertBlock(text, imageSpot(text, spot.side === -1 ? doc.lineAt(spot.pos).from : spot.pos), figureMarkdown(url, caption));
    // カーソルが、置き換わる空行の中にいるときも、画像の下へ移す (そのままだと、前の段落の終わりに飛ぶ)
    const { head } = this.view.state.selection.main;
    const inside = change.from < head && head < change.to;
    this.view.dispatch({
      changes: change,
      ...(spot.touched && !inside ? {} : { selection: { anchor: cursor } }),
      effects: dropWaiting.of(id),
      annotations: [byCard.of(true), isolateHistory.of("full")],
      userEvent: "input.image",
    });
    spot.at.job.done?.();
  }
}
const uploads = ViewPlugin.fromClass(Uploads);

/** カーソルの所 (`pos` があればそこ) に、画像を順に入れる */
export function addImages(view: EditorView, jobs: ImageJob[], pos = view.state.selection.main.head) {
  view.plugin(uploads)?.add(jobs, pos);
}

/** まだ上げている (失敗して止まったものは数えない) 画像の数 */
export const sendingImages = (state: EditorState): number => state.field(waitingImages).list.filter((s) => !s.at.error).length;

/** 開いたときにカーソルを置く所。カードの端は避ける */
export function firstCursor(body: string): number {
  let at = 0;
  for (const f of findFigures(body)) {
    if (f.from > at) break;
    at = Math.min(f.to + 1, body.length);
  }
  return at;
}

/** 画像と説明の行の番号 */
export function imageLines({ doc }: EditorState): Set<number> {
  return new Set(figuresOf(doc).flatMap((f) => [doc.lineAt(f.from).number, doc.lineAt(f.to).number]));
}

/** 消えた画像があるか (「元に戻す」を出す) */
export function lostImage(tr: Transaction): boolean {
  return tr.docChanged && tr.isUserEvent("delete") && figuresOf(tr.state.doc).length < figuresOf(tr.startState.doc).length;
}

const look = EditorView.theme({
  // 外側の余白に margin は使わない (CodeMirror が高さを測り損ねて、押した所とカーソルの行がずれる)。枠は ::before で描く
  ".cm-figure": { position: "relative", isolation: "isolate", padding: "1.5rem 0.75rem", lineHeight: "1.6", cursor: "default", userSelect: "none", WebkitUserSelect: "none" },
  ".cm-figure::before": { content: '""', position: "absolute", inset: "0.75rem 0", zIndex: "-1", border: "1px solid var(--border)", borderRadius: "10px", backgroundColor: "var(--surface-solid)" },
  ".cm-figure-selected::before": { outline: "3px solid var(--brand-teal)", outlineOffset: "1px" },
  // 読み込む前から高さを決めておく (読み終わったときに、書いている行が動かないように)
  ".cm-figure-picture": { display: "grid", placeItems: "center", height: "14rem", color: "var(--muted)", fontSize: "var(--fs-meta)" },
  ".cm-figure-picture img": { display: "block", maxWidth: "100%", maxHeight: "14rem", borderRadius: "8px", objectFit: "contain" },
  ".cm-figure-row": { display: "flex", flexWrap: "wrap", gap: "0.4rem", marginTop: "0.6rem" },
  ".cm-figure-buttons": { display: "flex", gap: "0.4rem", marginLeft: "auto" },
  ".cm-figure-row[hidden], .cm-figure progress[hidden]": { display: "none" },
  ".cm-figure-row .input": { flex: "1 1 12rem", minWidth: "0", width: "auto", userSelect: "text", WebkitUserSelect: "text" },
  ".cm-figure-button": { display: "grid", placeItems: "center", width: "2.75rem", height: "2.75rem", border: "1px solid var(--border)", borderRadius: "999px", backgroundColor: "#fff", color: "var(--text)", cursor: "pointer" },
  ".cm-figure-button:disabled": { opacity: "0.35", cursor: "default" },
  ".cm-figure-remove": { color: "#ad4e2f" },
  ".cm-figure-button svg": { width: "1.15rem", height: "1.15rem", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round" },
  ".cm-figure-note, .cm-figure-status": { margin: "0.5rem 0 0", color: "var(--muted)", fontSize: "var(--fs-meta)" },
  ".cm-figure progress": { width: "100%", height: "0.5rem", marginTop: "0.4rem", accentColor: "var(--brand-teal)" },
  ".cm-figure-failed .cm-figure-status": { color: "#ad4e2f", fontWeight: "600" },
  "&:has(.cm-content[contenteditable=false]) .cm-figure-row": { opacity: "0.5", pointerEvents: "none" },
});

export const imageCards: Extension = [figureCards, guard, waitingImages, uploads, look];
