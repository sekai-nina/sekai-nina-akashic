// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SketchImage } from "./sketch-image";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const show = (src: string) => act(() => root.render(<SketchImage src={src} alt="絵" />));
const img = () => host.querySelector("img")!;

it("小さい版を読み、無ければ原本に戻る。絵が替わったら、また小さい版から", () => {
  show("https://r2.example/live/a/sketch/1.png");
  expect(img().getAttribute("src")).toBe("https://r2.example/live/a/sketch/1-s.webp");
  act(() => void img().dispatchEvent(new Event("error")));
  expect(img().getAttribute("src")).toBe("https://r2.example/live/a/sketch/1.png");
  show("https://r2.example/live/a/sketch/2.png");
  expect(img().getAttribute("src")).toBe("https://r2.example/live/a/sketch/2-s.webp");
});

it("スケッチでない絵は、そのまま", () => {
  show("https://r2.example/dossiers/a/b/image.webp");
  expect(img().getAttribute("src")).toBe("https://r2.example/dossiers/a/b/image.webp");
});
