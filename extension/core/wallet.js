// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
/* 钱包画像数据层（JS 版）—— 对应 wallet.py
 *
 * 上游把钱包数据分在两个地方，能拿到什么差别很大：
 *   rankRows()   榜单行 —— 自带全套周期数据，但只覆盖榜上那几百个地址
 *   walletStat() 任意地址都能查 —— 但周期字段实测全是 0，只有终身口径可用
 *
 * 所以先把榜拉下来建索引，命中走「完整档」，没命中走「简档」并明确标出来。
 */
import * as chain from './chain.js';

// 实测只有这几个 tag 真正生效；fomo / axiom / gmgn / padre 传了等同于 all。
// 覆盖面靠 all + 三个专榜的并集来堆，而不是按平台分别拉。
export const TAGS = ['all', 'smart_degen', 'kol', 'launchpad_smart'];
export const PERIODS = ['1d', '7d', '30d'];
const INDEX_TTL = 600;

// 交易终端标签：只说明「在哪儿下单」，不说明水平 —— 展示，不计分
export const PLATFORM_TAGS = { gmgn: 'GMGN', fomo: 'Fomo', axiom: 'Axiom',
  padre: 'Padre', bullx: 'BullX', photon: 'Photon', trojan: 'Trojan' };
export const IDENTITY_TAGS = { smart_degen: '聪明钱', kol: 'KOL', renowned: '知名钱包',
  bluechip_owner: '蓝筹持有者', app_smart_money: '应用层聪明钱',
  launchpad_smart: '打新聪明钱', top_followed: '高关注', top_dev: '知名 Dev' };
export const RISK_TAGS = { wash_trader: '对敲刷量', sandwich_bot: '三明治机器人',
  arbitrager: '套利机器人', fresh_wallet: '新钱包', top_renamed: '频繁改名',
  transfer_in: '转入建仓' };

let idx = { at: 0, rows: null };

/** 拉齐 TAGS × PERIODS 建地址索引。返回 {addrLower: {period: row}} */
export async function buildIndex(force = false) {
  if (!force && idx.rows && Date.now() / 1000 - idx.at < INDEX_TTL) return idx.rows;
  const combos = [];
  for (const t of TAGS) for (const p of PERIODS) combos.push([t, p]);
  const batches = await Promise.all(combos.map(async ([tag, period]) => {
    try { return [period, await chain.walletRankRows(period, tag, 100)]; }
    catch { return [period, []]; }
  }));
  const out = {};
  for (const [period, rows] of batches)
    for (const r of rows) {
      const a = (r.address || '').toLowerCase();
      if (!a) continue;
      (out[a] = out[a] || {})[period] = r;
    }
  if (Object.keys(out).length) idx = { at: Date.now() / 1000, rows: out };
  return idx.rows || {};
}

const n = (x, d = 0) => {
  const v = parseFloat(x);
  return Number.isFinite(v) ? v : d;
};

/** 合并两路数据成一份画像。tier: "full" 有周期数据 ／ "lite" 只有终身口径 */
export async function profile(addr, chainName = 'bsc') {
  const a = String(addr || '').trim();
  const index = await buildIndex();
  const hit = index[a.toLowerCase()] || {};
  let stat = {};
  try { stat = await chain.walletStat(a, '7d', chainName) || {}; } catch { /* 简档也能出 */ }

  const anyRow = Object.values(hit)[0] || {};
  const tags = [...new Set([...(anyRow.tags || []), ...(stat.tags || [])])];

  const periods = {};
  for (const [pd, r] of Object.entries(hit)) {
    const s = '_' + pd;
    periods[pd] = {
      pnl: n(r['pnl' + s]), realized_profit: n(r['realized_profit' + s]),
      winrate: n(r['winrate' + s]), buy: Math.round(n(r['buy' + s])),
      sell: Math.round(n(r['sell' + s])), txs: Math.round(n(r['txs' + s])),
      volume: n(r['volume' + s]), avg_cost: n(r['avg_cost' + s]),
      avg_holding_period: n(r['avg_holding_period' + s]),
      net_inflow: n(r['net_inflow' + s]),
      // 盈亏分布直方图：亏>50% / 亏0~50% / 赚<2x / 2~5x / >5x
      dist: {
        lt_minus_half: Math.round(n(r['pnl_lt_minus_dot5_num' + s])),
        minus_half_to_0: Math.round(n(r['pnl_minus_dot5_0x_num' + s])),
        lt_2x: Math.round(n(r['pnl_lt_2x_num' + s])),
        x2_5: Math.round(n(r['pnl_2x_5x_num' + s])),
        gt_5x: Math.round(n(r['pnl_gt_5x_num' + s]))
      },
      daily_profit: (r['daily_profit' + s] || []).map((d) =>
        ({ ts: Math.round(n(d.timestamp)), profit: n(d.profit) }))
    };
  }

  return {
    address: a, tier: Object.keys(periods).length ? 'full' : 'lite', periods,
    lifetime: {
      realized_profit: n(stat.realized_profit), total_profit: n(stat.total_profit),
      total_volume: n(stat.total_volume), balance: n(stat.balance),
      fund_from: stat.fund_from || '', fund_from_ts: Math.round(n(stat.fund_from_ts)),
      last_active: Math.round(n(stat.last_active_timestamp)),
      is_contract: !!stat.is_contract,
      creator_created_count: Math.round(n(stat.creator_created_count))
    },
    tags,
    platform: tags.filter((t) => PLATFORM_TAGS[t]).map((t) => PLATFORM_TAGS[t]),
    identity: tags.filter((t) => IDENTITY_TAGS[t]).map((t) => IDENTITY_TAGS[t]),
    risk: tags.filter((t) => RISK_TAGS[t]).map((t) => RISK_TAGS[t]),
    twitter: {
      handle: stat.twitter_username || anyRow.twitter_username || '',
      name: stat.twitter_name || anyRow.twitter_name || '',
      fans: Math.round(n(stat.twitter_fans_num)), bound: !!stat.twitter_bind
    }
  };
}

export async function indexStatus() {
  const index = await buildIndex();
  const c = {};
  for (const rows of Object.values(index)) {
    const r = Object.values(rows)[0] || {};
    for (const t of r.tags || []) c[t] = (c[t] || 0) + 1;
  }
  const platforms = {};
  for (const [k, v] of Object.entries(c)) if (PLATFORM_TAGS[k]) platforms[PLATFORM_TAGS[k]] = v;
  return { wallets: Object.keys(index).length,
    age: Math.round(Date.now() / 1000 - idx.at), platforms };
}
