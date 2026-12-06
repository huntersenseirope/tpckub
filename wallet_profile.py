# free signals: https://194-242-56-10.sslip.io/m/gh
"""钱包画像数据层。

上游把钱包数据分在两个地方，能拿到什么差别很大：

    rank_rows()   榜单行 —— **自带全套周期数据**：胜率、盈亏倍数、买卖笔数、
                  平均持仓周期、盈亏分布直方图、每日盈亏序列、成交额…
                  但只覆盖榜上那几百个地址。
    wallet_stat() 任意地址都能查 —— 但实测周期字段**全是 0**（多半要登录态），
                  只有终身口径可用：累计已实现盈利、累计成交额、余额、
                  初始资金来源、身份标签、绑定的 X 账号。

所以这里的做法是：先把榜拉下来建索引（12 个组合 × 100，去重约 350+ 个地址），
命中就走「完整档」，没命中就用 wallet_stat 走「简档」并明确标出来 ——
而不是假装两者一样。
"""
from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor

import chain_api as chain

# 实测只有这几个 tag 真正生效；fomo / axiom / gmgn / padre 传了等同于 all（被忽略）。
# 所以覆盖面靠 all + 这三个专榜的并集来堆，而不是按平台分别拉。
TAGS = ("all", "smart_degen", "kol", "launchpad_smart")
PERIODS = ("1d", "7d", "30d")
INDEX_TTL = 600

# 交易终端标签。这些只说明「在哪儿下单」，不说明水平高低 —— 展示，不计分。
PLATFORM_TAGS = {"gmgn": "GMGN", "fomo": "Fomo", "axiom": "Axiom", "padre": "Padre",
                 "bullx": "BullX", "photon": "Photon", "trojan": "Trojan"}
# 身份背书
IDENTITY_TAGS = {"smart_degen": "聪明钱", "kol": "KOL", "renowned": "知名钱包",
                 "bluechip_owner": "蓝筹持有者", "app_smart_money": "应用层聪明钱",
                 "launchpad_smart": "打新聪明钱", "top_followed": "高关注",
                 "top_dev": "知名 Dev"}
# 风险
RISK_TAGS = {"wash_trader": "对敲刷量", "sandwich_bot": "三明治机器人",
             "arbitrager": "套利机器人", "fresh_wallet": "新钱包",
             "top_renamed": "频繁改名", "transfer_in": "转入建仓"}

_idx = {"at": 0, "rows": {}}
_lock = threading.Lock()


def build_index(force=False):
    """拉齐 TAGS × PERIODS 建地址索引。返回 {addr_lower: {period: row}}。"""
    with _lock:
        if not force and _idx["rows"] and time.time() - _idx["at"] < INDEX_TTL:
            return _idx["rows"]

    combos = [(t, p) for t in TAGS for p in PERIODS]

    def pull(c):
        tag, period = c
        try:
            return period, chain.wallet_rank_rows(period, tag, 100)
        except chain.DataError:
            return period, []

    out = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        for period, rows in pool.map(pull, combos):
            for r in rows:
                a = (r.get("address") or "").lower()
                if a:
                    out.setdefault(a, {})[period] = r
    with _lock:
        if out:
            _idx.update({"at": time.time(), "rows": out})
    return _idx["rows"]


def _num(x, d=0.0):
    try:
        v = float(x)
        return v if v == v and v not in (float("inf"), float("-inf")) else d
    except (TypeError, ValueError):
        return d


def profile(addr, chain_name="bsc"):
    """合并两路数据成一份画像。

    返回 dict，关键字段：
      tier          "full" 有周期数据 ／ "lite" 只有终身口径
      periods       {"1d"/"7d"/"30d": {...归一化后的周期指标}}
      lifetime      终身口径
      tags/platform/identity/risk
    """
    a = (addr or "").strip()
    chain._ca(a, chain_name)              # 非法地址提前抛
    low = a.lower()

    idx = build_index()
    hit = idx.get(low) or {}
    stat = {}
    try:
        stat = chain.wallet_stat(a, "7d", chain_name) or {}
    except chain.DataError:
        pass

    any_row = next(iter(hit.values()), {}) if hit else {}
    tags = list(dict.fromkeys((any_row.get("tags") or []) + (stat.get("tags") or [])))

    periods = {}
    for pd, r in hit.items():
        sfx = "_" + pd
        periods[pd] = {
            "pnl": _num(r.get("pnl" + sfx)),
            "realized_profit": _num(r.get("realized_profit" + sfx)),
            "winrate": _num(r.get("winrate" + sfx)),
            "buy": int(_num(r.get("buy" + sfx))),
            "sell": int(_num(r.get("sell" + sfx))),
            "txs": int(_num(r.get("txs" + sfx))),
            "volume": _num(r.get("volume" + sfx)),
            "avg_cost": _num(r.get("avg_cost" + sfx)),
            "avg_holding_period": _num(r.get("avg_holding_period" + sfx)),
            "net_inflow": _num(r.get("net_inflow" + sfx)),
            # 盈亏分布直方图：亏>50% / 亏0~50% / 赚<2x / 2~5x / >5x
            "dist": {
                "lt_minus_half": int(_num(r.get("pnl_lt_minus_dot5_num" + sfx))),
                "minus_half_to_0": int(_num(r.get("pnl_minus_dot5_0x_num" + sfx))),
                "lt_2x": int(_num(r.get("pnl_lt_2x_num" + sfx))),
                "x2_5": int(_num(r.get("pnl_2x_5x_num" + sfx))),
                "gt_5x": int(_num(r.get("pnl_gt_5x_num" + sfx))),
            },
            "daily_profit": [
                {"ts": int(_num(d.get("timestamp"))), "profit": _num(d.get("profit"))}
                for d in (r.get("daily_profit" + sfx) or [])
            ],
        }

    return {
        "address": a,
        "tier": "full" if periods else "lite",
        "periods": periods,
        "lifetime": {
            "realized_profit": _num(stat.get("realized_profit")),
            "total_profit": _num(stat.get("total_profit")),
            "total_volume": _num(stat.get("total_volume")),
            "balance": _num(stat.get("balance")),
            "fund_from": stat.get("fund_from") or "",
            "fund_from_ts": int(_num(stat.get("fund_from_ts"))),
            "last_active": int(_num(stat.get("last_active_timestamp"))),
            "is_contract": bool(stat.get("is_contract")),
            "creator_created_count": int(_num(stat.get("creator_created_count"))),
        },
        "tags": tags,
        "platform": [PLATFORM_TAGS[t] for t in tags if t in PLATFORM_TAGS],
        "identity": [IDENTITY_TAGS[t] for t in tags if t in IDENTITY_TAGS],
        "risk": [RISK_TAGS[t] for t in tags if t in RISK_TAGS],
        "twitter": {
            "handle": stat.get("twitter_username") or any_row.get("twitter_username") or "",
            "name": stat.get("twitter_name") or any_row.get("twitter_name") or "",
            "fans": int(_num(stat.get("twitter_fans_num"))),
            "bound": bool(stat.get("twitter_bind")),
        },
    }


def index_status():
    idx = build_index()
    from collections import Counter
    c = Counter()
    for rows in idx.values():
        for r in rows.values():
            c.update(r.get("tags") or [])
            break
    return {"wallets": len(idx), "age": int(time.time() - _idx["at"]),
            "platforms": {PLATFORM_TAGS[k]: v for k, v in c.items() if k in PLATFORM_TAGS}}
