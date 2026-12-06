// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
/* ══ 为什么每个技能开头都要 `x = x || {}` ══
 *
 * JS 的默认参数**只在实参是 undefined 时生效，null 不会**。而 agent.js 的
 * safe() 在取数失败时返回的正是 null —— 于是 `earlyBuyers(tb = {})` 拿到 null，
 * 第一行 `tb.statusNow` 就抛异常，**整场分析在那一步中断**：后面的 K 线、
 * 聪明钱、综合分全都不会产出。
 *
 * 这不是理论问题。上游 429、网络抖动、或者浏览器直连时公开端点被 CORS 拦掉，
 * 都会让某一路变成 null。实测浏览器直连模式下分析就是死在技能② 这里。
 *
 * Python 侧一直写的是 `tb = tb or {}`，是对的；纯 JS 移植时把它写成了默认参数，
 * 语义不等价 —— 这是两边唯一一处行为不一致，现在对齐。 */
/* 分析技能包 —— 对应 skills.py
 * 每个技能是纯函数：吃原始数据，吐 {id,title,score,verdict,signals[],metrics[],data{}}
 * 打分全部是可解释的确定性规则，每条扣分都在 signals 里写明原因。
 */
import { f, pct, usd, num, clamp, sig, metric, grade } from './util.js';

/* ══════════ Skill 1 · CA 安全审计 ══════════ */
export function caAudit(info, stat, rank, security) {
  info = info || {}; stat = stat || {}; rank = rank || {}; security = security || {};
  const dev = info.dev || {}, pool = info.pool || {};
  let score = 100;
  const S = [], M = [], unknown = [];
  /* 字段**是否真的存在**。不能只看 f() 的结果 —— f(undefined) 给 0，
     于是「Dev 持仓 0%」和「狙击占比 0%」这两个缺失项会被读成好消息，
     产出「Dev 已清仓」「狙击盘已基本出清 (0.00%)」这种**凭空捏造的正面信号**。
     比标成缺失更糟：它让一个查都没查过的盘看起来是干净的。 */
  const has = (...pairs) => pairs.some(([o, k]) =>
    o && o[k] !== undefined && o[k] !== null && o[k] !== '');

  const gp = (security || {}).goplus || {};
  let honeypot = rank.is_honeypot;
  if (honeypot === undefined && Object.keys(gp).length)
    honeypot = String(gp.is_honeypot) === '1' ? 1 : 0;
  if (honeypot) { score = 0; S.push(sig('bad', '蜜罐合约：买得进卖不出', 'is_honeypot=1，直接规避')); }
  else if (honeypot === undefined || honeypot === null) unknown.push('蜜罐检测');

  const buyTax = f(rank.buy_tax ?? gp.buy_tax), sellTax = f(rank.sell_tax ?? gp.sell_tax);
  const maxTax = Math.max(buyTax, sellTax);
  if (maxTax > 0) M.push(metric('买/卖税',
    `${(buyTax * 100).toFixed(1)}% / ${(sellTax * 100).toFixed(1)}%`,
    maxTax > 0.1 ? 'bad' : maxTax > 0.05 ? 'warn' : 'good'));
  if (maxTax > 0.10) { score -= 25; S.push(sig('bad', `交易税过高 ${(maxTax * 100).toFixed(1)}%`, '高税会吃掉波段利润')); }
  else if (maxTax > 0.05) { score -= 10; S.push(sig('warn', `交易税偏高 ${(maxTax * 100).toFixed(1)}%`)); }

  if (rank.is_open_source === 0) { score -= 15; S.push(sig('bad', '合约未开源', '无法验证逻辑，可能留有后门')); }
  else if (rank.is_open_source === 1) S.push(sig('good', '合约已开源'));

  if (rank.is_renounced === 1 || rank.renounced_mint) S.push(sig('good', '已弃权（无增发/管理权限）'));
  else if (rank.is_renounced === 0) { score -= 8; S.push(sig('warn', '合约权限未弃权', 'dev 仍可能修改参数')); }

  const burn = rank.burn_status, lock = f(rank.lock_percent);
  if (burn === 'burn' || f(rank.burn_ratio) > 0.9) S.push(sig('good', 'LP 已销毁'));
  else if (lock > 0.9) S.push(sig('good', `LP 已锁定 ${(lock * 100).toFixed(0)}%`));
  else if (burn || lock) { score -= 12; S.push(sig('warn', `LP 未完全锁定/销毁 (${(lock * 100).toFixed(0)}%)`, '存在撤池风险')); }
  else unknown.push('LP 锁定状态');

  const liq = f(pool.liquidity || info.liquidity), init = f(pool.initial_liquidity);
  M.push(metric('池子深度', usd(liq), liq < 10000 ? 'bad' : liq < 50000 ? 'warn' : 'good'));
  if (liq && liq < 10000) { score -= 15; S.push(sig('bad', `流动性过浅 ${usd(liq)}`, '大单滑点极高，出货困难')); }
  else if (liq && liq < 50000) { score -= 6; S.push(sig('warn', `流动性偏浅 ${usd(liq)}`)); }
  if (init && liq && liq < init * 0.5) { score -= 10; S.push(sig('bad', `池子较开盘缩水 ${((1 - liq / init) * 100).toFixed(0)}%`, '有抽水迹象')); }

  const top10 = f(stat.top_10_holder_rate || dev.top_10_holder_rate || rank.top_10_holder_rate);
  if (top10) {
    M.push(metric('前十持仓', pct(top10, 1), top10 > 0.5 ? 'bad' : top10 > 0.3 ? 'warn' : 'good'));
    if (top10 > 0.5) { score -= 25; S.push(sig('bad', `前十地址控盘 ${pct(top10, 1)}`, '单点砸盘可直接归零')); }
    else if (top10 > 0.30) { score -= 14; S.push(sig('warn', `前十地址持仓 ${pct(top10, 1)} 偏高`)); }
    else S.push(sig('good', `筹码分散，前十仅 ${pct(top10, 1)}`));
  }

  const devHold = Math.max(f(stat.dev_team_hold_rate), f(stat.creator_hold_rate));
  if (devHold > 0.05) { score -= 20; S.push(sig('bad', `Dev 仍持仓 ${pct(devHold, 2)}`, '随时可砸')); }
  else if (devHold > 0.02) { score -= 10; S.push(sig('warn', `Dev 持仓 ${pct(devHold, 2)}`)); }
  else if (devHold === 0 && has([stat, 'dev_team_hold_rate'], [stat, 'creator_hold_rate']))
    S.push(sig('good', 'Dev 已清仓/无持仓'));
  else if (devHold === 0) unknown.push('Dev 持仓');

  const rug = f(rank.rug_ratio);
  if (rug > 0.3) { score -= 25; S.push(sig('bad', `Dev 历史 rug 率 ${pct(rug, 0)}`, '惯犯')); }
  else if (rug > 0) { score -= 10; S.push(sig('warn', `Dev 历史 rug 率 ${pct(rug, 0)}`)); }

  // launchpad 盘的 creator 是平台合约，发币数没有参考价值
  const onLaunchpad = !!(rank.launchpad_platform || rank.launchpad);
  const created = rank.creator_created_count || stat.creator_created_count || 0;
  if (created > 5 && !onLaunchpad) { score -= 8; S.push(sig('warn', `Dev 已发过 ${created} 个币`, '批量发币工作室')); }

  if (dev.twitter_change_flag || f(dev.twitter_rename_count) > 0) { score -= 15; S.push(sig('bad', '推特账号改过名', '老号改名蹭叙事的经典套路')); }
  if (f(dev.twitter_del_post_token_count) > 0) { score -= 10; S.push(sig('warn', '项目方推文有删除记录')); }
  if (f(dev.twitter_created_count) > 1 || f(dev.twitter_create_token_count) > 1) { score -= 8; S.push(sig('warn', '同一推特账号发过多个币')); }
  if (rank.image_dup !== undefined && rank.image_dup !== null && String(rank.image_dup) !== '0') { score -= 8; S.push(sig('warn', '头像/图片与其他代币重复')); }
  if (dev.cto_flag) S.push(sig('info', '社区接管（CTO）项目'));

  const bundler = f(stat.top_bundler_trader_percentage || rank.bundler_rate);
  if (bundler > 0.3) { score -= 20; S.push(sig('bad', `捆绑开盘占比 ${pct(bundler, 1)}`, '同一批钱包分仓砸盘')); }
  else if (bundler > 0.1) { score -= 9; S.push(sig('warn', `捆绑开盘占比 ${pct(bundler, 1)}`)); }

  const sniper = f(stat.top70_sniper_hold_rate || rank.top70_sniper_hold_rate);
  if (sniper > 0.2) { score -= 18; S.push(sig('bad', `狙击手仍持有 ${pct(sniper, 1)}`, '悬顶抛压')); }
  else if (sniper > 0.05) { score -= 7; S.push(sig('warn', `狙击手持仓 ${pct(sniper, 1)}`)); }
  else if (has([stat, 'top70_sniper_hold_rate'], [rank, 'top70_sniper_hold_rate']))
    S.push(sig('good', `狙击盘已基本出清 (${pct(sniper, 2)})`));
  else unknown.push('狙击盘占比');

  const rat = f(stat.top_rat_trader_percentage || rank.rat_trader_amount_rate);
  if (rat > 0.1) { score -= 15; S.push(sig('bad', `老鼠仓占比 ${pct(rat, 1)}`, '内部地址提前埋伏')); }
  else if (rat > 0.03) { score -= 6; S.push(sig('warn', `老鼠仓占比 ${pct(rat, 1)}`)); }

  const entrap = f(stat.top_entrapment_trader_percentage || rank.entrapment_ratio);
  if (entrap > 0.5) S.push(sig('info', `套牢盘占比 ${pct(entrap, 1)}`, '上方套牢筹码厚，反弹有压力'));

  const fresh = f(stat.fresh_wallet_rate);
  if (fresh > 0.6) { score -= 10; S.push(sig('warn', `新钱包占比 ${pct(fresh, 1)}`, '疑似刷量/女巫')); }
  if (rank.is_wash_trading) { score -= 15; S.push(sig('bad', '检测到对敲刷量')); }

  for (const u of unknown) S.push(sig('info', `${u} 数据缺失`, '该项未计入评分，请自行核查'));
  M.push(metric('持有人数', num(stat.holder_count || info.holder_count)));

  score = clamp(score);
  /* 蜜罐是最关键的一项。它没查到就不能说「基本干净」—— 那是拿没查过当查过了。
     同时把分数压到 60 以下，免得一个几乎没查成的盘顶着 100 分展示。 */
  const blind = unknown.includes('蜜罐检测');
  if (blind) score = Math.min(score, 59);
  const verdict = score < 35 ? '风险项过多，建议直接规避'
    : blind ? `关键项未查到（${unknown.join('、')}），不足以判断安全性`
    : score >= 65 ? '合约层面基本干净，可以进入下一步判断' : '存在需要警惕的结构性风险';
  return { id: 'ca_audit', title: 'CA 安全审计', score: Math.round(score),
    verdict, signals: S, metrics: M, data: { unknown } };
}

/* ══════════ Skill 2 · 前排地址 ══════════ */
const STATUS_LABEL = { hold: '原封不动', bought_more: '加仓', sold_part: '部分卖出',
  sold: '清仓', transfered: '转出' };
const SMART_TAGS = ['smart_degen', 'renowned', 'kol', 'bluechip_owner', 'following'];
const RISK_TAGS = ['sniper', 'bundler', 'rat_trader', 'sandwich_bot', 'dex_bot', 'insider'];
const TAG_TEXT = { smart_degen: '聪明钱', renowned: '知名钱包', kol: 'KOL',
  bluechip_owner: '蓝筹持有者', following: '我的关注', sniper: '狙击手',
  bundler: '捆绑钱包', rat_trader: '老鼠仓', sandwich_bot: '三明治机器人',
  dex_bot: '机器人', insider: '内部地址', fresh_wallet: '新钱包', dev: 'Dev' };
const IGNORED_TAGS = ['gmgn'];

export function earlyBuyers(tb) {
  tb = tb || {};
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

/* ══════════ Skill 3 · 聪明钱 & 持有人结构 ══════════ */
export function smartMoney(hstat, holders, info) {
  hstat = hstat || {}; holders = holders || []; info = info || {};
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

/* ══════════ Skill 4 · K 线形态 ══════════ */
const ema = (vals, n) => {
  if (!vals.length) return [];
  const k = 2 / (n + 1), out = [vals[0]];
  for (let i = 1; i < vals.length; i++) out.push(vals[i] * k + out[i - 1] * (1 - k));
  return out;
};
function atrPct(rows, n = 14) {
  if (rows.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < rows.length; i++) {
    const { high: h, low: l } = rows[i], pc = rows[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const seg = trs.slice(-n);
  return seg.length ? (seg.reduce((a, b) => a + b, 0) / seg.length) / (rows.at(-1).close || 1) : 0;
}
function slopePct(closes, n = 20) {
  const seg = closes.slice(-n);
  if (seg.length < 3) return 0;
  const m = seg.length, xbar = (m - 1) / 2, ybar = seg.reduce((a, b) => a + b, 0) / m;
  let numr = 0, den = 0;
  seg.forEach((v, i) => { numr += (i - xbar) * (v - ybar); den += (i - xbar) ** 2; });
  return (numr / (den || 1)) * m / (ybar || 1);
}
function classifyPattern(slope, dd, atr, up, volRatio, upFromLow) {
  if (slope > 0.25 && dd < 0.12) return '单边拉升';
  if (slope > 0.08 && dd < 0.25) return '上升通道';
  if (dd > 0.55 && slope < -0.1) return '破位下跌';
  if (dd > 0.35 && Math.abs(slope) < 0.08) return '高位派发/横盘';
  if (slope < -0.2) return '阴跌趋势';
  if (Math.abs(slope) < 0.05 && atr < 0.05 && upFromLow < 0.2) return '底部横盘';
  if (Math.abs(slope) < 0.08 && atr > 0.08) return '宽幅震荡';
  return up ? '多头整理' : '空头整理';
}

export function klineRead(kline, resolution, historyHigh) {
  kline = kline || {}; resolution = resolution || '15m'; historyHigh = historyHigh || 0;
  const unit = kline.unit || 'price';
  const rows = (kline.list || []).map((r) => ({
    t: Math.round(f(r.time)), open: f(r.open), high: f(r.high),
    low: f(r.low), close: f(r.close), volume: f(r.volume)
  })).filter((r) => r.close > 0);

  if (rows.length < 8)
    return { id: 'kline', title: 'K 线形态', score: 50, verdict: 'K 线数据不足，无法判形态',
      signals: [], metrics: [], data: { candles: rows, unit, resolution } };

  const closes = rows.map((r) => r.close), vols = rows.map((r) => r.volume);
  const last = rows.at(-1);
  const e9 = ema(closes, 9), e21 = ema(closes, 21);
  const slope = slopePct(closes, 20), atr = atrPct(rows);
  const winHigh = Math.max(...rows.map((r) => r.high));
  const winLow = Math.min(...rows.map((r) => r.low));
  const dd = winHigh ? (winHigh - last.close) / winHigh : 0;
  const upFromLow = winLow ? (last.close - winLow) / winLow : 0;
  const prevVols = vols.slice(-21, -1);
  const smaV = prevVols.length ? prevVols.reduce((a, b) => a + b, 0) / prevVols.length : 0;
  const volRatio = smaV ? vols.at(-1) / smaV : 1;

  let greens = 0, reds = 0;
  for (let i = rows.length - 1; i >= 0 && rows[i].close >= rows[i].open; i--) greens++;
  for (let i = rows.length - 1; i >= 0 && rows[i].close < rows[i].open; i--) reds++;

  const S = [], M = []; let score = 50;
  const trendUp = e9.at(-1) > e21.at(-1);
  const crossed = e9.length > 2 && ((e9.at(-2) <= e21.at(-2)) !== (e9.at(-1) <= e21.at(-1)));
  if (trendUp) { score += 12; S.push(sig('good', 'EMA9 在 EMA21 上方，短期多头结构')); }
  else { score -= 12; S.push(sig('bad', 'EMA9 跌破 EMA21，短期空头结构')); }
  if (crossed) S.push(sig('info', `刚发生均线${trendUp ? '金' : '死'}叉`, '形态转折点，注意假突破'));

  if (slope > 0.15) { score += 15; S.push(sig('good', `近 20 根单边上行，斜率 +${(slope * 100).toFixed(0)}%`)); }
  else if (slope > 0.02) { score += 6; S.push(sig('good', `温和上行 +${(slope * 100).toFixed(1)}%`)); }
  else if (slope < -0.15) { score -= 15; S.push(sig('bad', `近 20 根单边下行 ${(slope * 100).toFixed(0)}%`)); }
  else if (slope < -0.02) { score -= 6; S.push(sig('warn', `缓慢阴跌 ${(slope * 100).toFixed(1)}%`)); }
  else S.push(sig('info', '横盘震荡，方向未定'));

  const lastUp = last.close >= last.open;
  if (volRatio > 3) {
    S.push(sig(lastUp ? 'good' : 'bad', `最新一根放量 ${volRatio.toFixed(1)}x`,
      lastUp ? '放量拉升' : '放量下砸'));
    score += lastUp ? 8 : -10;
  } else if (volRatio < 0.3) { score -= 5; S.push(sig('warn', `成交量萎缩至均量 ${(volRatio * 100).toFixed(0)}%`, '关注度流失')); }

  if (dd > 0.6) { score -= 15; S.push(sig('bad', `较区间高点回撤 ${(dd * 100).toFixed(0)}%`, '接飞刀风险')); }
  else if (dd > 0.3) { score -= 6; S.push(sig('warn', `较区间高点回撤 ${(dd * 100).toFixed(0)}%`)); }
  else if (dd < 0.05) { score += 8; S.push(sig('good', '贴着区间高点运行')); }

  if (atr > 0.15) S.push(sig('warn', `波动率极高 ATR ${(atr * 100).toFixed(1)}%`, '仓位要砍半'));
  else if (atr < 0.02) S.push(sig('info', `波动率低 ATR ${(atr * 100).toFixed(1)}%`));
  if (greens >= 5) S.push(sig('warn', `连续 ${greens} 根阳线`, '短线超买，追高谨慎'));
  if (reds >= 5) S.push(sig('warn', `连续 ${reds} 根阴线`, '下跌趋势未止跌'));

  if (closes.length > 40) {
    const pNow = Math.max(...closes.slice(-20)), pPrev = Math.max(...closes.slice(-40, -20));
    const vNow = vols.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const vPrev = vols.slice(-40, -20).reduce((a, b) => a + b, 0) / 20;
    if (pNow > pPrev * 1.02 && vPrev && vNow < vPrev * 0.7) {
      score -= 10; S.push(sig('bad', '量价背离：价格新高但成交量萎缩', '上涨缺乏承接'));
    }
  }
  if (historyHigh && unit === 'mcap' && historyHigh > 0) {
    const ratio = last.close / historyHigh;
    M.push(metric('距历史最高市值', `${(ratio * 100).toFixed(0)}%`,
      ratio > 0.8 ? 'good' : ratio > 0.4 ? 'warn' : 'bad'));
    if (ratio < 0.2) S.push(sig('bad', `仅剩历史最高市值的 ${(ratio * 100).toFixed(0)}%`, '已破位，大概率凉盘'));
  }

  const pattern = classifyPattern(slope, dd, atr, trendUp, volRatio, upFromLow);
  M.unshift(metric('形态', pattern));
  M.push(metric('斜率(20根)', `${slope >= 0 ? '+' : ''}${(slope * 100).toFixed(1)}%`, slope > 0 ? 'good' : 'bad'));
  M.push(metric('波动率 ATR', `${(atr * 100).toFixed(1)}%`, atr > 0.1 ? 'warn' : 'neutral'));
  M.push(metric('量比', `${volRatio.toFixed(2)}x`, volRatio > 1.5 ? 'good' : 'neutral'));
  M.push(metric('区间回撤', `${(dd * 100).toFixed(0)}%`, dd > 0.4 ? 'bad' : 'good'));

  return { id: 'kline', title: 'K 线形态', score: Math.round(clamp(score)), verdict: pattern,
    signals: S, metrics: M,
    data: { candles: rows, unit, resolution, ema9: e9, ema21: e21,
      support: winLow, resistance: winHigh, pattern } };
}

/* ══════════ Skill 5 · X 叙事 & 讨论度 ══════════
 * 四路信息合流，任何一路失败都降级而不是报错：
 *   · sourceTweet 行情源 twitter 字段常直接指向首发叙事推文
 *   · project     项目方时间线
 *   · scan        打狗 KOL 池 + 自动发现名单的提及
 *   · searchRes   搜索引擎搜 CA/$符号 拿到的全网讨论
 *   · web2Res     推文外链里的站外叙事源
 * 两条硬规则：只有 24h 窗口内的提及参与计分；每条提及必须有硬凭据。
 */
const eng = (m) => f(m.likes) + f(m.retweets) * 2 + f(m.replies);
const HARD_MATCH = ['ca', 'cashtag'];

export function xNarrative({ project, scan, searchRes, web2Res, symbol, name,
  sourceTweet, narratives = [] } = {} = {}) {
  const S = [], M = [];
  let score = 35;
  const now = Date.now() / 1000;
  scan = scan || {}; searchRes = searchRes || {}; web2Res = web2Res || {};

  const rawMentions = scan.hits || [];
  const covered = scan.covered || 0, totalKol = scan.total || 0;
  const rawWeb = searchRes.tweets || [];
  const historical = [...(scan.historical || []), ...(searchRes.historical || [])];
  const windowH = Math.round((scan.window || 86400) / 3600);

  // 搜索结果里的 name 档是拿币名主动搜回来的 → 算数；
  // 时间线扫描里的 context 档是撞上的 → 只当疑似，不计分。
  const hard = [...rawMentions, ...rawWeb].filter((m) => HARD_MATCH.includes(m.match));
  const soft = rawMentions.filter((m) => m.match === 'context');
  const mentions = rawMentions.filter((m) => HARD_MATCH.includes(m.match));
  const webTweets = rawWeb.filter((m) => [...HARD_MATCH, 'name'].includes(m.match));
  const byName = rawWeb.filter((m) => m.match === 'name');

  const kolHits = mentions.filter((m) => m.kol);
  const otherHits = mentions.filter((m) => !m.kol);
  const webKolHits = webTweets.filter((t) => t.kol);

  const texts = [];
  if (sourceTweet) texts.push(sourceTweet.text || '');
  if (project) texts.push(...(project.latest || []).map((t) => t.text));
  texts.push(...mentions.slice(0, 40).map((m) => m.text));
  texts.push(...webTweets.slice(0, 20).map((t) => t.text));
  for (const x of [name, symbol]) if (x) texts.push(x);

  /* — 叙事源推 — */
  if (sourceTweet) {
    const e = eng(sourceTweet);
    S.push(sig('info', `叙事源推：@${sourceTweet.handle || '?'}`, (sourceTweet.text || '').slice(0, 120)));
    if (e > 500) { score += 12; S.push(sig('good', `源推互动 ${num(e)}`)); }
    else if (e < 30) { score -= 6; S.push(sig('warn', `源推互动仅 ${e}`, '叙事没起来')); }
  }

  /* — 项目方 — */
  if (project) {
    const fol = project.followers || 0, p7 = project.posts_7d || 0;
    M.push(metric('项目方粉丝', num(fol), fol > 20000 ? 'good' : fol < 1000 ? 'warn' : 'neutral'));
    M.push(metric('近 7 天发推', String(p7), p7 >= 3 ? 'good' : 'warn'));
    if (fol > 100000) { score += 22; S.push(sig('good', `项目方 ${num(fol)} 粉丝，量级罕见`)); }
    else if (fol > 10000) { score += 13; S.push(sig('good', `项目方 ${num(fol)} 粉丝`)); }
    else if (fol < 500) { score -= 8; S.push(sig('warn', `项目方仅 ${fol} 粉丝`, '冷启动阶段')); }
    if (project.partial) S.push(sig('info', '项目方时间线不可读，仅拿到单条源推', '该账号可能未开放嵌入，或正处于 X 限流冷却'));
    else if (p7 === 0) { score -= 10; S.push(sig('bad', '项目方 7 天没发推', '运营停摆')); }
    else if (p7 >= 10) { score += 7; S.push(sig('good', `项目方 7 天发了 ${p7} 条，运营活跃`)); }
  } else {
    score -= 6;
    S.push(sig('warn', '没抓到项目方 X 账号', '行情源的 twitter 字段可能指向一条推文而非账号主页'));
  }

  /* — 打狗 KOL（权重最高：链上实盘验证过的人在聊）— */
  const kolAll = {};
  for (const m of [...kolHits, ...webKolHits]) {
    const h = m.handle; if (!h) continue;
    const e = kolAll[h] || (kolAll[h] = { handle: h, author: m.author, avatar: m.avatar,
      count: 0, engagement: 0, hard: false, evidence: null, age_sec: null,
      followers: m.followers || 0, profit: (m.kol || {}).profit || 0,
      tags: (m.kol || {}).tags || [] });
    e.count++; e.engagement += eng(m);
    if (HARD_MATCH.includes(m.match)) e.hard = true;
    e.evidence = m.evidence || e.evidence;
    e.age_sec = Math.min(e.age_sec ?? 1e12, m.age_sec ?? 1e12);
  }
  const kolList = Object.values(kolAll).sort((a, b) => b.profit - a.profit);
  const kolProfitSum = kolList.reduce((a, k) => a + k.profit, 0);
  const kolHard = kolList.filter((k) => k.hard);

  const uniqIds = new Set([...mentions, ...webTweets].map((m) => m.id));
  M.unshift(metric(`热点提及 ${windowH}h`, `${uniqIds.size} 条`,
    hard.length ? 'good' : soft.length ? 'warn' : 'bad'));
  M.push(metric('硬凭据 / 名称命中', `${hard.length} / ${byName.length}`,
    hard.length >= 2 ? 'good' : 'neutral', '名称命中来自主动搜索，计分；时间线撞词不计分'));
  M.push(metric('打狗 KOL 提及', String(kolList.length), kolList.length ? 'good' : 'warn'));
  if (kolProfitSum) M.push(metric('这些 KOL 累计盈利', usd(kolProfitSum), 'good'));

  if (kolList.length >= 5) {
    score += 30;
    S.push(sig('good', `${kolList.length} 个链上验证的打狗 KOL 在聊`,
      `他们累计已实现盈利 ${usd(kolProfitSum)} —— 这批人下场通常意味着有共识`));
  } else if (kolList.length >= 2) {
    score += 20;
    S.push(sig('good', `${kolList.length} 个打狗 KOL 提及（${kolList.slice(0, 3).map((k) => '@' + k.handle).join('、')}）`,
      `累计已实现盈利 ${usd(kolProfitSum)}`));
  } else if (kolList.length === 1) {
    score += 10;
    S.push(sig('good', `打狗 KOL @${kolList[0].handle} 提到了`,
      `该地址已实现盈利 ${usd(kolList[0].profit)}；单点热度容易熄火`));
  } else {
    score -= 8;
    S.push(sig('warn', '打狗 KOL 池里无人提及', `已覆盖 ${covered}/${totalKol} 个账号的时间线`));
  }

  /* — 全网讨论 — */
  const state = searchRes.state;
  const webEng = webTweets.reduce((a, t) => a + eng(t), 0);
  if (webTweets.length) {
    M.push(metric('全网搜到讨论', String(webTweets.length), 'good'));
    M.push(metric('讨论总互动', num(webEng)));
    if (webTweets.length >= 8) {
      score += 16;
      S.push(sig('good', `全网搜到 ${webTweets.length} 条讨论，合计互动 ${num(webEng)}`, '叙事已经扩散到 KOL 池之外'));
    } else { score += 8; S.push(sig('good', `全网搜到 ${webTweets.length} 条讨论`)); }
    const distinct = new Set(webTweets.map((t) => t.handle).filter(Boolean)).size;
    if (distinct >= 6) { score += 6; S.push(sig('good', `${distinct} 个不同账号在讨论`, '不是单点刷屏')); }
    else if (distinct === 1 && webTweets.length > 2) { score -= 5; S.push(sig('warn', '全部来自同一个账号', '疑似自导自演')); }
    if (searchRes.rejected)
      S.push(sig('info', `搜索结果里剔掉了 ${searchRes.rejected} 条不相关的`, '水化后用同一套强框定规则做了二次校验'));
  } else if (state === 'queued' || state === 'cooling') {
    S.push(sig('info', `全网搜索${state === 'queued' ? '排队中' : '限流冷却中'}`,
      '搜索引擎对脚本流量敏感，结果会在下次查询同一个 CA 时补上'));
  } else {
    // 这里必须说清楚：X 的内容早就基本不在公开搜索索引里了（X 封爬虫），
    // 搜索引擎 0 命中**不能推断成没人聊**。实测同一个 CA 在 X 站内搜索
    // 有大量讨论，但 Bing / Brave / DDG / Yandex / Mojeek 全部 0 条。
    S.push(sig('info', '搜索引擎没有这个 CA 的收录',
      'X 对爬虫基本封闭，搜索引擎的 0 结果**推不出「没人聊」**—— 要判断真实声量请直接在 X 站内搜索。本项只按已抓到的证据打分，不因搜不到而扣分'));
  }

  /* — 其它提及 / 时效 — */
  if (otherHits.length) M.push(metric('名单内其它提及', String(otherHits.length)));
  const allHits = [...mentions, ...webTweets];
  const freshHits = allHits.filter((m) => m.heat === 'hot');
  if (freshHits.length) { score += 12; S.push(sig('good', `近 6 小时有 ${freshHits.length} 条新提及`, '热度在升温')); }
  else if (allHits.length) {
    const newest = Math.max(...allHits.map((m) => m.ts || 0));
    if (newest) S.push(sig('info', `最新一条提及在 ${((now - newest) / 3600).toFixed(1)} 小时前`));
  }

  // 叙事高峰经常落在窗口外（「牛来」那部电影是 47 小时前爆的）。
  // 计分只认窗口内，但必须把高峰点出来，否则「热度已过」会被误读成「从没热过」。
  let peak = null, peakEng = 0;
  for (const m of historical) {
    const e = m.engagement ?? (f(m.likes) + f(m.retweets) * 2);
    if (!peak || e > peakEng) { peak = m; peakEng = e; }
  }
  if (peak && peakEng >= 200) {
    const hrs = (now - (peak.ts || now)) / 3600;
    M.push(metric('叙事高峰', `${num(peakEng)} 互动 · ${hrs.toFixed(0)}h前`, hrs > windowH ? 'warn' : 'good'));
    S.push(sig(allHits.length ? 'info' : 'warn',
      `叙事高峰在 ${hrs.toFixed(0)} 小时前（单条互动 ${num(peakEng)}，@${peak.handle || '?'}）`,
      (peak.text || '').slice(0, 100)));
  }

  if (!allHits.length && historical.length) {
    score -= 12;
    const newestOld = Math.max(...historical.map((m) => m.ts || 0));
    S.push(sig('bad', `${windowH} 小时内零提及`,
      `有 ${historical.length} 条历史讨论，最近一条在 ${(newestOld ? (now - newestOld) / 3600 : 0).toFixed(1)} 小时前 —— 按规矩不计分`));
  } else if (historical.length) {
    S.push(sig('info', `另有 ${historical.length} 条历史提及（超出 ${windowH}h 窗口）`, '已归档，不参与打分'));
  }
  if (soft.length)
    S.push(sig('info', `另有 ${soft.length} 条疑似相关（只匹配到名称+语境词）`,
      '没贴 CA 也没带 $符号，可能只是同名词撞车 —— 已排除在计分外'));

  /* — Web2 叙事源 — */
  const w2 = web2Res.items || [];
  if (w2.length) {
    const plats = (web2Res.summary || []).slice(0, 3).map((p) => `${p.platform}×${p.count}`).join('、');
    score += Math.min(14, 6 + w2.length * 2);
    S.push(sig('good', `有 Web2 叙事背书：${plats}`,
      (w2[0].title || w2[0].final_url || w2[0].url || '').slice(0, 110)));
    M.push(metric('Web2 叙事源', String(web2Res.total || w2.length), 'good'));
  } else {
    S.push(sig('info', '没找到 Web2 叙事源', '推文外链里没有小红书/微博/抖音/新闻这类站外内容'));
  }

  if (narratives.length)
    S.push(sig('info', `叙事归类：${narratives.map((n) => n.label).join(' / ')}`,
      `命中关键词：${(narratives[0].keywords || []).join(', ')}`));
  if (totalKol && covered < totalKol)
    S.push(sig('info', `KOL 池覆盖 ${covered}/${totalKol}`, '其余账号后台仍在预热，X 公开接口有 IP 限流'));

  score = clamp(score);
  let verdict;
  if (!allHits.length && historical.length)
    verdict = peakEng >= 200
      ? `叙事高峰已过（${((now - (peak.ts || now)) / 3600).toFixed(0)}h 前互动 ${num(peakEng)}），${windowH}h 窗口内无人再提`
      : `${windowH}h 内无人提及，热度已过`;
  else if (kolHard.length >= 3 && (freshHits.length || w2.length)) verdict = '打狗 KOL 已下场，叙事在扩散';
  else if (kolList.length >= 1 && w2.length) verdict = '有 Web2 叙事 + KOL 关注';
  else if (w2.length) verdict = '有 Web2 叙事，但链上圈子还没跟';
  else if (webTweets.length || mentions.length) verdict = '有讨论但尚未破圈';
  else if (project && (project.followers || 0) > 10000) verdict = '项目方有基本盘，但 KOL 尚未跟进';
  else verdict = '社媒声量微弱';

  return { id: 'x_narrative', title: 'X 叙事 & 讨论度', score: Math.round(score), verdict,
    signals: S, metrics: M,
    data: { project, source_tweet: sourceTweet,
      kol_mentions: [...kolHits, ...webKolHits].slice(0, 10),
      other_mentions: otherHits.slice(0, 6), historical: historical.slice(0, 8),
      suspect: soft.slice(0, 6), window_hours: windowH,
      evidence: { hard: hard.length, soft: soft.length },
      search: { tweets: webTweets.slice(0, 10), state, engine: searchRes.engine,
        age: searchRes.age, rejected: searchRes.rejected || 0, found: searchRes.found_ids || 0 },
      web2: web2Res, kols: kolList.slice(0, 12), narratives,
      coverage: { covered, total: totalKol, pool_size: scan.pool_size || 0 },
      total_engagement: webEng, texts } };
}

/* ══════════ Skill 6 · 催化剂（Binance Alpha 上所）══════════
 * 上币安 Alpha 是 BSC meme 最大的单一催化剂，而且可以精确知道 ——
 * 币安有公开的 Alpha 全量列表，带 contractAddress 和 listingTime，硬事实不靠猜。
 * 这一项不进加权平均（否则 90% 的盘都是中性 50 分，白白稀释其他技能），
 * 而是产出 composite_adj，在加权之后作为封顶的加减分叠加。
 */
const agoText = (h) => h === null || h === undefined ? '时间未知'
  : h < 1 ? `${Math.max(1, Math.round(h * 60))} 分钟前`
  : h < 48 ? `${h.toFixed(1)} 小时前` : `${(h / 24).toFixed(1)} 天前`;

export function catalyst(alpha, header) {
  header = header || {};
  if (!alpha)
    return { id: 'catalyst', title: '催化剂 · Binance Alpha', score: 50,
      verdict: '未上 Binance Alpha',
      signals: [sig('info', '不在 Binance Alpha 名单里',
        '上 Alpha 是 BSC meme 最强的单一催化剂；没上不等于不行，但少了这一层推力')],
      metrics: [], data: { on_alpha: false, composite_adj: 0 } };

  let score = 70, adj = 0;
  const ago = alpha.listed_ago;
  const hrs = ago ? ago / 3600 : null;

  if (alpha.fully_delisted || alpha.offline || alpha.offsell) {
    const which = ['fully_delisted', 'offline', 'offsell'].filter((k) => alpha[k]);
    return { id: 'catalyst', title: '催化剂 · Binance Alpha', score: 5,
      verdict: '已从 Alpha 下架/停售',
      signals: [sig('bad', `Binance Alpha 已下架或停售（${which.join('/')}）`,
        '催化剂反转成利空，通常伴随流动性快速抽离')],
      metrics: [metric('Alpha 状态', '已下架', 'bad')],
      data: { on_alpha: true, delisted: true, composite_adj: -30, alpha } };
  }

  const S = [];
  if (hrs === null) { adj += 2; S.push(sig('good', '在 Binance Alpha 名单内', '上线时间未提供')); }
  else if (hrs < 2) { score += 25; adj += 14; S.push(sig('good', `刚上 Binance Alpha —— ${agoText(hrs)}`, '最强催化剂窗口，通常伴随放量和情绪高点')); }
  else if (hrs < 24) { score += 18; adj += 11; S.push(sig('good', `${agoText(hrs)} 上的 Binance Alpha`, '催化剂仍在有效期内')); }
  else if (hrs < 72) { score += 10; adj += 7; S.push(sig('good', `${agoText(hrs)} 上的 Binance Alpha`)); }
  else if (hrs < 168) { score += 4; adj += 3; S.push(sig('info', `${agoText(hrs)} 上的 Binance Alpha`, '上所行情大概率已消化')); }
  else { adj += 1; S.push(sig('info', `${agoText(hrs)} 上的 Binance Alpha`, '老 Alpha 标的，这一项已不构成催化')); }

  if (alpha.hot_tag) { score += 8; S.push(sig('good', '带币安官方 Hot 标记', '会出现在 Alpha 热门位，自带流量')); }
  if (alpha.listing_cex) {
    score += 12; adj += 3;
    S.push(sig('good', `已上币安主站现货${alpha.cex_coin_name ? `（${alpha.cex_coin_name}）` : ''}`,
      '从 Alpha 毕业到主站，是更高一级的背书'));
  }
  const mul = f(alpha.mul_point, 1);
  if (mul > 1) { score += 6; S.push(sig('warn', `Alpha 积分 ×${mul.toFixed(0)}`, '刷积分动机强，成交量里含大量非自然交易')); }
  if (alpha.online_tge) { score += 4; S.push(sig('good', '有 Alpha TGE')); }
  if (alpha.online_airdrop) { score += 4; S.push(sig('good', '有 Alpha 空投活动', '空投领取方通常是即时抛压')); }
  if (alpha.bn_exclusive) { score += 5; S.push(sig('good', '币安独家标的')); }
  if (!alpha.can_transfer) S.push(sig('info', 'Alpha 内代币不可转出', '只能在币安体系内交易，链上盘口与币安盘口是割裂的'));

  const bnMc = f(alpha.bn_market_cap), gmMc = f((header || {}).market_cap);
  if (bnMc && gmMc && Math.min(bnMc, gmMc) > 0) {
    const gap = Math.abs(bnMc - gmMc) / Math.max(bnMc, gmMc);
    if (gap > 0.25) S.push(sig('warn', `币安与链上市值口径差 ${(gap * 100).toFixed(0)}%`,
      `币安 ${usd(bnMc)} vs 链上 ${usd(gmMc)}，通常是流通量算法不同`));
  }

  const chg = f(alpha.bn_change_24h);
  const M = [
    metric('上线时间', agoText(hrs), hrs !== null && hrs < 24 ? 'good' : 'neutral'),
    metric('Alpha ID', String(alpha.alpha_id || '—')),
    metric('币安评分', String(alpha.score || '—')),
    metric('币安 24h 量', usd(alpha.bn_volume_24h)),
    metric('币安 24h 笔数', num(Math.round(f(alpha.bn_trades_24h)))),
    metric('币安 24h 涨跌', `${chg >= 0 ? '+' : ''}${(chg * 100).toFixed(1)}%`, chg >= 0 ? 'good' : 'bad')
  ];
  if (alpha.hot_tag) M.splice(1, 0, metric('官方标记', 'HOT', 'good'));

  score = clamp(score);
  adj = Math.max(-30, Math.min(16, adj));
  const verdict = (hrs !== null && hrs < 24) ? `${agoText(hrs)} 上 Alpha，催化剂在有效期`
    : alpha.listing_cex ? '已从 Alpha 毕业到主站现货'
    : (hrs !== null && hrs >= 168) ? '老 Alpha 标的，上所行情已消化'
    : '在 Binance Alpha 名单内';

  return { id: 'catalyst', title: '催化剂 · Binance Alpha', score: Math.round(score),
    verdict, signals: S, metrics: M,
    data: { on_alpha: true, delisted: false, composite_adj: Math.round(adj * 10) / 10, alpha } };
}

/* ══════════ 综合 ══════════ */
export const WEIGHTS = { ca_audit: 0.34, early_buyers: 0.19, smart_money: 0.22,
  kline: 0.15, x_narrative: 0.10 };

export function composite(skillResults, catalystResult = null) {
  const byId = {};
  for (const s of skillResults) if (s) byId[s.id] = s;
  let acc = 0, totalW = 0;
  for (const [sid, w] of Object.entries(WEIGHTS)) {
    const s = byId[sid]; if (!s) continue;
    acc += s.score * w; totalW += w;
  }
  let score = totalW ? acc / totalW : 0;

  let adj = 0;
  if (catalystResult) {
    adj = f((catalystResult.data || {}).composite_adj);
    score = clamp(score + adj);
  }
  const audit = byId.ca_audit;
  if (audit && audit.score <= 5) score = Math.min(score, 8);   // 蜜罐一票否决
  const catData = (catalystResult || {}).data || {};
  if (catData.delisted) score = Math.min(score, 20);           // Alpha 下架，催化剂反转

  let bad = 0, warn = 0;
  for (const s of skillResults) {
    if (!s) continue;
    for (const g of s.signals) { if (g.level === 'bad') bad++; else if (g.level === 'warn') warn++; }
  }
  const [action, tone] = score >= 75 ? ['值得重点关注', 'good']
    : score >= 60 ? ['可小仓位试单', 'good']
    : score >= 45 ? ['观察为主，等待更明确信号', 'warn']
    : score >= 30 ? ['风险偏高，非博弈型选手勿碰', 'warn']
    : ['建议规避', 'bad'];

  return { score: Math.round(score), grade: grade(score), action, tone,
    bad_count: bad, warn_count: warn, catalyst_adj: Math.round(adj * 10) / 10,
    on_alpha: !!catData.on_alpha };
}
