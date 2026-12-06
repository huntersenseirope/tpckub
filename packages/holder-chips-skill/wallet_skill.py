# 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
"""钱包分析技能 —— 盈利能力 / 打法 / 风险，出一个可解释的分数。

    wallet_skill(profile)   吃 wallet.profile() 的输出，纯函数

设计上把「赚了多少」和「怎么赚的」分开看：
  · 只看盈利会把「一笔运气」和「稳定收割」算成一样
  · 只看胜率会误伤 degen —— 32% 胜率靠几个大倍数吃饭是这行的常态打法

所以打法（style）是独立产出的一组标签，不直接进分数，
只在「盈利来源过度集中」这类明确风险上扣分。
"""
from __future__ import annotations

from chips_skills import clamp, f, grade, pct, usd, _metric, _sig

MAIN = "7d"          # 主周期。盈亏分布直方图实测只有 7d 有值


# ── 打法分类 ──
def _holding_style(sec):
    h = sec / 3600.0
    if not sec:
        return None, None
    if h < 0.17:
        return "抢跑/狙击", "平均持仓 %.0f 分钟 —— 开盘抢筹、几分钟内出" % (h * 60)
    if h < 2:
        return "超短线", "平均持仓 %.1f 小时" % h
    if h < 12:
        return "日内", "平均持仓 %.1f 小时" % h
    if h < 72:
        return "短线波段", "平均持仓 %.1f 小时" % h
    return "中线持有", "平均持仓 %.1f 天" % (h / 24)


def _profit_shape(dist):
    """盈利结构：靠少数大倍数（彩票型）还是稳定小赢（收割型）。"""
    big = dist["x2_5"] + dist["gt_5x"]
    small_win = dist["lt_2x"]
    loss = dist["lt_minus_half"] + dist["minus_half_to_0"]
    total = big + small_win + loss
    if total < 10:
        return None, None, {}
    ratio = big / total
    stats = {"total": total, "big": big, "small_win": small_win, "loss": loss,
             "big_ratio": ratio, "loss_ratio": loss / total}
    if ratio >= 0.15:
        return "彩票型", "%d/%d 笔吃到 2 倍以上，靠少数大倍数覆盖亏损" % (big, total), stats
    if small_win / total >= 0.5:
        return "收割型", "%d/%d 笔是 2 倍以内的小赢，稳定但天花板低" % (small_win, total), stats
    return "广撒网", "%d 笔里 %d 笔亏损 —— 命中率低，靠单笔弹性" % (total, loss), stats


def _turnover_style(buy, sell):
    if not buy and not sell:
        return None, None
    if buy and sell / max(buy, 1) < 0.35:
        return "只进不出", "买 %d 卖 %d —— 大量仓位还没兑现，账面盈利不等于落袋" % (buy, sell)
    if buy + sell > 800:
        return "高频", "周期内 %d 笔买卖" % (buy + sell)
    return "均衡换手", "买 %d 卖 %d" % (buy, sell)


def _luck_check(daily, realized):
    """单日暴利检查：如果一天就吃掉大半利润，那更像运气而不是能力。"""
    profits = [d["profit"] for d in daily if d["profit"] > 0]
    if len(profits) < 3 or realized <= 0:
        return None
    top = max(profits)
    share = top / realized if realized else 0
    if share >= 0.7:
        return share
    return None


def wallet_skill(p):
    signals, metrics = [], []
    score = 50.0
    life = p["lifetime"]
    per = p["periods"].get(MAIN) or {}
    style = []

    # ── 档位：没有周期数据就说清楚，不假装分析过 ──
    if p["tier"] != "full":
        signals.append(_sig("info", "只拿到终身口径数据",
                            "该地址不在盈利榜索引里，上游的单钱包接口不返回周期数据"
                            "（胜率/持仓周期/盈亏分布全为 0），所以只能按累计盈利粗判"))

    # ── 身份与平台 ──
    if p["platform"]:
        metrics.append(_metric("交易终端", " / ".join(p["platform"])))
        signals.append(_sig("info", "通过 %s 下单" % " / ".join(p["platform"]),
                            "终端只说明在哪儿交易，不代表水平 —— 不计分"))
    for label in p["identity"]:
        score += 6
        signals.append(_sig("good", "带「%s」标记" % label))
    if p["twitter"]["handle"]:
        fans = p["twitter"]["fans"]
        metrics.append(_metric("绑定 X", "@%s · %s 粉" % (p["twitter"]["handle"],
                                                          "{:,}".format(fans)),
                               "good" if fans > 5000 else "neutral"))
        if fans > 20000:
            score += 5
            signals.append(_sig("good", "绑定 X 有 %s 粉丝" % "{:,}".format(fans),
                                "喊单有传播力，但也意味着他的仓位你可能是接盘方"))

    # ── 风险标签：一票权重最高的负面项 ──
    for t, label in (("对敲刷量", -22), ("三明治机器人", -25), ("套利机器人", -12),
                     ("新钱包", -8), ("频繁改名", -6)):
        if t in p["risk"]:
            score += label
            signals.append(_sig("bad" if label <= -12 else "warn",
                                "标记为「%s」" % t,
                                {"对敲刷量": "成交量是刷出来的，盈利数据不可信",
                                 "三明治机器人": "靠夹单获利，不是方向判断",
                                 "套利机器人": "利润来自价差，跟盘感无关",
                                 "新钱包": "历史太短，样本不足",
                                 "频繁改名": "改名规避追踪是常见手法"}.get(t)))
    if life["is_contract"]:
        signals.append(_sig("info", "这是个合约地址，不是个人钱包"))
    if life["creator_created_count"] > 5:
        score -= 8
        signals.append(_sig("warn", "该地址发过 %d 个代币" % life["creator_created_count"],
                            "更像项目方/工作室，不是纯交易账户"))

    # ── 终身盈利 ──
    lp = life["realized_profit"]
    metrics.insert(0, _metric("累计已实现盈利", usd(lp), "good" if lp > 0 else "bad"))
    if life["total_volume"]:
        metrics.append(_metric("累计成交额", usd(life["total_volume"])))
        roi = lp / life["total_volume"]
        metrics.append(_metric("资金效率", "%.2f%%" % (roi * 100),
                               "good" if roi > 0.05 else "warn" if roi < 0 else "neutral",
                               "已实现盈利 / 累计成交额"))
        if roi > 0.15:
            score += 10
            signals.append(_sig("good", "资金效率 %.1f%%" % (roi * 100),
                                "每 100 U 成交带回 %.0f U 利润" % (roi * 100)))
        elif roi < 0:
            score -= 12
            signals.append(_sig("bad", "累计是亏的（资金效率 %.1f%%）" % (roi * 100)))
    if lp > 1e6:
        score += 18
        signals.append(_sig("good", "累计已实现盈利 %s" % usd(lp), "百万级，头部选手"))
    elif lp > 1e5:
        score += 10
        signals.append(_sig("good", "累计已实现盈利 %s" % usd(lp)))
    elif lp <= 0:
        score -= 10
        signals.append(_sig("bad", "累计没有已实现盈利"))

    # ── 周期表现（只有完整档才有）──
    if per:
        pnl, wr = per["pnl"], per["winrate"]
        metrics.append(_metric("%s 收益率" % MAIN, "%+.1f%%" % (pnl * 100),
                               "good" if pnl > 0 else "bad"))
        metrics.append(_metric("%s 胜率" % MAIN, "%.0f%%" % (wr * 100),
                               "good" if wr > 0.5 else "warn" if wr < 0.25 else "neutral"))
        metrics.append(_metric("%s 已实现" % MAIN, usd(per["realized_profit"]),
                               "good" if per["realized_profit"] > 0 else "bad"))
        if pnl > 1:
            score += 16
            signals.append(_sig("good", "%s 收益 %+.0f%%" % (MAIN, pnl * 100)))
        elif pnl > 0.2:
            score += 8
            signals.append(_sig("good", "%s 收益 %+.0f%%" % (MAIN, pnl * 100)))
        elif pnl < -0.3:
            score -= 14
            signals.append(_sig("bad", "%s 亏 %.0f%%" % (MAIN, pnl * 100)))

        # 胜率要结合打法看：彩票型 32% 胜率是常态，收割型 32% 就是有问题
        shape, shape_note, dstat = _profit_shape(per["dist"])
        if wr >= 0.6:
            score += 10
            signals.append(_sig("good", "胜率 %.0f%%" % (wr * 100), "命中率明显高于常态"))
        elif wr < 0.25 and shape != "彩票型":
            score -= 10
            signals.append(_sig("warn", "胜率仅 %.0f%%，且盈利不靠大倍数" % (wr * 100),
                                "低命中又没有弹性，更像在硬扛"))

        # 打法三件套
        hs, hnote = _holding_style(per["avg_holding_period"])
        if hs:
            style.append(hs)
            signals.append(_sig("info", "打法：%s" % hs, hnote))
        if shape:
            style.append(shape)
            signals.append(_sig("info", "盈利结构：%s" % shape, shape_note))
            metrics.append(_metric("盈亏分布", "%d赢 / %d亏" %
                                   (dstat["big"] + dstat["small_win"], dstat["loss"]),
                                   "good" if dstat["loss_ratio"] < 0.4 else "warn"))
            if dstat["loss_ratio"] > 0.6:
                score -= 8
                signals.append(_sig("warn", "%.0f%% 的交易是亏的" % (dstat["loss_ratio"] * 100)))
        ts, tnote = _turnover_style(per["buy"], per["sell"])
        if ts:
            style.append(ts)
            signals.append(_sig("warn" if ts == "只进不出" else "info",
                                "换手：%s" % ts, tnote))
            if ts == "只进不出":
                score -= 6
        if per["volume"]:
            metrics.append(_metric("%s 成交额" % MAIN, usd(per["volume"])))
        if per["avg_cost"]:
            metrics.append(_metric("平均单笔成本", usd(per["avg_cost"]),
                                   hint="单笔仓位量级"))

        # 单日暴利 = 更像运气
        share = _luck_check(per["daily_profit"], per["realized_profit"])
        if share:
            score -= 10
            signals.append(_sig("warn", "%.0f%% 的利润来自单独一天" % (share * 100),
                                "更像抓到一次，不是稳定输出 —— 别按这个胜率跟单"))

    # ── 资金来源 ──
    if life["fund_from"]:
        metrics.append(_metric("初始资金来源", life["fund_from"][:24]))
        if "binance" in life["fund_from"].lower():
            signals.append(_sig("info", "初始资金来自 %s" % life["fund_from"],
                                "CEX 出金建仓，不是链上老钱"))
    if life["balance"]:
        metrics.append(_metric("当前余额", "%.2f BNB" % life["balance"]))

    score = clamp(score)
    if p["tier"] != "full":
        verdict = "数据不足，仅按累计盈利粗判"
    elif score >= 75:
        verdict = "稳定盈利，打法清晰"
    elif score >= 60:
        verdict = "有盈利能力，但有需要注意的点"
    elif score >= 45:
        verdict = "表现中性，跟单价值有限"
    elif score >= 30:
        verdict = "盈利不稳或有风险标记"
    else:
        verdict = "不建议参考"

    return {"id": "wallet", "title": "钱包画像", "score": round(score),
            "grade": grade(score), "verdict": verdict,
            "style": style, "signals": signals, "metrics": metrics,
            "data": {"tier": p["tier"], "address": p["address"],
                     "platform": p["platform"], "identity": p["identity"],
                     "risk": p["risk"], "twitter": p["twitter"],
                     "lifetime": life, "periods": p["periods"]}}
