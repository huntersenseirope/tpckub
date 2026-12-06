# 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"""Binance Alpha 上所数据 —— 权威催化剂来源。

上币安 Alpha 是 BSC meme 最大的单一催化剂。之前只能靠推文里有人提「上alpha了」
去猜，那既滞后又不可靠。实际上币安有个**公开的 Alpha 全量代币列表**：

    GET binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list

无需鉴权、实测连打 10 次全 200（不限流），一次返回 660+ 个代币（BSC 占 480+），
每行带 `contractAddress` 和 `listingTime`（毫秒时间戳）——
也就是说**上没上、什么时候上的，是可以精确知道的，不用猜**。

顺带还给了一堆币安侧的口径：`hotTag`（官方热门标记）、`score`（官方评分）、
`mulPoint`（积分倍数）、`listingCex`（是否已上主站现货）、
`onlineTge` / `onlineAirdrop`，以及最关键的下架三连
`offline` / `offsell` / `fullyDelisted` —— 那是硬风险信号。

整张表整体缓存，按 CA 建索引，所以查任意 CA 都是 O(1) 且零额外请求。
"""
from __future__ import annotations

import gzip
import json
import os
import threading
import time
import urllib.error
import urllib.request
import zlib

LIST_URL = ("https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw"
            "/wallet/cex/alpha/all/token/list")
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE_FILE = os.path.join(HERE, ".cache", "alpha.json")
TTL = int(os.environ.get("MEMEX_AGENT_ALPHA_TTL", "300"))
BSC_CHAIN_ID = "56"

_lock = threading.Lock()
_state = {"at": 0.0, "rows": [], "index": {}, "error": None}


def _fetch():
    req = urllib.request.Request(LIST_URL, headers={
        "User-Agent": UA,
        "accept": "application/json",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        "accept-encoding": "gzip, deflate",
        "referer": "https://www.binance.com/",
    })
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read()
        enc = (resp.headers.get("Content-Encoding") or "").lower()
        if enc == "gzip":
            raw = gzip.decompress(raw)
        elif enc == "deflate":
            raw = zlib.decompress(raw, -zlib.MAX_WBITS)
        doc = json.loads(raw.decode("utf-8", "replace"))
    if doc.get("code") not in ("000000", 0, None):
        raise RuntimeError("binance code=%s" % doc.get("code"))
    return doc.get("data") or []


def _disk_read():
    try:
        with open(CACHE_FILE, "r", encoding="utf-8") as fp:
            return json.load(fp)
    except Exception:
        return None


def _disk_write(rows):
    try:
        os.makedirs(os.path.dirname(CACHE_FILE), exist_ok=True)
        tmp = CACHE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fp:
            json.dump({"at": time.time(), "rows": rows}, fp, ensure_ascii=False)
        os.replace(tmp, CACHE_FILE)
    except Exception:
        pass


def _build_index(rows):
    idx = {}
    for r in rows:
        ca = (r.get("contractAddress") or "").lower()
        if not ca:
            continue
        # 同一个 CA 偶尔出现多行，保留 listingTime 最新的那条
        old = idx.get(ca)
        if old is None or (r.get("listingTime") or 0) > (old.get("listingTime") or 0):
            idx[ca] = r
    return idx


def refresh(force=False):
    """拉全表。失败时回落到磁盘缓存，再不行返回空——不抛异常。"""
    with _lock:
        fresh_enough = time.time() - _state["at"] < TTL and _state["rows"]
    if fresh_enough and not force:
        return _state["rows"]

    try:
        rows = _fetch()
        with _lock:
            _state.update({"at": time.time(), "rows": rows,
                           "index": _build_index(rows), "error": None})
        _disk_write(rows)
        return rows
    except Exception as exc:
        disk = _disk_read()
        if disk and disk.get("rows"):
            with _lock:
                if not _state["rows"]:
                    _state.update({"at": disk.get("at", 0), "rows": disk["rows"],
                                   "index": _build_index(disk["rows"]),
                                   "error": str(exc)[:80]})
            return _state["rows"]
        with _lock:
            _state["error"] = str(exc)[:80]
        return _state["rows"]


def _index():
    refresh()
    with _lock:
        return _state["index"]


def _f(x, default=0.0):
    try:
        return float(x)
    except (TypeError, ValueError):
        return default


def lookup(ca):
    """查某个 CA 是否在 Alpha 上。不在返回 None。"""
    if not ca:
        return None
    row = _index().get(ca.lower())
    if not row:
        return None
    lt = row.get("listingTime")
    listed_at = (int(lt) / 1000.0) if lt else None
    return {
        "on_alpha": True,
        "alpha_id": row.get("alphaId"),
        "symbol": row.get("symbol"),
        "name": row.get("name"),
        "icon": row.get("iconUrl") or "",
        "chain": row.get("chainName"),
        "listed_at": listed_at,
        "listed_ago": (time.time() - listed_at) if listed_at else None,
        "hot_tag": bool(row.get("hotTag")),
        "score": row.get("score"),
        "mul_point": _f(row.get("mulPoint"), 1),
        "listing_cex": bool(row.get("listingCex")),
        "cex_coin_name": row.get("cexCoinName") or "",
        "cex_states": row.get("cexStates"),
        "online_tge": bool(row.get("onlineTge")),
        "online_airdrop": bool(row.get("onlineAirdrop")),
        "bn_exclusive": bool(row.get("bnExclusiveState")),
        "can_transfer": bool(row.get("canTransfer")),
        # 下架三连：任一为真都是硬风险
        "offline": bool(row.get("offline")),
        "offsell": bool(row.get("offsell")),
        "fully_delisted": bool(row.get("fullyDelisted")),
        # 币安侧口径，可以和 链上侧对照
        "bn_price": _f(row.get("price")),
        "bn_market_cap": _f(row.get("marketCap")),
        "bn_volume_24h": _f(row.get("volume24h")),
        "bn_change_24h": _f(row.get("percentChange24h")) / 100.0,
        "bn_holders": int(_f(row.get("holders"))),
        "bn_trades_24h": int(_f(row.get("count24h"))),
        "bn_high_24h": _f(row.get("priceHigh24h")),
        "bn_low_24h": _f(row.get("priceLow24h")),
    }


def recent(hours=72, chain_id=BSC_CHAIN_ID, limit=40):
    """近 N 小时新上 Alpha 的代币，按上线时间倒序。这是最有价值的扫盘入口。"""
    rows = refresh()
    now = time.time()
    out, seen = [], set()
    cand = []
    for r in rows:
        if chain_id and str(r.get("chainId")) != chain_id:
            continue
        lt = r.get("listingTime")
        if not lt:
            continue
        ago = now - int(lt) / 1000.0
        if 0 <= ago <= hours * 3600:
            cand.append((ago, r))
    cand.sort(key=lambda x: x[0])
    for ago, r in cand:
        ca = (r.get("contractAddress") or "").lower()
        if ca in seen:
            continue
        seen.add(ca)
        out.append({
            "address": r.get("contractAddress"), "symbol": r.get("symbol"),
            "name": r.get("name"), "icon": r.get("iconUrl") or "",
            "listed_ago": ago, "hot_tag": bool(r.get("hotTag")),
            "score": r.get("score"), "mul_point": _f(r.get("mulPoint"), 1),
            "market_cap": _f(r.get("marketCap")), "volume_24h": _f(r.get("volume24h")),
            "change_24h": _f(r.get("percentChange24h")) / 100.0,
            "holders": int(_f(r.get("holders"))),
            "listing_cex": bool(r.get("listingCex")),
            "offsell": bool(r.get("offsell")) or bool(r.get("offline")),
        })
        if len(out) >= limit:
            break
    return out


def status():
    refresh()
    with _lock:
        rows = _state["rows"]
        bsc = sum(1 for r in rows if str(r.get("chainId")) == BSC_CHAIN_ID)
        return {"total": len(rows), "bsc": bsc,
                "age": int(time.time() - _state["at"]) if _state["at"] else None,
                "error": _state["error"]}


def start_refresher():
    """后台按 TTL 刷新。这个端点不限流，所以可以放心定时拉。"""
    def loop():
        while True:
            try:
                refresh(force=True)
            except Exception:
                pass
            time.sleep(max(60, TTL))
    t = threading.Thread(target=loop, name="alpha-refresh", daemon=True)
    t.start()
    return t
