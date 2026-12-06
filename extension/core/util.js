// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
/* 基础设施：数值格式化 / TTL 缓存 / 限速闸门
 * —— 对应 Python 侧 skills.py 的小工具 + x_social.py 的 Gate
 */

export const f = (x, d = 0) => {
  if (x === null || x === undefined || x === '') return d;
  const v = typeof x === 'number' ? x : parseFloat(x);
  return Number.isFinite(v) ? v : d;
};
export const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
export const pct = (x, digits = 2) => (f(x) * 100).toFixed(digits) + '%';

export function usd(x) {
  const v = f(x), a = Math.abs(v), s = v < 0 ? '-' : '';
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(2)}K`;
  if (a >= 1) return `${s}$${a.toFixed(2)}`;
  if (a === 0) return '$0';
  return `${s}$${a.toPrecision(3)}`;
}
export const num = (x) => Math.round(f(x)).toLocaleString('en-US');
export const now = () => Date.now() / 1000;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const sig = (level, text, detail = null) => ({ level, text, detail });
export const metric = (label, value, tone = 'neutral', hint = null) =>
  ({ label, value, tone, hint });

export function grade(score) {
  if (score >= 80) return '优秀';
  if (score >= 65) return '良好';
  if (score >= 50) return '中性';
  if (score >= 35) return '偏弱';
  return '高危';
}

/* ── 内存 TTL 缓存 ── */
export class TTLCache {
  constructor() { this.m = new Map(); }
  get(k) {
    const hit = this.m.get(k);
    if (!hit) return null;
    if (Date.now() > hit.exp) { this.m.delete(k); return null; }
    return hit.v;
  }
  put(k, v, ttlSec) { this.m.set(k, { exp: Date.now() + ttlSec * 1000, v }); return v; }
  async wrap(k, ttlSec, fn) {
    const hit = this.get(k);
    if (hit !== null) return hit;
    return this.put(k, await fn(), ttlSec);
  }
  clear() { this.m.clear(); }
}

/* ── 限速闸门 ──
 * 和 Python 侧同一套语义：令牌桶 + 撞 429 冷却 + 优先级。
 * 前台 priority=1，后台 priority=-1；只要有前台在等，后台一律让路。
 * 撞墙后间隔 ×1.6（封顶 8 倍基准），连续 5 次成功再收回。
 */
export class Gate {
  constructor(minInterval, cooldown, name = '') {
    this.base = minInterval; this.interval = minInterval;
    this.cooldown = cooldown; this.name = name;
    this.last = 0; this.cooldownUntil = 0; this.hp = 0; this.ok = 0; this.blocked = 0;
  }
  async acquire(wait = true, priority = 0) {
    if (priority > 0) this.hp++;
    try {
      for (;;) {
        const t = Date.now();
        let sleepMs;
        if (t < this.cooldownUntil) {
          if (!wait) return false;
          sleepMs = Math.min(3000, this.cooldownUntil - t);
        } else if (priority <= 0 && this.hp > 0) {
          if (!wait) return false;
          sleepMs = 250;                       // 后台让路
        } else if (t - this.last >= this.interval * 1000) {
          this.last = t; return true;
        } else {
          if (!wait) return false;
          sleepMs = this.interval * 1000 - (t - this.last);
        }
        await sleep(Math.max(50, sleepMs));
      }
    } finally { if (priority > 0) this.hp--; }
  }
  penalise() {
    this.cooldownUntil = Date.now() + this.cooldown * 1000;
    this.blocked++; this.ok = 0;
    this.interval = Math.min(this.base * 8, this.interval * 1.6);
  }
  succeed() {
    if (++this.ok >= 5 && this.interval > this.base) {
      this.interval = Math.max(this.base, this.interval / 1.3); this.ok = 0;
    }
  }
  status() {
    return { name: this.name, cooling: Date.now() < this.cooldownUntil,
      cooldown_left: Math.max(0, Math.round((this.cooldownUntil - Date.now()) / 1000)),
      interval: Math.round(this.interval * 10) / 10, waiting: this.hp,
      hit_429: this.blocked };
  }
}

/* ── HTTP ──
 * 扩展页面有 host_permissions，fetch 跨域不受 CORS 限制。
 */
export async function getJSON(url, opts = {}) {
  const r = await fetch(url, { credentials: 'omit', ...opts });
  if (!r.ok) throw new Error(`HTTP ${r.status} @ ${url.slice(0, 72)}`);
  return r.json();
}
export async function getText(url, opts = {}) {
  const r = await fetch(url, { credentials: 'omit', ...opts });
  if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
  return r.text();
}

/* 出站请求统一入口。
 * 扩展里 host_permissions 让 fetch 直连，proxyBase 保持空 —— 这是正式路径。
 * 本地验证页把 proxyBase 指到 server.py 的 /__proxy/@/，用来把 CORS 因素排除掉，
 * 单独验证移植逻辑本身是否正确。两条路径下游代码完全一样。
 */
let proxyBase = '';
export const setProxy = (base) => { proxyBase = base ? base.replace(/\/$/, '') + '/' : ''; };
export const proxied = () => !!proxyBase;
export const netURL = (url) => proxyBase ? proxyBase + encodeURIComponent(url) : url;
export const netFetch = (url, opts) => fetch(netURL(url), opts);
