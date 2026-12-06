#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""样式表里的字体引用，必须在网页版和扩展版两个挂载点都解析得到文件。

为什么要专门有这么一条检查：styles.css 是同一份内容挂在两个不同深度的路径上 ——
网页版是 /styles.css，扩展版是 /ui/styles.css。CSS 里的 url() 相对于**样式表自己**
解析，所以 `url('fonts/x.woff2')` 两边都对，而 `url('/fonts/x.woff2')` 在扩展里会
指到扩展根目录，那儿没有 fonts/，直接 404。

这个 bug 真实发生过而且藏了很久：Inter 在插件面板里从来没加载成功，因为 macOS 会
静默回落到 -apple-system，长得足够像，肉眼看不出来。字体 404 不会报错、不会白屏、
不会在控制台留下显眼的东西 —— 只会让品牌字体悄悄失效。所以只能靠检查兜。
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# 样式表路径 -> 它在运行时的挂载目录（相对 url() 就从这里往下找）
MOUNTS = [
    ('web/styles.css', 'web'),
    ('extension/ui/styles.css', 'extension/ui'),
]

URL_RE = re.compile(r"url\(\s*'([^']+\.woff2?)'\s*\)")

bad = []
total = 0

for css_rel, mount in MOUNTS:
    css_path = os.path.join(ROOT, css_rel)
    if not os.path.exists(css_path):
        bad.append('找不到样式表 %s' % css_rel)
        continue
    with open(css_path, encoding='utf-8') as fp:
        css = fp.read()
    refs = URL_RE.findall(css)
    if not refs:
        bad.append('%s 里一个 woff2 引用都没有 —— 字体声明被删了？' % css_rel)
        continue
    for ref in refs:
        total += 1
        if ref.startswith('/'):
            bad.append('%s: %r 是绝对路径，扩展里会 404，改成相对的' % (css_rel, ref))
            continue
        if ref.startswith('..'):
            bad.append('%s: %r 往上跳目录，扩展打包时不一定带得上' % (css_rel, ref))
            continue
        target = os.path.normpath(os.path.join(ROOT, mount, ref))
        if not os.path.exists(target):
            bad.append('%s: %r 从 %s/ 解析不到文件（%s）'
                       % (css_rel, ref, mount, os.path.relpath(target, ROOT)))

# 两份副本的字体引用必须一模一样，否则「同步」是假的
sets = []
for css_rel, _ in MOUNTS:
    css_path = os.path.join(ROOT, css_rel)
    if os.path.exists(css_path):
        with open(css_path, encoding='utf-8') as fp:
            sets.append(set(URL_RE.findall(fp.read())))
if len(sets) == 2 and sets[0] != sets[1]:
    bad.append('两份样式表的字体引用不一致：%s' % (sets[0] ^ sets[1]))

if total < 2:
    bad.append('只找到 %d 个字体引用，少于预期 —— 检查是不是失效了' % total)

if bad:
    print('字体路径检查失败：')
    for b in bad:
        print('  · %s' % b)
    sys.exit(1)

print('字体路径检查通过（%d 个引用，两个挂载点都解析得到）' % total)
