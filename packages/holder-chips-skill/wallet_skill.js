// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
/* 钱包分析技能（JS 版）—— 对应 wallet_skill.py，逐分对齐。
 *
 *   walletSkill(profile)   吃 wallet.profile() 的输出，纯函数
 *
 * 把「赚了多少」和「怎么赚的」分开看：
 *   · 只看盈利会把「一笔运气」和「稳定收割」算成一样
 *   · 只看胜率会误伤 degen —— 32% 胜率靠几个大倍数吃饭是这行的常态打法
 * 所以打法（style）独立产出，不直接进分数，只在「盈利来源过度集中」这类
 * 明确风险上扣分。
 */
import { clamp, usd, grade, sig, metric } from './chips_skills.js';

const MAIN = '7d';   // 主周期。盈亏分布直方图实测只有 7d 有值
const num = (x) => Math.round(x).toLocaleString('en-US');

/* ── 打法分类 ── */
function holdingStyle(sec) {
  if (!sec) return [null, null];
  const h = sec / 3600;
  if (h < 0.17) return ['抢跑/狙击', `平均持仓 ${Math.round(h * 60)} 分钟 —— 开盘抢筹、几分钟内出`];
  if (h < 2) return ['超短线', `平均持仓 ${h.toFixed(1)} 小时`];
  if (h < 12) return ['日内', `平均持仓 ${h.toFixed(1)} 小时`];
  if (h < 72) return ['短线波段', `平均持仓 ${h.toFixed(1)} 小时`];
  return ['中线持有', `平均持仓 ${(h / 24).toFixed(1)} 天`];
}

/** 盈利结构：靠少数大倍数（彩票型）还是稳定小赢（收割型） */
function profitShape(d) {
  const big = d.x2_5 + d.gt_5x;
  const smallWin = d.lt_2x;
  const loss = d.lt_minus_half + d.minus_half_to_0;
  const total = big + smallWin + loss;
  if (total < 10) return [null, null, {}];
  const ratio = big / total;
  const stats = { total, big, small_win: smallWin, loss,
    big_ratio: ratio, loss_ratio: loss / total };
  if (ratio >= 0.15)
    return ['彩票型', `${big}/${total} 笔吃到 2 倍以上，靠少数大倍数覆盖亏损`, stats];
  if (smallWin / total >= 0.5)
    return ['收割型', `${smallWin}/${total} 笔是 2 倍以内的小赢，稳定但天花板低`, stats];
  return ['广撒网', `${total} 笔里 ${loss} 笔亏损 —— 命中率低，靠单笔弹性`, stats];
}

function turnoverStyle(buy, sell) {
  if (!buy && !sell) return [null, null];
  if (buy && sell / Math.max(buy, 1) < 0.35)
    return ['只进不出', `买 ${buy} 卖 ${sell} —— 大量仓位还没兑现，账面盈利不等于落袋`];
  if (buy + sell > 800) return ['高频', `周期内 ${buy + sell} 笔买卖`];
  return ['均衡换手', `买 ${buy} 卖 ${sell}`];
}

/** 单日暴利检查：一天就吃掉大半利润 → 更像运气而不是能力 */
function luckCheck(daily, realized) {
  const profits = (daily || []).map((d) => d.profit).filter((v) => v > 0);
  if (profits.length < 3 || realized <= 0) return null;
  const share = Math.max(...profits) / realized;
  return share >= 0.7 ? share : null;
}

const RISK_PENALTY = { 对敲刷量: [-22, '成交量是刷出来的，盈利数据不可信'],
  三明治机器人: [-25, '靠夹单获利，不是方向判断'],
  套利机器人: [-12, '利润来自价差，跟盘感无关'],
  新钱包: [-8, '历史太短，样本不足'],
  频繁改名: [-6, '改名规避追踪是常见手法'] };

export function walletSkill(p) {
  const S = [], M = [];
  let score = 50;
  const life = p.lifetime;
  const per = p.periods[MAIN] || null;
  const style = [];

  // 档位：没有周期数据就说清楚，不假装分析过
  if (p.tier !== 'full')
    S.push(sig('info', '只拿到终身口径数据',
      '该地址不在盈利榜索引里，上游的单钱包接口不返回周期数据（胜率/持仓周期/盈亏分布全为 0），所以只能按累计盈利粗判'));

  // 身份与平台
  if (p.platform.length) {
    M.push(metric('交易终端', p.platform.join(' / ')));
    S.push(sig('info', `通过 ${p.platform.join(' / ')} 下单`,
      '终端只说明在哪儿交易，不代表水平 —— 不计分'));
  }
  for (const label of p.identity) { score += 6; S.push(sig('good', `带「${label}」标记`)); }
  if (p.twitter.handle) {
    const fans = p.twitter.fans;
    M.push(metric('绑定 X', `@${p.twitter.handle} · ${num(fans)} 粉`,
      fans > 5000 ? 'good' : 'neutral'));
    if (fans > 20000) {
      score += 5;
      S.push(sig('good', `绑定 X 有 ${num(fans)} 粉丝`,
        '喊单有传播力，但也意味着他的仓位你可能是接盘方'));
    }
  }

  // 风险标签
  for (const [t, [pen, why]] of Object.entries(RISK_PENALTY)) {
    if (p.risk.includes(t)) {
      score += pen;
      S.push(sig(pen <= -12 ? 'bad' : 'warn', `标记为「${t}」`, why));
    }
  }
  if (life.is_contract) S.push(sig('info', '这是个合约地址，不是个人钱包'));
  if (life.creator_created_count > 5) {
    score -= 8;
    S.push(sig('warn', `该地址发过 ${life.creator_created_count} 个代币`,
      '更像项目方/工作室，不是纯交易账户'));
  }

  // 终身盈利
  const lp = life.realized_profit;
  M.unshift(metric('累计已实现盈利', usd(lp), lp > 0 ? 'good' : 'bad'));
  if (life.total_volume) {
    M.push(metric('累计成交额', usd(life.total_volume)));
    const roi = lp / life.total_volume;
    M.push(metric('资金效率', (roi * 100).toFixed(2) + '%',
      roi > 0.05 ? 'good' : roi < 0 ? 'warn' : 'neutral', '已实现盈利 / 累计成交额'));
    if (roi > 0.15) {
      score += 10;
      S.push(sig('good', `资金效率 ${(roi * 100).toFixed(1)}%`,
        `每 100 U 成交带回 ${(roi * 100).toFixed(0)} U 利润`));
    } else if (roi < 0) {
      score -= 12;
      S.push(sig('bad', `累计是亏的（资金效率 ${(roi * 100).toFixed(1)}%）`));
    }
  }
  if (lp > 1e6) { score += 18; S.push(sig('good', `累计已实现盈利 ${usd(lp)}`, '百万级，头部选手')); }
  else if (lp > 1e5) { score += 10; S.push(sig('good', `累计已实现盈利 ${usd(lp)}`)); }
  else if (lp <= 0) { score -= 10; S.push(sig('bad', '累计没有已实现盈利')); }

  // 周期表现（只有完整档才有）
  if (per) {
    const { pnl, winrate: wr } = per;
    M.push(metric(`${MAIN} 收益率`, `${pnl >= 0 ? '+' : ''}${(pnl * 100).toFixed(1)}%`,
      pnl > 0 ? 'good' : 'bad'));
    M.push(metric(`${MAIN} 胜率`, `${(wr * 100).toFixed(0)}%`,
      wr > 0.5 ? 'good' : wr < 0.25 ? 'warn' : 'neutral'));
    M.push(metric(`${MAIN} 已实现`, usd(per.realized_profit),
      per.realized_profit > 0 ? 'good' : 'bad'));
    if (pnl > 1) { score += 16; S.push(sig('good', `${MAIN} 收益 +${(pnl * 100).toFixed(0)}%`)); }
    else if (pnl > 0.2) { score += 8; S.push(sig('good', `${MAIN} 收益 +${(pnl * 100).toFixed(0)}%`)); }
    else if (pnl < -0.3) { score -= 14; S.push(sig('bad', `${MAIN} 亏 ${(pnl * 100).toFixed(0)}%`)); }

    // 胜率要结合打法看：彩票型 32% 是常态，收割型 32% 就是有问题
    const [shape, shapeNote, ds] = profitShape(per.dist);
    if (wr >= 0.6) { score += 10; S.push(sig('good', `胜率 ${(wr * 100).toFixed(0)}%`, '命中率明显高于常态')); }
    else if (wr < 0.25 && shape !== '彩票型') {
      score -= 10;
      S.push(sig('warn', `胜率仅 ${(wr * 100).toFixed(0)}%，且盈利不靠大倍数`,
        '低命中又没有弹性，更像在硬扛'));
    }

    const [hs, hnote] = holdingStyle(per.avg_holding_period);
    if (hs) { style.push(hs); S.push(sig('info', `打法：${hs}`, hnote)); }
    if (shape) {
      style.push(shape);
      S.push(sig('info', `盈利结构：${shape}`, shapeNote));
      M.push(metric('盈亏分布', `${ds.big + ds.small_win}赢 / ${ds.loss}亏`,
        ds.loss_ratio < 0.4 ? 'good' : 'warn'));
      if (ds.loss_ratio > 0.6) {
        score -= 8;
        S.push(sig('warn', `${(ds.loss_ratio * 100).toFixed(0)}% 的交易是亏的`));
      }
    }
    const [ts, tnote] = turnoverStyle(per.buy, per.sell);
    if (ts) {
      style.push(ts);
      S.push(sig(ts === '只进不出' ? 'warn' : 'info', `换手：${ts}`, tnote));
      if (ts === '只进不出') score -= 6;
    }
    if (per.volume) M.push(metric(`${MAIN} 成交额`, usd(per.volume)));
    if (per.avg_cost) M.push(metric('平均单笔成本', usd(per.avg_cost), 'neutral', '单笔仓位量级'));

    const share = luckCheck(per.daily_profit, per.realized_profit);
    if (share) {
      score -= 10;
      S.push(sig('warn', `${(share * 100).toFixed(0)}% 的利润来自单独一天`,
        '更像抓到一次，不是稳定输出 —— 别按这个胜率跟单'));
    }
  }

  // 资金来源
  if (life.fund_from) {
    M.push(metric('初始资金来源', life.fund_from.slice(0, 24)));
    if (life.fund_from.toLowerCase().includes('binance'))
      S.push(sig('info', `初始资金来自 ${life.fund_from}`, 'CEX 出金建仓，不是链上老钱'));
  }
  if (life.balance) M.push(metric('当前余额', life.balance.toFixed(2) + ' BNB'));

  score = clamp(score);
  const verdict = p.tier !== 'full' ? '数据不足，仅按累计盈利粗判'
    : score >= 75 ? '稳定盈利，打法清晰'
    : score >= 60 ? '有盈利能力，但有需要注意的点'
    : score >= 45 ? '表现中性，跟单价值有限'
    : score >= 30 ? '盈利不稳或有风险标记'
    : '不建议参考';

  return { id: 'wallet', title: '钱包画像', score: Math.round(score), grade: grade(score),
    verdict, style, signals: S, metrics: M,
    data: { tier: p.tier, address: p.address, platform: p.platform,
      identity: p.identity, risk: p.risk, twitter: p.twitter,
      lifetime: life, periods: p.periods } };
}
