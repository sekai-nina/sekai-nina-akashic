import { describe, expect, it } from "vitest";

import { addAmazonCardImages, applyAmazonCardImages, extractAmazonImage, fetchAmazonCardImages, isAmazonUrl } from "./amazon-card";

describe("isAmazonUrl", () => {
  it("Amazon と短縮 URL だけ", () => {
    expect(isAmazonUrl("https://amzn.asia/d/0iKh7dFO")).toBe(true);
    expect(isAmazonUrl("https://www.amazon.co.jp/dp/B08QB5344N")).toBe(true);
    expect(isAmazonUrl("https://amazon.co.jp.example.com/dp/x")).toBe(false);
    expect(isAmazonUrl("https://item.rakuten.co.jp/x")).toBe(false);
    expect(isAmazonUrl("http://www.amazon.co.jp/dp/x")).toBe(false);
    expect(isAmazonUrl("壊れた")).toBe(false);
  });
});

describe("extractAmazonImage", () => {
  it("landingImage の data-old-hires を縮めた URL にする", () => {
    const html = `<img alt="x" src="https://m.media-amazon.com/images/I/61tnFUp9uLL._AC_SX342_SY445_QL70_ML2_.jpg" data-old-hires="https://m.media-amazon.com/images/I/61tnFUp9uLL._AC_SL1500_.jpg" id="landingImage">`;
    expect(extractAmazonImage(html)).toBe("https://m.media-amazon.com/images/I/61tnFUp9uLL._AC_SL200_.jpg");
  });

  it("data-old-hires が空なら data-a-dynamic-image の先頭", () => {
    const html = `<img data-old-hires="" id="landingImage" data-a-dynamic-image="{&quot;https://m.media-amazon.com/images/I/51yN2e4aAwL._AC_SY355_.jpg&quot;:[355,355]}">`;
    expect(extractAmazonImage(html)).toBe("https://m.media-amazon.com/images/I/51yN2e4aAwL._AC_SL200_.jpg");
  });

  it("本の imgBlkFront も見る。Amazon 以外のホストの画像は使わない", () => {
    expect(extractAmazonImage(`<img id="imgBlkFront" src="https://m.media-amazon.com/images/I/81abc.jpg">`)).toBe(
      "https://m.media-amazon.com/images/I/81abc._AC_SL200_.jpg"
    );
    expect(extractAmazonImage(`<img id="landingImage" src="https://evil.example.com/images/I/x.jpg">`)).toBeNull();
    expect(extractAmazonImage("<html></html>")).toBeNull();
  });
});

describe("addAmazonCardImages", () => {
  const card = (url: string, extra: string[] = []) =>
    ["```cardlink", `url: ${url}`, 'title: "くま"', "host: amzn.asia", ...extra, "```"].join("\n");
  const IMG = "https://m.media-amazon.com/images/I/x._AC_SL200_.jpg";
  const fetched: string[] = [];
  const fake = async (url: string) => {
    fetched.push(url);
    return url.includes("fail") ? null : IMG;
  };

  it("画像の無い Amazon のカードにだけ足す", async () => {
    fetched.length = 0;
    const body = [
      "本文",
      card("https://amzn.asia/d/a"),
      card("https://amzn.asia/d/b", ["image: https://m.media-amazon.com/images/I/old.jpg"]),
      card("https://example.com/x"),
      card("https://amzn.asia/d/fail"),
    ].join("\n\n");
    const r = await addAmazonCardImages(body, { fetchImage: fake });
    expect(r.added).toBe(1);
    expect(fetched.sort()).toEqual(["https://amzn.asia/d/a", "https://amzn.asia/d/fail"]);
    expect(r.body).toContain(`host: amzn.asia\nimage: ${IMG}\n\`\`\``);
    expect(r.body.match(/^image:/gm)).toHaveLength(2);
    expect(r.body.replace(`image: ${IMG}\n`, "")).toBe(body);
  });

  it("before にあったカードは触らない", async () => {
    fetched.length = 0;
    const old = card("https://amzn.asia/d/a");
    const r = await addAmazonCardImages(`${old}\n\n${card("https://amzn.asia/d/new")}`, { before: old, fetchImage: fake });
    expect(fetched).toEqual(["https://amzn.asia/d/new"]);
    expect(r.added).toBe(1);
  });

  it("1 件ずつ取る (同時に取ると Amazon が 503 を返す)", async () => {
    let running = 0;
    let maxRunning = 0;
    const slow = async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return IMG;
    };
    const body = [card("https://amzn.asia/d/a"), card("https://amzn.asia/d/b"), card("https://amzn.asia/d/c")].join("\n\n");
    const images = await fetchAmazonCardImages(body, { fetchImage: slow });
    expect(images.size).toBe(3);
    expect(maxRunning).toBe(1);
    expect(applyAmazonCardImages(body, images).added).toBe(3);
  });
});
