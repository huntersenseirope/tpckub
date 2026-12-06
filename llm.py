"""LLM 客户端 —— 零依赖，支持 Anthropic 与任意 OpenAI 兼容后端。

不引入任何 SDK：两家的 HTTP 协议都用 urllib 直接拼。支持流式，
所以 AI 写的结论可以边生成边推给前端，和现在的打字机效果是同一条通路。

**这个模块永远不参与打分。** 它只做两件事：
  · 把自然语言问句解析成结构化意图（该跑哪些技能、CA 是哪个）
  · 把 skills.py 算好的结构化结果写成人话

没配 key 时所有函数返回 None，调用方自动回落到规则引擎。
"""
from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request

import config

_stats = {"calls": 0, "errors": 0, "last_error": None, "last_latency": None,
          "in_tokens": 0, "out_tokens": 0}
_stats_lock = threading.Lock()


class LLMError(Exception):
    pass


def available():
    a = config.ai()
    return bool(a.get("enabled") and a.get("api_key")
                and a.get("provider") in ("anthropic", "openai"))


def _resolved():
    a = dict(config.ai())
    d = config.PROVIDER_DEFAULTS.get(a.get("provider")) or {}
    a["base_url"] = (a.get("base_url") or d.get("base_url") or "").rstrip("/")
    a["model"] = a.get("model") or d.get("model") or ""
    return a


def stats():
    with _stats_lock:
        out = dict(_stats)
    out["available"] = available()
    a = _resolved()
    out["provider"] = a.get("provider")
    out["model"] = a.get("model")
    return out


def _post(url, payload, headers, timeout, stream=False):
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"),
                                headers=headers, method="POST")
    try:
        resp = urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", "replace")[:400]
        except Exception:
            pass
        raise LLMError("HTTP %s %s" % (exc.code, body))
    except Exception as exc:
        raise LLMError(str(exc))
    if stream:
        return resp
    raw = resp.read().decode("utf-8", "replace")
    resp.close()
    try:
        return json.loads(raw)
    except ValueError:
        raise LLMError("非 JSON 响应")


def _sse_lines(resp):
    buf = b""
    for chunk in iter(lambda: resp.read(1), b""):
        buf += chunk
        if buf.endswith(b"\n\n"):
            for line in buf.decode("utf-8", "replace").splitlines():
                if line.startswith("data:"):
                    yield line[5:].strip()
            buf = b""


# --------------------------------------------------------------------------
# 两家协议
# --------------------------------------------------------------------------
def _anthropic(system, messages, a, stream):
    url = a["base_url"] + "/v1/messages"
    headers = {"content-type": "application/json", "x-api-key": a["api_key"],
               "anthropic-version": "2023-06-01"}
    payload = {"model": a["model"], "max_tokens": int(a["max_tokens"]),
               "temperature": float(a["temperature"]), "messages": messages}
    if system:
        payload["system"] = system
    if not stream:
        doc = _post(url, payload, headers, a["timeout"])
        usage = doc.get("usage") or {}
        text = "".join(b.get("text", "") for b in (doc.get("content") or [])
                       if b.get("type") == "text")
        return text, (usage.get("input_tokens", 0), usage.get("output_tokens", 0))

    payload["stream"] = True
    resp = _post(url, payload, headers, a["timeout"], stream=True)

    def gen():
        try:
            for data in _sse_lines(resp):
                if not data or data == "[DONE]":
                    continue
                try:
                    ev = json.loads(data)
                except ValueError:
                    continue
                if ev.get("type") == "content_block_delta":
                    piece = (ev.get("delta") or {}).get("text")
                    if piece:
                        yield piece
        finally:
            resp.close()
    return gen(), None


def _openai(system, messages, a, stream):
    url = a["base_url"] + "/chat/completions"
    headers = {"content-type": "application/json",
               "authorization": "Bearer " + a["api_key"]}
    msgs = ([{"role": "system", "content": system}] if system else []) + messages
    payload = {"model": a["model"], "messages": msgs,
               "max_tokens": int(a["max_tokens"]),
               "temperature": float(a["temperature"])}
    if not stream:
        doc = _post(url, payload, headers, a["timeout"])
        usage = doc.get("usage") or {}
        choices = doc.get("choices") or [{}]
        text = ((choices[0].get("message") or {}).get("content")) or ""
        return text, (usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0))

    payload["stream"] = True
    resp = _post(url, payload, headers, a["timeout"], stream=True)

    def gen():
        try:
            for data in _sse_lines(resp):
                if not data or data == "[DONE]":
                    continue
                try:
                    ev = json.loads(data)
                except ValueError:
                    continue
                for ch in (ev.get("choices") or []):
                    piece = (ch.get("delta") or {}).get("content")
                    if piece:
                        yield piece
        finally:
            resp.close()
    return gen(), None


# --------------------------------------------------------------------------
# 对外
# --------------------------------------------------------------------------
def chat(messages, system=None, stream=False):
    """返回文本（stream=False）或字符串生成器（stream=True）。不可用时返回 None。"""
    if not available():
        return None
    a = _resolved()
    t0 = time.time()
    try:
        fn = _anthropic if a["provider"] == "anthropic" else _openai
        out, usage = fn(system, messages, a, stream)
    except LLMError as exc:
        with _stats_lock:
            _stats["errors"] += 1
            _stats["last_error"] = str(exc)[:200]
        return None
    with _stats_lock:
        _stats["calls"] += 1
        _stats["last_latency"] = round(time.time() - t0, 2)
        _stats["last_error"] = None
        if usage:
            _stats["in_tokens"] += usage[0] or 0
            _stats["out_tokens"] += usage[1] or 0
    return out


def ask_json(prompt, system=None, schema_hint=""):
    """要一段 JSON 回来。解析失败返回 None，绝不让脏输出污染下游。"""
    sys_p = (system or "") + "\n\n只输出 JSON，不要代码围栏、不要解释。" + \
        ("\n结构：" + schema_hint if schema_hint else "")
    text = chat([{"role": "user", "content": prompt}], system=sys_p.strip())
    if not text:
        return None
    t = text.strip()
    if t.startswith("```"):
        t = t.split("\n", 1)[-1]
        if t.rstrip().endswith("```"):
            t = t.rstrip()[:-3]
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        return json.loads(t[start:end + 1])
    except ValueError:
        return None


def test():
    """设置面板里的「测试连接」。"""
    if not config.ai().get("api_key"):
        return {"ok": False, "error": "未填 API Key"}
    a = _resolved()
    t0 = time.time()
    saved = config.ai().get("enabled")
    config.load()["ai"]["enabled"] = True          # 临时放行，便于未启用时也能测
    try:
        out = chat([{"role": "user", "content": "回复两个字：连通"}])
    finally:
        config.load()["ai"]["enabled"] = saved
    if out is None:
        return {"ok": False, "provider": a["provider"], "model": a["model"],
                "error": stats().get("last_error") or "调用失败"}
    return {"ok": True, "provider": a["provider"], "model": a["model"],
            "latency": round(time.time() - t0, 2), "reply": out.strip()[:60]}
