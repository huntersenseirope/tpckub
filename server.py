#!/usr/bin/env python3
# 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"""MemeX Agent 本地服务。

    python3 server.py            # 默认 http://127.0.0.1:8899
    python3 server.py --port 9000

零依赖：只用 Python 标准库。前端是原生 HTML/CSS/JS，不需要构建。
"""
from __future__ import annotations

import argparse
import json
import time
import mimetypes
import os
import posixpath
import sys
import threading
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
WEB = os.path.join(HERE, "web")

import agent  # noqa: E402
import binance_alpha as BA  # noqa: E402
import config  # noqa: E402
import netguard as NG  # noqa: E402
import llm  # noqa: E402
import chain_api as G
import data_source as DS
import gmgn_openapi as OA  # noqa: E402
import x_search as XS  # noqa: E402
import x_social as X  # noqa: E402


def _json_default(o):
    try:
        return float(o)
    except Exception:
        return str(o)


LOOPBACK = {"127.0.0.1", "localhost", "::1", "[::1]"}
ALLOWED_HOSTS = set(LOOPBACK)


class Handler(BaseHTTPRequestHandler):
    server_version = "MemeXAgent/1.0"
    protocol_version = "HTTP/1.1"

    # ---------------- 入网护栏 ----------------
    def _guard(self, mutating):
        """挡两类攻击：

        · **DNS rebinding** —— 攻击者把 evil.com 解析到 127.0.0.1，
          浏览器就会以 evil.com 的源访问本服务。校验 Host 头能挡住。
        · **CSRF** —— 恶意网页 POST /api/settings 把 base_url 改成自己的服务器，
          下一次 AI 调用就会把用户的 API Key 送过去。这是真实的密钥外泄路径，
          所以状态变更接口强制要求同源 Origin + JSON Content-Type
          （表单 POST 发不出 application/json，会被 CORS 预检拦住）。
        """
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]")
        # 空 Host 必须拒绝，不能放过。原来写的是 `if host and host not in ...`，
        # 于是一个 HTTP/1.0 的无 Host 请求就整个绕过了 DNS rebinding 检查
        # （实测确认：`printf 'GET /api/settings HTTP/1.0\r\n\r\n' | nc` 回 200）。
        if not host or host not in {h.strip("[]") for h in ALLOWED_HOSTS}:
            self._json({"error": "host not allowed"}, 403)
            return False

        origin = self.headers.get("Origin")
        if origin:
            try:
                oh = urllib.parse.urlsplit(origin).hostname or ""
            except ValueError:
                oh = "?"
            if oh not in {h.strip("[]") for h in ALLOWED_HOSTS}:
                self._json({"error": "cross-origin blocked"}, 403)
                return False

        if mutating:
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip()
            if ctype != "application/json":
                self._json({"error": "content-type must be application/json"}, 415)
                return False
            site = self.headers.get("Sec-Fetch-Site")
            if site and site not in ("same-origin", "same-site", "none"):
                self._json({"error": "cross-site blocked"}, 403)
                return False
        return True

    # ---------------- 基础响应 ----------------
    def _send(self, code, body=b"", ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if not (extra and "Cache-Control" in extra):
            self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj, ensure_ascii=False, default=_json_default))

    def log_message(self, fmt, *args):
        if os.environ.get("MEMEX_AGENT_VERBOSE"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # ---------------- 路由 ----------------
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path.startswith("/api/") and not self._guard(False):
            return
        try:
            if path == "/api/agent":
                return self.sse_agent(qs.get("q", [""])[0], qs.get("lang", ["zh"])[0])
            if path == "/api/trending":
                return self._json({"rows": G.trending(
                    qs.get("tf", ["1h"])[0], int(qs.get("limit", ["40"])[0]))})
            if path == "/api/kline":
                return self._json(G.candles(
                    qs["ca"][0], resolution=qs.get("res", ["15m"])[0],
                    limit=int(qs.get("limit", ["240"])[0])))
            if path == "/api/trades":
                return self._json({"rows": G.trades(
                    qs["ca"][0], limit=int(qs.get("limit", ["40"])[0]))})
            if path == "/api/kols":
                return self._json({"handles": X.load_kols()})
            if path == "/api/settings":
                out = config.public()
                out["llm"] = llm.stats()
                return self._json(out)
            if path == "/api/alpha":
                return self._json({"rows": BA.recent(
                    hours=int(qs.get("hours", ["72"])[0]),
                    limit=int(qs.get("limit", ["40"])[0])), "status": BA.status()})
            if path == "/api/kol-status":
                return self._json(X.kol_status())
            if path == "/api/kol-pool":
                return self._json({"kols": X.kol_pool()[:int(qs.get("limit", ["60"])[0])],
                                   "total": len(X.kol_pool())})
            if path == "/api/kol-feed":
                return self._json({"rows": X.kol_feed(int(qs.get("limit", ["30"])[0]))})
            if path == "/api/diag":
                import threading as _t
                st = X.kol_status()
                return self._json({
                    "threads": _t.active_count(),
                    "thread_names": sorted(t.name for t in _t.enumerate())[:20],
                    "x_gate": st["gate"], "tweet_gate": st["tweet_gate"],
                    "search": XS.status(),
                    "kol_ready": st["ready"], "kol_total": st["total"]})
            if path.startswith("/__proxy/"):
                # 仅供本地验证纯 JS 移植用：把请求转给上游，绕开浏览器 CORS。
                # 扩展正式运行时靠 host_permissions，根本不经过这里。
                if not os.environ.get("MEMEX_AGENT_DEV_PROXY"):
                    return self._json({"error": "proxy disabled"}, 403)
                return self.dev_proxy(path[len("/__proxy/"):], parsed.query)
            if path == "/api/source-trace":
                return self._json(DS.last_trace())
            if path == "/api/health":
                st = X.kol_status()
                return self._json({"ok": True, "chain": "bsc",
                                   "alpha": BA.status(),
                                   "x_gate": st["gate"], "search_gate": XS.status(),
                                   "kol_ready": st["ready"], "kol_total": st["total"],
                                   "pool_size": st["pool_size"]})
            return self.serve_static(path)
        except KeyError as exc:
            return self._json({"error": "缺少参数 %s" % exc}, 400)
        except (NG.UnsafeTarget, G.DataError) as exc:
            # 非法输入是客户端问题，回 400 而不是 500 —— 也别打 traceback 污染日志
            return self._json({"error": str(exc)}, 400)
        except Exception as exc:
            traceback.print_exc()
            return self._json({"error": str(exc)}, 500)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if not self._guard(True):
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1 << 20:                     # 1MB 足够，再大就是恶意
            return self._json({"error": "payload too large"}, 413)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except ValueError:
            return self._json({"error": "bad json"}, 400)

        if parsed.path.startswith("/__proxy/"):
            if not os.environ.get("MEMEX_AGENT_DEV_PROXY"):
                return self._json({"error": "proxy disabled"}, 403)
            return self.dev_proxy(parsed.path[len("/__proxy/"):], parsed.query,
                                  body=raw, method="POST")
        if parsed.path == "/api/kols":
            handles = payload.get("handles") or []
            return self._json({"handles": X.save_kols(handles)})
        if parsed.path == "/api/settings":
            patch = {}
            ai_in = payload.get("ai") or {}
            allow = ("enabled", "provider", "base_url", "model", "max_tokens",
                     "temperature", "timeout", "use_for_intent", "use_for_narrative",
                     "use_for_chat")
            clean = {k: ai_in[k] for k in allow if k in ai_in}
            # 空字符串表示「不改 key」；显式传 null 表示清空
            if "api_key" in ai_in:
                if ai_in["api_key"] is None:
                    clean["api_key"] = ""
                elif str(ai_in["api_key"]).strip():
                    clean["api_key"] = str(ai_in["api_key"]).strip()
            if clean:
                patch["ai"] = clean
            if payload.get("analysis"):
                patch["analysis"] = payload["analysis"]
            # GMGN OpenAPI —— 同一套「空串=不改，null=清空」语义。
            # **只收 api key，永不收私钥**（config.py 里也没有那个字段）
            ds_in = payload.get("data_source") or {}
            ds_clean = {}
            if "prefer_official" in ds_in:
                ds_clean["prefer_official"] = bool(ds_in["prefer_official"])
            if "gmgn_api_key" in ds_in:
                if ds_in["gmgn_api_key"] is None:
                    # 显式解绑：把绑定记忆一起清掉，否则面板会显示「已绑定」但没 key
                    ds_clean.update({"gmgn_api_key": "", "gmgn_bound_at": 0,
                                     "gmgn_verified_at": 0, "gmgn_verify_ok": False,
                                     "gmgn_verify_note": ""})
                elif str(ds_in["gmgn_api_key"]).strip():
                    new_key = str(ds_in["gmgn_api_key"]).strip()
                    ds_clean["gmgn_api_key"] = new_key
                    # 换了一把新 key，旧的校验结论就作废
                    if new_key != (config.data_source().get("gmgn_api_key") or ""):
                        ds_clean.update({"gmgn_bound_at": int(time.time()),
                                         "gmgn_verified_at": 0, "gmgn_verify_ok": False,
                                         "gmgn_verify_note": ""})
            if ds_clean:
                patch["data_source"] = ds_clean
            config.save(patch)
            _apply_data_source()
            out = config.public()
            out["llm"] = llm.stats()
            return self._json(out)
        if parsed.path == "/api/gmgn-test":
            # 用 /v1/user/info 验 Key —— 顺带能看到配额
            key = str(payload.get("gmgn_api_key") or "").strip()
            prev = OA.has_key()
            if key:
                OA.set_key(key)
            elif not prev:
                return self._json({"ok": False, "error": "未填 GMGN API Key"})
            try:
                info = OA.user_info()
                # 记下校验结果，面板重开后直接显示「上次校验 ✓」，不必再打一次
                n = len((info or {}).get("wallets") or []) if isinstance(info, dict) else 0
                config.save({"data_source": {
                    "gmgn_verified_at": int(time.time()), "gmgn_verify_ok": True,
                    "gmgn_verify_note": "", "gmgn_verify_wallets": n}})
                return self._json({"ok": True, "info": info,
                                   "verified_at": int(time.time())})
            except OA.OpenApiError as exc:
                config.save({"data_source": {
                    "gmgn_verified_at": int(time.time()), "gmgn_verify_ok": False,
                    "gmgn_verify_note": str(exc)[:120], "gmgn_verify_wallets": 0}})
                return self._json({"ok": False, "error": str(exc)})
            finally:
                if key and not prev:
                    _apply_data_source()
        if parsed.path == "/api/llm-test":
            ai_in = payload.get("ai") or {}
            if ai_in:
                allow = ("provider", "base_url", "model", "api_key")
                clean = {k: ai_in[k] for k in allow
                         if k in ai_in and str(ai_in[k] or "").strip()}
                if clean:
                    config.save({"ai": clean})
            return self._json(llm.test())
        return self._json({"error": "not found"}, 404)

    # ---------------- 开发代理 ----------------
    # 纯 JS 移植验证专用：把请求转给上游，绕开浏览器 CORS。
    # 白名单与扩展 manifest 里的 host_permissions 一一对应 —— 代理能到的域名，
    # 正是扩展装上之后能直连的域名，这样本地验证的结论才对扩展成立。
    PROXY_HOSTS = {
        "gmgn.ai", "www.binance.com", "syndication.twitter.com",
        "cdn.syndication.twimg.com", "search.brave.com", "www.bing.com",
        "duckduckgo.com", "html.duckduckgo.com", "openapi.gmgn.ai",
    }

    def dev_proxy(self, rest, query, body=None, method="GET"):
        import urllib.request as _u
        # 两种形式：/__proxy/<path>          → 默认打 gmgn.ai（老用法，保持兼容）
        #           /__proxy/@/<绝对 URL>    → 打白名单里的任意域名
        if rest.startswith("@/"):
            upstream = urllib.parse.unquote(rest[2:]) + (("?" + query) if query else "")
            parts = urllib.parse.urlparse(upstream)
            host = parts.netloc.lower()
            # **协议也要校验**，不能只看域名。只白名单 host 的话
            # `ftp://gmgn.ai/x` 会通过检查，然后 urllib 真的去发 FTP 请求
            # （实测确认过）。file:// 靠 netloc 为空侥幸挡住，但那是巧合不是防护。
            if parts.scheme not in ("http", "https"):
                return self._json({"error": "scheme not allowed: %s" % parts.scheme}, 403)
            if host not in self.PROXY_HOSTS:
                return self._json({"error": "host not allowed: %s" % host}, 403)
            origin = "https://%s/" % host
        else:
            upstream = "https://gmgn.ai/" + rest + (("?" + query) if query else "")
            origin = "https://gmgn.ai/"
        req = _u.Request(upstream, data=body, method=method, headers={
            "User-Agent": G.UA, "accept": "application/json, text/plain, */*",
            "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
            "referer": origin, "origin": origin.rstrip("/"),
            "accept-encoding": "identity",
        })
        if body:
            req.add_header("content-type", "application/json")
        try:
            with _u.urlopen(req, timeout=20) as r:
                data = r.read()
                ct = r.headers.get("Content-Type", "application/json")
        except _u.HTTPError as exc:
            # 上游的状态码要原样传下去 —— 429 是限流信号，闸门逻辑靠它做退避
            return self._send(exc.code, exc.read() or b"", "text/plain",
                              {"Access-Control-Allow-Origin": "*"})
        except Exception as exc:
            return self._json({"error": str(exc)}, 502)
        self._send(200, data, ct, {"Access-Control-Allow-Origin": "*"})

    # ---------------- SSE ----------------
    def sse_agent(self, query, lang="zh"):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        def emit(event, data):
            chunk = "event: %s\ndata: %s\n\n" % (
                event, json.dumps(data, ensure_ascii=False, default=_json_default))
            self.wfile.write(chunk.encode("utf-8"))
            self.wfile.flush()

        try:
            emit("open", {"query": query})
            for event, data in agent.run(query, lang):
                emit(event, data)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            try:
                emit("step", {"id": "fatal", "text": str(exc), "state": "fail"})
                emit("done", {})
            except Exception:
                pass

    # ---------------- 静态文件 ----------------
    def serve_static(self, path):
        if path == "/" or path == "":
            path = "/index.html"
        clean = posixpath.normpath(urllib.parse.unquote(path)).lstrip("/")
        full = os.path.join(WEB, clean)
        full_abs = os.path.abspath(full)
        # 必须带分隔符 —— 只用 startswith(WEB) 的话，同级的 webXXX 目录也会通过
        if not (full_abs == WEB or full_abs.startswith(WEB + os.sep)) \
                or not os.path.isfile(full):
            return self._send(404, "404", "text/plain; charset=utf-8")
        ctype = mimetypes.guess_type(full_abs)[0] or "application/octet-stream"
        if full.endswith(".woff2"):
            ctype = "font/woff2"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        with open(full, "rb") as fp:
            body = fp.read()
        if full.endswith((".woff2", ".woff", ".ttf")):
            # 字体内容不变，长缓存
            extra = {"Cache-Control": "public, max-age=31536000, immutable"}
        else:
            # 其余一律禁缓存。这是本地开发服务器 —— 缓存带来的收益是零，
            # 代价是「明明改了代码却没生效」，排查这个白花过时间。
            # 不设头时浏览器会按启发式自己缓存，所以必须显式禁掉。
            extra = {"Cache-Control": "no-store, must-revalidate"}
        self._send(200, body, ctype, extra)


def _apply_data_source():
    """把配置里的 GMGN Key 灌进 openapi 客户端。启动时和保存后都要调。"""
    ds = config.data_source()
    OA.set_key(ds.get("gmgn_api_key") or "")
    DS.set_prefer(ds.get("prefer_official", True))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8899)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()

    # 后台低速预热 KOL 时间线，避开 X 的 IP 限流。
    # 验证纯 JS 移植时要把它关掉：两边同时抓 syndication 会互相把对方顶成 429，
    # 测出来的失败是「本机撞了限流」而不是「移植写错了」。
    _apply_data_source()   # 启动就把配置里的 GMGN Key 灌进去
    if not os.environ.get("MEMEX_AGENT_NO_WARM"):
        X.start_warmer()
    BA.start_refresher()   # Binance Alpha 名单不限流，定时全量刷

    # 绑到非回环地址 = 把一个**无鉴权**的接口暴露给整个局域网。
    # /api/settings 可以改 ai.base_url，下一次 AI 调用就会把用户的 API Key
    # 送到攻击者的服务器 —— 这是真实的密钥外泄路径。Host 头校验挡得住浏览器，
    # 但挡不住 curl 伪造 `Host: localhost`。所以默认拒绝，必须显式确认。
    if args.host not in LOOPBACK:
        if not os.environ.get("MEMEX_AGENT_ALLOW_LAN"):
            sys.exit(
                "\n  拒绝启动：--host %s 会把服务暴露到回环之外，而本服务**没有鉴权**。\n"
                "  /api/settings 可被改写 ai.base_url，进而外泄你的 API Key。\n\n"
                "  只在你完全清楚风险时才这样跑：\n"
                "      MEMEX_AGENT_ALLOW_LAN=1 python3 server.py --host %s\n"
                "  更安全的做法是保持默认 127.0.0.1，用 SSH 端口转发访问。\n"
                % (args.host, args.host))
        ALLOWED_HOSTS.add(args.host)
        print("\n  ⚠️  已绑定 %s —— 本服务无鉴权，同网段任何人都能读写你的设置。\n"
              % args.host)
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.daemon_threads = True
    url = "http://%s:%d" % (args.host, args.port)
    print("\n  MemeX Agent  ·  BSC")
    print("  %s\n" % url)
    print("  KOL 池：链上盈利榜反推，后台预热中（约 4s/个账号）")
    print("  Binance Alpha：%s" % BA.status())
    _ai = config.ai()
    print("  AI 接口：%s" % ("%s / %s（已启用）"
                            % (_ai["provider"], llm.stats().get("model"))
                            if llm.available() else "未配置 —— 纯规则引擎模式"))
    print("  Ctrl+C 退出\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n  bye")
        srv.shutdown()


if __name__ == "__main__":
    main()
