#!/usr/bin/env python3
"""manifest 的 host_permissions 必须与 server.py 的代理白名单一致。

本地验证纯 JS 移植时请求走 server.py 的 /__proxy/，两份白名单一旦漂移，
测出来的「能通」对装上扩展之后就不成立了 —— 踩过这个坑，所以放进 CI。
"""
import json
import re
import sys

m = json.load(open("extension/manifest.json", encoding="utf-8"))
ext = {h.split("://")[1].split("/")[0]
       for h in m["host_permissions"] if h.startswith("https")}

src = open("server.py", encoding="utf-8").read()
block = re.search(r"PROXY_HOSTS = \{(.*?)\}", src, re.S)
if not block:
    sys.exit("server.py 里找不到 PROXY_HOSTS")
proxy = set(re.findall(r'"([^"]+)"', block.group(1)))

only_ext, only_proxy = sorted(ext - proxy), sorted(proxy - ext)
if only_ext or only_proxy:
    print("仅 manifest 有：  ", only_ext or "无")
    print("仅 server.py 有： ", only_proxy or "无")
    sys.exit(1)
print("一致：%d 个域名" % len(ext))
