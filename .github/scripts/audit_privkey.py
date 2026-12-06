#!/usr/bin/env python3
"""私钥 / 签名 / 交易能力审计。

这个项目的定位是**只读分析**：绝不持有私钥、绝不签名、绝不下单。
本脚本是那条边界的硬检查。

两个设计要点，都是踩过之后才定下来的：

① **不能直接 grep 源码。** 项目里到处是「绝不碰私钥」这类注释和界面文案，
   一次朴素 grep 会返回几十条纯文本命中，把真信号淹掉。

② **也不能一律剥掉字符串。** 真实的签名代码恰恰把关键东西写成字符串字面量：
   `{'X-Signature': ...}`、`post('/v1/trade/swap')`。只扫标识符的话这两类会漏
   —— 实测用金丝雀验证过，确实漏。

所以分两层：
  A 层：剥注释 + 剥字符串，只看**可执行标识符** —— 抓签名函数调用、私钥变量、
        密码学库。噪声几乎为零，命中即高危。
  B 层：只剥注释，**保留字符串** —— 抓危险的请求头名和交易端点路径。
        这一层文档和界面文案会命中，所以按路径白名单排除后仍需人工判定。
"""
import os
import re
import sys

# 仓库根 = 本文件往上两级。写成 dirname(__file__) 会只扫 .github/scripts/ 自己，
# 然后报「全部通过」—— 这种假阳性的「安全」比报错危险得多，所以下面有自检。
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
assert os.path.isfile(os.path.join(ROOT, 'skills.py')), \
    'ROOT 定位错了：%s 下找不到 skills.py' % ROOT

SKIP_DIRS = {'.git', '.cache', 'node_modules', 'dist', '__pycache__'}
SELF = '.github/scripts/audit_privkey.py'

# ── A 层：可执行标识符（剥注释 + 剥字符串）────────────────────────────
# 光凭 \bsign\b 太宽：数字格式化里到处是 `sign = "-" if v < 0 else ""`（负号），
# 12 处假阳性会把真信号淹掉。只认「真的在签」的形态。
LAYER_A = [
    (r'\bsign\s*\(|\.sign\b|\bsign(?:ature|ing|er|_?message|_?tx|_?transaction)\b',
     '签名调用'),
    (r'\bprivate_?key\b|\bprivkey\b|\bsecret_?key\b|\bkeypair\b', '私钥材料'),
    (r'\bed25519\b|\bnacl\b|\bsecp256k1\b|\bSigningKey\b', '签名算法/库'),
    (r'\bmnemonic\b|\bseed_?phrase\b', '助记词/种子'),
]

# ── B 层：字符串里的危险常量（只剥注释）──────────────────────────────
LAYER_B = [
    (r'X-Signature', '签名鉴权头'),
    (r'authSigned', '签名鉴权标记'),
    (r'/v1/trade/', '交易端点'),
    (r'GMGN_PRIVATE_KEY', '私钥环境变量'),
]
# B 层里这些文件是**说明性文本**：文档、界面文案、词典。它们提到这些常量是为了
# 告诉用户「我们不用它」，属于预期命中。代码文件一律不豁免。
B_ALLOW = re.compile(
    r'^(README(\.en)?\.md|INSTALL\.md|SKILLS\.md|PITCH\.md|SECURITY(\.en)?\.md'
    r'|docs/.*|packages/[^/]+/README\.md'
    r'|web/i18n\.js|extension/ui/i18n\.js'      # 词典：中英文案对照
    r'|web/app\.js|extension/ui/app\.js)$')     # 设置面板的警示文案


def strip_comments_py(src):
    src = re.sub(r'(?m)#.*$', '', src)
    src = re.sub(r'"""(?:.|\n)*?"""', '""', src)
    return re.sub(r"'''(?:.|\n)*?'''", "''", src)


def strip_strings_py(src):
    src = re.sub(r'"(?:\\.|[^"\\])*"', '""', src)
    return re.sub(r"'(?:\\.|[^'\\])*'", "''", src)


def strip_comments_js(src):
    src = re.sub(r'/\*(?:.|\n)*?\*/', '', src)
    return re.sub(r'(?m)//.*$', '', src)


def strip_strings_js(src):
    src = re.sub(r'`(?:\\.|[^`\\])*`', '``', src)
    src = re.sub(r'"(?:\\.|[^"\\])*"', '""', src)
    return re.sub(r"'(?:\\.|[^'\\])*'", "''", src)


def scan():
    a_hits, b_hits, scanned = [], [], 0
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fn in filenames:
            ext = os.path.splitext(fn)[1]
            if ext not in ('.py', '.js', '.mjs', '.html', '.json', '.md'):
                continue
            rel = os.path.relpath(os.path.join(dirpath, fn), ROOT)
            if rel == SELF:
                continue
            try:
                src = open(os.path.join(dirpath, fn), encoding='utf-8').read()
            except Exception:
                continue
            scanned += 1
            is_py = ext == '.py'
            nocomment = strip_comments_py(src) if is_py else strip_comments_js(src)
            code = strip_strings_py(nocomment) if is_py else strip_strings_js(nocomment)

            # A 层只看真正的代码文件
            if ext in ('.py', '.js', '.mjs'):
                for pat, label in LAYER_A:
                    for m in re.finditer(pat, code, re.I):
                        a_hits.append((rel, code[:m.start()].count('\n') + 1,
                                       label, m.group(0)))
            if not B_ALLOW.match(rel):
                for pat, label in LAYER_B:
                    for m in re.finditer(pat, nocomment, re.I):
                        b_hits.append((rel, nocomment[:m.start()].count('\n') + 1,
                                       label, m.group(0)))
    return a_hits, b_hits, scanned


a_hits, b_hits, scanned = scan()

# 扫描面自检：真实仓库有 60+ 个源文件，个位数说明 walk 根定位错了
if scanned < 30:
    sys.exit('✗ 只扫到 %d 个文件，扫描面明显不对 —— 拒绝给出「通过」结论' % scanned)

print('扫描 %d 个文件（A 层剥注释+字符串，B 层只剥注释）' % scanned)
bad = False
if a_hits:
    bad = True
    print('\n【A 层 · 可执行代码里的签名/私钥能力】%d 处 —— 高危' % len(a_hits))
    for rel, line, label, tok in a_hits:
        print('  %-44s :%-5d [%s] %s' % (rel, line, label, tok))
else:
    print('\n✓ A 层：可执行代码里没有任何签名 / 私钥 / 助记词能力')

if b_hits:
    bad = True
    print('\n【B 层 · 字符串里的危险常量】%d 处 —— 需人工判定' % len(b_hits))
    for rel, line, label, tok in b_hits:
        print('  %-44s :%-5d [%s] %s' % (rel, line, label, tok))
else:
    print('✓ B 层：非文档文件里没有签名请求头 / 交易端点 / 私钥环境变量')

sys.exit(1 if bad else 0)
