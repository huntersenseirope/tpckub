#!/usr/bin/env python3
"""扫版本库里有没有凭据。只扫 git 跟踪的文件 —— 没跟踪的不会被推出去。"""
import re
import subprocess
import sys

PATTERNS = [
    (re.compile(r"sk-[A-Za-z0-9_\-]{16,}"), "OpenAI 风格 key"),
    (re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"), "GitHub token"),
    (re.compile(r"AIza[0-9A-Za-z_\-]{30,}"), "Google key"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY"), "私钥"),
    (re.compile(r"(?i)(api[_-]?key|secret|password|passwd)\s*[:=]\s*[\"'][^\"']{12,}[\"']"),
     "硬编码凭据"),
]
SKIP_EXT = (".png", ".woff2", ".zip", ".ico", ".jpg", ".gif")

files = subprocess.check_output(["git", "ls-files"]).decode().split("\n")
files = [f for f in files if f and not f.endswith(SKIP_EXT)]

hits = 0
for path in files:
    try:
        body = open(path, encoding="utf-8", errors="ignore").read()
    except OSError:
        continue
    for rx, label in PATTERNS:
        if rx.search(body):
            print("✗ %-44s %s" % (path, label))
            hits += 1

print("扫描 %d 个文件，命中 %d 处" % (len(files), hits))
sys.exit(1 if hits else 0)
