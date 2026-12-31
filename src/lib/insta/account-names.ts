/** Instagram のアカウント → 画面に出す名前。無いアカウントは `@handle` のまま出す (監視先は `InstaWatchTarget`) */
const NAMES: Record<string, string> = {
  hinatazaka46: "日向坂46",
  "haruka.yamashita.official": "山下葉留花",
  "haruyoyamaguchi.official": "山口陽世",
  hina17_kawata: "河田陽菜",
  "hinanokamimura.official": "上村ひなの",
  "hiraho.official": "平尾帆夏",
  ishizukatamaki_official: "石塚瑶季",
  "kaho.fujishima_official": "藤嶌果歩",
  "kirari.takeuchi_official": "竹内希来里",
  konishi773_official: "小西夏菜実",
  mariemorimoto_official: "森本茉莉",
  "matsudakonoka.yahos": "松田好花",
  miku_osushi: "金村美玖",
  "mikuni.takahashi__": "髙橋未来虹",
  "mitsuki.hiraoka": "平岡海月",
  "rio_shimizu.official": "清水理央",
  sumire_miyachi_: "宮地すみれ",
  "suzy.tomita": "富田鈴花",
};

export const instaAccountName = (handle: string): string => NAMES[handle.toLowerCase()] ?? `@${handle}`;
