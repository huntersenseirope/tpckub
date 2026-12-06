# 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"""分析技能包（Skill Pack）。

每个 skill 是一个纯函数：吃链上/社媒原始数据，吐出
    {id, title, score, verdict, signals[], metrics[], data{}}
score 统一 0-100，signals 分 good / warn / bad / info 四级。

之所以做成独立技能而不是一坨 if：Agent 编排层可以按意图只跑其中几个
（比如用户只问"前排跑了没"就只跑 early_buyers），也方便单独调权重。

评分口径来自 meme 盘常见的尽调清单，全部是可解释的确定性规则，
不做黑箱预测；每条扣分都会在 signals 里写明原因。
"""
from __future__ import annotations

import math
import time

# --------------------------------------------------------------------------
# 小工具
# --------------------------------------------------------------------------


def f(x, default=0.0):
    """把上游返回的字符串数字安全转 float。"""
    if x is None or x == "":
        return default
    try:
        return float(x)
    except (TypeError, ValueError):
        return default


def pct(x, digits=2):
    return "%.*f%%" % (digits, f(x) * 100)


def usd(x):
    v = f(x)
    a = abs(v)
    sign = "-" if v < 0 else ""
    if a >= 1e9:
        return "%s$%.2fB" % (sign, a / 1e9)
    if a >= 1e6:
        return "%s$%.2fM" % (sign, a / 1e6)
    if a >= 1e3:
        return "%s$%.2fK" % (sign, a / 1e3)
    if a >= 1:
        return "%s$%.2f" % (sign, a)
    if a == 0:
        return "$0"
    return "%s$%.6g" % (sign, a)


def clamp(v, lo=0.0, hi=100.0):
    return max(lo, min(hi, v))


def _sig(level, text, detail=None):
    return {"level": level, "text": text, "detail": detail}


def _metric(label, value, tone="neutral", hint=None):
    return {"label": label, "value": value, "tone": tone, "hint": hint}


def grade(score):
    if score >= 80:
        return "优秀"
    if score >= 65:
        return "良好"
    if score >= 50:
        return "中性"
    if score >= 35:
        return "偏弱"
    return "高危"


# ==========================================================================
# Skill 1 · CA 安全审计
# ==========================================================================
def ca_audit(info, stat, rank_row=None, security=None):
    # 四个都要归一。原来只归一了后两个 —— stat 为 None 时第 170 行
    # `stat.get("top_10_holder_rate")` 直接 AttributeError，整场分析中断。
    # agent 里任何一路取数失败都会传 None 进来，所以这不是理论情况。
    info = info or {}
    stat = stat or {}
    rank_row = rank_row or {}
    security = security or {}
    dev = (info or {}).get("dev") or {}
    pool = (info or {}).get("pool") or {}

    score = 100.0
    signals = []
    metrics = []
    unknown = []

    def _has(*pairs):
        """字段**是否真的存在**。

        不能只看 f() 的结果 —— f(None) 给 0，于是「Dev 持仓 0%」和
        「狙击占比 0%」这两个缺失项会被读成好消息，产出「Dev 已清仓」
        「狙击盘已基本出清 (0.00%)」这种**凭空捏造的正面信号**。
        比标成「数据缺失」更糟：它让一个查都没查过的盘看起来是干净的。
        """
        return any(src and src.get(key) not in (None, "")
                   for src, key in pairs)

    # ---- 蜜罐 / 税 ----
    honeypot = rank_row.get("is_honeypot")
    gp = (security or {}).get("goplus") or {}
    if honeypot is None and gp:
        honeypot = 1 if str(gp.get("is_honeypot")) == "1" else 0
    if honeypot:
        score = 0.0
        signals.append(_sig("bad", "蜜罐合约：买得进卖不出", "is_honeypot=1，直接规避"))
    elif honeypot is None:
        unknown.append("蜜罐检测")

    buy_tax = f(rank_row.get("buy_tax", gp.get("buy_tax")))
    sell_tax = f(rank_row.get("sell_tax", gp.get("sell_tax")))
    max_tax = max(buy_tax, sell_tax)
    if max_tax > 0:
        metrics.append(_metric("买/卖税", "%.1f%% / %.1f%%" % (buy_tax * 100, sell_tax * 100),
                               "bad" if max_tax > 0.1 else "warn" if max_tax > 0.05 else "good"))
    if max_tax > 0.10:
        score -= 25
        signals.append(_sig("bad", "交易税过高 %.1f%%" % (max_tax * 100), "高税会吃掉波段利润"))
    elif max_tax > 0.05:
        score -= 10
        signals.append(_sig("warn", "交易税偏高 %.1f%%" % (max_tax * 100)))

    # ---- 开源 / 权限 ----
    if rank_row.get("is_open_source") == 0:
        score -= 15
        signals.append(_sig("bad", "合约未开源", "无法验证逻辑，可能留有后门"))
    elif rank_row.get("is_open_source") == 1:
        signals.append(_sig("good", "合约已开源"))

    if rank_row.get("is_renounced") == 1 or rank_row.get("renounced_mint"):
        signals.append(_sig("good", "已弃权（无增发/管理权限）"))
    elif rank_row.get("is_renounced") == 0:
        score -= 8
        signals.append(_sig("warn", "合约权限未弃权", "dev 仍可能修改参数"))

    # ---- LP ----
    burn_status = rank_row.get("burn_status")
    lock_percent = f(rank_row.get("lock_percent"))
    if burn_status == "burn" or f(rank_row.get("burn_ratio")) > 0.9:
        signals.append(_sig("good", "LP 已销毁"))
    elif lock_percent > 0.9:
        signals.append(_sig("good", "LP 已锁定 %.0f%%" % (lock_percent * 100)))
    elif burn_status or lock_percent:
        score -= 12
        signals.append(_sig("warn", "LP 未完全锁定/销毁 (%.0f%%)" % (lock_percent * 100),
                           "存在撤池风险"))
    else:
        unknown.append("LP 锁定状态")

    liq = f(pool.get("liquidity") or info.get("liquidity"))
    init_liq = f(pool.get("initial_liquidity"))
    metrics.append(_metric("池子深度", usd(liq),
                           "bad" if liq < 10000 else "warn" if liq < 50000 else "good"))
    if liq and liq < 10000:
        score -= 15
        signals.append(_sig("bad", "流动性过浅 %s" % usd(liq), "大单滑点极高，出货困难"))
    elif liq and liq < 50000:
        score -= 6
        signals.append(_sig("warn", "流动性偏浅 %s" % usd(liq)))
    if init_liq and liq and liq < init_liq * 0.5:
        score -= 10
        signals.append(_sig("bad", "池子较开盘缩水 %.0f%%" % ((1 - liq / init_liq) * 100),
                           "有抽水迹象"))

    # ---- 持仓集中度 ----
    top10 = f(stat.get("top_10_holder_rate") or dev.get("top_10_holder_rate")
              or rank_row.get("top_10_holder_rate"))
    if top10:
        metrics.append(_metric("前十持仓", pct(top10, 1),
                               "bad" if top10 > 0.5 else "warn" if top10 > 0.3 else "good"))
        if top10 > 0.5:
            score -= 25
            signals.append(_sig("bad", "前十地址控盘 %s" % pct(top10, 1), "单点砸盘可直接归零"))
        elif top10 > 0.30:
            score -= 14
            signals.append(_sig("warn", "前十地址持仓 %s 偏高" % pct(top10, 1)))
        else:
            signals.append(_sig("good", "筹码分散，前十仅 %s" % pct(top10, 1)))

    dev_hold = f(stat.get("dev_team_hold_rate"))
    creator_hold = f(stat.get("creator_hold_rate"))
    dev_total = max(dev_hold, creator_hold)
    if dev_total > 0.05:
        score -= 20
        signals.append(_sig("bad", "Dev 仍持仓 %s" % pct(dev_total, 2), "随时可砸"))
    elif dev_total > 0.02:
        score -= 10
        signals.append(_sig("warn", "Dev 持仓 %s" % pct(dev_total, 2)))
    elif dev_total == 0 and _has((stat, "dev_team_hold_rate"),
                                (stat, "creator_hold_rate")):
        signals.append(_sig("good", "Dev 已清仓/无持仓"))
    elif dev_total == 0:
        unknown.append("Dev 持仓")

    # ---- Dev 历史 ----
    rug = f(rank_row.get("rug_ratio"))
    if rug > 0.3:
        score -= 25
        signals.append(_sig("bad", "Dev 历史 rug 率 %s" % pct(rug, 0), "惯犯"))
    elif rug > 0:
        score -= 10
        signals.append(_sig("warn", "Dev 历史 rug 率 %s" % pct(rug, 0)))
    # launchpad 盘（flap / four.meme / pump 等）的 creator 是平台合约，发币数没有参考价值
    on_launchpad = bool(rank_row.get("launchpad_platform") or rank_row.get("launchpad"))
    created = rank_row.get("creator_created_count") or stat.get("creator_created_count") or 0
    if created and created > 5 and not on_launchpad:
        score -= 8
        signals.append(_sig("warn", "Dev 已发过 %d 个币" % created, "批量发币工作室"))

    # ---- 社媒造假 ----
    if dev.get("twitter_change_flag") or f(dev.get("twitter_rename_count")) > 0:
        score -= 15
        signals.append(_sig("bad", "推特账号改过名", "老号改名蹭叙事的经典套路"))
    if f(dev.get("twitter_del_post_token_count")) > 0:
        score -= 10
        signals.append(_sig("warn", "项目方推文有删除记录"))
    if f(dev.get("twitter_created_count")) > 1 or f(dev.get("twitter_create_token_count")) > 1:
        score -= 8
        signals.append(_sig("warn", "同一推特账号发过多个币"))
    if rank_row.get("image_dup") not in (None, "0", 0):
        score -= 8
        signals.append(_sig("warn", "头像/图片与其他代币重复"))
    if dev.get("cto_flag"):
        signals.append(_sig("info", "社区接管（CTO）项目"))

    # ---- 开盘结构 ----
    bundler = f(stat.get("top_bundler_trader_percentage") or rank_row.get("bundler_rate"))
    if bundler > 0.3:
        score -= 20
        signals.append(_sig("bad", "捆绑开盘占比 %s" % pct(bundler, 1), "同一批钱包分仓砸盘"))
    elif bundler > 0.1:
        score -= 9
        signals.append(_sig("warn", "捆绑开盘占比 %s" % pct(bundler, 1)))

    sniper_hold = f(stat.get("top70_sniper_hold_rate") or rank_row.get("top70_sniper_hold_rate"))
    if sniper_hold > 0.2:
        score -= 18
        signals.append(_sig("bad", "狙击手仍持有 %s" % pct(sniper_hold, 1), "悬顶抛压"))
    elif sniper_hold > 0.05:
        score -= 7
        signals.append(_sig("warn", "狙击手持仓 %s" % pct(sniper_hold, 1)))
    elif _has((stat, "top70_sniper_hold_rate"), (rank_row, "top70_sniper_hold_rate")):
        signals.append(_sig("good", "狙击盘已基本出清 (%s)" % pct(sniper_hold, 2)))
    else:
        unknown.append("狙击盘占比")

    rat = f(stat.get("top_rat_trader_percentage") or rank_row.get("rat_trader_amount_rate"))
    if rat > 0.1:
        score -= 15
        signals.append(_sig("bad", "老鼠仓占比 %s" % pct(rat, 1), "内部地址提前埋伏"))
    elif rat > 0.03:
        score -= 6
        signals.append(_sig("warn", "老鼠仓占比 %s" % pct(rat, 1)))

    entrap = f(stat.get("top_entrapment_trader_percentage") or rank_row.get("entrapment_ratio"))
    if entrap > 0.5:
        signals.append(_sig("info", "套牢盘占比 %s" % pct(entrap, 1), "上方套牢筹码厚，反弹有压力"))

    fresh = f(stat.get("fresh_wallet_rate"))
    if fresh > 0.6:
        score -= 10
        signals.append(_sig("warn", "新钱包占比 %s" % pct(fresh, 1), "疑似刷量/女巫"))

    if rank_row.get("is_wash_trading"):
        score -= 15
        signals.append(_sig("bad", "检测到对敲刷量"))

    for u in unknown:
        signals.append(_sig("info", "%s 数据缺失" % u, "该项未计入评分，请自行核查"))

    metrics.append(_metric("持有人数", "{:,}".format(int(f(stat.get("holder_count")
                                                          or info.get("holder_count")))),
                           "neutral"))

    score = clamp(score)
    # 蜜罐是最关键的一项。它没查到就不能说「基本干净」——那是拿没查过当查过了。
    # 同时把分数压到 60 以下，免得一个几乎没查成的盘顶着 100 分展示。
    blind = "蜜罐检测" in unknown
    if blind:
        score = min(score, 59)
    verdict = {
        True: "合约层面基本干净，可以进入下一步判断",
        False: "存在需要警惕的结构性风险",
    }[score >= 65]
    if blind:
        verdict = "关键项未查到（%s），不足以判断安全性" % "、".join(unknown)
    if score < 35:
        verdict = "风险项过多，建议直接规避"
    return {
        "id": "ca_audit", "title": "CA 安全审计", "score": round(score),
        "verdict": verdict, "signals": signals, "metrics": metrics,
        "data": {"unknown": unknown},
    }


# ==========================================================================
# Skill 2 · K 线形态
# ==========================================================================
def _ema(vals, n):
    if not vals:
        return []
    k = 2.0 / (n + 1)
    out = [vals[0]]
    for v in vals[1:]:
        out.append(v * k + out[-1] * (1 - k))
    return out


def _atr_pct(rows, n=14):
    if len(rows) < 2:
        return 0.0
    trs = []
    for i in range(1, len(rows)):
        h, l, pc = rows[i]["high"], rows[i]["low"], rows[i - 1]["close"]
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    trs = trs[-n:]
    last_close = rows[-1]["close"] or 1
    return (sum(trs) / len(trs)) / last_close if trs else 0.0


def _slope_pct(closes, n=20):
    seg = closes[-n:]
    if len(seg) < 3:
        return 0.0
    m = len(seg)
    xbar = (m - 1) / 2.0
    ybar = sum(seg) / m
    num = sum((i - xbar) * (v - ybar) for i, v in enumerate(seg))
    den = sum((i - xbar) ** 2 for i in range(m)) or 1
    slope = num / den
    return slope * m / (ybar or 1)


def kline_read(kline, resolution="15m", history_high=None):
    raw = (kline or {}).get("list") or []
    unit = (kline or {}).get("unit", "price")
    rows = []
    for r in raw:
        rows.append({
            "t": int(f(r.get("time"))),
            "open": f(r.get("open")), "high": f(r.get("high")),
            "low": f(r.get("low")), "close": f(r.get("close")),
            "volume": f(r.get("volume")),
        })
    rows = [r for r in rows if r["close"] > 0]
    if len(rows) < 8:
        return {"id": "kline", "title": "K 线形态", "score": 50,
                "verdict": "K 线数据不足，无法判形态", "signals": [], "metrics": [],
                "data": {"candles": rows, "unit": unit, "resolution": resolution}}

    closes = [r["close"] for r in rows]
    vols = [r["volume"] for r in rows]
    last = rows[-1]
    ema9, ema21 = _ema(closes, 9), _ema(closes, 21)
    slope = _slope_pct(closes, 20)
    atr = _atr_pct(rows)
    win_high = max(r["high"] for r in rows)
    win_low = min(r["low"] for r in rows)
    dd = (win_high - last["close"]) / win_high if win_high else 0
    up_from_low = (last["close"] - win_low) / win_low if win_low else 0

    sma_v = sum(vols[-21:-1]) / max(1, len(vols[-21:-1])) if len(vols) > 2 else 0
    vol_ratio = (vols[-1] / sma_v) if sma_v else 1.0

    greens = 0
    for r in reversed(rows):
        if r["close"] >= r["open"]:
            greens += 1
        else:
            break
    reds = 0
    for r in reversed(rows):
        if r["close"] < r["open"]:
            reds += 1
        else:
            break

    signals, metrics = [], []
    score = 50.0

    trend_up = ema9[-1] > ema21[-1]
    just_crossed = len(ema9) > 2 and (ema9[-2] <= ema21[-2]) != (ema9[-1] <= ema21[-1])
    if trend_up:
        score += 12
        signals.append(_sig("good", "EMA9 在 EMA21 上方，短期多头结构"))
    else:
        score -= 12
        signals.append(_sig("bad", "EMA9 跌破 EMA21，短期空头结构"))
    if just_crossed:
        signals.append(_sig("info", "刚发生均线%s叉" % ("金" if trend_up else "死"),
                            "形态转折点，注意假突破"))

    if slope > 0.15:
        score += 15
        signals.append(_sig("good", "近 20 根单边上行，斜率 +%.0f%%" % (slope * 100)))
    elif slope > 0.02:
        score += 6
        signals.append(_sig("good", "温和上行 +%.1f%%" % (slope * 100)))
    elif slope < -0.15:
        score -= 15
        signals.append(_sig("bad", "近 20 根单边下行 %.0f%%" % (slope * 100)))
    elif slope < -0.02:
        score -= 6
        signals.append(_sig("warn", "缓慢阴跌 %.1f%%" % (slope * 100)))
    else:
        signals.append(_sig("info", "横盘震荡，方向未定"))

    if vol_ratio > 3:
        signals.append(_sig("good" if last["close"] >= last["open"] else "bad",
                            "最新一根放量 %.1fx" % vol_ratio,
                            "放量拉升" if last["close"] >= last["open"] else "放量下砸"))
        score += 8 if last["close"] >= last["open"] else -10
    elif vol_ratio < 0.3:
        score -= 5
        signals.append(_sig("warn", "成交量萎缩至均量 %.0f%%" % (vol_ratio * 100), "关注度流失"))

    if dd > 0.6:
        score -= 15
        signals.append(_sig("bad", "较区间高点回撤 %.0f%%" % (dd * 100), "接飞刀风险"))
    elif dd > 0.3:
        score -= 6
        signals.append(_sig("warn", "较区间高点回撤 %.0f%%" % (dd * 100)))
    elif dd < 0.05:
        score += 8
        signals.append(_sig("good", "贴着区间高点运行"))

    if atr > 0.15:
        signals.append(_sig("warn", "波动率极高 ATR %.1f%%" % (atr * 100), "仓位要砍半"))
    elif atr < 0.02:
        signals.append(_sig("info", "波动率低 ATR %.1f%%" % (atr * 100)))

    if greens >= 5:
        signals.append(_sig("warn", "连续 %d 根阳线" % greens, "短线超买，追高谨慎"))
    if reds >= 5:
        signals.append(_sig("warn", "连续 %d 根阴线" % reds, "下跌趋势未止跌"))

    # 量价背离
    if len(closes) > 40:
        p_now, p_prev = max(closes[-20:]), max(closes[-40:-20])
        v_now = sum(vols[-20:]) / 20
        v_prev = sum(vols[-40:-20]) / 20
        if p_now > p_prev * 1.02 and v_prev and v_now < v_prev * 0.7:
            score -= 10
            signals.append(_sig("bad", "量价背离：价格新高但成交量萎缩", "上涨缺乏承接"))

    if history_high and unit == "mcap":
        cur_mc = last["close"]
        if history_high > 0:
            ratio = cur_mc / history_high
            metrics.append(_metric("距历史最高市值", "%.0f%%" % (ratio * 100),
                                   "good" if ratio > 0.8 else "warn" if ratio > 0.4 else "bad"))
            if ratio < 0.2:
                signals.append(_sig("bad", "仅剩历史最高市值的 %.0f%%" % (ratio * 100),
                                    "已破位，大概率凉盘"))

    pattern = _classify_pattern(slope, dd, atr, trend_up, vol_ratio, up_from_low)

    metrics.insert(0, _metric("形态", pattern, "neutral"))
    metrics.append(_metric("斜率(20根)", "%+.1f%%" % (slope * 100),
                           "good" if slope > 0 else "bad"))
    metrics.append(_metric("波动率 ATR", "%.1f%%" % (atr * 100),
                           "warn" if atr > 0.1 else "neutral"))
    metrics.append(_metric("量比", "%.2fx" % vol_ratio,
                           "good" if vol_ratio > 1.5 else "neutral"))
    metrics.append(_metric("区间回撤", "%.0f%%" % (dd * 100),
                           "bad" if dd > 0.4 else "good"))

    score = clamp(score)
    return {
        "id": "kline", "title": "K 线形态", "score": round(score),
        "verdict": pattern, "signals": signals, "metrics": metrics,
        "data": {
            "candles": rows, "unit": unit, "resolution": resolution,
            "ema9": ema9, "ema21": ema21,
            "support": win_low, "resistance": win_high,
            "pattern": pattern,
        },
    }


def _classify_pattern(slope, dd, atr, trend_up, vol_ratio, up_from_low):
    if slope > 0.25 and dd < 0.12:
        return "单边拉升"
    if slope > 0.08 and dd < 0.25:
        return "上升通道"
    if dd > 0.55 and slope < -0.1:
        return "破位下跌"
    if dd > 0.35 and abs(slope) < 0.08:
        return "高位派发/横盘"
    if slope < -0.2:
        return "阴跌趋势"
    if abs(slope) < 0.05 and atr < 0.05 and up_from_low < 0.2:
        return "底部横盘"
    if abs(slope) < 0.08 and atr > 0.08:
        return "宽幅震荡"
    return "多头整理" if trend_up else "空头整理"


# ==========================================================================
# Skill 3 · 前排地址
# ==========================================================================
STATUS_LABEL = {
    "hold": "原封不动",
    "bought_more": "加仓",
    "sold_part": "部分卖出",
    "sold": "清仓",
    "transfered": "转出",
}

# 前排地址身份标签。注意 statusNow.smart_pos 并不是"聪明钱名次"——实测它返回
# 1..N 的连续整数（就是有数据的槽位），拿它当聪明钱会把整张热力图全点亮。
# 真实身份只能从 holderInfo 的 tags / maker_token_tags 里取。
SMART_TAGS = ("smart_degen", "renowned", "kol", "bluechip_owner", "following")
RISK_TAGS = ("sniper", "bundler", "rat_trader", "sandwich_bot", "dex_bot", "insider")
TAG_TEXT = {
    "smart_degen": "聪明钱", "renowned": "知名钱包", "kol": "KOL",
    "bluechip_owner": "蓝筹持有者", "following": "我的关注",
    "sniper": "狙击手", "bundler": "捆绑钱包", "rat_trader": "老鼠仓",
    "sandwich_bot": "三明治机器人", "dex_bot": "机器人", "insider": "内部地址",
    "fresh_wallet": "新钱包", "dev": "Dev",
}
IGNORED_TAGS = ("gmgn",)   # 只表示"是行情站用户"，没有分析价值


def early_buyers(tb):
    tb = tb or {}
    st = tb.get("statusNow") or {}
    total = int(f(tb.get("holder_count"), 70)) or 70
    hold = int(f(st.get("hold")))
    more = int(f(st.get("bought_more")))
    part = int(f(st.get("sold_part")))
    sold = int(f(st.get("sold")))
    trans = int(f(st.get("transfered")))
    holding_rate = f(st.get("holding_rate"))
    bought_rate = f(st.get("bought_rate"))
    sniper_hold = f(tb.get("top70_sniper_hold_rate"))
    infos = tb.get("holderInfo") or []

    def _tags_of(h):
        return [t for t in (list(h.get("tags") or []) + list(h.get("maker_token_tags") or []))
                if t not in IGNORED_TAGS]

    smart_pos = [i + 1 for i, h in enumerate(infos)
                 if any(t in SMART_TAGS for t in _tags_of(h))]
    smart_sold = int(f(st.get("smart_count_sold")))
    smart_hold = int(f(st.get("smart_count_hold")))
    smart_more = int(f(st.get("smart_count_bought_more")))

    if not total or not (hold + more + part + sold + trans):
        return {"id": "early_buyers", "title": "前排地址", "score": 50,
                "verdict": "无前排数据（可能是老币或非 launchpad 盘）",
                "signals": [], "metrics": [], "data": {"rows": []}}

    still_in = hold + more
    exit_rate = (sold + trans) / float(total)
    still_rate = still_in / float(total)

    score = 50.0
    signals, metrics = [], []

    if holding_rate > 0.15:
        score -= 30
        signals.append(_sig("bad", "前排仍握有 %s 流通盘" % pct(holding_rate, 1),
                            "巨大悬顶抛压，任何拉升都可能被砸"))
    elif holding_rate > 0.05:
        score -= 12
        signals.append(_sig("warn", "前排持仓 %s" % pct(holding_rate, 1)))
    else:
        score += 15
        signals.append(_sig("good", "前排仅剩 %s 流通盘" % pct(holding_rate, 2),
                            "早期抛压基本释放"))

    if exit_rate > 0.85:
        score += 10
        signals.append(_sig("good", "%d/%d 前排已离场" % (sold + trans, total),
                            "筹码换手充分"))
        if still_in == 0:
            signals.append(_sig("info", "前排全部走光", "抛压干净，但也说明早期玩家不看好"))
    elif exit_rate < 0.4:
        score -= 15
        signals.append(_sig("bad", "仅 %d/%d 前排离场，%d 个仍重仓"
                            % (sold + trans, total, still_in), "换手不足"))

    if more > 0:
        score += min(15, more * 3)
        signals.append(_sig("good", "%d 个前排地址回补加仓" % more, "早期玩家仍看多"))

    if trans > total * 0.15:
        score -= 8
        signals.append(_sig("warn", "%d 个前排把币转走了" % trans,
                            "转账出货常用于规避链上监控"))

    if sniper_hold > 0.1:
        score -= 20
        signals.append(_sig("bad", "狙击盘仍持 %s" % pct(sniper_hold, 1)))
    elif sniper_hold > 0.02:
        score -= 8
        signals.append(_sig("warn", "狙击盘持有 %s" % pct(sniper_hold, 2)))

    if smart_pos:
        head = [p for p in smart_pos if p <= 20]
        score += min(18, len(smart_pos) * 2)
        detail = []
        if head:
            detail.append("%d 个挤在前 20" % len(head))
        if smart_hold or smart_more:
            detail.append("其中 %d 个还没走" % (smart_hold + smart_more))
        elif smart_sold:
            detail.append("但 %d 个已清仓" % smart_sold)
        signals.append(_sig("good" if (smart_hold + smart_more) else "info",
                            "%d 个聪明钱/KOL 抢到前排（名次 %s%s）"
                            % (len(smart_pos), ", ".join(str(p) for p in smart_pos[:8]),
                               " …" if len(smart_pos) > 8 else ""),
                            "，".join(detail) or None))
        if smart_sold and not (smart_hold + smart_more):
            score -= 8

    # 标签统计
    tag_count = {}
    rows = []
    smart_set = set(smart_pos)
    for i, h in enumerate(infos):
        tags = _tags_of(h)
        for t in tags:
            tag_count[t] = tag_count.get(t, 0) + 1
        rows.append({
            "rank": i + 1,
            "address": h.get("wallet_address"),
            "status": h.get("status"),
            "status_label": STATUS_LABEL.get(h.get("status"), h.get("status")),
            "tags": tags,
            "tag_labels": [TAG_TEXT.get(t, t) for t in tags],
            "smart": (i + 1) in smart_set,
            "risky": any(t in RISK_TAGS for t in tags),
        })
    for bad_tag, penalty in (("sniper", 8), ("bundler", 10), ("rat_trader", 12),
                             ("sandwich_bot", 6)):
        n = tag_count.get(bad_tag, 0)
        if n > total * 0.2:
            score -= penalty
            signals.append(_sig("warn", "前排里 %d/%d 个是%s"
                                % (n, total, TAG_TEXT.get(bad_tag, bad_tag))))
    if tag_count.get("fresh_wallet", 0) > total * 0.3:
        signals.append(_sig("info", "前排里 %d 个是当时的新钱包"
                            % tag_count["fresh_wallet"], "典型的开盘女巫/多开"))

    metrics = [
        _metric("仍持有", "%d / %d" % (still_in, total),
                "bad" if still_rate > 0.3 else "good"),
        _metric("已清仓", str(sold), "good"),
        _metric("部分卖出", str(part), "neutral"),
        _metric("转出", str(trans), "warn" if trans > 10 else "neutral"),
        _metric("加仓", str(more), "good" if more else "neutral"),
        _metric("前排现持仓占比", pct(holding_rate, 3),
                "bad" if holding_rate > 0.1 else "good"),
    ]

    score = clamp(score)
    if holding_rate > 0.15:
        verdict = "前排悬顶，抛压未释放"
    elif more > 2:
        verdict = "前排回补，早期玩家看多"
    elif exit_rate > 0.85:
        verdict = "前排已出清，抛压干净"
    else:
        verdict = "前排换手进行中"

    return {"id": "early_buyers", "title": "前排地址（Top %d 买入者）" % total,
            "score": round(score), "verdict": verdict, "signals": signals,
            "metrics": metrics,
            "data": {"rows": rows, "status": {"hold": hold, "bought_more": more,
                                              "sold_part": part, "sold": sold,
                                              "transfered": trans},
                     "tag_count": [{"tag": k, "label": TAG_TEXT.get(k, k), "count": v}
                                   for k, v in sorted(tag_count.items(),
                                                      key=lambda kv: -kv[1])],
                     "smart_pos": smart_pos}}


# ==========================================================================
# Skill 4 · 聪明钱
# ==========================================================================
GOOD_TAGS = ("smart_degen", "renowned", "bluechip_owner", "kol")
BAD_TAGS = ("dex_bot", "bundler", "sniper", "fresh_wallet", "rat_trader", "insider")

TAG_LABEL = {
    "smart_degen": "聪明钱", "renowned": "知名钱包", "bluechip_owner": "蓝筹持有者",
    "fresh_wallet": "新钱包", "dex_bot": "机器人", "insider": "内部地址",
    "bundler": "捆绑钱包", "sniper": "狙击手", "dev": "开发者", "following": "我的关注",
    "rat_trader": "老鼠仓", "kol": "KOL",
}


def smart_money(hstat, holders, info=None):
    hstat = hstat or {}
    holders = holders or []
    info = info or {}

    smart = int(f(hstat.get("smart_degen_count")))
    renowned = int(f(hstat.get("renowned_count")))
    bluechip = int(f(hstat.get("bluechip_owner_count")))
    following = int(f(hstat.get("following_count")))
    fresh = int(f(hstat.get("fresh_wallet_count")))
    bot = int(f(hstat.get("dex_bot_count")))
    bundler = int(f(hstat.get("bundler_count")))
    sniper = int(f(hstat.get("sniper_count")))
    insider = int(f(hstat.get("insider_count")))
    devc = int(f(hstat.get("dev_count")))

    score = 45.0
    signals, metrics = [], []

    quality = smart * 3 + renowned * 1.5 + bluechip * 1.0 + following * 2
    noise = bot * 0.5 + bundler * 0.6 + sniper * 0.8 + insider * 2 + fresh * 0.15

    if smart >= 30:
        score += 28
        signals.append(_sig("good", "%d 个聪明钱地址在持有" % smart, "机构级共识"))
    elif smart >= 10:
        score += 18
        signals.append(_sig("good", "%d 个聪明钱地址在持有" % smart))
    elif smart >= 3:
        score += 8
        signals.append(_sig("good", "%d 个聪明钱地址在持有" % smart))
    else:
        score -= 10
        signals.append(_sig("warn", "几乎没有聪明钱参与（%d 个）" % smart))

    if renowned >= 50:
        score += 12
        signals.append(_sig("good", "%d 个知名钱包在列" % renowned))
    elif renowned:
        score += 5
        signals.append(_sig("good", "%d 个知名钱包在列" % renowned))

    if bluechip >= 100:
        score += 10
        signals.append(_sig("good", "%d 个蓝筹持有者" % bluechip, "老玩家资金"))

    if insider:
        score -= 18
        signals.append(_sig("bad", "%d 个内部关联地址" % insider))
    if bundler >= 500:
        score -= 15
        signals.append(_sig("bad", "捆绑钱包 %d+ 个" % bundler, "开盘被批量控盘"))
    if bot >= 500:
        score -= 8
        signals.append(_sig("warn", "机器人地址 %d+ 个" % bot, "成交量含大量刷单"))
    if sniper >= 80:
        score -= 8
        signals.append(_sig("warn", "%d 个狙击手地址" % sniper))
    if fresh >= 800:
        score -= 6
        signals.append(_sig("warn", "新钱包 %d+ 个" % fresh, "可能是女巫矩阵"))

    if following:
        signals.append(_sig("good", "%d 个你关注的钱包在持有" % following))
    if devc:
        signals.append(_sig("info", "Dev 地址仍在持有人列表内"))

    # 大户盈亏结构
    in_profit = in_loss = 0
    unreal_total = 0.0
    netflow = 0.0
    top_rows = []
    for h in holders[:100]:
        up = f(h.get("unrealized_profit"))
        unreal_total += up
        netflow += f(h.get("netflow_usd"))
        if up > 0:
            in_profit += 1
        elif up < 0:
            in_loss += 1
        top_rows.append({
            "address": h.get("address"),
            "tag": h.get("wallet_tag_v2") or "",
            "tags": h.get("tags") or [],
            "percent": f(h.get("amount_percentage")),
            "usd": f(h.get("usd_value")),
            "cost": f(h.get("cost")),
            "profit": f(h.get("profit")),
            "unrealized": up,
            "realized": f(h.get("realized_profit")),
            "pnl": f(h.get("profit_change")),
            "buys": int(f(h.get("buy_tx_count_cur"))),
            "sells": int(f(h.get("sell_tx_count_cur"))),
        })

    if in_profit + in_loss:
        pr = in_profit / float(in_profit + in_loss)
        metrics.append(_metric("大户浮盈比例", "%.0f%%" % (pr * 100),
                               "bad" if pr > 0.8 else "good" if pr < 0.4 else "neutral"))
        if pr > 0.85:
            score -= 12
            signals.append(_sig("warn", "%.0f%% 大户处于浮盈" % (pr * 100),
                                "获利盘密集，随时可能兑现"))
        elif pr < 0.3:
            signals.append(_sig("info", "%.0f%% 大户浮亏套牢" % ((1 - pr) * 100),
                                "上方套牢盘构成阻力，但砸盘意愿低"))

    if netflow:
        metrics.append(_metric("Top100 净流入", usd(netflow),
                               "good" if netflow > 0 else "bad"))
        if netflow > 0:
            score += 8
            signals.append(_sig("good", "Top100 大户净流入 %s" % usd(netflow)))
        else:
            score -= 8
            signals.append(_sig("bad", "Top100 大户净流出 %s" % usd(abs(netflow))))

    composition = [
        {"key": "smart_degen", "label": "聪明钱", "count": smart, "tone": "good"},
        {"key": "renowned", "label": "知名钱包", "count": renowned, "tone": "good"},
        {"key": "bluechip_owner", "label": "蓝筹持有者", "count": bluechip, "tone": "good"},
        {"key": "following", "label": "我的关注", "count": following, "tone": "good"},
        {"key": "sniper", "label": "狙击手", "count": sniper, "tone": "warn"},
        {"key": "bundler", "label": "捆绑钱包", "count": bundler, "tone": "bad"},
        {"key": "dex_bot", "label": "机器人", "count": bot, "tone": "warn"},
        {"key": "fresh_wallet", "label": "新钱包", "count": fresh, "tone": "warn"},
        {"key": "insider", "label": "内部地址", "count": insider, "tone": "bad"},
        {"key": "dev", "label": "Dev", "count": devc, "tone": "neutral"},
    ]

    metrics.insert(0, _metric("聪明钱", str(smart), "good" if smart >= 5 else "warn"))
    metrics.insert(1, _metric("质量分", "%.0f : %.0f" % (quality, noise),
                              "good" if quality > noise else "bad"))

    score = clamp(score)
    if smart >= 10 and netflow >= 0:
        verdict = "聪明钱在场且未撤退"
    elif smart >= 3:
        verdict = "有少量聪明钱参与"
    elif bundler >= 500 or insider:
        verdict = "持有人结构以控盘/机器人为主"
    else:
        verdict = "缺少聪明钱背书，纯散户盘"

    return {"id": "smart_money", "title": "聪明钱 & 持有人结构", "score": round(score),
            "verdict": verdict, "signals": signals, "metrics": metrics,
            "data": {"composition": composition, "holders": top_rows,
                     "counts": {"smart": smart, "renowned": renowned,
                                "bluechip": bluechip, "sniper": sniper,
                                "bundler": bundler, "bot": bot, "fresh": fresh,
                                "insider": insider}}}


# ==========================================================================
# Skill 5 · X 叙事 & 讨论度
# ==========================================================================
def x_narrative(project, scan, search_res=None, web2_res=None, symbol=None, name=None,
                source_tweet=None):
    """X 叙事 & 讨论度。

    四路信息合流，任何一路失败都降级而不是报错：
      · source_tweet  行情源的 twitter 字段常直接指向"首发叙事推文"
      · project       项目方账号时间线
      · scan          打狗 KOL 池 + 自动发现名单里的提及
      · search_res    公开搜索引擎搜 CA/$符号 拿到的全网讨论
      · web2_res      推文外链里的 Web2 叙事源（小红书/微博/抖音/新闻…）

    两条硬规则：
      1. **只有 24 小时窗口内的提及参与计分**，更早的归到「历史提及」单独展示；
      2. 每条提及都必须有硬凭据（CA / $符号 / 名称+链上语境词），
         上游自己的喊单与广场提及计数一律不采信 —— 那是二手结论。
    """
    signals, metrics = [], []
    score = 35.0
    now = time.time()

    scan = scan or {}
    search_res = search_res or {}
    web2_res = web2_res or {}
    raw_mentions = scan.get("hits") or []              # 已按 24h 窗口过滤
    covered, total_kol = scan.get("covered", 0), scan.get("total", 0)
    raw_web = search_res.get("tweets") or []           # 同样只含窗口内
    historical = (scan.get("historical") or []) + (search_res.get("historical") or [])
    window_h = int((scan.get("window") or 86400) / 3600)

    # 计分口径区分「主动搜到的」和「扫时间线撞上的」：
    #   · 搜索结果里的 name 档是我们**拿这个币名去搜**才回来的 → 算数
    #   · 时间线扫描里的 context 档是**撞上的** → 只当疑似，不计分
    # 「utility + pancake」那类噪声出在后者，所以只掐后者。
    HARD = ("ca", "cashtag")
    hard = [m for m in (raw_mentions + raw_web) if m.get("match") in HARD]
    soft = [m for m in raw_mentions if m.get("match") == "context"]
    mentions = [m for m in raw_mentions if m.get("match") in HARD]
    web_tweets = [m for m in raw_web if m.get("match") in HARD + ("name",)]
    by_name = [m for m in raw_web if m.get("match") == "name"]

    # 打狗 KOL（链上验证过盈利的）vs 其它提及
    kol_hits = [m for m in mentions if m.get("kol")]
    other_hits = [m for m in mentions if not m.get("kol")]
    web_kol_hits = [t for t in web_tweets if t.get("kol")]

    texts = []
    if source_tweet:
        texts.append(source_tweet.get("text") or "")
    if project:
        texts += [t["text"] for t in (project.get("latest") or [])]
    texts += [m["text"] for m in mentions[:40]]
    texts += [t["text"] for t in web_tweets[:20]]
    for x in (name, symbol):
        if x:
            texts.append(x)

    # ---- 叙事源推 ----
    if source_tweet:
        eng = (source_tweet.get("likes", 0) + source_tweet.get("retweets", 0) * 2
               + source_tweet.get("replies", 0))
        signals.append(_sig("info", "叙事源推：@%s" % (source_tweet.get("handle") or "?"),
                            (source_tweet.get("text") or "")[:120]))
        if eng > 500:
            score += 12
            signals.append(_sig("good", "源推互动 %s" % "{:,}".format(eng)))
        elif eng < 30:
            score -= 6
            signals.append(_sig("warn", "源推互动仅 %d" % eng, "叙事没起来"))

    # ---- 项目方 ----
    if project:
        fol = project.get("followers") or 0
        metrics.append(_metric("项目方粉丝", "{:,}".format(fol),
                               "good" if fol > 20000 else "warn" if fol < 1000 else "neutral"))
        metrics.append(_metric("近 7 天发推", str(project.get("posts_7d") or 0),
                               "good" if (project.get("posts_7d") or 0) >= 3 else "warn"))
        if fol > 100000:
            score += 22
            signals.append(_sig("good", "项目方 %s 粉丝，量级罕见" % "{:,}".format(fol)))
        elif fol > 10000:
            score += 13
            signals.append(_sig("good", "项目方 %s 粉丝" % "{:,}".format(fol)))
        elif fol < 500:
            score -= 8
            signals.append(_sig("warn", "项目方仅 %d 粉丝" % fol, "冷启动阶段"))
        if project.get("partial"):
            signals.append(_sig("info", "项目方时间线不可读，仅拿到单条源推",
                                "该账号可能未开放嵌入，或正处于 X 限流冷却"))
        elif (project.get("posts_7d") or 0) == 0:
            score -= 10
            signals.append(_sig("bad", "项目方 7 天没发推", "运营停摆"))
        elif (project.get("posts_7d") or 0) >= 10:
            score += 7
            signals.append(_sig("good", "项目方 7 天发了 %d 条，运营活跃"
                                % project["posts_7d"]))
    else:
        score -= 6
        signals.append(_sig("warn", "没抓到项目方 X 账号",
                            "行情源的 twitter 字段可能指向一条推文而非账号主页"))

    # ---- 打狗 KOL（权重最高：链上实盘验证过的人在聊）----
    kol_all = {}
    for m in kol_hits + web_kol_hits:
        h = m.get("handle")
        if not h:
            continue
        e = kol_all.setdefault(h, {"handle": h, "author": m.get("author"),
                                   "avatar": m.get("avatar"), "count": 0,
                                   "engagement": 0, "hard": False, "evidence": None,
                                   "age_sec": None, "followers": m.get("followers", 0),
                                   "profit": (m.get("kol") or {}).get("profit", 0),
                                   "tags": (m.get("kol") or {}).get("tags", [])})
        e["count"] += 1
        e["engagement"] += m["likes"] + m["retweets"] * 2 + m["replies"]
        if m.get("match") in ("ca", "cashtag"):
            e["hard"] = True
        e["evidence"] = m.get("evidence") or e.get("evidence")
        e["age_sec"] = min(e.get("age_sec") or 1e12, m.get("age_sec") or 1e12)
    kol_list = sorted(kol_all.values(), key=lambda k: -k["profit"])
    kol_profit_sum = sum(k["profit"] for k in kol_list)

    metrics.insert(0, _metric("热点提及 %dh" % window_h,
                              "%d 条" % len(set(m["id"] for m in (mentions + web_tweets))),
                              "good" if hard else "warn" if soft else "bad"))
    metrics.append(_metric("硬凭据 / 名称命中", "%d / %d" % (len(hard), len(by_name)),
                           "good" if len(hard) >= 2 else "neutral",
                           "名称命中来自主动搜索，计分；时间线撞词不计分"))
    metrics.append(_metric("打狗 KOL 提及", str(len(kol_list)),
                           "good" if kol_list else "warn"))
    if kol_profit_sum:
        metrics.append(_metric("这些 KOL 累计盈利", usd(kol_profit_sum), "good"))

    kol_hard = [k for k in kol_list if k.get("hard")]
    if len(kol_list) >= 5:
        score += 30
        signals.append(_sig("good", "%d 个链上验证的打狗 KOL 在聊" % len(kol_list),
                            "他们累计已实现盈利 %s —— 这批人下场通常意味着有共识"
                            % usd(kol_profit_sum)))
    elif len(kol_list) >= 2:
        score += 20
        signals.append(_sig("good", "%d 个打狗 KOL 提及（%s）"
                            % (len(kol_list),
                               "、".join("@" + k["handle"] for k in kol_list[:3])),
                            "累计已实现盈利 %s" % usd(kol_profit_sum)))
    elif len(kol_list) == 1:
        k = kol_list[0]
        score += 10
        signals.append(_sig("good", "打狗 KOL @%s 提到了" % k["handle"],
                            "该地址已实现盈利 %s；单点热度容易熄火" % usd(k["profit"])))
    else:
        score -= 8
        signals.append(_sig("warn", "打狗 KOL 池里无人提及",
                            "已覆盖 %d/%d 个账号的时间线" % (covered, total_kol)))

    # ---- 全网讨论 ----
    state = search_res.get("state")
    web_eng = sum(t["likes"] + t["retweets"] * 2 + t["replies"] for t in web_tweets)
    if web_tweets:
        metrics.append(_metric("全网搜到讨论", str(len(web_tweets)), "good"))
        metrics.append(_metric("讨论总互动", "{:,}".format(web_eng), "neutral"))
        if len(web_tweets) >= 8:
            score += 16
            signals.append(_sig("good", "全网搜到 %d 条讨论，合计互动 %s"
                                % (len(web_tweets), "{:,}".format(web_eng)),
                                "叙事已经扩散到 KOL 池之外"))
        else:
            score += 8
            signals.append(_sig("good", "全网搜到 %d 条讨论" % len(web_tweets)))
        distinct = len({t.get("handle") for t in web_tweets if t.get("handle")})
        if distinct >= 6:
            score += 6
            signals.append(_sig("good", "%d 个不同账号在讨论" % distinct, "不是单点刷屏"))
        elif distinct == 1 and len(web_tweets) > 2:
            score -= 5
            signals.append(_sig("warn", "全部来自同一个账号", "疑似自导自演"))
        if search_res.get("rejected"):
            signals.append(_sig("info", "搜索结果里剔掉了 %d 条不相关的"
                                % search_res["rejected"],
                                "水化后用同一套强框定规则做了二次校验"))
    elif state in ("queued", "cooling"):
        signals.append(_sig("info", "全网搜索%s"
                            % ("排队中" if state == "queued" else "限流冷却中"),
                            "搜索引擎对脚本流量敏感，结果会在下次查询同一个 CA 时补上"))
    else:
        # 这里必须说清楚：X 的内容早就基本不在公开搜索索引里了（X 封爬虫），
        # 搜索引擎 0 命中**不能推断成没人聊**。实测同一个 CA 在 X 站内搜索
        # 有大量讨论，但 Bing / Brave / DDG / Yandex / Mojeek 全部 0 条。
        # 之前写「要么太新，要么确实没人聊」是误导，已改。
        signals.append(_sig("info", "搜索引擎没有这个 CA 的收录",
                            "X 对爬虫基本封闭，搜索引擎的 0 结果**推不出「没人聊」**——"
                            "要判断真实声量请直接在 X 站内搜索。本项只按已抓到的"
                            "证据打分，不因搜不到而扣分"))

    # ---- 其它提及 / 时效 ----
    if other_hits:
        metrics.append(_metric("名单内其它提及", str(len(other_hits)), "neutral"))

    all_hits = mentions + web_tweets
    fresh = [m for m in all_hits if m.get("heat") == "hot"]
    if fresh:
        score += 12
        signals.append(_sig("good", "近 6 小时有 %d 条新提及" % len(fresh), "热度在升温"))
    elif all_hits:
        newest = max((m.get("ts") or 0) for m in all_hits)
        if newest:
            signals.append(_sig("info", "最新一条提及在 %.1f 小时前"
                                % ((now - newest) / 3600)))
    # 叙事高峰经常落在窗口外（比如「牛来」那部电影是 47 小时前爆的）。
    # 计分照规矩只认窗口内，但必须把高峰点出来 —— 否则「热度已过」会误导成「从没热过」。
    peak = max(historical, key=lambda m: m.get("engagement",
                                               m["likes"] + m["retweets"] * 2), default=None)
    peak_eng = (peak.get("engagement") or (peak["likes"] + peak["retweets"] * 2)) \
        if peak else 0
    if peak and peak_eng >= 200:
        hrs = (now - (peak.get("ts") or now)) / 3600
        metrics.append(_metric("叙事高峰", "%s 互动 · %.0fh前" % ("{:,}".format(peak_eng), hrs),
                               "warn" if hrs > window_h else "good"))
        signals.append(_sig("info" if all_hits else "warn",
                            "叙事高峰在 %.0f 小时前（单条互动 %s，@%s）"
                            % (hrs, "{:,}".format(peak_eng), peak.get("handle") or "?"),
                            (peak.get("text") or "")[:100]))

    if not all_hits and historical:
        score -= 12
        newest_old = max((m.get("ts") or 0) for m in historical)
        signals.append(_sig("bad", "%d 小时内零提及" % window_h,
                            "有 %d 条历史讨论，最近一条在 %.1f 小时前 —— 按规矩不计分"
                            % (len(historical),
                               (now - newest_old) / 3600 if newest_old else 0)))
    elif historical:
        signals.append(_sig("info", "另有 %d 条历史提及（超出 %dh 窗口）" % (len(historical),
                                                                            window_h),
                            "已归档，不参与打分"))

    if soft:
        signals.append(_sig("info", "另有 %d 条疑似相关（只匹配到名称+语境词）" % len(soft),
                            "没贴 CA 也没带 $符号，可能只是同名词撞车 —— 已排除在计分外"))

    # ---- Web2 叙事源 ----
    w2_items = web2_res.get("items") or []
    if w2_items:
        plats = "、".join("%s×%d" % (p["platform"], p["count"])
                         for p in (web2_res.get("summary") or [])[:3])
        score += min(14, 6 + len(w2_items) * 2)
        top = w2_items[0]
        signals.append(_sig("good", "有 Web2 叙事背书：%s" % plats,
                            (top.get("title") or top.get("final_url") or top["url"])[:110]))
        metrics.append(_metric("Web2 叙事源", str(web2_res.get("total") or len(w2_items)),
                               "good"))
    else:
        signals.append(_sig("info", "没找到 Web2 叙事源",
                            "推文外链里没有小红书/微博/抖音/新闻这类站外内容"))

    narratives = []
    try:
        from x_social import classify_narrative
        narratives = classify_narrative(texts)
    except Exception:
        narratives = []
    if narratives:
        signals.append(_sig("info", "叙事归类：%s"
                            % " / ".join(n["label"] for n in narratives),
                            "命中关键词：%s" % ", ".join(narratives[0]["keywords"])))

    if total_kol and covered < total_kol:
        signals.append(_sig("info", "KOL 池覆盖 %d/%d" % (covered, total_kol),
                            "其余账号后台仍在预热，X 公开接口有 IP 限流"))

    score = clamp(score)
    if not all_hits and historical:
        verdict = ("叙事高峰已过（%.0fh 前互动 %s），%dh 窗口内无人再提"
                   % ((now - (peak.get("ts") or now)) / 3600,
                      "{:,}".format(peak_eng), window_h)) if peak_eng >= 200 \
            else "%dh 内无人提及，热度已过" % window_h
    elif len(kol_hard) >= 3 and (fresh or w2_items):
        verdict = "打狗 KOL 已下场，叙事在扩散"
    elif len(kol_list) >= 1 and w2_items:
        verdict = "有 Web2 叙事 + KOL 关注"
    elif w2_items:
        verdict = "有 Web2 叙事，但链上圈子还没跟"
    elif web_tweets or mentions:
        verdict = "有讨论但尚未破圈"
    elif project and (project.get("followers") or 0) > 10000:
        verdict = "项目方有基本盘，但 KOL 尚未跟进"
    else:
        verdict = "社媒声量微弱"

    return {"id": "x_narrative", "title": "X 叙事 & 讨论度", "score": round(score),
            "verdict": verdict, "signals": signals, "metrics": metrics,
            "data": {"project": project, "source_tweet": source_tweet,
                     "kol_mentions": (kol_hits + web_kol_hits)[:10],
                     "other_mentions": other_hits[:6],
                     "historical": historical[:8],
                     "suspect": soft[:6],
                     "window_hours": window_h,
                     "evidence": {"hard": len(hard), "soft": len(soft)},
                     "search": {"tweets": web_tweets[:10], "state": state,
                                "engine": search_res.get("engine"),
                                "age": search_res.get("age"),
                                "rejected": search_res.get("rejected", 0),
                                "found": search_res.get("found_ids", 0)},
                     "web2": web2_res,
                     "kols": kol_list[:12], "narratives": narratives,
                     "coverage": {"covered": covered, "total": total_kol,
                                  "pool_size": scan.get("pool_size", 0)},
                     "total_engagement": web_eng}}


# ==========================================================================
# Skill 6 · 催化剂（Binance Alpha 上所）
# ==========================================================================
def catalyst(alpha, header=None):
    """上币安 Alpha 是 BSC meme 最大的单一催化剂，而且**可以精确知道**——
    币安有公开的 Alpha 全量列表，带 contractAddress 和 listingTime。
    所以这一项不靠推文猜，是硬事实。

    alpha: binance_alpha.lookup(ca) 的结果，未上榜时为 None。

    这一项不进加权平均（否则 90% 的盘都是中性 50 分，白白稀释其他技能），
    而是产出一个 composite_adj，在加权之后作为**封顶的加减分**叠加。
    """
    signals, metrics = [], []
    header = header or {}

    if not alpha:
        return {"id": "catalyst", "title": "催化剂 · Binance Alpha", "score": 50,
                "verdict": "未上 Binance Alpha",
                "signals": [_sig("info", "不在 Binance Alpha 名单里",
                                 "上 Alpha 是 BSC meme 最强的单一催化剂；"
                                 "没上不等于不行，但少了这一层推力")],
                "metrics": [], "data": {"on_alpha": False, "composite_adj": 0}}

    score = 70.0
    adj = 0.0
    ago = alpha.get("listed_ago")
    hrs = (ago / 3600.0) if ago else None

    # ---- 下架三连：一票否决 ----
    if alpha.get("fully_delisted") or alpha.get("offline") or alpha.get("offsell"):
        which = [k for k in ("fully_delisted", "offline", "offsell") if alpha.get(k)]
        return {"id": "catalyst", "title": "催化剂 · Binance Alpha", "score": 5,
                "verdict": "已从 Alpha 下架/停售",
                "signals": [_sig("bad", "Binance Alpha 已下架或停售（%s）" % "/".join(which),
                                 "催化剂反转成利空，通常伴随流动性快速抽离")],
                "metrics": [_metric("Alpha 状态", "已下架", "bad")],
                "data": {"on_alpha": True, "delisted": True, "composite_adj": -30,
                         "alpha": alpha}}

    # ---- 上线新鲜度：这一项决定催化剂还有没有效 ----
    def ago_text(h):
        if h is None:
            return "时间未知"
        if h < 1:
            return "%d 分钟前" % max(1, int(h * 60))
        if h < 48:
            return "%.1f 小时前" % h
        return "%.1f 天前" % (h / 24)

    if hrs is None:
        signals.append(_sig("good", "在 Binance Alpha 名单内", "上线时间未提供"))
        adj += 2
    elif hrs < 2:
        score += 25
        adj += 14
        signals.append(_sig("good", "刚上 Binance Alpha —— %s" % ago_text(hrs),
                            "最强催化剂窗口，通常伴随放量和情绪高点"))
    elif hrs < 24:
        score += 18
        adj += 11
        signals.append(_sig("good", "%s 上的 Binance Alpha" % ago_text(hrs),
                            "催化剂仍在有效期内"))
    elif hrs < 72:
        score += 10
        adj += 7
        signals.append(_sig("good", "%s 上的 Binance Alpha" % ago_text(hrs)))
    elif hrs < 24 * 7:
        score += 4
        adj += 3
        signals.append(_sig("info", "%s 上的 Binance Alpha" % ago_text(hrs),
                           "上所行情大概率已消化"))
    else:
        adj += 1
        signals.append(_sig("info", "%s 上的 Binance Alpha" % ago_text(hrs),
                           "老 Alpha 标的，这一项已不构成催化"))

    # ---- 币安自己给的加成 ----
    if alpha.get("hot_tag"):
        score += 8
        signals.append(_sig("good", "带币安官方 Hot 标记", "会出现在 Alpha 热门位，自带流量"))
    if alpha.get("listing_cex"):
        score += 12
        adj += 3
        signals.append(_sig("good", "已上币安主站现货%s"
                            % ("（%s）" % alpha["cex_coin_name"]
                               if alpha.get("cex_coin_name") else ""),
                            "从 Alpha 毕业到主站，是更高一级的背书"))
    mul = f(alpha.get("mul_point"), 1)
    if mul > 1:
        score += 6
        signals.append(_sig("warn", "Alpha 积分 ×%.0f" % mul,
                            "刷积分动机强，成交量里含大量非自然交易"))
    if alpha.get("online_tge"):
        score += 4
        signals.append(_sig("good", "有 Alpha TGE"))
    if alpha.get("online_airdrop"):
        score += 4
        signals.append(_sig("good", "有 Alpha 空投活动", "空投领取方通常是即时抛压"))
    if alpha.get("bn_exclusive"):
        score += 5
        signals.append(_sig("good", "币安独家标的"))
    if not alpha.get("can_transfer"):
        signals.append(_sig("info", "Alpha 内代币不可转出",
                           "只能在币安体系内交易，链上盘口与币安盘口是割裂的"))

    # ---- 两边口径对照 ----
    bn_mc = f(alpha.get("bn_market_cap"))
    gm_mc = f(header.get("market_cap"))
    if bn_mc and gm_mc and min(bn_mc, gm_mc) > 0:
        gap = abs(bn_mc - gm_mc) / max(bn_mc, gm_mc)
        if gap > 0.25:
            signals.append(_sig("warn", "币安与链上市值口径差 %.0f%%" % (gap * 100),
                                "币安 %s vs 链上 %s，通常是流通量算法不同"
                                % (usd(bn_mc), usd(gm_mc))))

    metrics = [
        _metric("上线时间", ago_text(hrs),
                "good" if (hrs is not None and hrs < 24) else "neutral"),
        _metric("Alpha ID", str(alpha.get("alpha_id") or "—"), "neutral"),
        _metric("币安评分", str(alpha.get("score") or "—"), "neutral"),
        _metric("币安 24h 量", usd(alpha.get("bn_volume_24h")), "neutral"),
        _metric("币安 24h 笔数", "{:,}".format(int(f(alpha.get("bn_trades_24h")))),
                "neutral"),
        _metric("币安 24h 涨跌", "%+.1f%%" % (f(alpha.get("bn_change_24h")) * 100),
                "good" if f(alpha.get("bn_change_24h")) >= 0 else "bad"),
    ]
    if alpha.get("hot_tag"):
        metrics.insert(1, _metric("官方标记", "HOT", "good"))

    score = clamp(score)
    adj = max(-30.0, min(16.0, adj))

    if hrs is not None and hrs < 24:
        verdict = "%s 上 Alpha，催化剂在有效期" % ago_text(hrs)
    elif alpha.get("listing_cex"):
        verdict = "已从 Alpha 毕业到主站现货"
    elif hrs is not None and hrs >= 24 * 7:
        verdict = "老 Alpha 标的，上所行情已消化"
    else:
        verdict = "在 Binance Alpha 名单内"

    return {"id": "catalyst", "title": "催化剂 · Binance Alpha", "score": round(score),
            "verdict": verdict, "signals": signals, "metrics": metrics,
            "data": {"on_alpha": True, "delisted": False,
                     "composite_adj": round(adj, 1), "alpha": alpha}}


# ==========================================================================
# 综合
# ==========================================================================
WEIGHTS = {"ca_audit": 0.34, "early_buyers": 0.19, "smart_money": 0.22,
           "kline": 0.15, "x_narrative": 0.10}


def composite(skill_results, catalyst_result=None):
    """加权合成。催化剂不进加权平均，而是作为封顶加减分叠加在之后——
    因为大部分盘都没上 Alpha，把它算进平均只会稀释真正有区分度的技能。"""
    by_id = {s["id"]: s for s in skill_results if s}
    total_w = 0.0
    acc = 0.0
    for sid, w in WEIGHTS.items():
        s = by_id.get(sid)
        if not s:
            continue
        acc += s["score"] * w
        total_w += w
    score = (acc / total_w) if total_w else 0

    adj = 0.0
    if catalyst_result:
        adj = f((catalyst_result.get("data") or {}).get("composite_adj"))
        score = clamp(score + adj)

    audit = by_id.get("ca_audit")
    if audit and audit["score"] <= 5:
        score = min(score, 8)  # 蜜罐一票否决
    cat_data = (catalyst_result or {}).get("data") or {}
    if cat_data.get("delisted"):
        score = min(score, 20)  # Alpha 下架，催化剂反转

    bad = sum(1 for s in skill_results if s for g in s["signals"] if g["level"] == "bad")
    warn = sum(1 for s in skill_results if s for g in s["signals"] if g["level"] == "warn")

    if score >= 75:
        action, tone = "值得重点关注", "good"
    elif score >= 60:
        action, tone = "可小仓位试单", "good"
    elif score >= 45:
        action, tone = "观察为主，等待更明确信号", "warn"
    elif score >= 30:
        action, tone = "风险偏高，非博弈型选手勿碰", "warn"
    else:
        action, tone = "建议规避", "bad"

    return {"score": round(score), "grade": grade(score), "action": action,
            "tone": tone, "bad_count": bad, "warn_count": warn,
            "catalyst_adj": round(adj, 1),
            "on_alpha": bool(cat_data.get("on_alpha"))}
