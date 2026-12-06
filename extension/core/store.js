// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/* 持久化 —— 对应 Python 侧的 .cache/ 目录
 * 扩展里用 chrome.storage.local；不在扩展环境时（本地测试页）回落 localStorage，
 * 这样同一份 core 代码在浏览器里也能直接跑起来验证。
 */
const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;

export const store = {
  async get(key, fallback = null) {
    if (hasChrome) {
      const r = await chrome.storage.local.get(key);
      return key in r ? r[key] : fallback;
    }
    try {
      const v = localStorage.getItem('mx:' + key);
      return v === null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  async set(key, val) {
    if (hasChrome) return chrome.storage.local.set({ [key]: val });
    try { localStorage.setItem('mx:' + key, JSON.stringify(val)); } catch {}
  },
  async remove(key) {
    if (hasChrome) return chrome.storage.local.remove(key);
    try { localStorage.removeItem('mx:' + key); } catch {}
  },
  /** 带 TTL 的读：过期返回 null，但把旧值放在 .stale 里供降级使用 */
  async fresh(key, ttlSec) {
    const doc = await this.get(key);
    if (!doc || !doc.at) return { value: null, stale: null, age: null };
    const age = Date.now() / 1000 - doc.at;
    return age < ttlSec
      ? { value: doc.v, stale: doc.v, age }
      : { value: null, stale: doc.v, age };
  },
  async stamp(key, value) {
    await this.set(key, { at: Date.now() / 1000, v: value });
    return value;
  }
};
