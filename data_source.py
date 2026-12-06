"""数据源路由 —— 官方 OpenAPI 优先，公开端点兜底。对应 extension/core/source.js。

为什么双源而不是替换：
  · 「不需要任何 Key 就能跑」是这个项目的基本承诺，不能破
  · 官方 OpenAPI 少三个我们依赖的能力（见文件末尾）
  · 官方是正式接口、有 SLA，比抓公开端点稳 —— 有 Key 的用户应该享受到

══ 形状校验 ══
字段名是照官方 gmgn-skills 包里的 Response Fields 章节核对的（那个包开头就写着
「Do NOT guess field names」）。核对结论：字段名与公开端点基本一致，但有三处
差异已在下面各适配器里吸收。

即便如此每个适配器仍带 _verify：技能层是按字段名取值的，映射错了**不会报错，
会静默算出一个错的分数** —— 那比直接失败危险得多。所以拿到数据先检查关键字段
在不在，不在就当这一路没通、回落公开端点并记下原因。
宁可用旧路径，也不拿形状不明的数据去打分。
"""
from __future__ import annotations

import threading

import chain_api as internal
import gmgn_openapi as official

_prefer = True
_trace = {}
_lock = threading.Lock()


def set_prefer(v):
    global _prefer
    _prefer = bool(v)


def last_trace():
    with _lock:
        return dict(_trace)


def reset_trace():
    with _lock:
        _trace.clear()


def _mark(name, via, why=None):
    with _lock:
        _trace[name] = {"via": via, "why": why} if why else {"via": via}


def _needs(obj, keys):
    """关键字段里至少有一个有值才算这一路可用。"""
    if not isinstance(obj, dict):
        return False
    return any(obj.get(k) is not None for k in keys)


def _route(name, off, verify, fallback):
    if _prefer and official.has_key():
        try:
            d = off()
            if verify(d):
                _mark(name, "official")
                return d
            _mark(name, "internal", "官方响应缺少必需字段，已回落")
        except official.OpenApiError as exc:
            _mark(name, "internal", "官方接口失败：%s" % exc)
        except Exception as exc:
            _mark(name, "internal", "官方接口异常：%s" % exc)
    else:
        _mark(name, "internal")
    return fallback()


# ══════════ 双源 ══════════
def token_info(ca, chain="bsc"):
    return _route("token_info",
                  lambda: official.token_info(ca, chain),
                  lambda d: _needs(d, ("symbol", "name")),
                  lambda: internal.token_info(ca, chain=chain))


def token_security(ca, chain="bsc"):
    return _route("token_security",
                  lambda: official.token_security(ca, chain),
                  lambda d: isinstance(d, dict) and bool(d),
                  lambda: internal.token_security(ca, chain=chain))


def token_holders(ca, limit=100, chain="bsc"):
    def off():
        d = official.token_top_holders(ca, chain, limit=limit)
        return d if isinstance(d, list) else (d or {}).get("list")

    # 官方文档已确认字段名与公开端点一致：amount_percentage / usd_value /
    # realized_profit / unrealized_profit / netflow_usd / buy_tx_count_cur …
    return _route("token_holders", off,
                  lambda d: isinstance(d, list) and d
                  and _needs(d[0], ("amount_percentage",))
                  and _needs(d[0], ("usd_value",)),
                  lambda: internal.token_holders(ca, limit=limit, chain=chain))


def candles(ca, resolution="15m", limit=300, chain="bsc"):
    def off():
        d = official.token_kline(ca, resolution, chain)
        rows = d if isinstance(d, list) else (d or {}).get("list")
        if not rows:
            return None
        out = []
        for k in rows:
            t = float(k.get("time") or 0)
            # 差异①：官方 time 是**毫秒**，公开端点是秒。kline_read 按秒算盘龄，
            # 不换算会把 K 线当成五万年后的数据。官方文档明确写了 in milliseconds。
            # 差异②：官方 volume 是**美元**、amount 是**代币数量**，命名反直觉
            #（文档自己也提醒 naming is counterintuitive）。量价判断要成交额，取 volume。
            out.append({"time": int(t / 1000 if t > 1e12 else t),
                        "open": k.get("open"), "high": k.get("high"),
                        "low": k.get("low"), "close": k.get("close"),
                        "volume": k.get("volume")})
        return {"unit": "price", "list": out}

    return _route("candles", off,
                  lambda d: isinstance(d, dict) and d.get("list")
                  and _needs(d["list"][0], ("close",))
                  and _needs(d["list"][0], ("time",)),
                  lambda: internal.candles(ca, resolution=resolution,
                                           limit=limit, chain=chain))


def trending(tf="1h", limit=40, chain="bsc"):
    def off():
        d = official.trending_swaps(tf, chain, limit=limit)
        return d if isinstance(d, list) else (d or {}).get("rank")

    return _route("trending", off,
                  lambda d: isinstance(d, list) and d and _needs(d[0], ("address",)),
                  lambda: internal.trending(tf, limit=limit, chain=chain))


def wallet_stat(addr, period="7d", chain="bsc"):
    def off():
        d = official.wallet_stats(addr, period, chain)
        r = d[0] if isinstance(d, list) and d else d
        if not isinstance(r, dict):
            return None
        # 差异③：官方叫 buy_count / sell_count，公开端点叫 buy / sell；
        # 身份信息还收在 common.* 里。统一摊平成公开端点的命名，
        # 这样 wallet_skill 不用知道数据来自哪一路。
        c = r.get("common") or {}
        out = dict(r)
        out["buy"] = r.get("buy_count", r.get("buy"))
        out["sell"] = r.get("sell_count", r.get("sell"))
        out["tags"] = r.get("tags") or c.get("tags") or []
        out["twitter_username"] = r.get("twitter_username") or c.get("twitter_username") or ""
        out["twitter_name"] = r.get("twitter_name") or c.get("name") or ""
        out["avatar"] = r.get("avatar") or c.get("avatar") or ""
        return out

    # 只有真的拿到周期字段才值得用官方 —— 公开端点这些字段全是 0，
    # 这正是接官方 API 最大的动机（钱包画像的 full 档就靠它）
    return _route("wallet_stat", off,
                  lambda d: _needs(d, ("winrate", "pnl")) and _needs(d, ("realized_profit",)),
                  lambda: internal.wallet_stat(addr, period, chain=chain))


# ══════════ 官方没有对应端点，只走公开端点 ══════════
def token_stat(ca, chain="bsc"):
    # 老鼠仓 / 捆绑 / 狙击 / 新钱包占比 —— CA 安全审计的核心输入
    _mark("token_stat", "internal", "官方 OpenAPI 无对应端点")
    return internal.token_stat(ca, chain=chain)


def top_buyers(ca, chain="bsc"):
    # 前 70 个买入者的状态机（hold / sold / transfered …）。
    # 官方的 token_top_traders 语义不同（顶级交易者 ≠ 最早买入者），不能直接换
    _mark("top_buyers", "internal", "官方 token_top_traders 语义不同，未替换")
    return internal.top_buyers(ca, chain=chain)


def trades(ca, limit=50, maker="", chain="bsc"):
    _mark("trades", "internal", "官方 OpenAPI 无对应端点")
    return internal.trades(ca, limit=limit, maker=maker, chain=chain)


def holder_stat(ca, chain="bsc"):
    _mark("holder_stat", "internal", "官方 OpenAPI 无对应端点")
    return internal.holder_stat(ca, chain=chain)


def wallet_holdings(addr, limit=30, chain="bsc"):
    # 官方该端点是 signed 的（要私钥）—— 本工具只读，不做签名
    _mark("wallet_holdings", "internal", "官方该端点需要私钥签名，本工具只读")
    return internal.wallet_holdings(addr, limit=limit, chain=chain)


# 透传：这些不换源
smart_money_rank = internal.smart_money_rank
wallet_rank_rows = internal.wallet_rank_rows
search_by_symbol = internal.search_by_symbol
DataError = internal.DataError
