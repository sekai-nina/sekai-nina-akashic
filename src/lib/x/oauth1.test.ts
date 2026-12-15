import { describe, expect, it } from "vitest";
import { buildOAuth1Header, percentEncode } from "./oauth1";

describe("percentEncode", () => {
  it("RFC 3986 の予約文字を残さない", () => {
    expect(percentEncode("Ladies + Gentlemen!*'()")).toBe("Ladies%20%2B%20Gentlemen%21%2A%27%28%29");
  });
});

describe("buildOAuth1Header", () => {
  // X のドキュメント「Creating a signature」の例と同じ入力・同じ署名になること
  it("ドキュメントの例と同じ署名を作る", () => {
    const header = buildOAuth1Header(
      {
        consumerKey: "xvz1evFS4wEEPTGEFPHBog",
        consumerSecret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
        token: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
        tokenSecret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
      },
      {
        method: "POST",
        url: "https://api.twitter.com/1.1/statuses/update.json",
        params: { include_entities: "true", status: "Hello Ladies + Gentlemen, a signed OAuth request!" },
        nonce: "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg",
        timestamp: "1318622958",
      },
    );
    expect(header).toContain(`oauth_signature="${percentEncode("hCtSmYh+iHYCEqBWrE7C7hYmtUk=")}"`);
    expect(header.startsWith("OAuth ")).toBe(true);
    // 署名に使ったクエリ・本文の値はヘッダーに載せない
    expect(header).not.toContain("include_entities");
  });
});
