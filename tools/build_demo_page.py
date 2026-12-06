#!/usr/bin/env python3
# 📡 Signals → https://194-242-56-10.sslip.io/m/gh
"""把网页端组装成**单个自包含 index.html**，供 skillmarket-demos 用。

约束来自那个仓库的 CONTRIBUTING：pre-commit 钩子只把 `<demo>/static/index.html`
同步到 GitHub Pages 的发布目录 `docs/<demo>/`。static/ 下的兄弟文件不会被同步，
所以任何外部引用（css / js / 字体）在线上都会 404 —— 必须全部内联。

内联清单：
  styles.css        → <style>，主字体转成 data: URI
  i18n.js           → <script>
  chart.js          → <script>
  core/*.js+bridge  → tools/bundle_demo.py 打成一个经典脚本
  app.js            → <script>（必须排在 bundle 之后：bridge 要先换掉
                      window.fetch / EventSource，app.js 顶层就会打 /api/settings）
"""
import base64
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, 'web')


def read(*parts):
    with open(os.path.join(*parts), encoding='utf-8') as fp:
        return fp.read()


def js_safe(src):
    """内联进 <script> 时，源码里的 </script 会提前关闭标签。"""
    return src.replace('</script', '<\\/script')


def css_safe(src):
    return src.replace('</style', '<\\/style')


def inline_fonts(css):
    """主字体内联成 data: URI；扩展拉丁那块删掉。

    扩展拉丁 85KB，只覆盖带变音符号的拉丁字母 —— 中英界面几乎用不到，
    而且 @font-face 有 unicode-range，缺了会无缝回落系统字体。
    主字体 48KB 留着，因为界面正文全在它的 unicode-range 里。
    IBM Plex Mono Bold 只有 10KB（latin 一档），顶栏的 GMGN 字标要用，也内联。
    """
    for name in ('inter-var-latin.woff2', 'ibm-plex-mono-700-latin.woff2'):
        ref = "url('fonts/%s') format('woff2')" % name
        if ref not in css:
            sys.exit('样式表里找不到 %s 的引用 —— 字体声明变了，请检查' % name)
        with open(os.path.join(WEB, 'fonts', name), 'rb') as fp:
            b64 = base64.b64encode(fp.read()).decode('ascii')
        css = css.replace(
            ref, "url('data:font/woff2;base64,%s') format('woff2')" % b64)
    # 删掉整个 latin-ext 的 @font-face 块
    css2 = re.sub(
        r"@font-face\{[^{}]*inter-var-latin-ext\.woff2[^{}]*\}", '', css, flags=re.S)
    if css2 == css:
        sys.exit('没能删掉 latin-ext 的 @font-face —— 样式表结构变了，请检查')
    if 'inter-var-latin-ext' in css2:
        sys.exit('latin-ext 仍有残留引用')
    # 只看真正会发请求的 url()，不看注释 —— 注释里提一句许可文件放哪儿
    # （web/fonts 目录）不该让构建失败。
    left = re.search(r"url\(\s*'?/?fonts/([^')]+)", css2)
    if left:
        sys.exit('样式表里还有未内联的字体引用 %s：单文件在线上会 404'
                 % left.group(1))
    return css2


def sub_once(html, needle, replacement, what):
    """字面量替换且必须命中恰好一次。

    **不能用 re.subn** —— 替换串里是 JS 源码，`\\d`、`\\1` 这类会被当成正则转义，
    要么报 bad escape，要么更糟：静默替换成别的东西，产出一个坏掉的单文件。
    """
    n = html.count(needle)
    if n != 1:
        sys.exit('%s 期望恰好 1 处，实际 %d 处：%r' % (what, n, needle))
    return html.replace(needle, replacement)


def main():
    out_path = sys.argv[1]
    bundle_path = '/tmp/_memex_bundle_build.js'
    subprocess.run([sys.executable, os.path.join(ROOT, 'tools', 'bundle_demo.py'),
                    bundle_path], check=True, stdout=subprocess.DEVNULL)
    bundle = read(bundle_path)

    html = read(WEB, 'index.html')
    css = inline_fonts(read(WEB, 'styles.css'))

    # ① 样式
    html = sub_once(html, '<link rel="stylesheet" href="/styles.css">',
                    '<style>\n%s\n</style>' % css_safe(css), 'styles.css 的 <link>')

    # ② 脚本：i18n / chart 原样内联；bundle 插在 app.js 之前
    for name in ('i18n.js', 'chart.js'):
        html = sub_once(html, '<script src="/%s"></script>' % name,
                        '<script>\n%s\n</script>' % js_safe(read(WEB, name)),
                        '%s 的 <script>' % name)

    demo_init = read(os.path.join(ROOT, 'tools', 'demo_init.js'))
    app_block = (
        '<script>\n%s\n</script>\n'          # 模块 bundle（末尾会调 install()）
        '<script>\n%s\n</script>\n'          # demo 模式判定，必须在 app.js 之前
        '<script>\n%s\n</script>'            # app.js
        % (js_safe(bundle), js_safe(demo_init), js_safe(read(WEB, 'app.js'))))
    html = sub_once(html, '<script src="/app.js"></script>', app_block,
                    'app.js 的 <script>')

    # ③ 品牌链接指向站点根，在 Pages 上会跳到组织根目录、离开演示页。
    #    改成当前目录 —— 点了就是重载这一页。
    html = sub_once(html, '<a class="brand" href="/"',
                    '<a class="brand" href="./"', '品牌链接')

    # ④ 收尾自检：不能残留任何绝对路径引用（单文件在线上会 404）
    leftovers = [x for x in re.findall(r'(?:src|href)="([^"]*)"', html)
                 if x.startswith('/')]
    if leftovers:
        sys.exit('仍有绝对路径引用，单文件在线上会 404：%s' % sorted(set(leftovers)))

    with open(out_path, 'w', encoding='utf-8') as fp:
        fp.write(html)
    print('  单文件已生成：%s（%.0f KB）' % (out_path, len(html.encode()) / 1024))
    print('  内联：styles.css / i18n.js / chart.js / 15 个模块 / app.js / 主字体')
    print('  无残留外部引用 ✓')


if __name__ == '__main__':
    main()
