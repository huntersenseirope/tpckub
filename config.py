# 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"""本地配置（含 AI 接口）。

设计原则：
  1. **默认不启用 AI。** 不填 key 就是纯规则引擎，行为和现在完全一致。
  2. **AI 不改分数。** 打分永远由 skills.py 的确定性规则产出；LLM 只负责
     「理解你在问什么」和「把结构化结果写成人话」。这样开不开 AI，
     同一个 CA 的评分不会变——否则结论就不可复现了。
  3. key 存在本地 config.json，只读一次进内存；对前端一律返回打码值。

支持三类后端，全部走标准库 urllib，不引入 SDK：
  anthropic  Claude Messages API
  openai     任何 OpenAI 兼容的 /chat/completions（OpenAI、DeepSeek、Kimi、
             OpenRouter、vLLM、Ollama…改 base_url 就行）
  none       关闭
"""
from __future__ import annotations

import json
import os
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.path.join(HERE, "config.json")

DEFAULTS = {
    "ai": {
        "enabled": False,
        "provider": "anthropic",          # anthropic | openai | none
        "api_key": "",
        "base_url": "",                   # 留空用各家默认
        "model": "",                      # 留空用各家默认
        "max_tokens": 1200,
        "temperature": 0.3,
        "timeout": 60,
        # 三个独立开关：想只开一个也行
        "use_for_intent": True,           # 意图理解（自然语言 → 跑哪些技能）
        "use_for_narrative": True,        # 结论撰写（结构化结果 → 人话）
        "use_for_chat": True,             # 追问（基于本次分析数据多轮问答）
    },
    "analysis": {
        "mention_window_hours": 24,
        "kol_warm_limit": 140,
        "top_discussion": 8,
    },
    # GMGN 官方 OpenAPI。**只收 API Key，不收私钥** ——
    # 私钥是交易签名凭证，有它就能代用户下单；本项目只做分析、不做写操作，
    # 所以这里连字段都不设，gmgn_openapi.py 里也没有任何签名逻辑。
    # 不填则走公开端点，功能完整，只是钱包画像的周期字段拿不到。
    "data_source": {
        "gmgn_api_key": "",
        "prefer_official": True,
        # 绑定记忆 —— 存下来是为了让面板重开后能显示「已绑定」而**不用再打一次 API**。
        # 之前只有掩码 key 出现在输入框的 placeholder 里，看起来跟没绑一样，
        # 用户每次都会重新填一遍、再点一次「测试连接」，白耗配额。
        "gmgn_bound_at": 0,        # 首次保存这把 key 的时间（unix 秒）
        "gmgn_verified_at": 0,     # 上次「测试连接」成功的时间
        "gmgn_verify_ok": False,   # 上次校验结果
        # 失败时的原因。**成功时留空** —— 成功摘要不能存成句子，
        # 否则存的是哪种语言的句子、界面切到另一种语言就翻不动了（踩过）。
        "gmgn_verify_note": "",
        "gmgn_verify_wallets": 0,  # 校验成功时官方返回的关联钱包数，界面按语言渲染
    },
}

PROVIDER_DEFAULTS = {
    "anthropic": {"base_url": "https://api.anthropic.com",
                  "model": "claude-sonnet-5",
                  "label": "Anthropic Claude",
                  "key_hint": "sk-ant-…"},
    "openai": {"base_url": "https://api.openai.com/v1",
               "model": "gpt-4o-mini",
               "label": "OpenAI 兼容（含 DeepSeek / Kimi / OpenRouter / Ollama）",
               "key_hint": "sk-…（本地 Ollama 可填任意值）"},
}

_lock = threading.Lock()
_cache = {"data": None, "mtime": 0}


def _deep_merge(base, override):
    out = dict(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def _from_env():
    """环境变量优先级高于 config.json —— 部署时不用落盘 key。"""
    env = {}
    key = os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("OPENAI_API_KEY") \
        or os.environ.get("MEMEX_AGENT_AI_KEY")
    if key:
        env["api_key"] = key
        env["enabled"] = True
        if os.environ.get("OPENAI_API_KEY") and not os.environ.get("ANTHROPIC_API_KEY"):
            env["provider"] = "openai"
    for var, field, cast in (("MEMEX_AGENT_AI_PROVIDER", "provider", str),
                             ("MEMEX_AGENT_AI_MODEL", "model", str),
                             ("MEMEX_AGENT_AI_BASE_URL", "base_url", str)):
        if os.environ.get(var):
            env[field] = cast(os.environ[var])
    return {"ai": env} if env else {}


def load(force=False):
    with _lock:
        try:
            mtime = os.path.getmtime(CONFIG_FILE)
        except OSError:
            mtime = 0
        if _cache["data"] is not None and not force and mtime == _cache["mtime"]:
            return _cache["data"]
        disk = {}
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as fp:
                disk = json.load(fp)
        except Exception:
            disk = {}
        data = _deep_merge(_deep_merge(DEFAULTS, disk), _from_env())
        _cache.update({"data": data, "mtime": mtime})
        return data


def save(patch):
    """只落盘用户显式改过的字段，环境变量注入的不写回。"""
    cur = {}
    try:
        with open(CONFIG_FILE, "r", encoding="utf-8") as fp:
            cur = json.load(fp)
    except Exception:
        cur = {}
    merged = _deep_merge(cur, patch or {})
    with _lock:
        tmp = CONFIG_FILE + ".tmp"
        # 文件里有 API Key，创建时就限成 0600，别依赖 umask
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            json.dump(merged, fp, ensure_ascii=False, indent=2)
        os.replace(tmp, CONFIG_FILE)
        try:
            os.chmod(CONFIG_FILE, 0o600)
        except OSError:
            pass
        _cache["data"] = None
    return load(force=True)


def ai():
    return load()["ai"]


def data_source():
    """GMGN OpenAPI 配置。环境变量 GMGN_API_KEY 优先级更高。"""
    ds = dict(load().get("data_source") or {})
    env = os.environ.get("GMGN_API_KEY")
    if env:
        ds["gmgn_api_key"] = env
    return ds


def mask(key):
    if not key:
        return ""
    if len(key) <= 10:
        return "•" * len(key)
    return key[:6] + "•" * 8 + key[-4:]


def public():
    """给前端的视图：key 一律打码，并附上各家默认值方便填表。"""
    cfg = load()
    a = dict(cfg["ai"])
    a["api_key_masked"] = mask(a.get("api_key"))
    a["has_key"] = bool(a.get("api_key"))
    a["from_env"] = bool(os.environ.get("ANTHROPIC_API_KEY")
                         or os.environ.get("OPENAI_API_KEY")
                         or os.environ.get("MEMEX_AGENT_AI_KEY"))
    a.pop("api_key", None)
    ds = dict(cfg.get("data_source") or {})
    env_key = os.environ.get("GMGN_API_KEY")
    ds["gmgn_api_key_masked"] = mask(env_key or ds.get("gmgn_api_key"))
    ds["has_gmgn_key"] = bool(env_key or ds.get("gmgn_api_key"))
    ds["from_env"] = bool(env_key)
    ds.pop("gmgn_api_key", None)
    return {"ai": a, "analysis": cfg["analysis"], "data_source": ds,
            "providers": PROVIDER_DEFAULTS}
