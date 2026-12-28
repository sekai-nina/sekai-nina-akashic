// 手元の確認用に next dev へ差し込む。このコンピューターの外へは 1 つもつながせない (GitHub の API と、画像の置き場の R2 だけ偽物へ回す)。
// Prisma は Node の通信を使わないので、これでは止まらない。DB の向き先は verify.mjs が決める
const net = require("node:net");
const http = require("node:http");
const https = require("node:https");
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
// R2 (AWS SDK) は fetch を使わず https.request を呼ぶ。agent は https 用なので渡さない
const { request } = https;
https.request = (o, ...rest) => {
  if (!String(o?.host ?? o?.hostname ?? "").endsWith(".r2.cloudflarestorage.com")) return request(o, ...rest);
  const { hostname, port } = new URL(process.env.VERIFY_FAKE);
  return http.request({ method: o.method, headers: o.headers, path: `/r2${o.path}`, host: hostname, port }, ...rest);
};
require("node:module").syncBuiltinESMExports();
const { fetch } = globalThis;
globalThis.fetch = (u, i) => fetch(typeof u === "string" ? u.replace("https://api.github.com", `${process.env.VERIFY_FAKE}/github`) : u, i);
