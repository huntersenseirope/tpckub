#!/usr/bin/env python3
"""许可证一致性检查。

换许可这件事很容易只改一半：LICENSE 换了、README 还写着 MIT，或者反过来。
文档和许可证不一致比两者都陈旧更糟 —— 使用者会按文档理解自己的权利。

另外 LICENSE 正文**不能被改动**。AGPL 只有原文才是 AGPL，任何一处措辞变动都可能
让它变成一份法律效力不明的自制许可。所以这里比对长度与关键条款，而不是「包含
AGPL 字样」就算过。
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
bad = []

lic = open(os.path.join(ROOT, 'LICENSE'), encoding='utf-8').read()

# ① LICENSE 必须是完整的 AGPL-3.0 原文
MARKERS = ['GNU AFFERO GENERAL PUBLIC LICENSE', 'Version 3, 19 November 2007',
           'TERMS AND CONDITIONS', '13. Remote Network Interaction',
           'END OF TERMS AND CONDITIONS', 'How to Apply These Terms']
for m in MARKERS:
    if m not in lic:
        bad.append('LICENSE 缺少 AGPL-3.0 的必要片段：%r' % m)
if not (34000 <= len(lic) <= 35200):
    bad.append('LICENSE 长度 %d 字节，不在 AGPL-3.0 原文的预期范围（约 34.5 KB）'
               ' —— 可能被截断或改动过' % len(lic))
for i in range(0, 18):
    if not re.search(r'(?m)^\s*%d\.' % i, lic):
        bad.append('LICENSE 缺少第 %d 条' % i)

# ② NOTICE 必须存在，且写明 demo 单文件的附加授权
notice_path = os.path.join(ROOT, 'NOTICE')
if not os.path.isfile(notice_path):
    bad.append('缺少 NOTICE（版权声明与附加授权写在那里）')
else:
    notice = open(notice_path, encoding='utf-8').read()
    for need in ('Affero', 'skillmarket-demos', 'MIT'):
        if need not in notice:
            bad.append('NOTICE 里没提到 %r' % need)

# ③ 两个 README 必须与 LICENSE 一致：写 AGPL、不写「本项目采用 MIT」
for f, agpl_kw, mit_claim in (
        ('README.md', 'AGPL-3.0', re.compile(r'\[MIT\]\(LICENSE\)')),
        ('README.en.md', 'AGPL-3.0', re.compile(r'\[MIT\]\(LICENSE\)'))):
    p = os.path.join(ROOT, f)
    s = open(p, encoding='utf-8').read()
    if agpl_kw not in s:
        bad.append('%s 没有声明 %s' % (f, agpl_kw))
    if mit_claim.search(s):
        bad.append('%s 仍把 LICENSE 标成 MIT' % f)

if bad:
    print('许可证一致性检查未通过：')
    for b in bad:
        print('  ✗ ' + b)
    print('\n  LICENSE 正文请用 https://www.gnu.org/licenses/agpl-3.0.txt 的原文，'
          '不要手改；')
    print('  换许可时 README.md / README.en.md 的许可小节要同步。')
    sys.exit(1)
print('许可证一致性检查通过（AGPL-3.0 原文完整，两个 README 一致，NOTICE 齐备）')
