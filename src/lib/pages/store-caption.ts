/**
 * 店の名前だけのキャプション。リンクの見出しのつもりで書かれるが、カードの題にすると何の物か分からないので、
 * 空と同じく商品名で埋める (人が書いたそれ以外のキャプションは触らない)
 */
const STORE_ONLY_CAPTIONS = new Set(
  ["アマゾン", "amazon", "amazon.co.jp", "amazonリンク", "アマゾンリンク", "楽天", "楽天市場", "rakuten", "yahoo!ショッピング", "yahooショッピング", "購入リンク", "公式", "公式サイト", "公式ストア"]
);

export function isStoreOnlyCaption(caption: string): boolean {
  return STORE_ONLY_CAPTIONS.has(caption.normalize("NFKC").replace(/\s+/g, "").toLowerCase());
}
