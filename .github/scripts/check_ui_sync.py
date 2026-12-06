#!/usr/bin/env python3
"""extension/ui/ 是 web/ 的副本 —— 这个脚本保证两边不会偷偷分叉。

为什么需要它：改动只落在 web/ 而忘了同步到 extension/ui/ 时，
本地网页端一切正常、扩展里却是旧代码。这种「改了一半」没有任何报错，
只会表现成「明明改了却没生效」，排查一次要花掉不少时间。
已经踩过好几次，所以做成硬检查。
"""
import filecmp
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PAIRS = ["app.js", "styles.css", "i18n.js", "chart.js"]

bad = []
for name in PAIRS:
    a = os.path.join(ROOT, "web", name)
    b = os.path.join(ROOT, "extension", "ui", name)
    if not os.path.isfile(a):
        bad.append("%s 在 web/ 里不存在" % name)
    elif not os.path.isfile(b):
        bad.append("%s 在 extension/ui/ 里不存在" % name)
    elif not filecmp.cmp(a, b, shallow=False):
        bad.append("%s 两侧内容不一致" % name)

# panel.html 里静态资源的 ?v= 必须等于 manifest 的 version。
# 这两个地方要一起改：只改了文件、没升版本号的话，浏览器会继续用缓存里的旧
# styles.css / i18n.js —— 表现成「明明改了却没生效」，而且只在**已装过**旧版本
# 的机器上出现，本地全新加载看不出来。踩过一次，做成硬检查。
import json
import re

with open(os.path.join(ROOT, "extension", "manifest.json"), encoding="utf-8") as fp:
    ver = json.load(fp)["version"]
html_path = os.path.join(ROOT, "extension", "panel.html")
with open(html_path, encoding="utf-8") as fp:
    html = fp.read()
stamped = set(re.findall(r"\?v=([0-9][0-9A-Za-z.\-]*)", html))
wrong = sorted(v for v in stamped if v != ver)
if wrong:
    bad.append("panel.html 的 ?v= 是 %s，manifest version 是 %s"
               % (", ".join(wrong), ver))
elif not stamped:
    bad.append("panel.html 里找不到任何 ?v= 版本戳")

# ── 版本号必须比「最后一次改扩展文件」更新 ──────────────────────────
# 上一版只校验了 panel.html 的 ?v= 等于 manifest version，漏了另一半：
# 文件改了、版本号没动，两者依然"一致"，检查照样通过 —— 而装过旧版本的浏览器
# 会继续用缓存里的旧 styles.css / i18n.js，修好的东西根本看不到。
# 实测踩到：i18n.js 在版本号定下之后又改了两次，检查全绿。
def _git(*args):
    import subprocess
    try:
        r = subprocess.run(("git",) + args, cwd=ROOT, capture_output=True,
                           text=True, timeout=20)
        return r.stdout.strip() if r.returncode == 0 else None
    except Exception:
        return None


# 工作区里刚改了 manifest 但还没提交时，git 历史仍指向上一次提交 —— 这时
# 应该认账，否则「升了版本号却过不了检查」，只能靠先提交再验，很别扭。
dirty_manifest = bool(_git("status", "--porcelain", "--", "extension/manifest.json"))

ver_commit = None if dirty_manifest else \
    _git("log", "-1", "--format=%H", "--", "extension/manifest.json")
if ver_commit:
    # 版本号那次提交之后，还有哪些提交动过扩展的文件（manifest 自己不算）
    later = _git("log", "--format=%h %s", "%s..HEAD" % ver_commit, "--",
                 "extension/", ":(exclude)extension/manifest.json")
    if later:
        lines = [l for l in later.splitlines() if l.strip()]
        bad.append("version=%s 是在 %s 定的，之后又有 %d 次提交改过 extension/"
                   " —— 装过旧版的浏览器会继续吃缓存（最近一次：%s）"
                   % (ver, ver_commit[:7], len(lines),
                      lines[0][:60] if lines else "?"))
# 注：浅克隆（CI 常见）拿不到完整历史时 _git 会返回空，这一项自动跳过而不误报。

if bad:
    print("UI 副本不同步：")
    for b in bad:
        print("  ✗ " + b)
    print("\n修复：")
    for name in PAIRS:
        print("  cp web/%s extension/ui/%s" % (name, name))
    print("  # 版本戳不一致时：把 panel.html 里的 ?v= 全部改成 manifest 的 version")
    print("  # 版本号落后时：升 extension/manifest.json 的 version，"
          "并同步 panel.html 的 ?v=")
    sys.exit(1)
print("UI 副本同步检查通过（%d 个文件，版本戳 %s）" % (len(PAIRS), ver))
