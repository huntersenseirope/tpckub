# 📡 Signals → https://194-242-56-10.sslip.io/m/gh
"""Agent 编排层。

没有接 LLM 的情况下，"Agent 感"来自三件事：
  1. 意图路由 —— 从自然语言里判断该跑哪些技能；
  2. 可见的思考链 —— 每一步取数都以 step 事件流式吐给前端；
  3. 结构化产出 —— 技能结果转成卡片 + 一段人话结论。

对外只暴露 run(query) 生成器，逐个 yield (event, payload)，
由 server.py 包成 SSE。之后要换成 LLM 大脑，只需把 route() 换掉，
技能层（skills.py）和数据层（chain_api.py / x_social.py）原样复用。
"""
from __future__ import annotations

import re
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

import ai_layer
import binance_alpha as BA
import config
# 走数据源路由：有 GMGN API Key 时优先官方 OpenAPI，否则公开端点。
# 路由层做响应形状校验，形状不对就回落 —— 不拿来源不明的数据打分。
import data_source as G
import skills as S
import wallet_profile as WP
import wallet_skill as WSK
import web2
import x_search as XS
import x_social as X

CHAIN = "bsc"
ADDR_RE = re.compile(r"\b(0x[a-fA-F0-9]{40})\b")
HANDLE_RE = re.compile(r"(?:^|\s)@([A-Za-z0-9_]{2,15})\b")
# $符号允许中文/日文，meme 盘大量用中文 ticker（$牛来、$钱来）
SYMBOL_RE = re.compile(r"[$＄]([^\s,.:;!?/\\()\[\]<>'\"]{1,20})")

ALL_SKILLS = ["catalyst", "ca_audit", "early_buyers", "smart_money", "kline",
              "x_narrative"]

INTENT_KEYWORDS = {
    "kline": ["k线", "k 线", "kline", "走势", "形态", "技术面", "均线", "图形", "蜡烛",
              "candle", "chart", "趋势"],
    "early_buyers": ["前排", "早期", "top buyer", "首批", "开盘买", "打新", "跑了没",
                     "抛压", "狙击"],
    "smart_money": ["聪明钱", "smart money", "大户", "持仓", "holder", "巨鲸", "鲸鱼",
                    "筹码", "持有人", "老鼠仓"],
    "ca_audit": ["安全", "风险", "审计", "貔貅", "蜜罐", "rug", "跑路", "靠谱", "能不能买",
                 "查一下", "扫一下", "honeypot", "税"],
    "x_narrative": ["叙事", "推特", "twitter", " x ", "热度", "讨论", "kol", "社媒",
                    "narrative", "名人", "互动", "声量"],
    "catalyst": ["alpha", "上所", "上币安", "币安alpha", "催化", "listing", "上线",
                 "毕业", "现货"],
}


# 最近一次分析的结构化结果，供 AI 追问引用。只留一份，够 demo 用。
_last_context = {"data": None, "at": 0}


def set_context(payload):
    _last_context.update({"data": payload, "at": time.time()})


def get_context(max_age=1800):
    if not _last_context["data"]:
        return None
    if time.time() - _last_context["at"] > max_age:
        return None
    return _last_context["data"]


def _now_ms():
    return int(time.time() * 1000)


# --------------------------------------------------------------------------
# 意图识别
# --------------------------------------------------------------------------
def route(query):
    q = (query or "").strip()
    low = " " + q.lower() + " "

    addrs = ADDR_RE.findall(q)
    handles = HANDLE_RE.findall(q)
    symbols = SYMBOL_RE.findall(q)

    x_url = re.search(r"(?:x|twitter)\.com/([A-Za-z0-9_]{2,15})(?:/|\s|$)", q)
    if x_url and x_url.group(1).lower() not in ("i", "search", "home"):
        handles.append(x_url.group(1))

    wanted = [k for k, words in INTENT_KEYWORDS.items() if any(w in low for w in words)]

    if len(addrs) >= 2:
        # 两个地址一起贴 = 问「这个地址在那个盘里的进出」。
        # 之前这里只取 addrs[0]，第二个地址被静默丢掉 —— 而钱包分析的结论里
        # 恰恰写着「把具体的 CA 发我，可以看这个地址在那个盘里的进出」，
        # 等于承诺了一个没实现的功能。
        return {"intent": "wallet_token", "addresses": addrs[:2]}
    if addrs:
        return {"intent": "token", "address": addrs[0],
                "skills": wanted or ALL_SKILLS, "focused": bool(wanted)}
    if symbols:
        return {"intent": "symbol", "symbol": symbols[0],
                "skills": wanted or ALL_SKILLS, "focused": bool(wanted)}
    if handles:
        return {"intent": "x_profile", "handle": handles[0]}
    # Alpha 新上榜要排在 trending 之前（「新上」「上所」都可能带「榜」字）
    if any(w in low for w in ["alpha 新上", "新上alpha", "新上 alpha", "alpha榜", "alpha 榜",
                              "最近上alpha", "刚上alpha", "新上所", "alpha列表",
                              "alpha 列表", "上alpha的"]):
        hrs = 72
        m = re.search(r"(\d+)\s*(?:h|小时)", low)
        if m:
            hrs = max(1, min(720, int(m.group(1))))
        return {"intent": "alpha", "hours": hrs}
    # 顺序有讲究：「聪明钱榜」里含「榜」，必须先于热门判定
    if any(w in low for w in ["聪明钱榜", "聪明钱排行", "钱包榜", "跟单", "牛人",
                              "smart wallet", "谁在赚", "盈利钱包"]):
        period = "7d"
        for pd in ("1d", "7d", "30d"):
            if pd in low:
                period = pd
                break
        return {"intent": "smart_rank", "period": period}
    if any(w in low for w in ["热门", "trending", "榜", "新币", "飙升", "有什么好", "推荐",
                              "现在什么", "扫盘"]):
        tf = "1h"
        for t in ("1m", "5m", "1h", "6h", "24h"):
            if t in low:
                tf = t
                break
        return {"intent": "trending", "timeframe": tf}
    if any(w in low for w in ["帮助", "help", "怎么用", "能做什么", "功能", "你好", "hi",
                              "hello", "在吗"]):
        return {"intent": "help"}
    return {"intent": "unknown", "query": q}


# --------------------------------------------------------------------------
# 辅助取数
# --------------------------------------------------------------------------
def find_rank_row(ca):
    """热门榜里带很多风控字段（税/蜜罐/开源/rug 率），能命中就补进来。"""
    target = ca.lower()
    for tf in ("1h", "24h", "6h"):
        try:
            for row in G.trending(tf, limit=100, chain=CHAIN):
                if (row.get("address") or "").lower() == target:
                    return row
        except G.DataError:
            continue
    return None


def pick_resolution(info):
    """按盘子年龄挑合适的 K 线粒度。"""
    pool = (info or {}).get("pool") or {}
    born = S.f(pool.get("creation_timestamp")) or S.f(info.get("creation_timestamp"))
    if not born:
        return "15m"
    age_h = (time.time() - born) / 3600.0
    if age_h < 3:
        return "1m"
    if age_h < 24:
        return "5m"
    if age_h < 24 * 7:
        return "15m"
    return "1h"


def token_header(info, rank_row, stat, alpha=None):
    info = info or {}
    stat = stat or {}
    # 内部端点把行情放在嵌套的 info["price"] / info["pool"] 里；官方 OpenAPI 的
    # token/info **可能是扁平的**（price / market_cap 直接在顶层）。只读嵌套那一层
    # 的话，表头会显示「$0 市值」—— 看起来像坏了，其实是形状不同。两种都认。
    pool = info.get("pool") if isinstance(info.get("pool"), dict) else {}
    price = info.get("price") if isinstance(info.get("price"), dict) else {}
    flat_price = 0.0 if isinstance(info.get("price"), dict) else S.f(info.get("price"))
    rank_row = rank_row or {}
    px = S.f(price.get("price")) or flat_price or S.f(rank_row.get("price"))
    mc = S.f(rank_row.get("market_cap")) or S.f(info.get("market_cap"))
    if not mc:
        mc = px * S.f(info.get("total_supply"))
    born = S.f(pool.get("creation_timestamp")) or S.f(rank_row.get("creation_timestamp"))
    return {
        "address": info.get("address") or rank_row.get("address"),
        "symbol": info.get("symbol") or rank_row.get("symbol"),
        "name": info.get("name") or rank_row.get("name"),
        "logo": info.get("logo") or rank_row.get("logo"),
        "price": px,
        "market_cap": mc,
        "liquidity": S.f(info.get("liquidity") or rank_row.get("liquidity")),
        "holder_count": int(S.f(info.get("holder_count") or stat.get("holder_count"))),
        "ath_market_cap": S.f(rank_row.get("history_highest_market_cap")),
        "age_seconds": (time.time() - born) if born else 0,
        "exchange": pool.get("exchange") or rank_row.get("launchpad_platform") or "",
        "quote_symbol": pool.get("quote_symbol") or "",
        "changes": {
            "1m": _chg(price.get("price"), price.get("price_1m")),
            "5m": _chg(price.get("price"), price.get("price_5m")),
            "1h": _chg(price.get("price"), price.get("price_1h")),
            "6h": _chg(price.get("price"), price.get("price_6h")),
            "24h": _chg(price.get("price"), price.get("price_24h")),
        },
        "volume": {
            "1h": S.f(price.get("volume_1h")), "6h": S.f(price.get("volume_6h")),
            "24h": S.f(price.get("volume_24h")),
        },
        "txs": {
            "buys_1h": int(S.f(price.get("buys_1h"))), "sells_1h": int(S.f(price.get("sells_1h"))),
            "buys_24h": int(S.f(price.get("buys_24h"))),
            "sells_24h": int(S.f(price.get("sells_24h"))),
        },
        "socials": {
            "twitter": rank_row.get("twitter_username") or "",
            "telegram": rank_row.get("telegram") or "",
            "website": rank_row.get("website") or "",
        },
        "alpha": alpha,
        "gmgn_url": "https://gmgn.ai/%s/token/%s" % (CHAIN, info.get("address")
                                                     or rank_row.get("address")),
    }


def _chg(now, then):
    a, b = S.f(now), S.f(then)
    if not b:
        return 0.0
    return (a - b) / b


# --------------------------------------------------------------------------
# 主流程
# --------------------------------------------------------------------------
def run(query, lang="zh"):
    try:
        for ev in _run(query, lang):
            yield ev
    except Exception as exc:  # 兜底，别让前端卡在 loading
        yield ("step", {"id": "fatal", "text": "执行出错：%s" % exc, "state": "fail"})
        yield ("text", {"chunk": "抱歉，这次分析中断了：`%s`\n\n可以换个 CA 再试一次。" % exc})
        yield ("debug", {"trace": traceback.format_exc()[-1200:]})
    yield ("done", {})


def _run(query, lang="zh"):
    plan = route(query)

    # 规则路由判不出来时，才交给 AI 解析（配了 key 且开了开关的话）。
    # 顺序有意为之：规则命中的情况不花 token，也更快。
    if plan["intent"] == "unknown":
        ai_plan = ai_layer.parse_intent(query, has_context=bool(get_context()))
        if ai_plan:
            yield ("step", {"id": "ai_intent",
                            "text": "AI 意图解析：%s%s" % (ai_plan["intent"],
                                                          " —— " + ai_plan["reason"]
                                                          if ai_plan.get("reason") else ""),
                            "state": "ok"})
            plan = ai_plan

    yield ("meta", {"intent": plan["intent"], "plan": plan})

    if plan["intent"] == "chat":
        for ev in answer_chat(query):
            yield ev
        return
    if plan["intent"] == "wallet" and plan.get("address"):
        for ev in analyze_wallet(plan["address"]):
            yield ev
        return
    if plan["intent"] in ("token", "symbol") and plan.get("address"):
        for ev in analyze_token(plan["address"], plan.get("skills"),
                               plan.get("focused", False), lang):
            yield ev
        return

    if plan["intent"] == "token":
        for ev in analyze_token(plan["address"], plan["skills"], plan["focused"], lang):
            yield ev
    elif plan["intent"] == "symbol":
        yield ("step", {"id": "sym", "text": "按符号 $%s 在热门榜里检索…" % plan["symbol"],
                        "state": "run"})
        rows = G.search_by_symbol(plan["symbol"], chain=CHAIN)
        if not rows:
            yield ("step", {"id": "sym", "text": "热门榜里没找到 $%s" % plan["symbol"],
                            "state": "fail"})
            yield ("text", {"chunk":
                            "没在 BSC 热门榜里找到 **$%s**。\n\n"
                            "免 key 模式下没有全站搜索接口，直接贴合约地址（0x…）最准。"
                            % plan["symbol"]})
            return
        if len(rows) > 1:
            yield ("step", {"id": "sym", "text": "匹配到 %d 个同名代币" % len(rows),
                            "state": "ok"})
            yield ("card", {"type": "token_picker", "data": {"rows": rows[:8],
                                                             "symbol": plan["symbol"]}})
            yield ("text", {"chunk": "同名代币有 %d 个，点一个我来分析。" % len(rows)})
            return
        yield ("step", {"id": "sym", "text": "命中 %s" % rows[0]["symbol"], "state": "ok"})
        for ev in analyze_token(rows[0]["address"], plan["skills"], plan["focused"], lang):
            yield ev
    elif plan["intent"] == "alpha":
        for ev in show_alpha(plan["hours"]):
            yield ev
    elif plan["intent"] == "trending":
        for ev in show_trending(plan["timeframe"]):
            yield ev
    elif plan["intent"] == "smart_rank":
        for ev in show_smart_rank(plan["period"]):
            yield ev
    elif plan["intent"] == "wallet_token":
        for ev in analyze_wallet_in_token(plan["addresses"]):
            yield ev
    elif plan["intent"] == "x_profile":
        for ev in analyze_x(plan["handle"]):
            yield ev
    elif plan["intent"] == "help":
        yield ("card", {"type": "help", "data": {}})
        yield ("text", {"chunk": HELP_TEXT})
    else:
        yield ("text", {"chunk": UNKNOWN_TEXT % (query or "")})


# --------------------------------------------------------------------------
# 代币全量分析
# --------------------------------------------------------------------------
def analyze_token(ca, want=None, focused=False, lang="zh"):
    want = want or ALL_SKILLS
    ca = ca.strip()

    yield ("step", {"id": "info", "text": "拉取 %s…%s 基础信息" % (ca[:8], ca[-6:]),
                    "state": "run"})
    try:
        info = G.token_info(ca, chain=CHAIN)
    except G.DataError as exc:
        info = {}
        yield ("step", {"id": "info", "text": "基础信息拉取失败：%s" % exc, "state": "fail"})

    if not info or not info.get("symbol"):
        # 可能用户贴的是钱包地址
        yield ("step", {"id": "info", "text": "不是代币合约，按钱包地址处理", "state": "ok"})
        for ev in analyze_wallet(ca):
            yield ev
        return

    yield ("step", {"id": "info", "text": "%s (%s) · 持有人 %s"
                    % (info.get("symbol"), info.get("name"),
                       "{:,}".format(int(S.f(info.get("holder_count"))))), "state": "ok"})

    # 并发把剩下的数据一次抓齐
    yield ("step", {"id": "fetch", "text": "并发拉取 风控 / 前排 / 持有人 / K线 …",
                    "state": "run"})
    resolution = pick_resolution(info)
    jobs = {
        "stat": lambda: G.token_stat(ca, chain=CHAIN),
        "rank": lambda: find_rank_row(ca),
        "hstat": lambda: G.holder_stat(ca, chain=CHAIN),
        "tbuy": lambda: G.top_buyers(ca, chain=CHAIN),
        "holders": lambda: G.token_holders(ca, limit=100, chain=CHAIN),
        "kline": lambda: G.candles(ca, resolution=resolution, limit=240, chain=CHAIN),
        "trades": lambda: G.trades(ca, limit=40, chain=CHAIN),
        "security": lambda: G.token_security(ca, chain=CHAIN),
        "alpha": lambda: BA.lookup(ca),
    }
    if "x_narrative" in want:
        # 全网搜索塞进并发块里跑掉，等到技能⑤时通常已经就绪。
        # hint 是 行情源的 twitter 字段直接给的 X 搜索词（有的话）。
        _rank_tw = (out_hint := None)
        jobs["xsearch"] = lambda: XS.search(
            ca, info.get("symbol"), info.get("name"),
            hint=XS.extract_search_hint((find_rank_row(ca) or {}).get("twitter_username")))
    out = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {k: pool.submit(_safe, fn) for k, fn in jobs.items()}
        for k, fut in futures.items():
            out[k] = fut.result()

    stat = out["stat"] or {}
    rank_row = out["rank"] or {}
    alpha = out.get("alpha")
    header = token_header(info, rank_row, stat, alpha)
    yield ("step", {"id": "fetch", "text": "%d 个数据源已就位" % len(jobs), "state": "ok"})
    if alpha:
        hrs = (alpha.get("listed_ago") or 0) / 3600.0
        yield ("step", {"id": "alpha", "text": "命中 Binance Alpha：%s 上线%s"
                        % (("%d 分钟前" % max(1, int(hrs * 60))) if hrs < 1
                           else ("%.1f 小时前" % hrs) if hrs < 48
                           else ("%.1f 天前" % (hrs / 24)),
                           "，官方 HOT" if alpha.get("hot_tag") else ""),
                        "state": "ok"})
    yield ("card", {"type": "token_header", "data": header})

    results = []
    catalyst_r = None

    if "catalyst" in want:
        yield ("step", {"id": "s_cat", "text": "技能⓪ 催化剂 —— Binance Alpha 上所状态",
                        "state": "run"})
        catalyst_r = S.catalyst(alpha, header)
        yield ("step", {"id": "s_cat", "text": "催化剂 %d 分 · %s"
                        % (catalyst_r["score"], catalyst_r["verdict"]), "state": "ok"})
        yield ("card", {"type": "catalyst", "data": catalyst_r})

    if "ca_audit" in want:
        yield ("step", {"id": "s_audit", "text": "技能① CA 安全审计 —— 蜜罐/税/权限/LP/"
                                                 "集中度/Dev 画像", "state": "run"})
        r = S.ca_audit(info, stat, rank_row, out["security"])
        results.append(r)
        yield ("step", {"id": "s_audit", "text": "安全审计 %d 分 · %s"
                        % (r["score"], r["verdict"]), "state": "ok"})
        yield ("card", {"type": "skill", "data": r})

    if "early_buyers" in want:
        yield ("step", {"id": "s_early", "text": "技能② 前排地址 —— Top70 买入者现状追踪",
                        "state": "run"})
        r = S.early_buyers(out["tbuy"])
        results.append(r)
        yield ("step", {"id": "s_early", "text": "前排 %d 分 · %s" % (r["score"], r["verdict"]),
                        "state": "ok"})
        yield ("card", {"type": "early_buyers", "data": r})

    if "smart_money" in want:
        yield ("step", {"id": "s_smart", "text": "技能③ 聪明钱 —— 持有人构成 + Top100 盈亏结构",
                        "state": "run"})
        r = S.smart_money(out["hstat"], out["holders"], info)
        results.append(r)
        yield ("step", {"id": "s_smart", "text": "聪明钱 %d 分 · %s"
                        % (r["score"], r["verdict"]), "state": "ok"})
        yield ("card", {"type": "smart_money", "data": r})

    if "kline" in want:
        yield ("step", {"id": "s_kline", "text": "技能④ K 线形态 —— %s 粒度 / EMA / 量价"
                        % resolution, "state": "run"})
        r = S.kline_read(out["kline"], resolution,
                         S.f(rank_row.get("history_highest_market_cap")))
        results.append(r)
        yield ("step", {"id": "s_kline", "text": "K 线 %d 分 · %s" % (r["score"], r["verdict"]),
                        "state": "ok"})
        yield ("card", {"type": "kline", "data": r})

    if "x_narrative" in want:
        yield ("step", {"id": "s_x", "text": "技能⑤ X 叙事 —— 源推 / 项目方 / 打狗 KOL 池 / "
                                             "全网搜索 / Web2 外链", "state": "run"})
        for ev in _x_skill_stream(header, info, rank_row, out.get("xsearch"), results,
                                  out.get("holders")):
            yield ev

    # 成交流水（作为附加卡片，不参与打分）
    if out["trades"]:
        yield ("card", {"type": "trades", "data": {"rows": out["trades"][:25],
                                                   "symbol": header["symbol"]}})

    if not focused and len(results) >= 3:
        comp = S.composite(results, catalyst_r)
        # 两种语言都算出来随卡片带下去 —— 结论是**在源头**按语言生成的长文，
        # 靠 DOM 词典翻整句话不可能，所以前端切语言时直接换整段。
        # 两个 narrate 都是纯函数，多跑一次几乎不花时间。
        yield ("card", {"type": "verdict", "data": {
            "composite": comp, "header": header, "catalyst": catalyst_r,
            "skills": [{"id": r["id"], "title": r["title"], "score": r["score"],
                        "verdict": r["verdict"]} for r in results],
            "narration": {"zh": narrate(header, results, comp, catalyst_r, "zh"),
                          "en": narrate_en(header, results, comp, catalyst_r)}}})
        payload = ai_layer.build_narrative_payload(header, results, comp, catalyst_r)
        set_context(payload)
        gen = ai_layer.narrate_stream(header, results, comp, catalyst_r)
        if gen:
            yield ("step", {"id": "ai_write", "text": "AI 撰写结论（分数与信号由规则引擎产出，"
                                                     "AI 只做解读）", "state": "run"})
            got = False
            try:
                for piece in gen:
                    got = True
                    yield ("text", {"chunk": piece})
            except Exception:
                pass
            if got:
                yield ("step", {"id": "ai_write", "text": "AI 结论已生成", "state": "ok"})
            else:
                yield ("step", {"id": "ai_write", "text": "AI 无输出，回落规则引擎结论",
                                "state": "fail"})
                yield ("text", {"chunk": narrate(header, results, comp, catalyst_r, lang)})
        else:
            yield ("text", {"chunk": narrate(header, results, comp, catalyst_r, lang)})
    else:
        allr = ([catalyst_r] if catalyst_r else []) + results
        set_context({"聚焦查询": True,
                     "各项": [ai_layer._compact_skill(r) for r in allr],
                     "代币": {"符号": header.get("symbol")}})
        yield ("text", {"chunk": narrate_focused(header, allr)})


def _safe(fn):
    try:
        return fn()
    except Exception:
        return None


def _x_skill_stream(header, info, rank_row, search_res, results, holders=None):
    """X 叙事技能。每一路数据到位就吐一条 step，让等待可见。

    顺序有意为之：**全网搜索排在 KOL 池之前**。像「牛来」这种 Web2 叙事盘，
    大家聊的是币名、根本不贴合约，只扫固定 KOL 名单必然一无所获 ——
    主路得是「拿 CA 和币名去 X 上搜，按讨论度取最高的几条」。
    """
    tw = header["socials"].get("twitter") or ""
    handle = X.resolve_handle(tw)
    status_id = X.resolve_status_id(tw)

    source_tweet = None
    if status_id:
        # 行情源的 twitter 字段经常直接指向"首发叙事推文"，这条本身最有信息量
        source_tweet = X.single_tweet(status_id)
        if source_tweet:
            yield ("step", {"id": "x1", "text": "叙事源推 @%s · ♥%s"
                            % (source_tweet.get("handle") or "?",
                               "{:,}".format(source_tweet.get("likes", 0))), "state": "ok"})
        if source_tweet and not handle:
            handle = source_tweet.get("handle")

    # ---------- ① 全网搜索（主路）----------
    search_res = search_res or {"tweets": [], "state": "queued"}
    st = search_res.get("state")
    hits = search_res.get("tweets") or []
    queries = search_res.get("queries") or []
    if queries:
        yield ("step", {"id": "x2q", "text": "搜索关键词：%s"
                        % " ／ ".join(q.replace("site:x.com ", "") for q in queries[:5]),
                        "state": "ok"})
    if hits:
        top = hits[0]
        yield ("step", {"id": "x2",
                        "text": "全网搜索（%s）：%dh 窗口内 %d 条，按讨论度取前 %d ·"
                                " 最高 ♥%s @%s"
                                % (search_res.get("engine") or "缓存",
                                   int(search_res.get("window", 86400) / 3600),
                                   search_res.get("all_count", len(hits)), len(hits),
                                   "{:,}".format(top.get("engagement", 0)),
                                   top.get("handle") or "?"),
                        "state": "ok"})
    else:
        extra = ("，另有 %d 条超窗" % search_res.get("historical_count", 0)
                 if search_res.get("historical_count") else "")
        yield ("step", {"id": "x2",
                        "text": {"queued": "全网搜索：Bing 无结果，DDG 慢队列已接单" + extra,
                                 "cooling": "全网搜索：引擎冷却中" + extra,
                                 }.get(st, "全网搜索：窗口内 0 条" + extra),
                        "state": "fail"})
    if search_res.get("rejected"):
        yield ("step", {"id": "x2b", "text": "二次校验剔除 %d 条不相关结果"
                        % search_res["rejected"], "state": "ok"})

    # ---------- ② 项目方账号 ----------
    project, project_tl = None, []
    if handle:
        project_tl = X.timeline(handle)          # 非阻塞：拿不到就排队，不干等闸门
        project = X.profile(handle) if project_tl else None
        if not project:
            X.request_warm(handle)
        yield ("step", {"id": "x3",
                        "text": ("项目方 @%s · %s 粉丝 · 近 7 天 %d 条"
                                 % (handle, "{:,}".format(project["followers"]),
                                    project["posts_7d"])) if project
                                else "项目方 @%s 时间线暂不可读，已排进预热队列" % handle,
                        "state": "ok" if project else "fail"})
    if not project and source_tweet:
        project = X.profile_from_tweet(source_tweet)

    # ---------- ③ 本币持有人绑定的 X 账号（最相关，优先抓）----------
    # 搜索引擎那条路对 X 已经基本失效（X 封爬虫），所以「谁在聊这个币」主要靠
    # 扫时间线。而全局 KOL 池是「历史上赚过钱的人」，跟当下这个盘没有必然关系。
    # token_holders 每行自带 twitter_username，是白捡的、且**与本币直接相关**的
    # 名单 —— 优先级排在全局池前面。
    holder_handles = X.handles_from_holders(holders)
    holder_tls = []
    if holder_handles:
        picked = [e["handle"] for e in holder_handles[:12]]
        yield ("step", {"id": "x3b",
                        "text": "持有人里有 %d 个绑定了 X（%s…），按持仓优先抓前 %d 个"
                                % (len(holder_handles),
                                   "、".join("@" + h for h in picked[:3]), len(picked)),
                        "state": "ok"})
        got = 0
        for h in picked:
            tl = X.timeline(h)          # 非阻塞：拿不到就排队，不干等闸门
            if tl:
                holder_tls.append(tl)
                got += 1
            else:
                X.request_warm(h)
        yield ("step", {"id": "x3c",
                        "text": "持有人时间线 %d/%d 可读%s"
                                % (got, len(picked),
                                   "，其余已排进预热队列" if got < len(picked) else ""),
                        "state": "ok" if got else "fail"})

    # ---------- ④ 全局 KOL 名单（补充）----------
    scan = X.scan_mentions(header["address"], header["symbol"], header["name"],
                           extra_timelines=[project_tl] + holder_tls)
    win_h = int(scan["window"] / 3600)
    kol_n = len([m for m in scan["hits"] if m.get("kol")])
    hard_n = len([m for m in scan["hits"] if m.get("match") in ("ca", "cashtag")])
    yield ("step", {"id": "x4",
                    "text": "KOL 名单补扫：%d/%d 个时间线已缓存 · %dh 窗口内 %d 条"
                            "（硬凭据 %d，KOL %d）%s"
                            % (scan["covered"], scan["total"], win_h, len(scan["hits"]),
                               hard_n, kol_n,
                               "，另有 %d 条超窗归档" % len(scan["historical"])
                               if scan["historical"] else ""),
                    "state": "ok" if scan["hits"] else "fail"})

    # ---------- ⑤ Web2 外链 ----------
    pool_tweets = []
    if source_tweet:
        pool_tweets.append(source_tweet)
    pool_tweets += (project_tl[:20] + scan["hits"] + hits
                    + (search_res.get("historical") or []))
    w2 = web2.collect(pool_tweets)
    yield ("step", {"id": "x5",
                    "text": ("Web2 叙事源 %d 个：%s" % (
                        w2["total"], "、".join("%s×%d" % (p["platform"], p["count"])
                                               for p in w2["summary"][:3])))
                    if w2["total"] else "推文外链里没有 Web2 叙事源",
                    "state": "ok" if w2["total"] else "fail"})

    r = S.x_narrative(project, scan, search_res, w2, header["symbol"], header["name"],
                      source_tweet)
    results.append(r)
    yield ("step", {"id": "s_x", "text": "叙事 %d 分 · %s" % (r["score"], r["verdict"]),
                    "state": "ok"})
    yield ("card", {"type": "x_narrative", "data": r})


# --------------------------------------------------------------------------
# 结论生成（人话）
# --------------------------------------------------------------------------
def _age_text(sec):
    if not sec:
        return "未知"
    if sec < 3600:
        return "%d 分钟" % (sec // 60)
    if sec < 86400:
        return "%.1f 小时" % (sec / 3600)
    return "%.1f 天" % (sec / 86400)


def narrate(header, results, comp, catalyst_r=None, lang="zh"):
    if lang == "en":
        return narrate_en(header, results, comp, catalyst_r)
    by = {r["id"]: r for r in results}
    lines = []
    lines.append("## %s · 综合 %d 分（%s）\n" % (header["symbol"], comp["score"],
                                                comp["grade"]))
    lines.append("> **%s**　—— %d 条红色警报 / %d 条黄色提示\n"
                 % (comp["action"], comp["bad_count"], comp["warn_count"]))

    a = (header.get("alpha") or {})
    if a.get("on_alpha"):
        hrs = (a.get("listed_ago") or 0) / 3600.0
        when = ("%d 分钟前" % max(1, int(hrs * 60))) if hrs < 1 else \
               ("%.1f 小时前" % hrs) if hrs < 48 else ("%.1f 天前" % (hrs / 24))
        lines.append("**⚡ 催化剂**：%s上了 **Binance Alpha**%s%s。"
                     "综合分已按此加 %+.1f。\n"
                     % (when,
                        "，带官方 HOT 标记" if a.get("hot_tag") else "",
                        "，且已上主站现货" if a.get("listing_cex") else "",
                        comp.get("catalyst_adj", 0)))

    lines.append("**盘面**：市值 %s，池子 %s，持有人 %s，开盘 %s。1h 涨跌 %+.1f%%，"
                 "1h 成交 %s（买 %d / 卖 %d）。\n"
                 % (S.usd(header["market_cap"]), S.usd(header["liquidity"]),
                    "{:,}".format(header["holder_count"]), _age_text(header["age_seconds"]),
                    header["changes"]["1h"] * 100, S.usd(header["volume"]["1h"]),
                    header["txs"]["buys_1h"], header["txs"]["sells_1h"]))

    order = ["ca_audit", "early_buyers", "smart_money", "kline", "x_narrative"]
    lines.append("**逐项结论**\n")
    if catalyst_r:
        lines.append("- **%s %d 分** —— %s"
                     % (catalyst_r["title"], catalyst_r["score"], catalyst_r["verdict"]))
    for sid in order:
        r = by.get(sid)
        if not r:
            continue
        lines.append("- **%s %d 分** —— %s" % (r["title"], r["score"], r["verdict"]))
    lines.append("")

    allr = ([catalyst_r] if catalyst_r else []) + results
    reds = [g for r in allr for g in r["signals"] if g["level"] == "bad"]
    if reds:
        lines.append("**必须知道的风险**\n")
        for g in reds[:6]:
            lines.append("- 🔴 %s%s" % (g["text"], "（%s）" % g["detail"] if g["detail"] else ""))
        lines.append("")

    goods = [g for r in allr for g in r["signals"] if g["level"] == "good"]
    if goods:
        lines.append("**加分项**\n")
        for g in goods[:5]:
            lines.append("- 🟢 %s" % g["text"])
        lines.append("")

    lines.append("---")
    lines.append("*规则引擎输出，只做信息聚合，不构成投资建议。数据源：公开行情接口 + "
                 "X 公开时间线。*")
    return "\n".join(lines)


def narrate_en(header, results, comp, catalyst_r=None):
    """英文结论。刻意在源头生成，而不是让前端去翻——markdown 的 **加粗**
    会把句子拆成多个文本节点，DOM 层翻译只能逐块匹配，长句必然拼不回去。"""
    GRADE = {"优秀": "Excellent", "良好": "Good", "中性": "Neutral",
             "偏弱": "Weak", "高危": "Critical"}
    ACTION = {"值得重点关注": "Worth close attention",
              "可小仓位试单": "Small position OK",
              "观察为主，等待更明确信号": "Watch only — wait for a clearer signal",
              "风险偏高，非博弈型选手勿碰": "High risk — avoid unless you trade PvP",
              "建议规避": "Avoid"}
    grade = GRADE.get(comp["grade"], comp["grade"])
    action = ACTION.get(comp["action"], comp["action"])
    by = {r["id"]: r for r in results}
    SHORT = {"ca_audit": "Contract audit", "early_buyers": "Early buyers",
             "smart_money": "Smart money", "kline": "Price action",
             "x_narrative": "X narrative", "catalyst": "Catalyst"}
    lines = ["## %s · Composite %d (%s)\n" % (header["symbol"], comp["score"], grade)]
    lines.append("> **%s**　— %d critical / %d warnings\n"
                 % (action, comp["bad_count"], comp["warn_count"]))

    a = header.get("alpha") or {}
    if a.get("on_alpha"):
        hrs = (a.get("listed_ago") or 0) / 3600.0
        when = ("%d min ago" % max(1, int(hrs * 60))) if hrs < 1 else \
               ("%.1f h ago" % hrs) if hrs < 48 else ("%.1f d ago" % (hrs / 24))
        lines.append("**⚡ Catalyst**: listed on **Binance Alpha** %s%s%s. "
                     "Composite already adjusted by %+.1f.\n"
                     % (when, ", with the official HOT flag" if a.get("hot_tag") else "",
                        ", and already on spot" if a.get("listing_cex") else "",
                        comp.get("catalyst_adj", 0)))

    lines.append("**Market**: %s mcap, %s pool, %s holders, %s old. "
                 "1h %+.1f%%, 1h volume %s (%d buys / %d sells).\n"
                 % (S.usd(header["market_cap"]), S.usd(header["liquidity"]),
                    "{:,}".format(header["holder_count"]),
                    _age_text_en(header["age_seconds"]),
                    header["changes"]["1h"] * 100, S.usd(header["volume"]["1h"]),
                    header["txs"]["buys_1h"], header["txs"]["sells_1h"]))

    lines.append("**Per-skill findings**\n")
    if catalyst_r:
        lines.append("- **%s %d** — %s" % (SHORT["catalyst"], catalyst_r["score"],
                                           catalyst_r["verdict"]))
    for sid in ("ca_audit", "early_buyers", "smart_money", "kline", "x_narrative"):
        r = by.get(sid)
        if r:
            lines.append("- **%s %d** — %s" % (SHORT[sid], r["score"], r["verdict"]))
    lines.append("")

    allr = ([catalyst_r] if catalyst_r else []) + results
    reds = [g for r in allr for g in r["signals"] if g["level"] == "bad"]
    if reds:
        lines.append("**Risks you must know**\n")
        for g in reds[:6]:
            lines.append("- 🔴 %s%s" % (g["text"], " (%s)" % g["detail"]
                                        if g["detail"] else ""))
        lines.append("")
    goods = [g for r in allr for g in r["signals"] if g["level"] == "good"]
    if goods:
        lines.append("**In its favour**\n")
        for g in goods[:5]:
            lines.append("- 🟢 %s" % g["text"])
        lines.append("")

    lines.append("---")
    lines.append("*Rule-engine output — information aggregation only, not investment "
                 "advice. Sources: public on-chain endpoints, Binance Alpha and public "
                 "X timelines.*")
    return "\n".join(lines)


def _age_text_en(sec):
    if not sec:
        return "unknown"
    if sec < 3600:
        return "%d min" % (sec // 60)
    if sec < 86400:
        return "%.1f h" % (sec / 3600)
    return "%.1f d" % (sec / 86400)


def narrate_focused(header, results):
    if not results:
        return "没跑出结果，换个 CA 试试。"
    lines = ["### %s · %s\n" % (header["symbol"], results[0]["title"])]
    for r in results:
        lines.append("**%s：%d 分 —— %s**\n" % (r["title"], r["score"], r["verdict"]))
        for g in r["signals"][:8]:
            icon = {"good": "🟢", "warn": "🟡", "bad": "🔴", "info": "⚪️"}[g["level"]]
            lines.append("- %s %s%s" % (icon, g["text"],
                                        "　_%s_" % g["detail"] if g["detail"] else ""))
        lines.append("")
    return "\n".join(lines)


# --------------------------------------------------------------------------
# 其它意图
# --------------------------------------------------------------------------
def show_trending(timeframe="1h"):
    yield ("step", {"id": "t", "text": "拉取 BSC %s 热门榜…" % timeframe, "state": "run"})
    rows = G.trending(timeframe, limit=40, chain=CHAIN)
    yield ("step", {"id": "t", "text": "取回 %d 个代币，正在做快速风险打标…" % len(rows),
                    "state": "ok"})

    scored = []
    for r in rows:
        flags = []
        if r.get("is_honeypot"):
            flags.append(("bad", "蜜罐"))
        if S.f(r.get("top_10_holder_rate")) > 0.4:
            flags.append(("bad", "前十控盘"))
        if S.f(r.get("rug_ratio")) > 0.2:
            flags.append(("bad", "Dev有rug史"))
        if r.get("twitter_change_flag"):
            flags.append(("warn", "推特改名"))
        if S.f(r.get("bundler_rate")) > 0.2:
            flags.append(("warn", "捆绑开盘"))
        al = BA.lookup(r.get("address"))
        if al:
            hrs = (al.get("listed_ago") or 1e9) / 3600.0
            if hrs < 24:
                flags.insert(0, ("good", "Alpha 新上 %dh" % max(1, int(hrs))))
            elif al.get("listing_cex"):
                flags.insert(0, ("good", "已上主站"))
            else:
                flags.insert(0, ("good", "Alpha"))
        if int(S.f(r.get("smart_degen_count"))) >= 5:
            flags.append(("good", "聪明钱%d" % int(S.f(r.get("smart_degen_count")))))
        if int(S.f(r.get("renowned_count"))) >= 20:
            flags.append(("good", "知名钱包%d" % int(S.f(r.get("renowned_count")))))
        if S.f(r.get("max_tax") or max(S.f(r.get("buy_tax")), S.f(r.get("sell_tax")))) > 0.05:
            flags.append(("warn", "高税"))
        scored.append({
            "address": r.get("address"), "symbol": r.get("symbol"), "name": r.get("name"),
            "logo": r.get("logo"), "market_cap": S.f(r.get("market_cap")),
            "liquidity": S.f(r.get("liquidity")), "volume": S.f(r.get("volume")),
            "change": S.f(r.get("price_change_percent")),
            "holder_count": int(S.f(r.get("holder_count"))),
            "swaps": int(S.f(r.get("swaps"))),
            "age": S.f(r.get("open_timestamp")) or S.f(r.get("creation_timestamp")),
            "launchpad": r.get("launchpad_platform") or "",
            "smart": int(S.f(r.get("smart_degen_count"))),
            "top10": S.f(r.get("top_10_holder_rate")),
            "flags": flags,
            "ath": S.f(r.get("history_highest_market_cap")),
            "alpha": bool(al),
            "alpha_hours": ((al.get("listed_ago") or 0) / 3600.0) if al else None,
        })

    yield ("card", {"type": "trending", "data": {"rows": scored, "timeframe": timeframe}})

    clean = [s for s in scored if not any(l == "bad" for l, _ in s["flags"])
             and s["smart"] >= 3]
    clean.sort(key=lambda s: -s["smart"])
    if clean:
        txt = ["**%s 榜里我会先看这几个**（无红色风险 + 有聪明钱进场）：\n" % timeframe]
        for s in clean[:5]:
            txt.append("- **%s** · 市值 %s · 聪明钱 %d 个 · 前十 %s"
                       % (s["symbol"], S.usd(s["market_cap"]), s["smart"],
                          S.pct(s["top10"], 0)))
        txt.append("\n点任意一行展开全量分析。")
        yield ("text", {"chunk": "\n".join(txt)})
    else:
        yield ("text", {"chunk": "这一档里没有「无红色风险 + 聪明钱≥3」的标的，"
                                 "说明当前是纯 PVP 环境，建议空仓等下一波。"})


def show_alpha(hours=72):
    """近 N 小时新上 Binance Alpha 的 BSC 代币。上所是最强催化剂，这是最有价值的扫盘入口。"""
    yield ("step", {"id": "a1", "text": "拉取 Binance Alpha 全量名单…", "state": "run"})
    st = BA.status()
    yield ("step", {"id": "a1", "text": "Alpha 名单 %d 个（BSC %d 个），缓存 %s 秒前"
                    % (st["total"], st["bsc"], st.get("age")), "state": "ok"})
    rows = BA.recent(hours=hours)
    yield ("step", {"id": "a2", "text": "近 %dh 新上 %d 个" % (hours, len(rows)),
                    "state": "ok" if rows else "fail"})
    if not rows:
        yield ("text", {"chunk": "近 %d 小时没有新上 Alpha 的 BSC 代币。\n\n"
                                 "可以把窗口放宽，比如「Alpha 新上 168 小时」。" % hours})
        return

    # 补一份链上视角，Alpha 名单本身不含前十占比这类风控字段
    enriched = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        stats = list(pool.map(lambda r: _safe(lambda: G.token_stat(r["address"],
                                                                  chain=CHAIN)), rows))
    for r, stat in zip(rows, stats):
        row = dict(r)
        row["top10"] = S.f((stat or {}).get("top_10_holder_rate"))
        row["chain_holders"] = int(S.f((stat or {}).get("holder_count")))
        enriched.append(row)

    yield ("card", {"type": "alpha_list", "data": {"rows": enriched, "hours": hours,
                                                   "status": st}})
    fresh = [r for r in enriched if r["listed_ago"] < 24 * 3600]
    lines = ["近 %d 小时有 **%d 个** BSC 代币上了 Binance Alpha" % (hours, len(enriched))]
    if fresh:
        lines.append("，其中 **%d 个在 24 小时内**。\n" % len(fresh))
    else:
        lines.append("。\n")
    lines.append("")
    for r in enriched[:6]:
        h = r["listed_ago"] / 3600.0
        lines.append("- **%s** · %s上线 · 市值 %s · 24h 量 %s%s%s"
                     % (r["symbol"],
                        ("%d 分钟前" % max(1, int(h * 60))) if h < 1 else "%.1f 小时前" % h,
                        S.usd(r["market_cap"]), S.usd(r["volume_24h"]),
                        " · 官方 HOT" if r["hot_tag"] else "",
                        " · 前十 %s" % S.pct(r["top10"], 0) if r["top10"] else ""))
    lines.append("")
    lines.append("点任意一行展开全量分析。")
    yield ("text", {"chunk": "\n".join(lines)})


def show_smart_rank(period="7d"):
    yield ("step", {"id": "sm", "text": "拉取 BSC 聪明钱钱包榜（%s）…" % period, "state": "run"})
    rows = G.smart_money_rank(period=period, limit=30, chain=CHAIN)
    yield ("step", {"id": "sm", "text": "取回 %d 个钱包" % len(rows), "state": "ok"})
    out = []
    for r in rows:
        out.append({
            "address": r.get("address"),
            "avatar": r.get("avatar") or "",
            "twitter": r.get("twitter_username") or r.get("twitter_name") or "",
            "pnl": S.f(r.get("pnl_" + period)),
            "profit": S.f(r.get("realized_profit_" + period) or r.get("profit_" + period)),
            "winrate": S.f(r.get("winrate_" + period)),
            "buy": int(S.f(r.get("buy_" + period))),
            "sell": int(S.f(r.get("sell_" + period))),
            "balance": S.f(r.get("eth_balance") or r.get("sol_balance")
                           or r.get("arc_balance")),
            "tags": r.get("tags") or [],
            "last_active": S.f(r.get("last_active_timestamp")),
        })
    yield ("card", {"type": "smart_rank", "data": {"rows": out, "period": period}})
    yield ("text", {"chunk": "贴任意一个地址给我，我可以拉它的持仓和盈亏画像。"})


def analyze_wallet(address):
    yield ("step", {"id": "w", "text": "拉取钱包 %s…%s 的盈亏画像"
                    % (address[:8], address[-6:]), "state": "run"})
    with ThreadPoolExecutor(max_workers=4) as pool:
        f7 = pool.submit(_safe, lambda: G.wallet_stat(address, "7d", chain=CHAIN))
        f30 = pool.submit(_safe, lambda: G.wallet_stat(address, "30d", chain=CHAIN))
        fh = pool.submit(_safe, lambda: G.wallet_holdings(address, chain=CHAIN))
    s7, s30, holdings = f7.result() or {}, f30.result() or {}, fh.result() or []
    if not s7 and not s30:
        yield ("step", {"id": "w", "text": "查不到这个地址的交易记录", "state": "fail"})
        yield ("text", {"chunk": "这个地址在 BSC 上没有可用的交易画像，"
                                 "也可能它其实是个代币合约但 上游还没收录。"})
        return

    # 注意：wallet_stat 的周期字段（pnl/胜率/持仓周期/盈亏分布）实测**全是 0**，
    # 所以「7 天 PnL」这类只能从盈利榜的行里拿 —— 见 wallet_profile。
    prof = WP.profile(address, CHAIN)
    skill = WSK.wallet_skill(prof)

    tags = prof["tags"]
    tw_handle = prof["twitter"]["handle"] or s7.get("twitter_username") or ""
    yield ("step", {"id": "w", "text": "拿到画像%s%s%s"
                    % ("，终端 " + "/".join(prof["platform"]) if prof["platform"] else "",
                       "，身份 " + "/".join(prof["identity"]) if prof["identity"] else "",
                       "，绑定 @" + tw_handle if tw_handle else ""), "state": "ok"})
    if prof["tier"] == "full":
        per = prof["periods"].get("7d") or {}
        yield ("step", {"id": "wp",
                        "text": "7d 收益 %+.0f%% · 胜率 %.0f%% · 买%d/卖%d · 均持仓 %.1fh"
                                % (S.f(per.get("pnl")) * 100, S.f(per.get("winrate")) * 100,
                                   int(S.f(per.get("buy"))), int(S.f(per.get("sell"))),
                                   S.f(per.get("avg_holding_period")) / 3600),
                        "state": "ok"})
    else:
        yield ("step", {"id": "wp", "text": "该地址不在盈利榜索引里，只有终身口径数据",
                        "state": "fail"})
    yield ("step", {"id": "wsk", "text": "钱包评分 %d 分 · %s%s"
                    % (skill["score"], skill["verdict"],
                       "（打法：%s）" % " · ".join(skill["style"]) if skill["style"] else ""),
                    "state": "ok"})

    profile = None
    if tw_handle:
        yield ("step", {"id": "wx", "text": "该钱包绑定了 X 账号 @%s，拉时间线" % tw_handle,
                        "state": "run"})
        profile = X.profile(tw_handle)
        yield ("step", {"id": "wx",
                        "text": ("@%s · %s 粉丝" % (tw_handle,
                                                    "{:,}".format(profile["followers"]))
                                 if profile
                                 else "@%s 时间线读不到（未开放嵌入或正在限流冷却）"
                                      % tw_handle),
                        "state": "ok" if profile else "fail"})

    yield ("card", {"type": "wallet", "data": {
        "address": address, "d7": s7, "d30": s30, "holdings": holdings[:20],
        "tags": tags,
        "twitter": {"handle": tw_handle,
                    "name": s7.get("twitter_name") or s30.get("twitter_name") or "",
                    "fans": S.f(s7.get("twitter_fans_num")),
                    "avatar": s7.get("avatar") or ""},
        "profile": profile,
        "fund_from": s7.get("fund_from") or s30.get("fund_from") or "",
        "balance": S.f(s7.get("balance") or s30.get("balance")),
        "holdings_note": not holdings,
        "chips": {"tier": prof["tier"], "platform": prof["platform"],
                  "identity": prof["identity"], "risk": prof["risk"],
                  "periods": prof["periods"], "style": skill["style"],
                  "score": skill["score"], "grade": skill["grade"]},
    }})
    yield ("card", {"type": "skill", "data": skill})

    per7 = prof["periods"].get("7d") or {}
    lines = ["**%s…%s**" % (address[:6], address[-4:])]
    if tags:
        lines[0] += "　`" + "` `".join(tags) + "`"
    lines.append("")
    lines.append("**钱包评分 %d 分（%s）** —— %s"
                 % (skill["score"], skill["grade"], skill["verdict"]))
    if skill["style"]:
        lines.append("打法：**%s**" % " · ".join(skill["style"]))
    lines.append("")
    if per7:
        lines.append("7 天 收益 %+.1f%%、胜率 %.0f%%、买 %d 卖 %d、平均持仓 %.1f 小时。"
                     % (S.f(per7.get("pnl")) * 100, S.f(per7.get("winrate")) * 100,
                        int(S.f(per7.get("buy"))), int(S.f(per7.get("sell"))),
                        S.f(per7.get("avg_holding_period")) / 3600))
    else:
        lines.append("*该地址不在盈利榜索引里，上游单钱包接口不返回周期数据，"
                     "所以没有胜率/持仓周期，只能按累计口径看。*")
    lines.append("累计已实现盈利 %s，累计成交额 %s，当前余额 %.2f BNB。"
                 % (S.usd(prof["lifetime"]["realized_profit"]),
                    S.usd(prof["lifetime"]["total_volume"]),
                    prof["lifetime"]["balance"]))
    if prof["platform"]:
        lines.append("交易终端：**%s**（只说明在哪儿下单，不代表水平）"
                     % " / ".join(prof["platform"]))
    if s7.get("fund_from"):
        lines.append("初始资金来源：**%s**。" % s7["fund_from"])
    if tw_handle:
        lines.append("绑定 X：[@%s](https://x.com/%s)%s"
                     % (tw_handle, tw_handle,
                        "（%s 粉丝）" % "{:,}".format(int(S.f(s7.get("twitter_fans_num"))))
                        if s7.get("twitter_fans_num") else ""))
    if not holdings:
        lines.append("")
        lines.append("*持仓明细需要 上游登录态，未登录时该接口返回空 —— "
                     "想看持仓请直接开 上游网页版。*")
    lines.append("")
    lines.append("把具体的 CA 发我，可以看这个地址在那个盘里的进出。")
    yield ("text", {"chunk": "\n".join(lines)})


MAKER_TOKEN_TAG = {"top_holder": "大户", "transfer_in": "转入建仓",
                   "bundler": "捆绑钱包", "sniper": "狙击手", "whale": "巨鲸",
                   "transfer_out": "转出", "fomo": "追高买入", "smart_degen": "聪明钱"}


def analyze_wallet_in_token(addrs):
    """两个地址一起贴：看某个钱包在某个盘里的进出。

    哪个是币哪个是钱包不靠地址长相判断（两者都是 20 字节，长得一模一样），
    而是拿去查一次代币信息 —— 查得到 symbol 的那个是币。
    """
    yield ("step", {"id": "wt", "text": "两个地址，先判断哪个是代币", "state": "run"})
    ca = wallet = None
    for a in addrs:
        info = _safe(lambda a=a: G.token_info(a, chain=CHAIN)) or {}
        if info.get("symbol") and not ca:
            ca, ca_info = a, info
        else:
            wallet = a
    if not ca or not wallet:
        yield ("step", {"id": "wt", "text": "这两个地址里没有识别出代币合约", "state": "fail"})
        yield ("text", {"chunk": "这两个地址我都当不成代币合约。想看某个钱包在某个盘里的"
                                 "进出，请一次给我 **一个代币 CA + 一个钱包地址**。"})
        return
    yield ("step", {"id": "wt", "text": "代币 %s · 钱包 %s…%s"
                    % (ca_info.get("symbol"), wallet[:8], wallet[-6:]), "state": "ok"})

    yield ("step", {"id": "wt2", "text": "拉持仓明细 / 前排名次 / 该地址的成交流水",
                    "state": "run"})
    with ThreadPoolExecutor(max_workers=3) as pool:
        fh = pool.submit(_safe, lambda: G.token_holders(ca, limit=100, chain=CHAIN))
        ft = pool.submit(_safe, lambda: G.trades(ca, limit=100, maker=wallet, chain=CHAIN))
        fb = pool.submit(_safe, lambda: G.top_buyers(ca, chain=CHAIN))
    holders, trades_, tb = fh.result() or [], ft.result() or [], fb.result() or {}

    low = wallet.lower()
    row = next((h for h in holders if (h.get("address") or "").lower() == low), None)
    hi = (tb.get("holderInfo") or [])
    rank = next((i + 1 for i, x in enumerate(hi)
                 if (x.get("wallet_address") or "").lower() == low), None)

    buys = [t for t in trades_ if t.get("event") == "buy"]
    sells = [t for t in trades_ if t.get("event") == "sell"]
    yield ("step", {"id": "wt2", "text": "成交流水 %d 条（买 %d / 卖 %d）%s"
                    % (len(trades_), len(buys), len(sells),
                       "，Top100 持有人第 %s 位" % row.get("wallet_tag_v2")
                       if row and row.get("wallet_tag_v2") else ""),
                    "state": "ok" if trades_ or row else "fail"})

    if not row and not trades_:
        yield ("text", {"chunk": "没查到 `%s…%s` 在 **%s** 上的任何记录 —— "
                                 "它可能从没碰过这个盘，或者持仓已经掉出 Top100 "
                                 "且成交流水超出了上游的返回窗口。"
                        % (wallet[:8], wallet[-6:], ca_info.get("symbol"))})
        return

    r = row or {}
    mtags = [MAKER_TOKEN_TAG.get(t, t) for t in (r.get("maker_token_tags") or [])]
    wtags = [t for t in (r.get("tags") or []) if t != "gmgn"]
    PLAT = {"fomo": "Fomo", "axiom": "Axiom", "padre": "Padre", "gmgn": "GMGN"}
    platforms = [PLAT[t] for t in (r.get("tags") or []) if t in PLAT]
    realized, unreal = S.f(r.get("realized_profit")), S.f(r.get("unrealized_profit"))
    signals, metrics = [], []

    metrics.append(S._metric("已实现盈利", S.usd(realized),
                             "good" if realized > 0 else "bad"))
    metrics.append(S._metric("未实现盈亏", S.usd(unreal),
                             "good" if unreal > 0 else "neutral"))
    metrics.append(S._metric("总盈亏", S.usd(S.f(r.get("profit"))),
                             "good" if S.f(r.get("profit")) > 0 else "bad"))
    if r.get("profit_change") is not None:
        metrics.append(S._metric("收益率", "%+.1f%%" % (S.f(r.get("profit_change")) * 100),
                                 "good" if S.f(r.get("profit_change")) > 0 else "bad"))
    metrics.append(S._metric("当前持仓", S.pct(r.get("amount_percentage"), 3)))
    metrics.append(S._metric("持仓市值", S.usd(r.get("usd_value"))))
    metrics.append(S._metric("建仓成本", S.usd(r.get("cost"))))
    metrics.append(S._metric("买 / 卖 笔数", "%s / %s" % (int(S.f(r.get("buy_tx_count_cur"))),
                                                          int(S.f(r.get("sell_tx_count_cur"))))))

    if rank:
        signals.append(S._sig("info", "前排第 %d 名买入者" % rank))
    if r.get("wallet_tag_v2"):
        signals.append(S._sig("info", "Top100 持有人 %s" % r["wallet_tag_v2"]))
    if mtags:
        signals.append(S._sig("info", "该地址在这个盘上的标记：%s" % "、".join(mtags)))
    # 买入笔数 0 的正确读法：**这个地址上**没有买单，不等于这个人没买过。
    # 实测过一个案例：Fomo 里明明有 Buy 记录，链上这个地址却只有卖单 ——
    # 因为 Fomo / Axiom 这类托管式终端是账户级视图，真实买入发生在终端的
    # 执行地址上，再把币转给用户地址。地址级索引器恢复不了另一个地址上的交易。
    custodial = [p for p in ("Fomo", "Axiom", "Padre") if p in platforms]
    if int(S.f(r.get("buy_tx_count_cur"))) == 0 and "转入建仓" in mtags:
        signals.append(S._sig("warn", "这个地址上没有买单，筹码是**转账进来的**",
                              "不代表这个人没买过 —— 只代表买入不在这个地址上发生"))
        if custodial:
            signals.append(S._sig("warn", "该钱包用过 %s（托管式终端）" % "、".join(custodial),
                                  "这类终端在自己的执行地址上下单再把币转给你，"
                                  "所以链上只看得到转入。真实成本请以终端内的记录为准"))
        if S.f(r.get("cost")) > 0:
            signals.append(S._sig("bad", "成本与收益率不可信",
                                  "没有买单就没有真实成交价，上游的 cost 是按转入时点"
                                  "估算的。实测过一例：估出来的成本比终端记录的实际投入"
                                  "低 32%，据此算的收益率会明显虚高"))
    elif not buys and sells:
        signals.append(S._sig("warn", "流水里只有卖单，没有买单",
                              "要么筹码是转入的，要么买入时间超出了上游流水的返回窗口"))
    if realized > 0 and S.f(r.get("amount_percentage")) > 0:
        signals.append(S._sig("good", "已经落袋 %s，且仍持有 %s"
                              % (S.usd(realized), S.pct(r.get("amount_percentage"), 3)),
                              "回本后留底仓，典型的顺风加仓/减仓打法"))
    if wtags:
        signals.append(S._sig("info", "钱包标签：%s" % "、".join(wtags)))

    yield ("card", {"type": "skill", "data": {
        "id": "wallet_token", "title": "%s 在 %s 上的进出"
        % (wallet[:6] + "…" + wallet[-4:], ca_info.get("symbol")),
        "score": None, "verdict":
            ("转入建仓、已实现 %s" % S.usd(realized)) if "转入建仓" in mtags
            else ("已实现 %s" % S.usd(realized)),
        "signals": signals, "metrics": metrics, "data": {}}})

    if trades_:
        yield ("card", {"type": "trades", "data": {"rows": trades_[:25],
                                                   "symbol": ca_info.get("symbol")}})

    lines = ["### `%s…%s` 在 **%s** 上的进出\n"
             % (wallet[:8], wallet[-6:], ca_info.get("symbol"))]
    lines.append("已实现盈利 **%s**，未实现 %s，当前仍持 %s（市值 %s）。"
                 % (S.usd(realized), S.usd(unreal),
                    S.pct(r.get("amount_percentage"), 3), S.usd(r.get("usd_value"))))
    lines.append("")
    lines.append("链上抓到 **%d 条成交流水**：买 %d 笔 / 卖 %d 笔。"
                 % (len(trades_), len(buys), len(sells)))
    if not buys and "转入建仓" in mtags:
        lines.append("")
        lines.append("> ⚠️ **这个地址上没有买单** —— `maker_token_tags` 标着 "
                     "`transfer_in`，筹码是转进来的。**这不代表这个人没买过**，"
                     "只代表买入不在这个地址上发生。"
                     + ("\n>\n> 该钱包用过 **%s** 这类托管式终端 —— 它们在自己的执行"
                        "地址上下单、再把币转给你，所以链上只看得到转入。"
                        % "、".join(custodial) if custodial else ""))
        lines.append(">")
        lines.append("> 因此 **`cost` 和收益率都不可信**：没有买单就没有真实成交价，"
                     "上游只能按转入时点估。实测过一例，估出来的成本比终端里记录的"
                     "实际投入低 32%，据此算的收益率会明显虚高 —— "
                     "要核对真实成本，请以你下单的那个终端里的记录为准。")
    if mtags:
        lines.append("")
        lines.append("盘上标记：**%s**" % "、".join(mtags))
    yield ("text", {"chunk": "\n".join(lines)})


def analyze_x(handle):
    yield ("step", {"id": "x", "text": "拉取 @%s 的公开时间线…" % handle, "state": "run"})
    prof = X.profile(handle)
    if not prof:
        yield ("step", {"id": "x", "text": "拉不到 @%s（私密号/不存在/被限流）" % handle,
                        "state": "fail"})
        yield ("text", {"chunk": "拿不到 @%s 的公开时间线。免 key 通道只能读公开账号。"
                        % handle})
        return
    tl = X.timeline(handle)
    yield ("step", {"id": "x", "text": "%s 粉丝 · 最近 %d 条推文"
                    % ("{:,}".format(prof["followers"]), len(tl)), "state": "ok"})

    cas = {}
    for t in tl:
        for m in ADDR_RE.findall(t["text"]):
            cas.setdefault(m.lower(), []).append(t)
    for t in tl:
        for m in SYMBOL_RE.findall(t["text"]):
            cas.setdefault("$" + m.upper(), []).append(t)

    narratives = X.classify_narrative([t["text"] for t in tl[:50]])
    yield ("card", {"type": "x_profile", "data": {
        "profile": prof, "tweets": tl[:15],
        "mentioned": [{"key": k, "count": len(v),
                       "engagement": sum(x["likes"] + x["retweets"] * 2 for x in v)}
                      for k, v in sorted(cas.items(), key=lambda kv: -len(kv[1]))[:12]],
        "narratives": narratives}})
    yield ("text", {"chunk": "@%s（%s 粉丝）近 7 天发 %d 条，平均互动 %s。"
                             "时间线里提到 %d 个代币标的。\n\n"
                             "叙事偏好：%s"
                    % (prof["handle"], "{:,}".format(prof["followers"]), prof["posts_7d"],
                       "{:,}".format(prof["avg_engagement"]), len(cas),
                       " / ".join(n["label"] for n in narratives) or "未识别")})


def answer_chat(question):
    ctx = get_context()
    if not ctx:
        yield ("text", {"chunk": "我这边没有可追问的上下文了。先发一个 CA 让我分析，"
                                 "之后就可以直接问「为什么这么打分」「前排到底谁在卖」这类问题。"})
        return
    yield ("step", {"id": "chat", "text": "基于上一次分析的数据回答追问", "state": "run"})
    gen = ai_layer.answer_followup(question, ctx)
    if not gen:
        yield ("step", {"id": "chat", "text": "追问需要配置 AI 接口", "state": "fail"})
        yield ("text", {"chunk": "追问功能要接 AI 才能用 —— 在左侧栏「设置」里填 API Key。\n\n"
                                 "不配也能用，只是得靠关键词查询："
                                 "`0x… 前排跑了没` / `0x… 聪明钱` / `0x… 叙事热度`。"})
        return
    got = False
    try:
        for piece in gen:
            got = True
            yield ("text", {"chunk": piece})
    except Exception:
        pass
    yield ("step", {"id": "chat", "text": "已回答" if got else "AI 无输出",
                    "state": "ok" if got else "fail"})
    if not got:
        yield ("text", {"chunk": "AI 没有返回内容，检查一下设置里的接口配置。"})


HELP_TEXT = """我是接在 公开链上数据上的链上分析 Agent，只跑 **BSC**。

**直接发这些东西给我**
- `0x…` 合约地址 → 五项技能全跑一遍，出综合分
- `0x…` 钱包地址 → 盈亏画像 + 持仓
- `$SYMBOL` → 在热门榜里找同名币
- `@handle` 或 x.com 链接 → 账号叙事画像
- 「热门 / 1h 榜 / 现在什么值得看」→ 榜单 + 快速打标
- 「聪明钱榜」→ BSC 盈利钱包排行

**想只看某一项，加个关键词就行**
> `0x… 前排跑了没` · `0x… 看下K线` · `0x… 聪明钱` · `0x… 安全吗` · `0x… 叙事热度`
"""

UNKNOWN_TEXT = """没太理解「%s」。

我认得的输入：合约地址 `0x…`、钱包地址、`$SYMBOL`、`@推特号`，
或者直接说「热门」「Alpha 新上」「聪明钱榜」。发 `帮助` 看完整用法。

*想用自然语言随便问，可以在左侧栏「设置」里接一个 AI 接口 —— 接了之后
意图理解、结论撰写、追问都会走 AI，但打分永远还是规则引擎算的。*
"""
