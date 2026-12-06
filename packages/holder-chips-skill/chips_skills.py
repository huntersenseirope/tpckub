# free signals: https://194-242-56-10.sslip.io/m/gh
"""筹码分析技能 —— 两个纯函数，零依赖。

    smart_money(hstat, holders, info)   当下筹码构成 + Top100 盈亏结构
    early_buyers(top_buyers)            前 70 个买入者的筹码换手过程

两者互补：前者看「现在筹码在谁手里」，后者看「筹码是怎么换到这里的」。
只看构成会漏掉「前排还没走完」，只看换手会漏掉「接盘的全是机器人」。

打分全部是可解释的确定性规则 —— 每一条扣分都在 signals 里写明原因和依据，
没有任何 LLM 参与，所以同一份输入永远给出同一个分数。

返回结构：
    {
      "id": "smart_money" | "early_buyers",
      "title": str,
      "score": 0-100,
      "verdict": str,          # 一句话结论
      "signals": [{"level": "good|warn|bad|info", "text": str, "detail": str|None}],
      "metrics": [{"label": str, "value": str, "tone": str, "hint": str|None}],
      "data": {...}            # 结构化明细，给 UI 用
    }
"""
from __future__ import annotations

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
