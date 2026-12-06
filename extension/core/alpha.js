/* Binance Alpha 上所名单 —— 对应 binance_alpha.py
 * 权威催化剂来源：公开、免鉴权、实测不限流。
 * 整表缓存后按 CA 建索引，查任意 CA 是 O(1) 且零额外请求。
 */
import { f, getJSON } from './util.js';
import { store } from './store.js';

const LIST_URL = 'https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw'
  + '/wallet/cex/alpha/all/token/list';
const TTL = 300;
const BSC = '56';
const KEY = 'alpha:list';

let mem = { at: 0, rows: [], index: new Map(), error: null };

function buildIndex(rows) {
  const idx = new Map();
  for (const r of rows) {
    const ca = String(r.contractAddress || '').toLowerCase();
    if (!ca) continue;
    const old = idx.get(ca);
    if (!old || f(r.listingTime) > f(old.listingTime)) idx.set(ca, r);
  }
  return idx;
}

export async function refresh(force = false) {
  if (!force && mem.rows.length && Date.now() / 1000 - mem.at < TTL) return mem.rows;
  try {
    const doc = await getJSON(LIST_URL, { headers: { accept: 'application/json' } });
    if (doc.code && doc.code !== '000000') throw new Error('binance code=' + doc.code);
    const rows = doc.data || [];
    mem = { at: Date.now() / 1000, rows, index: buildIndex(rows), error: null };
    await store.stamp(KEY, rows);
    return rows;
  } catch (e) {
    if (!mem.rows.length) {                       // 网络失败回落磁盘缓存
      const disk = await store.get(KEY);
      if (disk && disk.v && disk.v.length)
        mem = { at: disk.at, rows: disk.v, index: buildIndex(disk.v), error: e.message };
    }
    mem.error = e.message;
    return mem.rows;
  }
}

export async function lookup(ca) {
  if (!ca) return null;
  await refresh();
  const r = mem.index.get(String(ca).toLowerCase());
  if (!r) return null;
  const lt = r.listingTime ? f(r.listingTime) / 1000 : null;
  return {
    on_alpha: true, alpha_id: r.alphaId, symbol: r.symbol, name: r.name,
    icon: r.iconUrl || '', chain: r.chainName,
    listed_at: lt, listed_ago: lt ? Date.now() / 1000 - lt : null,
    hot_tag: !!r.hotTag, score: r.score, mul_point: f(r.mulPoint, 1),
    listing_cex: !!r.listingCex, cex_coin_name: r.cexCoinName || '',
    cex_states: r.cexStates, online_tge: !!r.onlineTge,
    online_airdrop: !!r.onlineAirdrop, bn_exclusive: !!r.bnExclusiveState,
    can_transfer: !!r.canTransfer,
    offline: !!r.offline, offsell: !!r.offsell, fully_delisted: !!r.fullyDelisted,
    bn_price: f(r.price), bn_market_cap: f(r.marketCap), bn_volume_24h: f(r.volume24h),
    bn_change_24h: f(r.percentChange24h) / 100, bn_holders: Math.round(f(r.holders)),
    bn_trades_24h: Math.round(f(r.count24h)),
    bn_high_24h: f(r.priceHigh24h), bn_low_24h: f(r.priceLow24h)
  };
}

/** 近 N 小时新上 Alpha 的代币 —— 最有价值的扫盘入口 */
export async function recent(hours = 72, chainId = BSC, limit = 40) {
  const rows = await refresh();
  const t = Date.now() / 1000, cand = [];
  for (const r of rows) {
    if (chainId && String(r.chainId) !== chainId) continue;
    if (!r.listingTime) continue;
    const ago = t - f(r.listingTime) / 1000;
    if (ago >= 0 && ago <= hours * 3600) cand.push([ago, r]);
  }
  cand.sort((a, b) => a[0] - b[0]);
  const seen = new Set(), out = [];
  for (const [ago, r] of cand) {
    const ca = String(r.contractAddress || '').toLowerCase();
    if (seen.has(ca)) continue;
    seen.add(ca);
    out.push({ address: r.contractAddress, symbol: r.symbol, name: r.name,
      icon: r.iconUrl || '', listed_ago: ago, hot_tag: !!r.hotTag, score: r.score,
      mul_point: f(r.mulPoint, 1), market_cap: f(r.marketCap),
      volume_24h: f(r.volume24h), change_24h: f(r.percentChange24h) / 100,
      holders: Math.round(f(r.holders)), listing_cex: !!r.listingCex,
      offsell: !!r.offsell || !!r.offline });
    if (out.length >= limit) break;
  }
  return out;
}

export async function status() {
  await refresh();
  return { total: mem.rows.length,
    bsc: mem.rows.filter((r) => String(r.chainId) === BSC).length,
    age: mem.at ? Math.round(Date.now() / 1000 - mem.at) : null, error: mem.error };
}
