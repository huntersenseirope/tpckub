# 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
"""链上数据层（精简版）—— 只保留筹码分析要用的 4 个端点。零依赖，标准库。

数据来自 gmgn.ai 的公开行情接口，无需登录、无需 API Key。
换数据源只动 BASE 一个常量。
"""
from __future__ import annotations

import gzip
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib

BASE = os.environ.get("CHIPS_DATA_BASE", "https://gmgn.ai")
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")

# 这几个是上游前端自带的埋点字段，实测**不校验**（伪造成 deadbeef 也返回 200），
# 带上只是为了长得像正常浏览器请求。
COMMON = {
    "device_id": str(uuid.uuid4()), "client_id": "gmgn_web_20260816-3390-f1ac972",
    "from_app": "gmgn", "app_ver": "20260816-3390-f1ac972",
    "tz_name": "Asia/Shanghai", "tz_offset": "28800", "app_lang": "zh-CN", "os": "web",
}
DEFAULT_CHAIN = "bsc"
ADDR_RE = re.compile(r"^0x[a-fA-F0-9]{40}$")
CHAIN_RE = re.compile(r"^[a-z0-9]{1,16}$")


class DataError(Exception):
    pass


def _ca(ca, chain):
    """地址要拼进 URL path，来自用户输入 —— 形如 `x?admin=1&` 或 `../../`
    能改写目标 URL，所以拼之前一律严格校验。"""
    ca = str(ca or "").strip()
    if not ADDR_RE.match(ca):
        raise DataError("非法合约地址：%r" % ca[:64])
    if not CHAIN_RE.match(str(chain or "")):
        raise DataError("非法链名：%r" % str(chain)[:32])
    return ca, chain


# ── TTL 内存缓存：同一个 CA 高频问就不重复打上游 ──
_cache, _lock = {}, threading.Lock()


def _cached(key, ttl, fetch):
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    val = fetch()
    with _lock:
        _cache[key] = (now, val)
    return val


def _request(method, path, params=None, payload=None, timeout=20):
    qs = dict(COMMON)
    for k, v in (params or {}).items():
        if v is not None:
            qs[k] = v
    url = "%s/%s?%s" % (BASE, path.lstrip("/"), urllib.parse.urlencode(qs))
    body = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=body, method=method, headers={
        "User-Agent": UA, "accept": "application/json, text/plain, */*",
        "referer": BASE + "/", "origin": BASE,
        "accept-encoding": "gzip, deflate",
    })
    if body:
        req.add_header("content-type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            enc = (resp.headers.get("Content-Encoding") or "").lower()
            if enc == "gzip":
                raw = gzip.decompress(raw)
            elif enc == "deflate":
                raw = zlib.decompress(raw, -zlib.MAX_WBITS)
            doc = json.loads(raw.decode("utf-8", "replace"))
    except urllib.error.HTTPError as exc:
        raise DataError("上游 HTTP %s：%s" % (exc.code, path))
    except Exception as exc:
        raise DataError("请求失败 %s：%s" % (path, exc))
    if isinstance(doc, dict) and doc.get("code") not in (None, 0):
        raise DataError("上游返回 code=%s msg=%s" % (doc.get("code"), doc.get("msg")))
    return doc.get("data") if isinstance(doc, dict) else doc


# ══════════ 4 个端点 ══════════
def token_info(ca, chain=DEFAULT_CHAIN):
    """基础信息 + 池子 + 多周期价格。筹码分析里只用到 symbol / holder_count。"""
    ca, chain = _ca(ca, chain)

    def fetch():
        rows = _request("POST", "api/v1/mutil_window_token_info",
                        payload={"chain": chain, "addresses": [ca]}) or []
        return rows[0] if rows else {}
    return _cached(("info", chain, ca.lower()), 10, fetch)


def holder_stat(ca, chain=DEFAULT_CHAIN):
    """持有人构成：聪明钱 / 知名钱包 / 蓝筹 / 新钱包 / 机器人 / 捆绑 / 狙击 的**个数**。"""
    ca, chain = _ca(ca, chain)
    return _cached(("hstat", chain, ca.lower()), 30, lambda: _request(
        "GET", "vas/api/v1/token_holder_stat/%s/%s" % (chain, ca)) or {})


def token_holders(ca, limit=100, chain=DEFAULT_CHAIN):
    """持仓大户明细：占比、成本、已实现/未实现盈亏、净流、绑定的 X 账号。"""
    ca, chain = _ca(ca, chain)
    data = _cached(("thold", chain, ca.lower(), limit), 30, lambda: _request(
        "GET", "vas/api/v1/token_holders/%s/%s" % (chain, ca),
        {"limit": limit, "orderby": "amount_percentage", "direction": "desc"}) or {})
    return data.get("list", [])


def top_buyers(ca, chain=DEFAULT_CHAIN):
    """前 70 个买入者的现状（清仓/加仓/转出/仍持有）+ 身份标签。"""
    ca, chain = _ca(ca, chain)
    data = _cached(("tbuy", chain, ca.lower()), 30, lambda: _request(
        "GET", "defi/quotation/v1/tokens/top_buyers/%s/%s" % (chain, ca)) or {})
    return data.get("holders", {})


# ══════════ 钱包维度 ══════════
def wallet_stat(addr, period="7d", chain=DEFAULT_CHAIN):
    """单个钱包的画像。

    注意：实测**周期字段（buy/sell/winrate/pnl/持仓周期/盈亏分布）全部返回 0**，
    大概率需要登录态。这里能拿到的只有终身口径：
    realized_profit / total_volume / balance / fund_from / tags / twitter。
    要拿周期数据得走 rank_rows()（榜单行自带全套），见 wallet.py。
    """
    addr, chain = _ca(addr, chain)
    return _cached(("wstat", chain, addr.lower(), period), 60, lambda: _request(
        "GET", "api/v1/wallet_stat/%s/%s/%s" % (chain, addr, period)) or {})


def rank_rows(period="7d", tag="all", limit=100, chain=DEFAULT_CHAIN, orderby=None):
    """盈利钱包榜。

    每一行**自带全套周期数据** —— winrate_7d / pnl_7d / buy_7d / sell_7d /
    avg_holding_period_7d / 盈亏分布 / daily_profit_7d / volume_7d …
    这是拿到钱包周期数据的唯一途径。

    实测 tag 只有 `smart_degen` / `kol` / `renowned` / `launchpad_smart` 真正生效，
    传 `fomo` / `axiom` / `gmgn` 或任何不存在的值都等同于 `all`（被静默忽略）。
    limit 封顶 100，传 500 也只给 100。
    """
    if not CHAIN_RE.match(str(chain or "")):
        raise DataError("非法链名")
    return _cached(("rank", chain, period, tag, limit), 300, lambda: _request(
        "GET", "defi/quotation/v1/rank/%s/wallets/%s" % (chain, period),
        # orderby 实测也被忽略（pnl_7d / winrate_7d / realized_profit 返回完全相同的
        # 100 条），保留参数只是为了将来上游修好时不用改调用方。
        {"tag": tag, "limit": limit, "direction": "desc",
         "orderby": orderby or ("pnl_" + period)},
    ) or {}).get("rank", []) or []
