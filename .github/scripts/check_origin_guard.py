#!/usr/bin/env python3
"""serverOrigin 必须永远经过 safeServerOrigin() 才能使用。

这个值会变成 fetch 目标、iframe 的 src、window.open 的目标 —— 三处都是
「把字符串当 URL 用」。校验加上之后，真正的风险变成**下一次有人加代码时绕过它**。

判据的写法踩过一次坑：第一版要求「取用 serverOrigin 的行±2 行内必须出现
safeServerOrigin」，结果 4 处明明校验过、只是隔了几行的代码被报成违规。
行距启发式在这里不可靠，而想做真正的数据流分析又远超一个 CI 脚本的分量。

所以改成**精确匹配已知的危险写法**（把原始值直接用掉），不做任何猜测。
噪声为零，代价是只覆盖列举出来的形态 —— 但这些正是回归时会写出来的形态。
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
assert os.path.isfile(os.path.join(ROOT, 'extension', 'manifest.json'))

# 把未清洗的值直接用掉的写法。每一条都是回归时最可能写出来的形式。
FORBIDDEN = [
    (r'state\.origin\s*=\s*r\.serverOrigin\b', 'state.origin 直接取存储里的原始值'),
    (r'state\.origin\s*=\s*msg\.origin\b', 'state.origin 直接取消息里的原始值'),
    (r'state\.origin\s*=\s*[^;]*\.value\b', 'state.origin 直接取输入框的原始值'),
    (r'return\s+serverOrigin\s*\|\|', 'getOrigin 返回未校验的存储值'),
    (r'serverOrigin\s*:\s*msg\.origin\b', '把消息里的原始值写进存储'),
    (r'serverOrigin\s*:\s*[^,}]*\.value\b', '把输入框原始值写进存储'),
]

bad = []
for rel in ['extension/background.js', 'extension/content.js']:
    for i, line in enumerate(open(os.path.join(ROOT, rel), encoding='utf-8')
                             .read().splitlines(), 1):
        stripped = line.strip()
        if stripped.startswith('//') or stripped.startswith('*'):
            continue
        for pat, why in FORBIDDEN:
            if re.search(pat, line):
                bad.append((rel, i, why, stripped[:70]))

# 结构性检查：判据文件必须真的被两个环境加载，否则 safeServerOrigin 是 undefined
manifest = open(os.path.join(ROOT, 'extension', 'manifest.json'), encoding='utf-8').read()
if 'origin-guard.js' not in manifest:
    bad.append(('extension/manifest.json', 0,
                'content_scripts 里没有 origin-guard.js', ''))
bg = open(os.path.join(ROOT, 'extension', 'background.js'), encoding='utf-8').read()
if "importScripts('origin-guard.js')" not in bg:
    bad.append(('extension/background.js', 0,
                "缺少 importScripts('origin-guard.js')", ''))
if re.search(r'^\s*(import|export)\s', bg, re.M):
    bad.append(('extension/background.js', 0,
                'service worker 用了 ESM 语法，importScripts 会失效', ''))
if not os.path.isfile(os.path.join(ROOT, 'extension', 'origin-guard.js')):
    bad.append(('extension/origin-guard.js', 0, '文件不存在', ''))

# ── 兜底注入的文件清单必须与 manifest 的 content_scripts.js 一致 ──
# background.js 在内容脚本尚未注入时会用 chrome.scripting.executeScript 现场注入。
# 那份清单漏了 origin-guard.js 的后果不是「少个校验」，而是**悬浮窗根本打不开**：
# content.js 处理 toggle 消息时调 safeServerOrigin，缺了就 ReferenceError，
# 点击图标毫无反应。而这条路径正是「重载扩展后没刷新页面」的常见情形。
# 实测踩到过一次，所以做成硬检查。
cs_js = json.loads(manifest)['content_scripts'][0]['js']
# 不能用 [^}]* 卡范围 —— `target: { tabId: tab.id }` 里就有个 }，会被提前截断。
m_exec = re.search(r'executeScript\([\s\S]{0,240}?files:\s*(\[[^\]]*\])', bg)
if not m_exec:
    bad.append(('extension/background.js', 0,
                '找不到兜底注入的 executeScript files 清单', ''))
else:
    exec_js = re.findall(r"'([^']+)'", m_exec.group(1))
    if exec_js != cs_js:
        bad.append(('extension/background.js', 0,
                    '兜底注入清单 %s 与 manifest content_scripts.js %s 不一致'
                    % (exec_js, cs_js), ''))

if bad:
    print('serverOrigin 校验被绕过：')
    for rel, line, why, snippet in bad:
        print('  ✗ %-28s :%-5s %s' % (rel, line or '-', why))
        if snippet:
            print('      %s' % snippet)
    print('\n  取用前先过 safeServerOrigin()（extension/origin-guard.js）。')
    sys.exit(1)
print('serverOrigin 校验检查通过')
