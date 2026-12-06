#!/usr/bin/env python3
# 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"""把 extension/ 的 ES 模块 + 经典脚本打成**单个 index.html**。

为什么必须单文件：skillmarket-demos 的 pre-commit 钩子只把
`<demo>/static/index.html` 同步到 `docs/<demo>/index.html`（GitHub Pages 发布根）。
`static/` 下的兄弟文件不会被同步 —— 演示页会 404。所以不能靠多文件 + import。

这不是通用打包器，只覆盖本项目实际用到的形态（已核对过：
只有 `import * as N from './x.js'` 和 `import { a, b } from './x.js'`；
导出只有 `export const/function/class/let`，没有 `export default`、
没有 `export {}` 列表、没有多声明符的 `export const a = 1, b = 2`）。
遇到没见过的写法会**报错退出**，而不是悄悄产出坏包 —— 静默的错包最难查。
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(ROOT, 'extension', 'core')

IMPORT_NS = re.compile(r"^import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['\"]\./([\w.]+)\.js['\"];?\s*$")
IMPORT_NAMED = re.compile(r"^import\s+\{([^}]*)\}\s+from\s+['\"]\./([\w.]+)\.js['\"];?\s*$")
ANY_IMPORT = re.compile(r"^\s*import\s")
# 实际用到的形态（已穷举核对）：const / let / class / function /
# async function / async function*。生成器的 `*` 必须覆盖，否则 agent.js 的
# `export async function* run` 会被当成未知写法。
EXPORT_DECL = re.compile(
    r"^export\s+(const|let|class|function\s*\*?|async\s+function\s*\*?)\s*([A-Za-z_$][\w$]*)")
ANY_EXPORT = re.compile(r"^\s*export\s")


def parse(name, src):
    """→ (deps, 改写后的源码, 导出名列表, 可变导出名列表)"""
    deps, out, exports, mutable = [], [], [], []
    for lineno, line in enumerate(src.split('\n'), 1):
        m = IMPORT_NS.match(line)
        if m:
            deps.append(m.group(2))
            out.append("const %s = __M['%s'];" % (m.group(1), m.group(2)))
            continue
        m = IMPORT_NAMED.match(line)
        if m:
            deps.append(m.group(2))
            names = [n.strip() for n in m.group(1).split(',') if n.strip()]
            for n in names:
                if ' as ' in n:
                    sys.exit('%s:%d 用了 `import { a as b }`，打包器没实现：%s'
                             % (name, lineno, line.strip()))
            out.append("const { %s } = __M['%s'];" % (', '.join(names), m.group(2)))
            continue
        if ANY_IMPORT.match(line):
            sys.exit('%s:%d 没见过的 import 写法，拒绝产出可能坏掉的包：\n  %s'
                     % (name, lineno, line.strip()))
        m = EXPORT_DECL.match(line)
        if m:
            kind, ident = m.group(1), m.group(2)
            if ',' in line.split('=')[0] and kind.strip() in ('const', 'let'):
                sys.exit('%s:%d 多声明符 export，打包器没实现：%s'
                         % (name, lineno, line.strip()))
            exports.append(ident)
            if kind.strip() == 'let':
                mutable.append(ident)
            out.append(line[len('export '):])
            continue
        if ANY_EXPORT.match(line):
            sys.exit('%s:%d 没见过的 export 写法，拒绝产出可能坏掉的包：\n  %s'
                     % (name, lineno, line.strip()))
        out.append(line)
    return deps, '\n'.join(out), exports, mutable


def build_modules():
    mods = {}
    for fn in sorted(os.listdir(CORE)):
        if not fn.endswith('.js'):
            continue
        name = fn[:-3]
        src = open(os.path.join(CORE, fn), encoding='utf-8').read()
        mods[name] = parse(name, src)
    src = open(os.path.join(ROOT, 'extension', 'bridge.js'), encoding='utf-8').read()
    # bridge.js 里的 import 路径带 core/ 前缀，先归一化
    src = re.sub(r"from\s+'\./core/([\w.]+)\.js'", r"from './\1.js'", src)
    mods['bridge'] = parse('bridge', src)
    return mods


def topo(mods):
    order, seen, stack = [], set(), set()

    def visit(n):
        if n in seen:
            return
        if n in stack:
            sys.exit('模块循环依赖：%s' % n)
        if n not in mods:
            sys.exit('依赖了不存在的模块：%s' % n)
        stack.add(n)
        for d in mods[n][0]:
            visit(d)
        stack.discard(n)
        seen.add(n)
        order.append(n)

    for n in sorted(mods):
        visit(n)
    return order


def emit(mods, order):
    parts = ["const __M = {};"]
    for n in order:
        _deps, body, exports, mutable = mods[n]
        reg = []
        for e in exports:
            if e in mutable:
                # 活绑定：直接赋值会变成快照，将来若有跨模块读取就是隐蔽的错值
                reg.append("Object.defineProperty(__e, '%s', "
                           "{ get: () => %s, enumerable: true });" % (e, e))
            else:
                reg.append("__e.%s = %s;" % (e, e))
        parts.append(
            "/* ── module: %s ── */\n(function () {\n"
            "const __e = __M['%s'] = {};\n%s\n%s\n})();"
            % (n, n, body, '\n'.join(reg)))
    parts.append("window.__MEMEX_MODULES__ = __M;")
    parts.append("__M['bridge'].install();")
    return '\n'.join(parts)


def main():
    mods = build_modules()
    order = topo(mods)
    js = emit(mods, order)
    out = sys.argv[1] if len(sys.argv) > 1 else '/tmp/memex_bundle.js'
    open(out, 'w', encoding='utf-8').write(js)
    total = sum(len(m[1]) for m in mods.values())
    print('  打包 %d 个模块，顺序：%s' % (len(order), ' → '.join(order)))
    print('  导出总数 %d，可变导出 %d'
          % (sum(len(m[2]) for m in mods.values()),
             sum(len(m[3]) for m in mods.values())))
    print('  输出 %s（%d 字节，源码合计 %d）' % (out, len(js), total))


if __name__ == '__main__':
    main()
