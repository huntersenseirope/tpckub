/* 本地后端桥接 —— 让 web/app.js 一行不改地跑在扩展里。
 *
 * app.js 是对着 server.py 的 HTTP/SSE 接口写的。扩展里没有那台服务器，
 * 但我们有一份等价的纯 JS 实现（core/*.js）。与其去改那 1365 行渲染代码，
 * 不如在它下面把两个浏览器 API 换掉：
 *   · EventSource  → 由 agent.run() 异步生成器驱动的本地实现
 *   · fetch        → /api/* 走本地路由，其它照常出网
 * 事件名和 JSON 结构与 SSE 完全一致，所以 16 个卡片渲染器、图表、双语、
 * 主题全都原样复用。
 */
import * as Agent from './core/agent.js';
import * as G from './core/chain.js';
import * as X from './core/xsocial.js';
import * as XQ from './core/xsearch.js';
import * as BA from './core/alpha.js';
import * as OA from './core/openapi.js';
import * as SRC from './core/source.js';
import { store } from './core/store.js';
import { setProxy } from './core/util.js';

/* ── 本地 EventSource ── */
class LocalEventSource {
  constructor(url) {
    this.url = url;
    this.listeners = {};
    this.onerror = null;
    this.readyState = 1;
    this._closed = false;
    // 让调用方有机会先 addEventListener 再收到第一个事件
    Promise.resolve().then(() => this._pump());
  }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
  }
  close() { this._closed = true; this.readyState = 2; }
  _emit(type, data) {
    if (this._closed) return;
    for (const fn of this.listeners[type] || []) {
      try { fn({ data: JSON.stringify(data), type }); } catch (e) { console.error(e); }
    }
  }
  async _pump() {
    const u = new URL(this.url, location.href);
    const q = u.searchParams.get('q') || '';
    const lang = u.searchParams.get('lang') || 'zh';
    try {
      // 等启动时的 key 灌入完成，否则第一次分析可能拿不到 key（见 install()）
      await (keyReady || Promise.resolve());
      for await (const [ev, data] of Agent.run(q, lang)) {
        if (this._closed) return;
        this._emit(ev, data);
      }
    } catch (exc) {
      if (!this._closed && this.onerror) this.onerror(exc);
    }
  }
}

/* ── 本地 /api 路由 ── */
const json = (obj) => new Response(JSON.stringify(obj),
  { status: 200, headers: { 'content-type': 'application/json' } });

const SETTINGS_KEY = 'settings';
const mask = (k) => !k ? '' : k.length <= 10 ? '••••' : k.slice(0, 6) + '••••••••' + k.slice(-4);

/** 设置的默认值。**必须**与存下来的记录合并，不能只在「完全没有记录」时使用 ——
 *  否则新增字段（比如这一版的绑定记忆）对老用户永远是 undefined，
 *  表现成「绑了但面板显示尚未绑定」。 */
function defaultSettings() {
  return { provider: '', base_url: '', model: '',
    api_key: '', enable_intent: true, enable_narrative: true, enable_followup: true,
    // GMGN 官方 OpenAPI：**只读 Key，永不收私钥**。
    // 私钥是交易签名凭证，拿到就能代用户下单 —— 分析工具不需要写操作，
    // 所以连输入框都不提供，openapi.js 里也没有任何签名代码。
    gmgn_api_key: '', gmgn_prefer: true,
    /* 绑定记忆 —— 存下来是为了让面板重开后能显示「已绑定」而**不用再打一次 API**。
       之前只有掩码 key 出现在输入框的 placeholder 里，看起来跟没绑一样，
       用户每次都会重新填一遍、再点一次「测试连接」，白耗配额。 */
    gmgn_bound_at: 0, gmgn_verified_at: 0, gmgn_verify_ok: false,
    /* 失败原因。**成功时留空** —— 成功摘要不能存成句子，否则存的是哪种语言的
       句子、界面切到另一种语言就翻不动了（踩过）。数量单独存成数字。 */
    gmgn_verify_note: '', gmgn_verify_wallets: 0 };
}

async function readSettings() {
  return { ...defaultSettings(), ...((await store.get(SETTINGS_KEY)) || {}) };
}

/** 启动时灌 key 的那个 promise —— 分析开始前必须 await 它，见 install() 里的说明。 */
let keyReady = null;
export const gmgnKeyReady = () => keyReady || Promise.resolve();

/** 把存下来的 GMGN Key 灌进 openapi 客户端。启动时和保存后都要调。 */
async function applyGmgnKey() {
  const c = await readSettings();
  OA.setKey(c.gmgn_api_key || '');
  SRC.setPrefer(c.gmgn_prefer !== false);
  return c;
}

const ROUTES = {
  async '/api/kline'(p) {
    return json(await G.candles(p.get('ca'), p.get('res') || '5m', +(p.get('limit') || 200)));
  },
  async '/api/kol-feed'(p) { return json({ rows: await X.kolFeed(+(p.get('limit') || 25)) }); },
  async '/api/kol-status'() { return json(await X.kolStatus()); },
  async '/api/kol-pool'(p) {
    return json({ kols: (await X.kolPool()).slice(0, +(p.get('limit') || 40)) });
  },
  async '/api/kols'(p, init) {
    if ((init.method || 'GET').toUpperCase() === 'POST') {
      const body = JSON.parse(init.body || '{}');
      return json({ handles: await X.saveKols(body.handles || []) });
    }
    return json({ handles: await X.loadKols() });
  },
  async '/api/settings'(p, init) {
    const cur = await readSettings();
    if ((init.method || 'GET').toUpperCase() === 'POST') {
      const body = JSON.parse(init.body || '{}');
      const next = { ...cur, ...body };
      // 空字符串表示「不改」，显式 null 才是清空 —— 跟 server.py 一个口径，
      // 否则前端回填掩码串会把真 key 覆盖掉
      if (body.api_key === '' || body.api_key === undefined) next.api_key = cur.api_key;
      else if (body.api_key === null) next.api_key = '';
      // GMGN Key 同一套语义
      if (body.gmgn_api_key === '' || body.gmgn_api_key === undefined) {
        next.gmgn_api_key = cur.gmgn_api_key;
      } else if (body.gmgn_api_key === null) {
        // 显式解绑：绑定记忆一起清掉，否则面板会显示「已绑定」但其实没 key
        Object.assign(next, { gmgn_api_key: '', gmgn_bound_at: 0,
          gmgn_verified_at: 0, gmgn_verify_ok: false, gmgn_verify_note: '',
          gmgn_verify_wallets: 0 });
      } else if (body.gmgn_api_key !== cur.gmgn_api_key) {
        // 换了一把新 key，旧的校验结论就作废
        Object.assign(next, { gmgn_bound_at: Math.floor(Date.now() / 1000),
          gmgn_verified_at: 0, gmgn_verify_ok: false, gmgn_verify_note: '',
          gmgn_verify_wallets: 0 });
      }
      await store.set(SETTINGS_KEY, next);
      await applyGmgnKey();
      return json({ ...next, api_key: mask(next.api_key), has_key: !!next.api_key,
        gmgn_api_key: mask(next.gmgn_api_key), has_gmgn_key: !!next.gmgn_api_key });
    }
    return json({ ...cur, api_key: mask(cur.api_key), has_key: !!cur.api_key,
      gmgn_api_key: mask(cur.gmgn_api_key), has_gmgn_key: !!cur.gmgn_api_key });
  },
  async '/api/llm-test'(p, init) {
    const body = JSON.parse(init.body || '{}');
    const cur = await readSettings();
    const key = body.api_key || cur.api_key;
    const base = (body.base_url || cur.base_url || '').replace(/\/$/, '');
    if (!key || !base) return json({ ok: false, error: '缺少 base_url 或 api_key' });
    try {
      const r = await fetch(base + '/chat/completions', { method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: body.model || cur.model,
          messages: [{ role: 'user', content: 'ping' }], max_tokens: 4 }) });
      const t = await r.text();
      return json(r.ok ? { ok: true, model: body.model || cur.model }
        : { ok: false, error: `HTTP ${r.status} ${t.slice(0, 160)}` });
    } catch (e) { return json({ ok: false, error: e.message }); }
  },
  /** 测 GMGN 官方 Key。用 /v1/user/info —— 它顺带能看到配额 */
  async '/api/gmgn-test'(p, init) {
    const body = JSON.parse(init.body || '{}');
    const cur = await readSettings();
    const key = body.gmgn_api_key || cur.gmgn_api_key;
    if (!key) return json({ ok: false, error: '未填 GMGN API Key' });
    const prev = OA.hasKey();
    OA.setKey(key);
    const stamp = async (ok, note, wallets) => {
      const now = await readSettings();
      await store.set(SETTINGS_KEY, { ...now, gmgn_verified_at: Math.floor(Date.now() / 1000),
        gmgn_verify_ok: ok, gmgn_verify_note: String(note || '').slice(0, 120),
        gmgn_verify_wallets: wallets || 0 });
    };
    try {
      const info = await OA.userInfo();
      const n = (info && Array.isArray(info.wallets)) ? info.wallets.length : 0;
      await stamp(true, '', n);
      return json({ ok: true, info, verified_at: Math.floor(Date.now() / 1000) });
    } catch (e) {
      await stamp(false, e.message, 0);
      return json({ ok: false, error: e.message });
    } finally {
      if (!prev) OA.setKey(cur.gmgn_api_key || '');
    }
  },
  /** 上一次分析里每个端点实际走了哪一路 —— 排查回落原因用 */
  async '/api/source-trace'() { return json(SRC.lastTrace()); },

  async '/api/health'() {
    const st = await X.kolStatus();
    return json({ ok: true, chain: 'bsc', alpha: await BA.status(), x_gate: st.gate,
      search_gate: XQ.status(), kol_ready: st.ready, kol_total: st.total,
      pool_size: st.pool_size });
  }
};

/* ── 安装 ── */
export function install() {
  const NativeES = window.EventSource;
  window.EventSource = function (url, opts) {
    return String(url).includes('/api/agent')
      ? new LocalEventSource(url)
      : new NativeES(url, opts);
  };

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function (input, init = {}) {
    const url = typeof input === 'string' ? input : input.url;
    const u = new URL(url, location.href);
    const handler = ROUTES[u.pathname];
    if (!handler) return nativeFetch(input, init);
    try { return await handler(u.searchParams, init); }
    catch (e) { return json({ error: e.message }); }
  };

  // 本地验证用：扩展页面是 chrome-extension:// 且有 host_permissions，直连即可；
  // 普通 http 页面没有权限会被 CORS 挡下，走 server.py 的开发代理把这个变量排除掉。
  // 两个条件同时满足才生效，生产环境永远走不到这一支。
  if (location.protocol !== 'chrome-extension:'
      && new URLSearchParams(location.search).has('devproxy')) {
    setProxy(location.origin + '/__proxy/@/');
    G.setBase(location.origin + '/__proxy');
    console.info('[MemeX] 开发代理已启用');
  }

  /* 启动就把存下来的 GMGN Key 灌进 openapi 客户端。
     这里**必须**把 promise 留下：它是 fire-and-forget 的话，storage 读还没回来
     就开始分析，OA 里没有 key → 静默回落公开接口，表现成「明明绑了却没生效」。
     所以下面 ROUTES 里每条会用到官方 API 的路由都先 await 它。 */
  keyReady = applyGmgnKey();
  X.startWarmer();          // 后台低速预热 KOL 时间线
}
