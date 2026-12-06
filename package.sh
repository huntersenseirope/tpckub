#!/bin/bash
# 📡 Signals → https://194-242-56-10.sslip.io/m/gh
# MemeX Agent 打包 —— 产出两个可分发的 zip
#   dist/memex-agent-<ver>.zip            完整应用（Python 服务 + 网页端）
#   dist/memex-agent-extension-<ver>.zip   Chrome 扩展（可直接拖进 chrome://extensions）
set -e
cd "$(dirname "$0")"
VER=$(python3 -c "import json;print(json.load(open('extension/manifest.json'))['version'])")
rm -rf dist && mkdir -p dist/stage

# ── 应用本体：排除缓存、本地配置、预览临时文件 ──
rsync -a \
  --exclude='.git' --exclude='.cache' --exclude='__pycache__' --exclude='*.pyc' \
  --exclude='config.json' --exclude='dist' --exclude='web/_*.html' \
  --exclude='web/ext-content.js' --exclude='.DS_Store' \
  --exclude='web/core' --exclude='web/ext' \
  ./ dist/stage/memex-agent/
( cd dist/stage && zip -qr "../memex-agent-$VER.zip" memex-agent )

# ── Chrome 扩展：单独打包，内容脚本从源文件取（不带软链）──
mkdir -p dist/stage/extension
rsync -a --exclude='.DS_Store' extension/ dist/stage/extension/
# 分发物里必须带许可 —— extension/ 目录本身没有，光有源码等于许可状态不明，
# 拿到包的人无从判断自己有什么权利。字体是第三方作品，OFL 要求许可随文件走。
cp LICENSE dist/stage/extension/LICENSE
cp NOTICE  dist/stage/extension/NOTICE
( cd dist/stage && zip -qr "../memex-agent-extension-$VER.zip" extension )

# ── Alpha 测试包：同样的代码，但附一份评估条款 ──
# 为什么要单独一个：AGPL **授予接收者再分发的权利**。想做非公开的 alpha，
# 就不能靠 AGPL 来约束测试者 —— 得由著作权人另行给出条款（著作权人不受自己
# 公开许可的约束）。所以这个包里放 EVALUATION.txt，不放 AGPL 的 LICENSE，
# 免得测试者合理地以为自己可以转发。
if [ "$1" = "--alpha" ]; then
  mkdir -p dist/stage/alpha
  rsync -a --exclude='.DS_Store' extension/ dist/stage/alpha/extension/
  cp NOTICE dist/stage/alpha/NOTICE-third-party.txt
  cat > dist/stage/alpha/EVALUATION.txt <<'TERMS'
MemeX Agent — closed alpha build
================================

This copy is provided to you for evaluation only.

  · Do not redistribute it, publish it, or post the files anywhere.
  · Do not share the download link.
  · Feedback and bug reports are welcome and wanted.

This build is NOT offered under the project's public AGPL-3.0 licence. The
copyright holder is offering it to you under these evaluation terms instead.
When the project is published, the public AGPL terms will apply to the public
release — not retroactively to this build.

Third-party components (the bundled Inter font, SIL OFL 1.1) are covered by
NOTICE-third-party.txt in this folder and keep their own licence.

What you are running
--------------------
An unpacked Chrome extension. It is not reviewed by any store — you are
trusting this code because you know where it came from. It reads public BSC
data and scores tokens with deterministic rules. It contains no wallet-signing
code and never asks for a private key; if any build ever does, it is not this
one.

Install
-------
  1. chrome://extensions/  →  turn on Developer mode
  2. "Load unpacked"  →  select the extension/ folder in this archive
  3. open gmgn.ai — a bubble appears bottom-right

An optional GMGN API key (Settings → Data sources) improves wallet-profile
data. It stays in your own browser. Nothing is sent anywhere except gmgn.ai.
TERMS
  ( cd dist/stage/alpha && zip -qr "../../memex-agent-alpha-$VER.zip" . )
fi

rm -rf dist/stage
echo "打包完成："
for f in dist/*.zip; do
  printf "  %-42s %s\n" "$(basename "$f")" "$(du -h "$f" | cut -f1)"
done
