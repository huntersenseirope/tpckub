/* 数据源路由 —— 官方 OpenAPI 优先，内部端点兜底。
 *
 * 字段名不是猜的：官方在 gmgn-skills 包里为每个端点写了 Response Fields 章节
 * （`npx skills add GMGNAI/gmgn-skills` 装的就是它，我直接读了 tarball）。
 * 核对结论：**holders / kline 的字段名与内部端点一致**，官方 OpenAPI 基本是
 * 同一套数据加了鉴权和限流。但有三处必须处理的差异，见下面各适配器注释。
 *
 * 为什么要双源而不是直接换掉：
 *   · 「装上即用、不需要任何 Key」是这个工具的基本承诺，不能破
 *   · 官方 OpenAPI 少两个我们依赖的能力：token_stat（老鼠仓/捆绑/狙击）
 *     和成交流水。这两项没有对应端点，只能走内部路径
 *   · 官方是正式接口、有 SLA，比抓内部端点稳 —— 有 Key 的用户应该享受到
 *
 * ══ 最要紧的一条：形状校验 ══
 * 我没有真 Key，无法预先确认官方响应的字段名。技能层是按字段名取值的，
 * 映射错了不会报错 —— 会**静默算出一个错的分数**，那比直接失败危险得多。
 * 所以每个适配器都带一个 verify()：拿到数据先检查技能真正要用的关键字段在不在，
 * 不在就当这一路没通、回落到内部端点，并在 step 里说明。
 * 宁可用旧路径，也不拿形状不明的数据去打分。
 */
import * as internal from './chain.js';
import * as official from './openapi.js';

let preferOfficial = true;      // 有 Key 时是否优先走官方
export const setPrefer = (v) => { preferOfficial = !!v; };

/* 「只走官方」模式 —— 给**纯浏览器**场景用（GitHub Pages 上的演示页）。
 *
 * 起因：公开端点 gmgn.ai **不返回 CORS 头**，而 openapi.gmgn.ai 返回
 * `Access-Control-Allow-Origin: *` 并允许 X-APIKEY。所以在扩展之外的普通网页源上，
 * 官方 OpenAPI 能直连，公开端点必然被浏览器拦掉。
 *
 * 不开这个开关也不会崩 —— agent.js 的 safe() 会把失败的取数降级成 null，
 * 技能层对缺失数据本来就有处理。但代价有两个：白发一串注定失败的请求（慢、
 * 刷控制台），而且 trace 会写成「公开接口」，让人误以为回落成功了。
 * 开了之后直接标成 unavailable 并说明原因。
 *
 * 只在 JS 侧提供：本地服务是**服务端取数**，不受浏览器同源策略约束，
 * 所以 Python 侧没有这个概念，不是漏做。 */
let officialOnly = false;
export const setOfficialOnly = (v) => { officialOnly = !!v; };
export const isOfficialOnly = () => officialOnly;

// 每个端点最近一次的实际来源与回落原因，供 UI 展示
const trace = {};
export const lastTrace = () => ({ ...trace });
export const resetTrace = () => { for (const k of Object.keys(trace)) delete trace[k]; };

/** 关键字段都在才算这一路可用 */
const needs = (obj, keys) => {
  if (!obj || typeof obj !== 'object') return false;
  return keys.some((k) => k in obj && obj[k] !== null && obj[k] !== undefined);
};

/**
 * 跑一路官方 + 一路内部，按顺序取第一个通过形状校验的。
 * @param name    端点名，用于 trace
 * @param off     () => Promise  官方取数
 * @param verify  (data) => bool 形状校验
 * @param int     () => Promise  内部取数（兜底）
 */
async function route(name, off, verify, int) {
  if (preferOfficial && official.hasKey()) {
    try {
      const d = await off();
      if (verify(d)) { trace[name] = { via: 'official' }; return d; }
      trace[name] = officialOnly
        ? { via: 'unavailable', why: '官方响应缺少必需字段；当前不可回落公开接口' }
        : { via: 'internal', why: '官方响应缺少必需字段，已回落' };
    } catch (e) {
      trace[name] = officialOnly
        ? { via: 'unavailable', why: '官方接口失败：' + e.message }
        : { via: 'internal', why: '官方接口失败：' + e.message };
    }
  } else {
    trace[name] = officialOnly
      ? { via: 'unavailable', why: '此项官方 OpenAPI 无对应端点，浏览器直连模式下不可用' }
      : { via: 'internal' };
  }
  // 只走官方模式下不再打公开端点：那一路在普通网页源上必然被 CORS 拦掉，
  // 发出去只是白等一轮超时。抛错交给 agent.js 的 safe() 降级成 null。
  if (officialOnly) throw new Error(trace[name].why || '数据不可用');
  return int();
}

/* ══════════ 双源端点 ══════════ */

export const tokenInfo = (ca, chain) => route('tokenInfo',
  () => official.tokenInfo(ca, chain),
  // 技能层至少要 symbol；没有 symbol 整条链都无从开始
  (d) => needs(d, ['symbol', 'name']),
  () => internal.tokenInfo(ca, chain));

export const tokenSecurity = (ca, chain) => route('tokenSecurity',
  () => official.tokenSecurity(ca, chain),
  // ca_audit 读的是 goplus 那一坨；只要是个非空对象就交给技能自己判空
  (d) => !!d && typeof d === 'object',
  () => internal.tokenSecurity(ca, chain));

export const tokenHolders = (ca, limit, chain) => route('tokenHolders',
  async () => {
    const d = await official.tokenTopHolders(ca, chain, { limit: limit || 100 });
    return Array.isArray(d) ? d : (d && d.list) || null;
  },
  // 官方文档已确认字段名与内部端点一致：amount_percentage / usd_value /
  // realized_profit / unrealized_profit / netflow_usd / buy_tx_count_cur…
  // 所以这里的判据是照文档写的，不是照内部端点猜的。
  (d) => Array.isArray(d) && d.length > 0
    && needs(d[0], ['amount_percentage']) && needs(d[0], ['usd_value']),
  () => internal.tokenHolders(ca, limit, chain));

export const candles = (ca, resolution, limit, chain) => route('candles',
  async () => {
    const d = await official.tokenKline(ca, resolution, chain);
    const list = Array.isArray(d) ? d : (d && d.list) || null;
    if (!list) return null;
    // 差异①：官方 time 是**毫秒**，内部端点是秒。kline_read 按秒算盘龄，
    // 不换算会把 K 线当成 5 万年后的数据。官方文档明确写了 in milliseconds。
    // 差异②：官方的 volume 是**美元**、amount 是**代币数量**，命名反直觉；
    // 我们的量价判断要的是成交额，所以取 volume（与内部端点语义一致）。
    return { unit: 'price', list: list.map((k) => ({
      time: Math.round(+k.time > 1e12 ? +k.time / 1000 : +k.time),
      open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume
    })) };
  },
  (d) => d && Array.isArray(d.list) && d.list.length > 0
    && needs(d.list[0], ['close']) && needs(d.list[0], ['time']),
  () => internal.candles(ca, resolution, limit, chain));

export const trending = (tf, limit, chain) => route('trending',
  async () => {
    const d = await official.trendingSwaps(tf, chain, { limit: limit || 40 });
    return Array.isArray(d) ? d : (d && d.rank) || null;
  },
  (d) => Array.isArray(d) && d.length > 0 && needs(d[0], ['address']),
  () => internal.trending(tf, limit, chain));

export const walletStat = (addr, period, chain) => route('walletStat',
  async () => {
    const d = await official.walletStats(addr, period, chain);
    const r = Array.isArray(d) ? d[0] : d;
    if (!r) return null;
    // 差异③：官方叫 buy_count / sell_count，内部端点叫 buy / sell。
    // 官方文档的 portfolio stats 字段表写得很清楚，直接对齐成内部的命名，
    // 这样 wallet_skill 不用知道数据来自哪一路。
    // 另外官方把身份信息收在 common.* 里，也一并摊平。
    const c = r.common || {};
    return { ...r,
      buy: r.buy_count ?? r.buy, sell: r.sell_count ?? r.sell,
      tags: r.tags || c.tags || [],
      twitter_username: r.twitter_username || c.twitter_username || '',
      twitter_name: r.twitter_name || c.name || '',
      avatar: r.avatar || c.avatar || '' };
  },
  // 只有真的拿到周期字段才值得用官方 —— 内部端点这些字段全是 0，
  // 这正是接官方 API 最大的动机（钱包画像的 full 档就靠它）
  (d) => needs(d, ['winrate', 'pnl']) && needs(d, ['realized_profit']),
  () => internal.walletStat(addr, period, chain));

/* ══════════ 官方没有对应端点，只走内部 ══════════ */

/** 单源（只走内部）端点的统一入口。
 *
 *  这几个不经过 route()，所以 officialOnly 原先管不到它们 —— 后果是浏览器直连
 *  模式下白发一串注定被 CORS 拦掉的请求（实测一次分析 13 个），而且 trace 会写成
 *  「公开接口」，让人以为回落成功了。现在在这里统一拦。 */
function internalOnly(name, why, run) {
  if (officialOnly) {
    trace[name] = { via: 'unavailable', why: why + '；浏览器直连模式下公开端点被 CORS 拦截' };
    throw new Error(trace[name].why);
  }
  trace[name] = { via: 'internal', why: why };
  return run();
}

// token_stat：老鼠仓 / 捆绑 / 狙击 / 新钱包占比 —— CA 安全审计的核心输入
export const tokenStat = (ca, chain) => internalOnly(
  'tokenStat', '官方 OpenAPI 无对应端点', () => internal.tokenStat(ca, chain));
// top_buyers：前 70 个买入者的状态机（hold/sold/transfered…）
// 官方的 token_top_traders 语义不同（顶级交易者 ≠ 最早买入者），不能直接换
export const topBuyers = (ca, chain) => internalOnly(
  'topBuyers', '官方 token_top_traders 语义不同，未替换',
  () => internal.topBuyers(ca, chain));
// 成交流水（含按 maker 过滤）：实时成交卡 + 钱包×代币
export const trades = (ca, limit, maker, chain) => internalOnly(
  'trades', '官方 OpenAPI 无对应端点',
  () => internal.trades(ca, limit, maker, chain));
export const holderStat = (ca, chain) => internalOnly(
  'holderStat', '官方 OpenAPI 无对应端点', () => internal.holderStat(ca, chain));
// wallet_holdings 官方是 signed 的（要私钥）—— 我们不做签名，只走内部
export const walletHoldings = (addr, limit, chain) => internalOnly(
  'walletHoldings', '官方该端点需要私钥签名，本工具只读',
  () => internal.walletHoldings(addr, limit, chain));
// 这三个原来是直接透传 internal，officialOnly 同样管不到 —— 包一层
export const smartMoneyRank = (...a) => internalOnly(
  'smartMoneyRank', '官方 OpenAPI 无对应端点', () => internal.smartMoneyRank(...a));
export const walletRankRows = (...a) => internalOnly(
  'walletRankRows', '官方 OpenAPI 无对应端点', () => internal.walletRankRows(...a));
export const searchBySymbol = (...a) => internalOnly(
  'searchBySymbol', '官方 OpenAPI 无对应端点', () => internal.searchBySymbol(...a));
export const setBase = internal.setBase;
export const DataError = internal.DataError;
