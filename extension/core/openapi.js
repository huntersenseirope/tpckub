// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
/* GMGN 官方 OpenAPI 客户端 —— **只读，绝不碰私钥**。
 *
 * 契约是从官方 gmgn-cli@1.5.7 的源码里读出来的，不是照文档猜的：
 *   base   https://openapi.gmgn.ai
 *   鉴权   X-APIKEY 头 + query 里带 timestamp（秒）和 client_id（uuid）
 *   限流   响应头 x-ratelimit-reset 给出恢复时间
 *
 * ══ 一条不可逾越的边界 ══
 * 官方把端点分两类：
 *   authExist  —— 只需 X-APIKEY。market / token / user 这些查询类
 *   authSigned —— 还需 X-Signature（Ed25519 私钥签名）。swap / order 这些交易类
 *
 * 这个文件**只实现 authExist**，一行签名代码都没有，也不接受私钥参数。
 * 原因：私钥是交易凭证，拿到它就能代用户下单撤单。分析工具不需要写操作，
 * 所以连「能签名」这个能力都不该存在 —— 这样即使 API Key 泄露，
 * 最坏后果是别人耗掉读取配额，动不了用户的钱。
 *
 * getWalletHoldings 在官方是 signed 的，所以这里**故意不实现**。
 */
import { Gate, netFetch } from './util.js';
import { checkAddress, checkChain, safeSegment } from './guard.js';

export const HOST = 'https://openapi.gmgn.ai';

/* 官方限流是**漏桶**：rate=20 / capacity=20，每个路由带权重。
   持续吞吐约 20÷weight 次/秒，满桶时突发约 floor(20÷weight) 次。
   权重表来自官方 gmgn-skills 的 SKILL.md（Rate Limit Handling 章节）。 */
const WEIGHT = {
  '/v1/token/info': 1, '/v1/token/security': 1, '/v1/token/pool_info': 1,
  '/v1/market/rank': 1, '/v1/market/token_kline': 2,
  '/v1/market/token_top_holders': 5, '/v1/market/token_top_traders': 5,
  '/v1/user/info': 1, '/v1/user/kol': 1, '/v1/user/smartmoney': 1,
  '/v1/user/wallet_stats': 3, '/v1/user/wallet_activity': 3
};
/* 文档说 rate=20/capacity=20，但**实测不是**（2026-08-20 用真 Key 复核）：
   weight=5 的路由（token_top_holders / token_top_traders）连发几次就会触发
   RATE_LIMIT_BANNED —— 账号级滚动封禁，而且只要继续请求就一直往后续期。
   所以按 6/s 排队，宁慢不封。 */
const BUCKET_RATE = 6;

// 按最重的路由（weight 5）设一个保守间隔。
// 精细做法是实现真正的加权漏桶，但那要跟服务端状态对齐；
// 这里宁可慢一点也不去撞 429 —— 撞了要等 x-ratelimit-reset，反而更慢。
const gate = new Gate(1 / (BUCKET_RATE / 5), 30, 'openapi');
let resetAt = 0;
let banned = false;

/** 这个路由每秒最多几次 —— 供调用方决定并发度 */
export const rateFor = (path) => BUCKET_RATE / (WEIGHT[path] || 1);

export class OpenApiError extends Error {
  constructor(msg, status, resetAtUnix) {
    super(msg);
    this.name = 'OpenApiError';
    this.status = status;
    this.resetAtUnix = resetAtUnix || 0;
  }
}

let apiKey = '';
export const setKey = (k) => { apiKey = String(k || '').trim(); };
export const hasKey = () => !!apiKey;

function authQuery() {
  return {
    timestamp: Math.floor(Date.now() / 1000),
    client_id: (crypto.randomUUID ? crypto.randomUUID()
      : String(Math.random()).slice(2) + '-mx')
  };
}

async function get(path, params) {
  if (!apiKey) throw new OpenApiError('未配置 GMGN API Key', 0);
  if (Date.now() < resetAt) {
    const left = Math.ceil((resetAt - Date.now()) / 1000);
    throw new OpenApiError(
      `官方 API ${banned ? '账号临时封禁' : '限流'}冷却中（剩 ${left}s）`,
      429, Math.floor(resetAt / 1000));
  }
  if (Date.now() >= resetAt) banned = false;
  await gate.acquire(true, 1);

  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...params, ...authQuery() })) {
    if (v === null || v === undefined) continue;
    // wallet_address 可以是数组，官方按重复参数收
    if (Array.isArray(v)) v.forEach((x) => qs.append(k, x));
    else qs.set(k, v);
  }

  let r;
  try {
    r = await netFetch(`${HOST}${path}?${qs}`, {
      headers: { 'X-APIKEY': apiKey, accept: 'application/json' }
    });
  } catch (e) {
    throw new OpenApiError('请求失败：' + e.message, 0);
  }

  if (r.status === 429) {
    /* 实测：200 响应**不带**限流头，但 429 响应带 x-ratelimit-reset（unix 秒），
       body 里还有个同名的 reset_at。两处都读。 */
    let body = {};
    try { body = (await r.json()) || {}; } catch (e) { /* 空 body */ }
    const reset = parseInt(r.headers.get('x-ratelimit-reset')
      || body.reset_at || body.reset || '0', 10);
    resetAt = reset ? reset * 1000 : Date.now() + 3000;
    gate.penalise();
    if (body.error === 'RATE_LIMIT_BANNED') {
      // 重复超限触发的账号级封禁。绝不重试 —— 每次新请求都会把窗口往后滚。
      banned = true;
      throw new OpenApiError('官方 API 账号临时封禁（重复超限）', 429, reset);
    }
    throw new OpenApiError('官方 API 限流', 429, reset);
  }
  if (!r.ok) throw new OpenApiError(`HTTP ${r.status}`, r.status);
  gate.succeed();

  const doc = await r.json();
  // 官方外层结构与内部端点一致：{code, msg, data}
  if (doc && doc.code !== undefined && doc.code !== null && doc.code !== 0)
    throw new OpenApiError(`code=${doc.code} ${doc.msg || ''}`, r.status);
  let data = doc && 'data' in doc ? doc.data : doc;
  /* /v1/market/rank 会**再包一层**同样形状的信封：
       {data: {code: 0, message: 'success', data: {rank: [...]}}}
     不剥掉的话形状校验必然失败，于是永远回落公开接口。 */
  const ENV = new Set(['code', 'data', 'message', 'msg', 'reason']);
  while (data && typeof data === 'object' && !Array.isArray(data)
         && 'data' in data && Object.keys(data).every((k) => ENV.has(k))) {
    if (data.code !== undefined && data.code !== null && data.code !== 0)
      throw new OpenApiError(`code=${data.code} ${data.message || data.msg || ''}`, r.status);
    data = data.data;
  }
  return data;
}

/* ══════════ 只读端点（authExist，仅需 X-APIKEY）══════════ */
const ck = (ca, chain) => [checkAddress(ca), checkChain(chain)];

export function tokenInfo(ca, chain = 'bsc') {
  const [a, c] = ck(ca, chain);
  return get('/v1/token/info', { chain: c, address: a });
}
export function tokenSecurity(ca, chain = 'bsc') {
  const [a, c] = ck(ca, chain);
  return get('/v1/token/security', { chain: c, address: a });
}
export function tokenPoolInfo(ca, chain = 'bsc') {
  const [a, c] = ck(ca, chain);
  return get('/v1/token/pool_info', { chain: c, address: a });
}
export function tokenTopHolders(ca, chain = 'bsc', extra = {}) {
  const [a, c] = ck(ca, chain);
  return get('/v1/market/token_top_holders', { chain: c, address: a, ...extra });
}
export function tokenTopTraders(ca, chain = 'bsc', extra = {}) {
  const [a, c] = ck(ca, chain);
  return get('/v1/market/token_top_traders', { chain: c, address: a, ...extra });
}
export function tokenKline(ca, resolution = '15m', chain = 'bsc', from, to) {
  const [a, c] = ck(ca, chain);
  return get('/v1/market/token_kline',
    { chain: c, address: a, resolution: safeSegment(resolution, '粒度'), from, to });
}
export function walletStats(addr, period = '7d', chain = 'bsc') {
  const [a, c] = ck(addr, chain);
  return get('/v1/user/wallet_stats',
    { chain: c, wallet_address: [a], period: safeSegment(period, '周期') });
}
export function walletActivity(addr, chain = 'bsc', extra = {}) {
  const [a, c] = ck(addr, chain);
  return get('/v1/user/wallet_activity', { chain: c, wallet_address: a, ...extra });
}
export function trendingSwaps(interval = '1h', chain = 'bsc', extra = {}) {
  return get('/v1/market/rank',
    { chain: checkChain(chain), interval: safeSegment(interval, '周期'), ...extra });
}
export function smartMoney(chain = 'bsc', limit = 100) {
  return get('/v1/user/smartmoney', { chain: checkChain(chain), limit });
}
export function kol(chain = 'bsc', limit = 100) {
  return get('/v1/user/kol', { chain: checkChain(chain), limit });
}
/** 用来验证 Key 是否有效、看配额 —— 设置面板的「测试连接」用它 */
export function userInfo() { return get('/v1/user/info', {}); }

/* 官方是 signed 的端点，**故意不实现**：
 *   /v1/user/wallet_holdings   需要 X-Signature
 *   /v1/trade/*                交易类，全部需要私钥
 * 需要持仓明细时回落到内部端点。 */

export const status = () => ({
  has_key: hasKey(),
  cooling: Date.now() < resetAt,
  banned: banned && Date.now() < resetAt,
  cooldown_left: Math.max(0, Math.round((resetAt - Date.now()) / 1000)),
  gate: gate.status()
});
