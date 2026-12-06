/* 链上数据层（精简版）—— 只保留筹码分析要用的 4 个端点。零依赖 ES 模块。
 *
 * 浏览器里直连会被 CORS 挡（gmgn 不发 CORS 头），两种解法：
 *   · Chrome 扩展：在 manifest 声明 host_permissions: ["https://gmgn.ai/*"]
 *   · 网页：用 setBase() 指到你自己的反代
 */
export let BASE = 'https://gmgn.ai';
export const setBase = (b) => { BASE = b.replace(/\/$/, ''); };

// 上游前端自带的埋点字段，实测**不校验**（伪造也返回 200），带上只为长得像正常请求
const COMMON = {
  device_id: crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2),
  client_id: 'gmgn_web_20260816-3390-f1ac972', from_app: 'gmgn',
  app_ver: '20260816-3390-f1ac972', tz_name: 'Asia/Shanghai', tz_offset: '28800',
  app_lang: 'zh-CN', os: 'web'
};
const DEFAULT_CHAIN = 'bsc';
const ADDR_RE = /^0x[a-fA-F0-9]{40}$/;
const CHAIN_RE = /^[a-z0-9]{1,16}$/;

export class DataError extends Error {}

/** 地址要拼进 URL path，来自用户输入 —— 拼之前一律严格校验 */
function ck(ca, chain) {
  ca = String(ca || '').trim();
  if (!ADDR_RE.test(ca)) throw new DataError('非法合约地址：' + ca.slice(0, 64));
  if (!CHAIN_RE.test(String(chain || ''))) throw new DataError('非法链名');
  return [ca, chain];
}

// TTL 内存缓存
const cache = new Map();
async function cached(key, ttlSec, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() < hit.exp) return hit.v;
  const v = await fn();
  cache.set(key, { exp: Date.now() + ttlSec * 1000, v });
  return v;
}

function url(path, params) {
  const qs = new URLSearchParams(COMMON);
  // 注意：JS 默认参数只对 undefined 生效，显式传 null 会漏进来
  for (const [k, v] of Object.entries(params || {}))
    if (v !== null && v !== undefined) qs.set(k, v);
  return `${BASE}/${path.replace(/^\//, '')}?${qs}`;
}

async function req(method, path, { params, payload } = {}) {
  let r;
  try {
    r = await fetch(url(path, params), {
      method,
      headers: payload ? { 'content-type': 'application/json' } : undefined,
      body: payload ? JSON.stringify(payload) : undefined
    });
  } catch (e) {
    throw new DataError('请求失败（可能是 CORS）：' + e.message);
  }
  if (!r.ok) throw new DataError(`上游 HTTP ${r.status}：${path}`);
  const doc = await r.json();
  if (doc && doc.code !== undefined && doc.code !== null && doc.code !== 0)
    throw new DataError(`上游 code=${doc.code} msg=${doc.msg}`);
  return doc && 'data' in doc ? doc.data : doc;
}

/* ══════════ 4 个端点 ══════════ */
export function tokenInfo(ca, chain = DEFAULT_CHAIN) {
  [ca, chain] = ck(ca, chain);
  return cached(`info:${chain}:${ca.toLowerCase()}`, 10, async () => {
    const rows = await req('POST', 'api/v1/mutil_window_token_info',
      { payload: { chain, addresses: [ca] } }) || [];
    return rows[0] || {};
  });
}

export function holderStat(ca, chain = DEFAULT_CHAIN) {
  [ca, chain] = ck(ca, chain);
  return cached(`hstat:${chain}:${ca.toLowerCase()}`, 30, async () =>
    await req('GET', `vas/api/v1/token_holder_stat/${chain}/${ca}`) || {});
}

export function tokenHolders(ca, limit = 100, chain = DEFAULT_CHAIN) {
  [ca, chain] = ck(ca, chain);
  return cached(`thold:${chain}:${ca.toLowerCase()}:${limit}`, 30, async () => {
    const d = await req('GET', `vas/api/v1/token_holders/${chain}/${ca}`,
      { params: { limit, orderby: 'amount_percentage', direction: 'desc' } }) || {};
    return d.list || [];
  });
}

export function topBuyers(ca, chain = DEFAULT_CHAIN) {
  [ca, chain] = ck(ca, chain);
  return cached(`tbuy:${chain}:${ca.toLowerCase()}`, 30, async () => {
    const d = await req('GET', `defi/quotation/v1/tokens/top_buyers/${chain}/${ca}`) || {};
    return d.holders || {};
  });
}

/** 一次拉齐 + 跑两项技能。skills 是 chips_skills.js 的命名空间。 */
export async function analyze(ca, skills, chain = DEFAULT_CHAIN) {
  const safe = (p) => p.catch(() => null);
  const [info, hstat, holders, tbuy] = await Promise.all([
    safe(tokenInfo(ca, chain)), safe(holderStat(ca, chain)),
    safe(tokenHolders(ca, 100, chain)), safe(topBuyers(ca, chain))
  ]);
  const results = [
    skills.smartMoney(hstat || {}, holders || [], info || {}),
    skills.earlyBuyers(tbuy || {})
  ];
  // 两项等权 —— 主项目里它们在六项里分别是 22% / 19%，比例接近 1:1
  const score = Math.round(results.reduce((a, r) => a + r.score, 0) / results.length);
  return { address: ca, symbol: (info || {}).symbol, name: (info || {}).name,
    holder_count: Math.round(skills.f((info || {}).holder_count)),
    chips_score: score, grade: skills.grade(score), skills: results };
}

/* ══════════ 钱包维度 ══════════ */

/** 单个钱包画像。
 * 注意：实测**周期字段（buy/sell/winrate/pnl/持仓周期/盈亏分布）全部返回 0**，
 * 大概率需要登录态。能用的只有终身口径。周期数据要走 rankRows()。 */
export function walletStat(addr, period = '7d', chain = DEFAULT_CHAIN) {
  [addr, chain] = ck(addr, chain);
  return cached(`wstat:${chain}:${addr.toLowerCase()}:${period}`, 60, async () =>
    await req('GET', `api/v1/wallet_stat/${chain}/${addr}/${period}`) || {});
}

/** 盈利钱包榜。每行**自带全套周期数据** —— 这是拿到钱包周期数据的唯一途径。
 * 实测 tag 只有 smart_degen / kol / renowned / launchpad_smart 生效，
 * 传 fomo / axiom / gmgn 或任何不存在的值都等同于 all；orderby 同样被忽略。
 * limit 封顶 100。 */
export function rankRows(period = '7d', tag = 'all', limit = 100, chain = DEFAULT_CHAIN) {
  if (!CHAIN_RE.test(String(chain || ''))) throw new DataError('非法链名');
  return cached(`rank:${chain}:${period}:${tag}:${limit}`, 300, async () => {
    const d = await req('GET', `defi/quotation/v1/rank/${chain}/wallets/${period}`,
      { params: { tag, limit, direction: 'desc', orderby: 'pnl_' + period } }) || {};
    return d.rank || [];
  });
}
