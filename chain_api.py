# free signals: https://194-242-56-10.sslip.io/m/gh
"""链上行情数据层 —— 零依赖，只用标准库。

数据来自 gmgn.ai 的公开行情接口（全部在真机上抓包 + curl 验证过，无需登录）。
上游域名收在 BASE 一个常量里，换数据源只动这一处。
统一走 TTL 内存缓存，避免高频对话时把同一个 CA 打爆。
"""
from __future__ import annotations

import gzip
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib

import netguard as NG

# 上游行情源。换源只改这一行 + 下面各函数的 path。
BASE = os.environ.get("MEMEX_AGENT_DATA_BASE", "https://gmgn.ai")
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
CLIENT_ID = os.environ.get("MEMEX_AGENT_CLIENT_ID", "gmgn_web_20260816-3390-f1ac972")
APP_VER = "20260816-3390-f1ac972"
DEVICE_ID = str(uuid.uuid4())

COMMON_PARAMS = {
    "device_id": DEVICE_ID,
    "client_id": CLIENT_ID,
    "from_app": "gmgn",
    "app_ver": APP_VER,
    "tz_name": "Asia/Shanghai",
    "tz_offset": "28800",
    "app_lang": "zh-CN",
    "os": "web",
}

DEFAULT_CHAIN = "bsc"


class DataError(Exception):
    pass


def _ca(ca, chain):
    """拼进上游 path 之前一律校验 —— 地址来自用户输入，
    形如 `x?admin=1&` 或 `../../` 能改写目标 URL。"""
    try:
        return NG.check_address(ca), NG.check_chain(chain)
    except NG.UnsafeTarget as exc:
        raise DataError(str(exc))


# --------------------------------------------------------------------------
# TTL 缓存
# --------------------------------------------------------------------------
class _Cache:
    def __init__(self):
        self._d = {}
        self._lock = threading.Lock()

    def get(self, key):
        with self._lock:
            hit = self._d.get(key)
        if not hit:
            return None
        expires, value = hit
        if time.time() > expires:
            with self._lock:
                self._d.pop(key, None)
            return None
        return value

    def put(self, key, value, ttl):
        with self._lock:
            self._d[key] = (time.time() + ttl, value)

    def purge(self):
        now = time.time()
        with self._lock:
            for k in [k for k, (exp, _) in self._d.items() if exp < now]:
                self._d.pop(k, None)


_cache = _Cache()


def _decode(resp) -> bytes:
    raw = resp.read()
    enc = (resp.headers.get("Content-Encoding") or "").lower()
    if enc == "gzip":
        return gzip.decompress(raw)
    if enc == "deflate":
        return zlib.decompress(raw, -zlib.MAX_WBITS)
    return raw


def _request(method, path, params=None, payload=None, timeout=20):
    qs = dict(COMMON_PARAMS)
    if params:
        for k, v in params.items():
            if v is not None:
                qs[k] = v
    url = "%s/%s?%s" % (BASE, path.lstrip("/"), urllib.parse.urlencode(qs, doseq=True))
    headers = {
        "User-Agent": UA,
        "accept": "application/json, text/plain, */*",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        "accept-encoding": "gzip, deflate",
        "referer": BASE + "/",
        "origin": BASE,
    }
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["content-type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            text = _decode(resp).decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        raise DataError("HTTP %s @ %s" % (exc.code, path))
    except Exception as exc:  # 网络层
        raise DataError("%s @ %s" % (exc, path))

    try:
        doc = json.loads(text)
    except ValueError:
        raise DataError("非 JSON 响应 @ %s" % path)

    if isinstance(doc, dict) and doc.get("code") not in (0, None):
        raise DataError(doc.get("msg") or doc.get("message") or "code=%s" % doc.get("code"))
    return doc.get("data") if isinstance(doc, dict) else doc


def _cached(key, ttl, fn):
    hit = _cache.get(key)
    if hit is not None:
        return hit
    value = fn()
    _cache.put(key, value, ttl)
    return value


# --------------------------------------------------------------------------
# 榜单 / 热门
# --------------------------------------------------------------------------
def trending(timeframe="1h", limit=50, orderby="swaps", chain=DEFAULT_CHAIN):
    """热门榜。timeframe: 1m/5m/1h/6h/24h"""
    key = ("trending", chain, timeframe, limit, orderby)
    return _cached(key, 20, lambda: _request(
        "GET",
        "defi/quotation/v1/rank/%s/swaps/%s" % (NG.check_chain(chain),
                                        NG.safe_segment(timeframe, "周期")),
        {"orderby": orderby, "direction": "desc", "limit": limit},
    ) or {}).get("rank", [])


def smart_money_rank(period="7d", tag="smart_degen", limit=30, chain=DEFAULT_CHAIN):
    """聪明钱钱包榜。period: 1d/7d/30d；tag: smart_degen/pump_smart/renowned/..."""
    key = ("smrank", chain, period, tag, limit)
    data = _cached(key, 120, lambda: _request(
        "GET",
        "defi/quotation/v1/rank/%s/wallets/%s" % (NG.check_chain(chain),
                                          NG.safe_segment(period, "周期")),
        {"tag": tag, "orderby": "pnl_" + period, "direction": "desc", "limit": limit},
    ) or {})
    return data.get("rank", [])


def wallet_rank_rows(period="7d", tag="all", limit=100, chain=DEFAULT_CHAIN):
    """盈利钱包榜的**原始行** —— 每行自带全套周期数据。

    和 smart_money_rank() 的区别：那个是给「聪明钱榜」卡片用的、只挑了几个字段；
    这个原样返回，因为钱包画像要用到 winrate_/pnl_/buy_/sell_/avg_holding_period_/
    盈亏分布直方图/daily_profit_ 这一整套。

    实测限制（写在这里省得后人再踩）：
      · tag 只有 smart_degen / kol / renowned / launchpad_smart 真正生效，
        传 fomo / axiom / gmgn 或任何不存在的值都等同于 all（静默忽略）
      · orderby 同样被忽略
      · limit 封顶 100
    单钱包接口 wallet_stat() 的周期字段实测**全是 0**（多半要登录态），
    所以周期数据只能从这里拿。
    """
    key = ("wrank", chain, period, tag, limit)
    return _cached(key, 300, lambda: _request(
        "GET",
        "defi/quotation/v1/rank/%s/wallets/%s" % (NG.check_chain(chain),
                                                  NG.safe_segment(period, "周期")),
        {"tag": tag, "orderby": "pnl_" + period, "direction": "desc", "limit": limit},
    ) or {}).get("rank", []) or []


# --------------------------------------------------------------------------
# 代币维度
# --------------------------------------------------------------------------
def token_info(ca, chain=DEFAULT_CHAIN):
    """基础信息 + 池子 + dev 画像 + 多周期价格/成交量。"""
    ca, chain = _ca(ca, chain)
    key = ("tinfo", chain, ca.lower())

    def fetch():
        rows = _request(
            "POST",
            "api/v1/mutil_window_token_info",
            payload={"chain": chain, "addresses": [ca]},
        ) or []
        return rows[0] if rows else {}

    return _cached(key, 10, fetch)


def token_stat(ca, chain=DEFAULT_CHAIN):
    """老鼠仓 / 捆绑 / 狙击 / 新钱包 / 前十占比 等风险统计。"""
    ca, chain = _ca(ca, chain)
    key = ("tstat", chain, ca.lower())
    return _cached(key, 30, lambda: _request(
        "GET", "api/v1/token_stat/%s/%s" % (chain, ca)) or {})


def holder_stat(ca, chain=DEFAULT_CHAIN):
    """持有人构成：聪明钱 / 知名钱包 / 蓝筹 / 新钱包 / 机器人 / 捆绑 / 狙击。"""
    ca, chain = _ca(ca, chain)
    key = ("hstat", chain, ca.lower())
    return _cached(key, 30, lambda: _request(
        "GET", "vas/api/v1/token_holder_stat/%s/%s" % (chain, ca)) or {})


def top_buyers(ca, chain=DEFAULT_CHAIN):
    """前排地址（前 70 个买入者）现状 + 标签。"""
    ca, chain = _ca(ca, chain)
    key = ("tbuy", chain, ca.lower())
    data = _cached(key, 30, lambda: _request(
        "GET", "defi/quotation/v1/tokens/top_buyers/%s/%s" % (chain, ca)) or {})
    return data.get("holders", {})


def token_holders(ca, limit=100, chain=DEFAULT_CHAIN):
    """持仓大户明细（含成本、已实现/未实现盈亏、净流）。"""
    ca, chain = _ca(ca, chain)
    key = ("thold", chain, ca.lower(), limit)
    data = _cached(key, 30, lambda: _request(
        "GET",
        "vas/api/v1/token_holders/%s/%s" % (chain, ca),
        {"limit": limit, "orderby": "amount_percentage", "direction": "desc"},
    ) or {})
    return data.get("list", [])


def candles(ca, resolution="15m", limit=300, chain=DEFAULT_CHAIN, by="mcap"):
    """K 线。by=mcap 取市值 K 线（meme 惯例），失败回落到价格 K 线。"""
    ca, chain = _ca(ca, chain)
    key = ("kline", chain, ca.lower(), resolution, limit, by)

    def fetch():
        now_ms = int(time.time() * 1000)
        params = {"resolution": resolution, "from": 0, "to": now_ms, "limit": limit}
        if by == "mcap":
            try:
                p = dict(params)
                p["pool_type"] = "tpool"
                data = _request("GET", "api/v1/token_mcap_candles/%s/%s" % (chain, ca), p)
                rows = (data or {}).get("list") or []
                if rows:
                    return {"unit": "mcap", "list": rows}
            except DataError:
                pass
        data = _request("GET", "api/v1/token_candles/%s/%s" % (chain, ca), params)
        return {"unit": "price", "list": (data or {}).get("list") or []}

    return _cached(key, 15, fetch)


def trades(ca, limit=50, maker="", chain=DEFAULT_CHAIN):
    """实时成交流水。"""
    ca, chain = _ca(ca, chain)
    key = ("trades", chain, ca.lower(), limit, maker)
    data = _cached(key, 8, lambda: _request(
        "GET",
        "vas/api/mul-region/token_trades_v2/%s/%s" % (chain, ca),
        {"limit": limit, "maker": maker},
    ) or {})
    return data.get("history", [])


def token_security(ca, chain=DEFAULT_CHAIN):
    ca, chain = _ca(ca, chain)
    key = ("sec", chain, ca.lower())
    try:
        return _cached(key, 300, lambda: _request(
            "GET", "defi/quotation/v1/tokens/security/%s/%s" % (chain, ca)) or {})
    except DataError:
        return {}


# --------------------------------------------------------------------------
# 钱包维度
# --------------------------------------------------------------------------
def wallet_stat(address, period="7d", chain=DEFAULT_CHAIN):
    address, chain = _ca(address, chain)
    key = ("wstat", chain, address.lower(), period)
    return _cached(key, 60, lambda: _request(
        "GET", "api/v1/wallet_stat/%s/%s/%s" % (chain, address,
                                 NG.safe_segment(period, "周期"))) or {})


def wallet_holdings(address, limit=30, chain=DEFAULT_CHAIN):
    """持仓明细。注意 api/v1/wallet_holdings 需要登录态（401），这里走公开的
    quotation 路径；实测 BSC 在未登录时返回空数组，所以调用方要能接受空结果。"""
    address, chain = _ca(address, chain)
    key = ("whold", chain, address.lower(), limit)
    try:
        data = _cached(key, 60, lambda: _request(
            "GET",
            "defi/quotation/v1/wallet/%s/holdings/%s" % (chain, address),
            {"limit": limit, "orderby": "last_active_timestamp", "direction": "desc",
             "showsmall": "true", "sellout": "true"},
        ) or {})
        return data.get("holdings", [])
    except DataError:
        return []


# --------------------------------------------------------------------------
# 工具
# --------------------------------------------------------------------------
def search_by_symbol(symbol, chain=DEFAULT_CHAIN, timeframe="24h"):
    """上游没有公开 search 端点，用热门榜做符号模糊匹配兜底。"""
    sym = symbol.lstrip("$").lower()
    out = []
    for tf in (timeframe, "1h", "6h"):
        for row in trending(tf, limit=100, chain=chain):
            name = (row.get("symbol") or "").lower()
            if sym and (sym == name or sym in name):
                if row["address"] not in [o["address"] for o in out]:
                    out.append(row)
        if out:
            break
    return out
