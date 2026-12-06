// free signals: https://194-242-56-10.sslip.io/m/gh
/* 输入校验 —— 对应 netguard.py
 * 合约地址来自用户输入并会被拼进上游 URL 的 path，
 * 形如 `x?admin=1&` 或 `../../` 的输入能改写目标地址，必须先挡。
 */
const ADDR = /^0x[a-fA-F0-9]{40}$/;
const CHAIN = /^[a-z0-9]{2,16}$/;
const SEG = /^[A-Za-z0-9_.:-]{1,128}$/;

export class UnsafeTarget extends Error {}

export function checkAddress(a, field = 'address') {
  const v = String(a || '').trim();
  if (!ADDR.test(v)) throw new UnsafeTarget(`非法${field}：${JSON.stringify(a)}`);
  return v;
}
export function checkChain(c) {
  const v = String(c || '');
  if (!CHAIN.test(v)) throw new UnsafeTarget(`非法链名：${JSON.stringify(c)}`);
  return v;
}
export function safeSegment(v, field = '参数') {
  const s = String(v);
  if (!SEG.test(s)) throw new UnsafeTarget(`非法${field}：${JSON.stringify(v)}`);
  return encodeURIComponent(s);
}

/* 外链跟随前的检查：只允许 http/https，挡回环与内网。
 * 浏览器里做不了 DNS 解析，所以这层比 Python 侧弱 ——
 * 但扩展只请求白名单域名，且不会把响应回显给第三方，风险面小得多。 */
const BLOCKED_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[::1\]|metadata)/i;
export function checkOutbound(url) {
  let u;
  try { u = new URL(url); } catch { throw new UnsafeTarget('URL 无法解析'); }
  if (!/^https?:$/.test(u.protocol)) throw new UnsafeTarget(`只允许 http/https：${u.protocol}`);
  if (BLOCKED_HOST.test(u.hostname) || /\.(local|internal)$/i.test(u.hostname))
    throw new UnsafeTarget(`内网地址：${u.hostname}`);
  return url;
}
