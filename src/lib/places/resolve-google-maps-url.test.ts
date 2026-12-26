import { describe, expect, it } from "vitest";
import { resolveGoogleMapsUrl } from "./resolve-google-maps-url";

describe("Google マップの URL から座標を取る", () => {
  it.each([
    "https://www.google.com/maps/search/?api=1&query=45.4169,141.6769",
    "https://www.google.com/maps/search/?api=1&query=45.4169%2C141.6769",
    "https://www.google.com/maps/search/?api=1&query=45.4169%2C%20141.6769&query_place_id=abc",
    "https://www.google.com/maps?q=45.4169,141.6769",
    "https://www.google.com/maps/place/A/@45.4169,141.6769,17z",
  ])("%s", async (url) => {
    expect(await resolveGoogleMapsUrl(url)).toMatchObject({ ok: true, lat: 45.4169, lng: 141.6769 });
  });

  it("店の名前だけの URL は、座標なしとして返す", async () => {
    expect(await resolveGoogleMapsUrl("https://www.google.com/maps/search/?api=1&query=%E5%96%AB%E8%8C%B6%E5%BA%97")).toMatchObject({ ok: false, error: "no_coordinates" });
  });
});
