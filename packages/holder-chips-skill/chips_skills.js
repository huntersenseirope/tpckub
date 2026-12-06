/* 筹码分析技能（JS 版）—— 两个纯函数，零依赖，ES 模块。
 *
 *   smartMoney(hstat, holders, info)   当下筹码构成 + Top100 盈亏结构
 *   earlyBuyers(topBuyers)             前 70 个买入者的筹码换手过程
 *
 * 两者互补：前者看「现在筹码在谁手里」，后者看「筹码是怎么换到这里的」。
 * 只看构成会漏掉「前排还没走完」，只看换手会漏掉「接盘的全是机器人」。
 *
 * 打分全部是可解释的确定性规则 —— 每一条扣分都在 signals 里写明原因，
 * 没有任何 LLM 参与，同一份输入永远给出同一个分数。
 * 与 Python 版（chips_skills.py）逐分对齐。
 */


/* ── 辅助 ── */
export const f = (x, d = 0) => {
  const v = typeof x === 'number' ? x : parseFloat(x);
  return Number.isFinite(v) ? v : d;
};
export const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
export const pct = (x, digits = 2) => (f(x) * 100).toFixed(digits) + '%';
export function usd(x) {
  const v = f(x);
  const a = Math.abs(v);
  if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (v / 1e3).toFixed(2) + 'K';
  if (a >= 1) return '$' + v.toFixed(2);
  if (a > 0) return '$' + v.toPrecision(3);
  return '$0';
}
export const num = (x) => Math.round(f(x)).toLocaleString('en-US');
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

const STATUS_LABEL = { hold: '原封不动', bought_more: '加仓', sold_part: '部分卖出',
  sold: '清仓', transfered: '转出' };
const SMART_TAGS = ['smart_degen', 'renowned', 'kol', 'bluechip_owner', 'following'];
const RISK_TAGS = ['sniper', 'bundler', 'rat_trader', 'sandwich_bot', 'dex_bot', 'insider'];
const TAG_TEXT = { smart_degen: '聪明钱', renowned: '知名钱包', kol: 'KOL',
  bluechip_owner: '蓝筹持有者', following: '我的关注', sniper: '狙击手',
  bundler: '捆绑钱包', rat_trader: '老鼠仓', sandwich_bot: '三明治机器人',
  dex_bot: '机器人', insider: '内部地址', fresh_wallet: '新钱包', dev: 'Dev' };
const IGNORED_TAGS = ['gmgn'];

export function earlyBuyers(tb = {}) {
  const st = tb.statusNow || {};
  const total = Math.round(f(tb.holder_count, 70)) || 70;
  const hold = Math.round(f(st.hold)), more = Math.round(f(st.bought_more));
  const part = Math.round(f(st.sold_part)), sold = Math.round(f(st.sold));
  const trans = Math.round(f(st.transfered));
  const holdingRate = f(st.holding_rate), sniperHold = f(tb.top70_sniper_hold_rate);
  const infos = tb.holderInfo || [];

  if (!total || !(hold + more + part + sold + trans))
    return { id: 'early_buyers', title: '前排地址', score: 50,
      verdict: '无前排数据（可能是老币或非 launchpad 盘）',
      signals: [], metrics: [], data: { rows: [] } };

  const tagsOf = (h) => [...(h.tags || []), ...(h.maker_token_tags || [])]
    .filter((t) => !IGNORED_TAGS.includes(t));
  // statusNow.smart_pos 实测返回 1..N 连续整数（就是有数据的槽位），
  // 拿它当聪明钱会把整张热力图点亮 —— 真实身份只能从 holderInfo 的 tags 取
  const smartPos = infos.map((h, i) => tagsOf(h).some((t) => SMART_TAGS.includes(t)) ? i + 1 : 0)
    .filter(Boolean);
  const smartSold = Math.round(f(st.smart_count_sold));
  const smartHold = Math.round(f(st.smart_count_hold));
  const smartMore = Math.round(f(st.smart_count_bought_more));

  let score = 50; const S = [];
  const stillIn = hold + more, exitRate = (sold + trans) / total;

  if (holdingRate > 0.15) { score -= 30; S.push(sig('bad', `前排仍握有 ${pct(holdingRate, 1)} 流通盘`, '巨大悬顶抛压，任何拉升都可能被砸')); }
  else if (holdingRate > 0.05) { score -= 12; S.push(sig('warn', `前排持仓 ${pct(holdingRate, 1)}`)); }
  else { score += 15; S.push(sig('good', `前排仅剩 ${pct(holdingRate, 2)} 流通盘`, '早期抛压基本释放')); }

  if (exitRate > 0.85) {
    score += 10; S.push(sig('good', `${sold + trans}/${total} 前排已离场`, '筹码换手充分'));
    if (stillIn === 0) S.push(sig('info', '前排全部走光', '抛压干净，但也说明早期玩家不看好'));
  } else if (exitRate < 0.4) {
    score -= 15; S.push(sig('bad', `仅 ${sold + trans}/${total} 前排离场，${stillIn} 个仍重仓`, '换手不足'));
  }
  if (more > 0) { score += Math.min(15, more * 3); S.push(sig('good', `${more} 个前排地址回补加仓`, '早期玩家仍看多')); }
  if (trans > total * 0.15) { score -= 8; S.push(sig('warn', `${trans} 个前排把币转走了`, '转账出货常用于规避链上监控')); }
  if (sniperHold > 0.1) { score -= 20; S.push(sig('bad', `狙击盘仍持 ${pct(sniperHold, 1)}`)); }
  else if (sniperHold > 0.02) { score -= 8; S.push(sig('warn', `狙击盘持有 ${pct(sniperHold, 2)}`)); }

  if (smartPos.length) {
    const head = smartPos.filter((p) => p <= 20);
    score += Math.min(18, smartPos.length * 2);
    const detail = [];
    if (head.length) detail.push(`${head.length} 个挤在前 20`);
    if (smartHold + smartMore) detail.push(`其中 ${smartHold + smartMore} 个还没走`);
    else if (smartSold) detail.push(`但 ${smartSold} 个已清仓`);
    S.push(sig(smartHold + smartMore ? 'good' : 'info',
      `${smartPos.length} 个聪明钱/KOL 抢到前排（名次 ${smartPos.slice(0, 8).join(', ')}${smartPos.length > 8 ? ' …' : ''}）`,
      detail.join('，') || null));
    if (smartSold && !(smartHold + smartMore)) score -= 8;
  }

  const tagCount = {}, rows = [], smartSet = new Set(smartPos);
  infos.forEach((h, i) => {
    const tags = tagsOf(h);
    tags.forEach((t) => { tagCount[t] = (tagCount[t] || 0) + 1; });
    rows.push({ rank: i + 1, address: h.wallet_address, status: h.status,
      status_label: STATUS_LABEL[h.status] || h.status, tags,
      tag_labels: tags.map((t) => TAG_TEXT[t] || t),
      smart: smartSet.has(i + 1), risky: tags.some((t) => RISK_TAGS.includes(t)) });
  });
  for (const [tag, pen] of [['sniper', 8], ['bundler', 10], ['rat_trader', 12], ['sandwich_bot', 6]]) {
    const n = tagCount[tag] || 0;
    if (n > total * 0.2) { score -= pen; S.push(sig('warn', `前排里 ${n}/${total} 个是${TAG_TEXT[tag] || tag}`)); }
  }
  if ((tagCount.fresh_wallet || 0) > total * 0.3)
    S.push(sig('info', `前排里 ${tagCount.fresh_wallet} 个是当时的新钱包`, '典型的开盘女巫/多开'));

  const M = [
    metric('仍持有', `${stillIn} / ${total}`, stillIn / total > 0.3 ? 'bad' : 'good'),
    metric('已清仓', String(sold), 'good'),
    metric('部分卖出', String(part)),
    metric('转出', String(trans), trans > 10 ? 'warn' : 'neutral'),
    metric('加仓', String(more), more ? 'good' : 'neutral'),
    metric('前排现持仓占比', pct(holdingRate, 3), holdingRate > 0.1 ? 'bad' : 'good')
  ];
  score = clamp(score);
  const verdict = holdingRate > 0.15 ? '前排悬顶，抛压未释放'
    : more > 2 ? '前排回补，早期玩家看多'
    : exitRate > 0.85 ? '前排已出清，抛压干净' : '前排换手进行中';
  return { id: 'early_buyers', title: `前排地址（Top ${total} 买入者）`,
    score: Math.round(score), verdict, signals: S, metrics: M,
    data: { rows, status: { hold, bought_more: more, sold_part: part, sold, transfered: trans },
      tag_count: Object.entries(tagCount).sort((a, b) => b[1] - a[1])
        .map(([tag, count]) => ({ tag, label: TAG_TEXT[tag] || tag, count })),
      smart_pos: smartPos } };
}

export function smartMoney(hstat = {}, holders = [], info = {}) {
  const g = (k) => Math.round(f(hstat[k]));
  const smart = g('smart_degen_count'), renowned = g('renowned_count');
  const bluechip = g('bluechip_owner_count'), following = g('following_count');
  const fresh = g('fresh_wallet_count'), bot = g('dex_bot_count');
  const bundler = g('bundler_count'), sniper = g('sniper_count');
  const insider = g('insider_count'), devc = g('dev_count');

  let score = 45; const S = [], M = [];
  const quality = smart * 3 + renowned * 1.5 + bluechip + following * 2;
  const noise = bot * 0.5 + bundler * 0.6 + sniper * 0.8 + insider * 2 + fresh * 0.15;

  if (smart >= 30) { score += 28; S.push(sig('good', `${smart} 个聪明钱地址在持有`, '机构级共识')); }
  else if (smart >= 10) { score += 18; S.push(sig('good', `${smart} 个聪明钱地址在持有`)); }
  else if (smart >= 3) { score += 8; S.push(sig('good', `${smart} 个聪明钱地址在持有`)); }
  else { score -= 10; S.push(sig('warn', `几乎没有聪明钱参与（${smart} 个）`)); }

  if (renowned >= 50) { score += 12; S.push(sig('good', `${renowned} 个知名钱包在列`)); }
  else if (renowned) { score += 5; S.push(sig('good', `${renowned} 个知名钱包在列`)); }
  if (bluechip >= 100) { score += 10; S.push(sig('good', `${bluechip} 个蓝筹持有者`, '老玩家资金')); }
  if (insider) { score -= 18; S.push(sig('bad', `${insider} 个内部关联地址`)); }
  if (bundler >= 500) { score -= 15; S.push(sig('bad', `捆绑钱包 ${bundler}+ 个`, '开盘被批量控盘')); }
  if (bot >= 500) { score -= 8; S.push(sig('warn', `机器人地址 ${bot}+ 个`, '成交量含大量刷单')); }
  if (sniper >= 80) { score -= 8; S.push(sig('warn', `${sniper} 个狙击手地址`)); }
  if (fresh >= 800) { score -= 6; S.push(sig('warn', `新钱包 ${fresh}+ 个`, '可能是女巫矩阵')); }
  if (following) S.push(sig('good', `${following} 个你关注的钱包在持有`));
  if (devc) S.push(sig('info', 'Dev 地址仍在持有人列表内'));

  let inProfit = 0, inLoss = 0, netflow = 0;
  const rows = [];
  for (const h of holders.slice(0, 100)) {
    const up = f(h.unrealized_profit);
    netflow += f(h.netflow_usd);
    if (up > 0) inProfit++; else if (up < 0) inLoss++;
    rows.push({ address: h.address, tag: h.wallet_tag_v2 || '', tags: h.tags || [],
      percent: f(h.amount_percentage), usd: f(h.usd_value), cost: f(h.cost),
      profit: f(h.profit), unrealized: up, realized: f(h.realized_profit),
      pnl: f(h.profit_change), buys: Math.round(f(h.buy_tx_count_cur)),
      sells: Math.round(f(h.sell_tx_count_cur)) });
  }
  if (inProfit + inLoss) {
    const pr = inProfit / (inProfit + inLoss);
    M.push(metric('大户浮盈比例', `${(pr * 100).toFixed(0)}%`,
      pr > 0.8 ? 'bad' : pr < 0.4 ? 'good' : 'neutral'));
    if (pr > 0.85) { score -= 12; S.push(sig('warn', `${(pr * 100).toFixed(0)}% 大户处于浮盈`, '获利盘密集，随时可能兑现')); }
    else if (pr < 0.3) S.push(sig('info', `${((1 - pr) * 100).toFixed(0)}% 大户浮亏套牢`, '上方套牢盘构成阻力，但砸盘意愿低'));
  }
  if (netflow) {
    M.push(metric('Top100 净流入', usd(netflow), netflow > 0 ? 'good' : 'bad'));
    if (netflow > 0) { score += 8; S.push(sig('good', `Top100 大户净流入 ${usd(netflow)}`)); }
    else { score -= 8; S.push(sig('bad', `Top100 大户净流出 ${usd(Math.abs(netflow))}`)); }
  }

  const composition = [
    { key: 'smart_degen', label: '聪明钱', count: smart, tone: 'good' },
    { key: 'renowned', label: '知名钱包', count: renowned, tone: 'good' },
    { key: 'bluechip_owner', label: '蓝筹持有者', count: bluechip, tone: 'good' },
    { key: 'following', label: '我的关注', count: following, tone: 'good' },
    { key: 'sniper', label: '狙击手', count: sniper, tone: 'warn' },
    { key: 'bundler', label: '捆绑钱包', count: bundler, tone: 'bad' },
    { key: 'dex_bot', label: '机器人', count: bot, tone: 'warn' },
    { key: 'fresh_wallet', label: '新钱包', count: fresh, tone: 'warn' },
    { key: 'insider', label: '内部地址', count: insider, tone: 'bad' },
    { key: 'dev', label: 'Dev', count: devc, tone: 'neutral' }
  ];
  M.unshift(metric('质量分', `${quality.toFixed(0)} : ${noise.toFixed(0)}`,
    quality > noise ? 'good' : 'bad'));
  M.unshift(metric('聪明钱', String(smart), smart >= 5 ? 'good' : 'warn'));

  score = clamp(score);
  const verdict = (smart >= 10 && netflow >= 0) ? '聪明钱在场且未撤退'
    : smart >= 3 ? '有少量聪明钱参与'
    : (bundler >= 500 || insider) ? '持有人结构以控盘/机器人为主'
    : '缺少聪明钱背书，纯散户盘';
  return { id: 'smart_money', title: '聪明钱 & 持有人结构', score: Math.round(score),
    verdict, signals: S, metrics: M,
    data: { composition, holders: rows,
      counts: { smart, renowned, bluechip, sniper, bundler, bot, fresh, insider } } };
}