// 手元の確認用に next dev へ差し込む。このコンピューターの外へは 1 つもつながせない (GitHub の API だけ偽物へ回す)。
// Prisma は Node の通信を使わないので、これでは止まらない。DB の向き先は verify.mjs が決める
const net = require("node:net");
const LOCAL = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0", "::"]);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0];
  const host = o && typeof o === "object" ? o.host : typeof a[1] === "string" ? a[1] : null;
  if (host && !LOCAL.has(host)) {
    console.error(`[verify] 外への通信を止めた: ${host}`);
    process.nextTick(() => this.destroy(new Error(`外への通信を止めた: ${host}`)));
    return this;
  }
  return connect.apply(this, a);
};
const { fetch } = globalThis;
globalThis.fetch = (u, i) => fetch(typeof u === "string" ? u.replace("https://api.github.com", `${process.env.VERIFY_FAKE}/github`) : u, i);
