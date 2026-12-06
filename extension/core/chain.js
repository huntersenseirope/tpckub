/* 链上行情数据层 —— 对应 chain_api.py
 * 上游端点全部无需鉴权。域名收在 BASE 一个常量里，换源只动这一处。
 */
import { TTLCache, getJSON, getText } from './util.js';
import { checkAddress, checkChain, safeSegment } from './guard.js';

/* 正式运行走 host_permissions 直连上游；本地验证时可覆盖成开发代理，
   用来把「代码对不对」和「CORS 允不允许」两件事分开测。 */
export let BASE = 'https://gmgn.ai';
export const setBase = (b) => { BASE = b.replace(/\/$/, ''); };
const CLIENT_ID = 'gmgn_web_20260816-3390-f1ac972';
const COMMON = {
  device_id: crypto.randomUUID ? crypto.randomUUID()
    : String(Math.random()).slice(2) + '-mx',
  client_id: CLIENT_ID, from_app: 'gmgn', app_ver: '20260816-3390-f1ac972',
  tz_name: 'Asia/Shanghai', tz_offset: '28800', app_lang: 'zh-CN', os: 'web'
};
export const DEFAULT_CHAIN = 'bsc';
const cache = new TTLCache();

export class DataError extends Error {}

function url(path, params) {
  // 注意：JS 默认参数只对 undefined 生效，显式传 null 会漏进来 —— POST 分支就踩过
  const qs = new URLSearchParams(COMMON);
  for (const [k, v] of Object.entries(params || {}))
    if (v !== null && v !== undefined) qs.set(k, v);
  return `${BASE}/${path.replace(/^\//, '')}?${qs}`;
}

async function req(method, path, params, payload) {
  let doc;
  try {
    const opt = { method, headers: { accept: 'application/json, text/plain, */*' } };
    if (payload !== undefined) {
      opt.headers['content-type'] = 'application/json';
      opt.body = JSON.stringify(payload);
    }
    const r = await fetch(url(path, params), { credentials: 'omit', ...opt });
    if (!r.ok) throw new DataError(`HTTP ${r.status} @ ${path}`);
    doc = await r.json();
  } catch (e) {
    throw e instanceof DataError ? e : new DataError(`${e.message} @ ${path}`);
  }
  if (doc && doc.code !== 0 && doc.code !== undefined && doc.code !== null)
    throw new DataError(doc.msg || doc.message || `code=${doc.code}`);
  return doc ? doc.data : null;
}

const ca_ = (ca, chain) => [checkAddress(ca), checkChain(chain)];

/* ── 榜单 ── */
export const trending = (tf = '1h', limit = 50, orderby = 'swaps', chain = DEFAULT_CHAIN) =>
  cache.wrap(`trend:${chain}:${tf}:${limit}:${orderby}`, 20, async () =>
    ((await req('GET', `defi/quotation/v1/rank/${checkChain(chain)}/swaps/${safeSegment(tf, '周期')}`,
      { orderby, direction: 'desc', limit })) || {}).rank || []);

export const smartMoneyRank = (period = '7d', tag = 'smart_degen', limit = 30,
                               chain = DEFAULT_CHAIN) =>
  cache.wrap(`smrank:${chain}:${period}:${tag}:${limit}`, 120, async () =>
    ((await req('GET', `defi/quotation/v1/rank/${checkChain(chain)}/wallets/${safeSegment(period, '周期')}`,
      { tag, orderby: 'pnl_' + period, direction: 'desc', limit })) || {}).rank || []);

/* ── 代币 ── */
export function tokenInfo(ca, chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(ca, chain);
  return cache.wrap(`tinfo:${c}:${a}`, 10, async () => {
    const rows = await req('POST', 'api/v1/mutil_window_token_info', null,
      { chain: c, addresses: [a] });
    return (rows && rows[0]) || {};
  });
}
export function tokenStat(ca, chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(ca, chain);
  return cache.wrap(`tstat:${c}:${a}`, 30, async () =>
    (await req('GET', `api/v1/token_stat/${c}/${a}`)) || {});
}
export function holderStat(ca, chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(ca, chain);
  return cache.wrap(`hstat:${c}:${a}`, 30, async () =>
    (await req('GET', `vas/api/v1/token_holder_stat/${c}/${a}`)) || {});
}
export function topBuyers(ca, chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(ca, chain);
  return cache.wrap(`tbuy:${c}:${a}`, 30, async () =>
    ((await req('GET', `defi/quotation/v1/tokens/top_buyers/${c}/${a}`)) || {}).holders || {});
}
export function tokenHolders(ca, limit = 100, chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(ca, chain);
  return cache.wrap(`thold:${c}:${a}:${limit}`, 30, async () =>
    ((await req('GET', `vas/api/v1/token_holders/${c}/${a}`,
      { limit, orderby: 'amount_percentage', direction: 'desc' })) || {}).list || []);
}
export function candles(ca, resolution = '15m', limit = 300, chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(ca, chain);
  return cache.wrap(`kline:${c}:${a}:${resolution}:${limit}`, 15, async () => {
    const p = { resolution: safeSegment(resolution, '粒度'), from: 0, to: Date.now(), limit };
    try {   // 市值 K 线优先（meme 惯例），失败回落价格 K 线
      const d = await req('GET', `api/v1/token_mcap_candles/${c}/${a}`,
        { ...p, pool_type: 'tpool' });
      const rows = (d || {}).list || [];
      if (rows.length) return { unit: 'mcap', list: rows };
    } catch { /* 落到价格 */ }
    const d = await req('GET', `api/v1/token_candles/${c}/${a}`, p);
    return { unit: 'price', list: (d || {}).list || [] };
  });
}
export function trades(ca, limit = 50, maker = '', chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(ca, chain);
  return cache.wrap(`trades:${c}:${a}:${limit}`, 8, async () =>
    ((await req('GET', `vas/api/mul-region/token_trades_v2/${c}/${a}`,
      { limit, maker })) || {}).history || []);
}
export async function tokenSecurity(ca, chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(ca, chain);
  try {
    return await cache.wrap(`sec:${c}:${a}`, 300, async () =>
      (await req('GET', `defi/quotation/v1/tokens/security/${c}/${a}`)) || {});
  } catch { return {}; }
}

/* ── 钱包 ── */
export function walletStat(addr, period = '7d', chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(addr, chain);
  return cache.wrap(`wstat:${c}:${a}:${period}`, 60, async () =>
    (await req('GET', `api/v1/wallet_stat/${c}/${a}/${safeSegment(period, '周期')}`)) || {});
}
export async function walletHoldings(addr, limit = 30, chain = DEFAULT_CHAIN) {
  const [a, c] = ca_(addr, chain);
  try {
    return ((await req('GET', `defi/quotation/v1/wallet/${c}/holdings/${a}`,
      { limit, orderby: 'last_active_timestamp', direction: 'desc',
        showsmall: 'true', sellout: 'true' })) || {}).holdings || [];
  } catch { return []; }
}

/* 上游没有公开 search 端点，用热门榜做符号模糊匹配兜底 */
export async function searchBySymbol(symbol, chain = DEFAULT_CHAIN) {
  const sym = String(symbol || '').replace(/^\$/, '').toLowerCase();
  for (const tf of ['24h', '1h', '6h']) {
    const out = [];
    for (const row of await trending(tf, 100, 'swaps', chain)) {
      const name = String(row.symbol || '').toLowerCase();
      if (sym && (sym === name || name.includes(sym)) &&
          !out.some((o) => o.address === row.address)) out.push(row);
    }
    if (out.length) return out;
  }
  return [];
}

/** 盈利钱包榜的**原始行** —— 每行自带全套周期数据（胜率/盈亏倍数/买卖笔数/
 * 平均持仓周期/盈亏分布直方图/每日盈亏）。钱包画像只能从这里拿周期数据。
 *
 * 实测限制：tag 只有 smart_degen / kol / renowned / launchpad_smart 生效，
 * 传 fomo / axiom / gmgn 或不存在的值都等同于 all；orderby 同样被忽略；
 * limit 封顶 100。单钱包接口 walletStat 的周期字段实测全是 0。
 */
export const walletRankRows = (period = '7d', tag = 'all', limit = 100,
                              chain = DEFAULT_CHAIN) =>
  cache.wrap(`wrank:${chain}:${period}:${tag}:${limit}`, 300, async () =>
    ((await req('GET', `defi/quotation/v1/rank/${checkChain(chain)}/wallets/${safeSegment(period, '周期')}`,
      { tag, orderby: 'pnl_' + period, direction: 'desc', limit })) || {}).rank || []);
