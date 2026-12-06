"""AI 接入层 —— 规则引擎之上的可选薄层。

三个接入点，各自独立开关，任何一个失败都静默回落到规则引擎：

  ① 意图理解   自然语言问句 → 该跑哪些技能 / 提取 CA
               规则路由先跑，只有它判不出（unknown）或问句里有额外语义时才问 AI
  ② 结论撰写   吃 skills.py 算好的结构化结果 → 写成人话，流式吐出
  ③ 追问       基于上一次分析的数据做多轮问答

**AI 永远不参与打分。** 分数、信号、判定全部由 skills.py 产出，
AI 只能引用不能修改——所以开不开 AI，同一个 CA 的评分完全一致。
这是刻意的：结论要可复现，否则没法用来做决策。
"""
from __future__ import annotations

import json

import config
import llm

SKILL_IDS = ["catalyst", "ca_audit", "early_buyers", "smart_money", "kline", "x_narrative"]

INTENT_SYSTEM = """你是一个 BSC 链上分析工具的意图解析器。用户会用自然语言提问，
你要判断该跑哪些分析技能，以及问句里有没有合约地址/钱包地址/代币符号/推特账号。

可选技能（可多选）：
  catalyst      是否上了 Binance Alpha、上所催化剂
  ca_audit      合约安全：蜜罐、税、开源、LP、控盘、Dev 画像
  early_buyers  前排 Top70 买入者现在跑没跑、抛压
  smart_money   聪明钱与大户结构、持仓盈亏
  kline         K 线形态、技术面、趋势
  x_narrative   X 叙事、讨论热度、KOL、Web2 叙事源

可选动作：
  token         分析某个代币（需要 address）
  wallet        分析某个钱包（需要 address）
  x_profile     分析某个推特账号（需要 handle）
  trending      热门榜
  alpha         近期上 Binance Alpha 的代币
  smart_rank    盈利钱包排行
  help          用法说明
  chat          用户在追问上一次的分析结果，不需要重新取数"""

NARRATIVE_SYSTEM = """你是一个 BSC meme 盘分析师，为交易者写简报。

**铁律：**
1. 分数、信号、判定已由规则引擎算好，你只能引用，**绝对不能修改或重算**。
2. 不许编造任何数字。所有数据都在给你的 JSON 里，没有的就不写。
3. 不做投资建议式的煽动（"必涨""上车"），只陈述事实与风险。
4. 用中文，简报口吻，直接说结论。不要开场寒暄，不要复述我给你的字段名。

**结构：**
- 开头一句话定性：这是个什么盘、当前处在什么阶段。
- 如果有 Binance Alpha 催化剂，第二句必须点出来（上所时间是最重要的时效信息）。
- 然后 3~5 条要点，把不同技能的结论**串起来讲因果**，而不是逐项罗列。
  比如"前排已清仓但聪明钱没进来，说明换手完成却没有新资金接力"。
- 最后单独一段列出必须知道的风险（引用 bad 级信号）。
- 全文控制在 350 字以内。

**你的价值在于交叉验证**：规则引擎给的是并列的单项结论，
你要找出它们之间互相印证或互相矛盾的地方。"""


# --------------------------------------------------------------------------
# ① 意图理解
# --------------------------------------------------------------------------
def parse_intent(query, has_context=False):
    """返回 {intent, skills, address, handle, hours...} 或 None（不可用/解析失败）。"""
    a = config.ai()
    if not (a.get("use_for_intent") and llm.available()):
        return None
    hint = ('{"intent":"token|wallet|x_profile|trending|alpha|smart_rank|help|chat",'
            '"address":"0x… 或 null","handle":"推特号或 null",'
            '"symbol":"代币符号或 null","hours":72,'
            '"skills":["ca_audit","kline"],"reason":"一句话说明"}')
    ctx = "\n注意：用户刚看过一次分析结果，如果这是针对那次结果的追问，intent 用 chat。" \
        if has_context else ""
    out = llm.ask_json("用户输入：%s%s" % (query, ctx),
                       system=INTENT_SYSTEM, schema_hint=hint)
    if not isinstance(out, dict) or not out.get("intent"):
        return None
    skills = [s for s in (out.get("skills") or []) if s in SKILL_IDS]
    return {
        "intent": out["intent"],
        "address": (out.get("address") or "").strip() or None,
        "handle": (out.get("handle") or "").strip() or None,
        "symbol": (out.get("symbol") or "").strip() or None,
        "hours": int(out.get("hours") or 72),
        "skills": skills or SKILL_IDS,
        "focused": bool(skills) and len(skills) < len(SKILL_IDS),
        "reason": (out.get("reason") or "")[:120],
        "by_ai": True,
    }


# --------------------------------------------------------------------------
# ② 结论撰写
# --------------------------------------------------------------------------
def _compact_skill(r):
    """喂给模型的精简视图：留判定和信号，去掉大数组（K 线、持有人明细等）。"""
    return {
        "技能": r["title"], "分数": r["score"], "结论": r["verdict"],
        "指标": [{"项": m["label"], "值": m["value"]} for m in (r.get("metrics") or [])[:8]],
        "信号": [{"级别": g["level"], "内容": g["text"],
                  "补充": g.get("detail")} for g in (r.get("signals") or [])[:12]],
    }


def build_narrative_payload(header, results, comp, catalyst_r=None):
    a = (header.get("alpha") or {})
    return {
        "代币": {
            "符号": header.get("symbol"), "名称": header.get("name"),
            "市值": header.get("market_cap"), "流动性": header.get("liquidity"),
            "持有人": header.get("holder_count"),
            "开盘距今小时": round((header.get("age_seconds") or 0) / 3600, 1),
            "涨跌": header.get("changes"), "成交额": header.get("volume"),
            "买卖笔数": header.get("txs"),
        },
        "BinanceAlpha": ({"已上": True,
                          "上线距今小时": round((a.get("listed_ago") or 0) / 3600, 2),
                          "官方HOT": a.get("hot_tag"),
                          "已上主站现货": a.get("listing_cex"),
                          "积分倍数": a.get("mul_point"),
                          "已下架": bool(a.get("offsell") or a.get("offline"))}
                         if a.get("on_alpha") else {"已上": False}),
        "综合": {"分数": comp["score"], "评级": comp["grade"], "建议": comp["action"],
                 "催化剂调整": comp.get("catalyst_adj", 0),
                 "红色警报数": comp["bad_count"], "黄色提示数": comp["warn_count"]},
        "各项": [_compact_skill(r) for r in
                 (([catalyst_r] if catalyst_r else []) + results)],
    }


def narrate_stream(header, results, comp, catalyst_r=None):
    """流式生成结论。返回字符串生成器，或 None（不可用时调用方回落规则版）。"""
    a = config.ai()
    if not (a.get("use_for_narrative") and llm.available()):
        return None
    payload = build_narrative_payload(header, results, comp, catalyst_r)
    gen = llm.chat(
        [{"role": "user",
          "content": "规则引擎的分析结果如下，据此写简报：\n\n"
                     + json.dumps(payload, ensure_ascii=False, indent=1)}],
        system=NARRATIVE_SYSTEM, stream=True)
    return gen


# --------------------------------------------------------------------------
# ③ 追问
# --------------------------------------------------------------------------
CHAT_SYSTEM = """你在回答用户对一次 BSC 链上分析结果的追问。
分析数据在下面的 JSON 里，**只能基于它回答**，没有的信息直接说数据里没有，
不要猜、不要编数字。中文，简洁，直接答问题。"""


def answer_followup(question, context):
    """基于上次分析的结构化数据回答追问。返回生成器或 None。"""
    a = config.ai()
    if not (a.get("use_for_chat") and llm.available() and context):
        return None
    return llm.chat(
        [{"role": "user",
          "content": "分析数据：\n%s\n\n用户追问：%s"
                     % (json.dumps(context, ensure_ascii=False)[:14000], question)}],
        system=CHAT_SYSTEM, stream=True)
