# 📡 Signals → https://194-242-56-10.sslip.io/m/gh
"""出网与入网的安全护栏。

这个应用有两处会拿"外部可控的输入"去发请求或读文件，都要挡：

  1. SSRF —— web2.py 会跟随推文里的外链去取标题。推文内容是任何人都能写的，
     所以那个 URL 可能指向 127.0.0.1、192.168.x、或云上的 169.254.169.254
     元数据端点。本机还跑着 MemeX 自己的服务（含 /api/settings），
     不挡就等于给了外部一条打本机的路。

  2. 上游路径注入 —— 合约地址来自用户输入，会被拼进上游 API 的 path。
     形如 `x?admin=1&` 或 `../../` 的输入能改写目标 URL。

另外还有入网侧的 CSRF / DNS rebinding，见 server.py 的 _guard()。
"""
from __future__ import annotations

import ipaddress
import re
import socket
import urllib.parse

ADDR_RE = re.compile(r"^0x[a-fA-F0-9]{40}$")
CHAIN_RE = re.compile(r"^[a-z0-9]{2,16}$")
SAFE_SEG_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")


class UnsafeTarget(Exception):
    pass


# --------------------------------------------------------------------------
# 上游路径参数
# --------------------------------------------------------------------------
def check_address(addr, field="address"):
    """合约/钱包地址必须是标准 EVM 形态，否则一律拒绝。"""
    if not addr or not ADDR_RE.match(str(addr).strip()):
        raise UnsafeTarget("非法%s：%r" % (field, addr))
    return str(addr).strip()


def check_chain(chain):
    if not chain or not CHAIN_RE.match(str(chain)):
        raise UnsafeTarget("非法链名：%r" % chain)
    return str(chain)


def safe_segment(value, field="参数"):
    """用于拼进 URL path 的其它片段（周期、粒度等）。"""
    v = str(value)
    if not SAFE_SEG_RE.match(v):
        raise UnsafeTarget("非法%s：%r" % (field, value))
    return urllib.parse.quote(v, safe="")


# --------------------------------------------------------------------------
# SSRF
# --------------------------------------------------------------------------
_BLOCKED_HOSTS = {"localhost", "localhost.localdomain", "ip6-localhost",
                  "metadata", "metadata.google.internal"}


def _ip_is_private(ip):
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return (addr.is_private or addr.is_loopback or addr.is_link_local
            or addr.is_reserved or addr.is_multicast or addr.is_unspecified)


def check_outbound(url, allow_hosts=None):
    """外链取标题前的校验。返回规范化后的 URL，不安全就抛 UnsafeTarget。

    注意这里解析了 DNS：光看域名不够，attacker.com 完全可以 A 记录指向
    127.0.0.1。所有解析结果里只要有一个是内网地址就整体拒绝。
    """
    if not url or len(url) > 2048:
        raise UnsafeTarget("URL 为空或过长")
    p = urllib.parse.urlsplit(url)
    if p.scheme not in ("http", "https"):
        raise UnsafeTarget("只允许 http/https：%r" % p.scheme)
    host = (p.hostname or "").lower()
    if not host:
        raise UnsafeTarget("缺少主机名")
    if allow_hosts and host not in allow_hosts:
        raise UnsafeTarget("主机不在允许列表：%s" % host)
    if host in _BLOCKED_HOSTS or host.endswith(".local") or host.endswith(".internal"):
        raise UnsafeTarget("内网主机名：%s" % host)
    if _ip_is_private(host):
        raise UnsafeTarget("内网地址：%s" % host)
    try:
        infos = socket.getaddrinfo(host, p.port or (443 if p.scheme == "https" else 80),
                                   proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        raise UnsafeTarget("域名解析失败：%s" % host)
    for info in infos:
        ip = info[4][0]
        if _ip_is_private(ip):
            raise UnsafeTarget("解析到内网地址：%s → %s" % (host, ip))
    return url


def make_safe_opener(max_redirects=3):
    """每一跳跳转都重新校验 —— 只校验首个 URL 会被 302 到内网绕过。"""
    import urllib.request

    class _Handler(urllib.request.HTTPRedirectHandler):
        max_repeats = max_redirects
        max_redirections = max_redirects

        def redirect_request(self, req, fp, code, msg, headers, newurl):
            check_outbound(newurl)
            return urllib.request.HTTPRedirectHandler.redirect_request(
                self, req, fp, code, msg, headers, newurl)

    return urllib.request.build_opener(_Handler)
