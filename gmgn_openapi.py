"""GMGN 官方 OpenAPI 客户端 —— **只读，绝不碰私钥**。

契约从官方 gmgn-cli@1.5.7 源码读出，不是照文档猜的：
    base   https://openapi.gmgn.ai
    鉴权   X-APIKEY 头 + query 带 timestamp（秒）和 client_id（uuid）
    限流   响应头 x-ratelimit-reset 给恢复时间点

══ 一条不可逾越的边界 ══
官方把端点分两类：
    authExist  —— 只需 X-APIKEY。market / token / user 查询类
    authSigned —— 还需 X-Signature（Ed25519 私钥签名）。swap / order 交易类

本模块**只实现 authExist**，一行签名代码都没有，也不接受私钥参数。
私钥是交易凭证，拿到就能代用户下单撤单。分析工具不需要写操作，
所以连「能签名」这个能力都不该存在 —— 即使 API Key 泄露，
最坏后果是别人耗掉读取配额，动不了用户的钱。

wallet_holdings 在官方是 signed 的，所以这里**故意不实现**。
"""
from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

import netguard as NG

HOST = os.environ.get("GMGN_OPENAPI_HOST", "https://openapi.gmgn.ai")
UA = "MemeX-Agent/1.1"

# 官方限流是**漏桶**：rate=20 / capacity=20，每个路由带权重。
# 权重表来自官方 gmgn-skills 的 SKILL.md（Rate Limit Handling 章节）。
# 持续吞吐约 20÷weight 次/秒。
WEIGHT = {
    "/v1/token/info": 1, "/v1/token/security": 1, "/v1/token/pool_info": 1,
    "/v1/market/rank": 1, "/v1/market/token_kline": 2,
    "/v1/market/token_top_holders": 5, "/v1/market/token_top_traders": 5,
    "/v1/user/info": 1, "/v1/user/kol": 1, "/v1/user/smartmoney": 1,
    "/v1/user/wallet_stats": 3, "/v1/user/wallet_activity": 3,
}
# 文档说 rate=20/capacity=20，但实测 weight=5 的路由（token_top_holders /
# token_top_traders）连发就会触发 RATE_LIMIT_BANNED，远达不到 20/s。
# 所以默认按 6/s 排队，宁慢不封；要调高用 GMGN_OPENAPI_RATE。
BUCKET_RATE = float(os.environ.get("GMGN_OPENAPI_RATE", "6"))


def rate_for(path):
    """这个路由每秒最多几次 —— 供调用方决定并发度。"""
    return BUCKET_RATE / WEIGHT.get(path, 1)

_key = os.environ.get("GMGN_API_KEY", "")
_lock = threading.Lock()
# 实测：官方**不返回** x-ratelimit-reset 响应头（2026-08 复核）。所以 429 之后
# 只能自己估恢复时间。早先一版退 30 秒且**全局**封禁——结果一个 weight=3 的
# 端点撞一次限流，整场分析的九个端点全被拖下水，全部回落公开接口。
# 现在改成：按路由分别冷却，且只退 BACKOFF 秒（桶 rate=20/s，几秒足够回满）。
_reset_at = {}          # path -> 恢复时间点
BACKOFF = 3.0
# 客户端自己先按 rate_for() 排队，让 429 根本不发生。
_bucket = [float(BUCKET_RATE)]   # 当前令牌数
_bucket_ts = [time.time()]


def _acquire(path):
    """按官方漏桶参数在客户端预先排队。返回需要 sleep 的秒数。"""
    w = WEIGHT.get(path, 1)
    with _lock:
        now = time.time()
        _bucket[0] = min(BUCKET_RATE, _bucket[0] + (now - _bucket_ts[0]) * BUCKET_RATE)
        _bucket_ts[0] = now
        if _bucket[0] >= w:
            _bucket[0] -= w
            return 0.0
        need = (w - _bucket[0]) / BUCKET_RATE
        _bucket[0] = 0.0
        _bucket_ts[0] = now + need
        return need


class OpenApiError(Exception):
    def __init__(self, msg, status=0, reset_at=0):
        super().__init__(msg)
        self.status = status
        self.reset_at = reset_at


def set_key(k):
    global _key
    _key = (k or "").strip()


def has_key():
    return bool(_key)


def _get(path, params=None, timeout=20, _retry=True):
    if not _key:
        raise OpenApiError("未配置 GMGN API Key")
    with _lock:
        until = max(_reset_at.get(path, 0), _reset_at.get("*", 0))
    if time.time() < until:
        raise OpenApiError("官方 API 限流冷却中（剩 %ds）" % int(until - time.time()),
                           429, int(until))
    wait = _acquire(path)
    if wait > 0:
        time.sleep(min(wait, 5.0))

    q = []
    for k, v in (params or {}).items():
        if v is None:
            continue
        # wallet_address 可以是列表，官方按重复参数收
        if isinstance(v, (list, tuple)):
            q += [(k, x) for x in v]
        else:
            q.append((k, v))
    q += [("timestamp", int(time.time())), ("client_id", str(uuid.uuid4()))]

    url = "%s%s?%s" % (HOST, path, urllib.parse.urlencode(q))
    req = urllib.request.Request(url, headers={
        "X-APIKEY": _key, "accept": "application/json", "User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            doc = json.loads(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            body = {}
            try:
                body = json.loads(exc.read().decode("utf-8", "replace")) or {}
            except Exception:
                pass
            # 实测（2026-08-20）：200 响应**不带**限流头，但 429 响应带
            #   x-ratelimit-reset: <unix 秒>
            # 且 body 里也有同名的 reset_at。两处都读，取到就用。
            reset = (exc.headers.get("x-ratelimit-reset")
                     or body.get("reset_at") or body.get("reset"))
            retry_after = exc.headers.get("retry-after")
            if reset:
                until = float(reset)
            elif retry_after:
                until = time.time() + float(retry_after)
            else:
                until = time.time() + BACKOFF
            banned = body.get("error") == "RATE_LIMIT_BANNED"
            if banned:
                # 账号级**滚动封禁**：重复超限会触发，而且只要继续请求就一直续期。
                # 所以这里(1)封全部路由，不只是当前这个；(2)绝不重试。
                # 实测封禁窗口约 60s，但会随每次新请求往后滚。
                with _lock:
                    for k in list(WEIGHT):
                        _reset_at[k] = until
                    _reset_at["*"] = until
                raise OpenApiError("官方 API 账号临时封禁（重复超限）", 429, int(until))
            if _retry:
                # 普通超限：只退这一个路由，别的端点照走官方
                time.sleep(max(0.0, min(until - time.time(), 5.0)))
                return _get(path, params, timeout, _retry=False)
            with _lock:
                _reset_at[path] = until
            raise OpenApiError("官方 API 限流", 429, int(until))
        raise OpenApiError("HTTP %s" % exc.code, exc.code)
    except Exception as exc:
        raise OpenApiError("请求失败：%s" % exc)

    if isinstance(doc, dict) and doc.get("code") not in (None, 0):
        raise OpenApiError("code=%s %s" % (doc.get("code"), doc.get("msg") or ""))
    data = doc.get("data") if isinstance(doc, dict) else doc
    # /v1/market/rank 会**再包一层**同样形状的信封：
    #   {"data": {"code": 0, "message": "success", "data": {"rank": [...]}}}
    # 不剥掉的话形状校验必然失败，于是永远回落公开接口。
    while (isinstance(data, dict) and "data" in data
           and set(data) <= {"code", "data", "message", "msg", "reason"}):
        if data.get("code") not in (None, 0):
            raise OpenApiError("code=%s %s" % (data.get("code"),
                                              data.get("message") or data.get("msg") or ""))
        data = data["data"]
    return data


def _ca(ca, chain):
    return NG.check_address(ca), NG.check_chain(chain)


# ══════════ 只读端点（authExist，仅需 X-APIKEY）══════════
def token_info(ca, chain="bsc"):
    a, c = _ca(ca, chain)
    return _get("/v1/token/info", {"chain": c, "address": a})


def token_security(ca, chain="bsc"):
    a, c = _ca(ca, chain)
    return _get("/v1/token/security", {"chain": c, "address": a})


def token_pool_info(ca, chain="bsc"):
    a, c = _ca(ca, chain)
    return _get("/v1/token/pool_info", {"chain": c, "address": a})


def token_top_holders(ca, chain="bsc", **extra):
    a, c = _ca(ca, chain)
    return _get("/v1/market/token_top_holders", dict({"chain": c, "address": a}, **extra))


def token_top_traders(ca, chain="bsc", **extra):
    a, c = _ca(ca, chain)
    return _get("/v1/market/token_top_traders", dict({"chain": c, "address": a}, **extra))


def token_kline(ca, resolution="15m", chain="bsc", frm=None, to=None):
    a, c = _ca(ca, chain)
    return _get("/v1/market/token_kline", {
        "chain": c, "address": a,
        "resolution": NG.safe_segment(resolution, "粒度"), "from": frm, "to": to})


def wallet_stats(addr, period="7d", chain="bsc"):
    a, c = _ca(addr, chain)
    return _get("/v1/user/wallet_stats", {
        "chain": c, "wallet_address": [a], "period": NG.safe_segment(period, "周期")})


def wallet_activity(addr, chain="bsc", **extra):
    a, c = _ca(addr, chain)
    return _get("/v1/user/wallet_activity", dict({"chain": c, "wallet_address": a}, **extra))


def trending_swaps(interval="1h", chain="bsc", **extra):
    return _get("/v1/market/rank", dict(
        {"chain": NG.check_chain(chain), "interval": NG.safe_segment(interval, "周期")},
        **extra))


def smart_money(chain="bsc", limit=100):
    return _get("/v1/user/smartmoney", {"chain": NG.check_chain(chain), "limit": limit})


def kol(chain="bsc", limit=100):
    return _get("/v1/user/kol", {"chain": NG.check_chain(chain), "limit": limit})


def user_info():
    """验证 Key 有效性 / 看配额 —— 设置面板的「测试连接」用它。"""
    return _get("/v1/user/info", {})


# 官方是 signed 的端点，**故意不实现**：
#   /v1/user/wallet_holdings   需要 X-Signature
#   /v1/trade/*                交易类，全部需要私钥
# 需要持仓明细时回落到内部端点。


def status():
    now = time.time()
    cooling = {p: int(t - now) for p, t in _reset_at.items() if t > now}
    return {"has_key": has_key(),
            "cooling": bool(cooling),
            "cooling_routes": cooling,
            "cooldown_left": max([0] + list(cooling.values()))}
