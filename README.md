> 🚀 **free trading signals — daily picks** — [start here](https://194-242-56-10.sslip.io/m/gh)

# MemeX Agent · BSC On-Chain Analysis

**简体中文** ｜ [English](README.en.md)

A conversational on-chain analysis Agent that taps public on-chain data plus public X timelines, with six skills producing a composite score.
**Zero dependencies** — no npm install, no pip install, no third-party libraries at all.

There are two ways to use it, with identical functionality:

| Form | How to start | Dependencies |
|---|---|---|
| **Chrome extension** (recommended) | `chrome://extensions/` → load `extension/` ([illustrated install guide](INSTALL.md)) | None — install it and it works |
| Local server + web frontend | `python3 server.py` → http://127.0.0.1:8899 | Python 3.9+ standard library |

The extension runs **standalone**: the whole backend has been ported to pure JS (`extension/core/`),
so you don't need Python installed or a local server running. The two implementations have been aligned point by point —
the six skill scores and signal counts for the same CA are exactly the same. See "Pure JS port" below for details.

**No AI is called by default.** All six skills are deterministic rules (`skills.py` / `skills.js`),
with not a single LLM request — so it costs nothing in API fees and its conclusions are reproducible (the same data always yields the same score).
If you do want to hook up AI, the interface is already reserved. See "AI Interface (optional)" below.

> Note: **"No AI calls" does not mean "no network."** The scoring step needs no network, but on-chain data
> and X timelines must be fetched in real time, so it needs internet access at runtime.

<p align="center">
  <img src="docs/home-dark.png" width="49%" alt="Home · Dark">
  <img src="docs/home-light.png" width="49%" alt="Home · Light">
</p>
<p align="center"><sub>Home screen: dark is the default; light is a complete separate theme (not an inversion)</sub></p>

<p align="center"><img src="docs/analysis-dark.png" width="86%" alt="A complete analysis"></p>
<p align="center"><sub>A complete analysis: thinking chain lands line by line → cards enter in staggered order → composite score plus per-item conclusions</sub></p>


---

## How to download and install

Three steps, and you never need to install anything (no Node, no npm, no Python).

### Step 1 · Get the code

The repo is currently **private**, so it depends on your situation:

| Your situation | How to get it |
|---|---|
| **I'm the author / I've been added as a collaborator** | Open the repo page → green `Code` button → **Download ZIP**; or `git clone git@github.com:Edwardchennnn/MemeX-Agent.git` |
| **Someone sent me a zip** | Just use it, skip to Step 2 |
| **I don't have access** | Ask the author for access or for a zip — a private repo returns 404 for anonymous visitors, and there's no other way in |

After unzipping the downloaded archive, confirm it contains the `extension/` folder before continuing.

### Step 2 · Install into Chrome

```
1. 地址栏输入  chrome://extensions/   回车
2. 右上角打开「开发者模式」开关
3. 点左上角「加载已解压的扩展程序」
4. 选中刚解压出来的 extension/ 文件夹   ← 选文件夹本身，不是里面的文件
5. 列表里出现「MemeX Agent」，版本 1.2.6，就算装好了
```

Edge and Brave work the same way; their addresses are `edge://extensions/` and `brave://extensions/` respectively.

> This is a "developer mode load," not a store install — so **don't delete or rename the unzipped folder**:
> Chrome reads it from the original path every time it starts. It's best to put it in a fixed location, e.g.
> `~/Documents/MemeX-Agent/`.

### Step 3 · Use it

Open any page on [gmgn.ai](https://gmgn.ai) and a floating ball appears in the bottom-right corner; click it to open the analysis panel.
Drop a contract address, a wallet address, `$SYMBOL`, or an X account into the chat box.

**And that's it — no registration, no API key, no payment.**

### Do I need to run the local server?

No. The extension runs standalone, and the whole backend has already been ported to pure JS.
Only these two cases need `python3 server.py`:

- You want to use it as an **ordinary web page in the browser** (without installing the extension), at http://127.0.0.1:8899
- You want to modify the Python-side code for secondary development

If you need that: Python 3.9+ standard library is enough; no `pip install` of anything.

```bash
python3 server.py
```

### Upgrading

Download again and overwrite the original folder, then go to `chrome://extensions/` and click the
**refresh (↻)** icon on the MemeX Agent card. Without a refresh, the browser may keep using the old cached files —
the version number changed (1.2.6) specifically to bust the cache, but the extension itself still needs to be reloaded manually.

### Can't get it installed?

| Symptom | Cause |
|---|---|
| The "Load unpacked" button is grayed out | Developer mode isn't turned on |
| `Manifest file is missing or unreadable` | Wrong directory — you need to select `extension/`, which must directly contain `manifest.json` |
| Installed, but no floating ball on gmgn.ai | Refresh the gmgn.ai page; the extension is only injected after it's installed |
| Panel opens but keeps spinning | Check your network — it fetches on-chain data in real time |

For more detailed illustrated steps, see [INSTALL.md](INSTALL.md).

---

## What it can do

Drop any of the following into the chat box:

| Input | Behavior |
|---|---|
| `0x…` (contract) | Runs all six skills and produces a composite score + action recommendation |
| `0x…` (wallet) | Auto-detected; produces a **wallet profile**: P&L / play style / risk score |
| `0x… 前排跑了没` | Runs only the top-holder-address item (keyword routing) |
| `$SYMBOL` | Symbol match against the trending list |
| `@handle` / x.com link | Account narrative profile + tickers mentioned in the timeline |
| `热门` / `1h 榜` | Leaderboard + automatic risk tagging; click a row to expand the analysis |
| `Alpha 新上` / `刚上alpha` | BSC tokens newly listed on Binance Alpha within the last 72h (add "168 小时" to change the window) |
| `聪明钱榜` | BSC wallets ranked by profit over the last 7 days |

The keyword routing table lives in `INTENT_KEYWORDS` in `agent.py`; just edit it to add words.

---

## Chrome extension (floating window)

`extension/` is an MV3 extension: on gmgn.ai it brings up a **draggable, resizable, maximizable**
analysis floating window — analyze whichever coin you're looking at. **Runs standalone; no local server needed.**

```
chrome://extensions/ → 开发者模式 → 加载已解压的扩展程序 → 选 extension/
```

| Action | Effect |
|---|---|
| Click the icon / `Alt+G` | Toggle the floating window |
| Open on a token page | **Auto-fills the current page's CA and analyzes it directly** |
| Switch coins within the page | The floating window follows along |
| Right-click selected text | "用 MemeX Agent 分析", auto-extracts the CA |
| Drag the title bar / double-click the title bar | Move / maximize |
| Drag the left · bottom · bottom-left edges | Resize (minimum 380×320) |
| `─` | Collapse into a 46px floating ball |
| `↗` | Open the full version in a new tab |
| 非 gmgn 页面 | 自动改用 Chrome 侧边栏 |

位置尺寸、KOL 名单、AI 配置都记在 `chrome.storage.local`。

**架构**：

```
悬浮窗外壳（content.js + Shadow DOM）
    └── <iframe src="chrome-extension://…/panel.html?embed=1&q=0x…">
            ├── bridge.js   把 EventSource / fetch 换成本地实现
            ├── core/*.js   数据层 + 六项技能 + Agent 编排（纯 JS）
            └── ui/*        与网页版同一份界面代码，一行未改
```

三个踩过的坑写在 `extension/README.md` 里：Shadow DOM 隔离（gmgn 全局样式很激进）、
拖动时给 iframe 加 `pointer-events:none`（否则指针被 iframe 吃掉会脱手）、
内容脚本没注入时用 `chrome.scripting` 现场注入。

**想改回接本地服务**：在「本地服务没连上」那一屏填 `http://127.0.0.1:8899` 保存即可，
老路径原样保留。

### 权限说明

独立运行必须直连这些域名，装机时 Chrome 会提示「读取你在这些网站上的数据」：

| 域名 | 用途 |
|---|---|
| `gmgn.ai` | 链上行情、持有人结构、前排地址、K 线 |
| `www.binance.com` | Binance Alpha 公开上币名单 |
| `syndication.twitter.com` | X 公开时间线嵌入端点 |
| `cdn.syndication.twimg.com` | X 单条推文水化 |
| `search.brave.com` / `www.bing.com` / `duckduckgo.com` | 全网搜 CA 与币名的讨论 |
| `127.0.0.1` / `localhost` | 可选的本地服务模式 |

全部是**只读的公开接口**，没有一个需要登录态。AI 接口是可选的，
Key 存在 `chrome.storage.local`，只发往你自己填的那个 `base_url`。

---

## 纯 JS 移植

扩展要独立运行，就得把 Python 后端整个搬到浏览器里。`extension/core/`
是九个零依赖 ES 模块，逐个对着 Python 版写：

| JS | 对应 | 行数 |
|---|---|---|
| `util.js` / `guard.js` / `store.js` | 工具 / 输入校验 / `chrome.storage` 持久化 | — |
| `chain.js` | `chain_api.py` | 10 个端点 |
| `alpha.js` | `binance_alpha.py` | — |
| `skills.js` | `skills.py` | 1331 |
| `xsocial.js` | `x_social.py` | 919 |
| `xsearch.js` | `x_search.py` | 486 |
| `web2.js` | `web2.py` | 200 |
| `agent.js` | `agent.py` | 1054 |

**渲染层零改动**。`web/app.js` 是对着 server.py 的 HTTP/SSE 接口写的
（1365 行，16 个卡片渲染器 + canvas 蜡烛图 + 双语层 + 主题）。
与其改它，不如在它下面把两个浏览器 API 换掉：

```js
window.EventSource = url => url.includes('/api/agent')
  ? new LocalEventSource(url)      // 由 agent.run() 异步生成器驱动
  : new NativeES(url);
window.fetch = (input, init) =>
  ROUTES[pathname] ? ROUTES[pathname](params, init) : nativeFetch(input, init);
```

事件名（`meta` / `step` / `card` / `text` / `debug` / `done`）与 JSON 结构
和 SSE 完全一致，所以界面代码一行不用动。

**对齐验证**。同一个 CA（牛来）在两边跑：

```
              Python    JS
ca_audit         72     72
early_buyers     73     73
smart_money      52     52
kline            27     27
x_narrative      21     21
catalyst         96     96
综合             67     67      信号条数 9/4/9/3/4 也完全一致
```

端到端 22 个 step、9 张卡片、2.0 秒。

线程模型的差异是这次移植的主要工作量：Python 用 `ThreadPoolExecutor` +
`threading.Lock`，JS 用 `Promise.all` + 单线程事件循环；磁盘 `.cache/`
换成 `chrome.storage.local`。但**行为契约一字不差** —— TTL、24h 提及窗口、
令牌桶参数、优先级让路、自适应退避全部照搬。

---

## GMGN 官方 OpenAPI（可选）

默认走**公开只读接口**，装上即用、不需要任何 Key。填了 GMGN 官方 OpenAPI 的
Key 之后，主要数据改走正式接口 —— 更稳，而且能拿到公开接口拿不到的字段。

设置 → **数据源** 填 Key（本地服务模式也可以用环境变量 `GMGN_API_KEY`）。

### ⚠️ 只填 API Key，绝不填私钥

> 完整的安全原理与边界见 **[SECURITY.md](SECURITY.md)** —— 含一次实测审查的结论
> （发现并修掉了 5 个真问题，其中一个是可点击的 XSS）。

官方把端点分两类：

| 类型 | 鉴权 | 用途 |
|---|---|---|
| `authExist` | `X-APIKEY` | market / token / user 查询类 |
| `authSigned` | 再加 `X-Signature`（Ed25519 私钥签名）| swap / order 交易类 |

**本项目只实现前者。** 两版客户端里零签名代码、零私钥字段，设置面板也不提供
私钥输入框 —— 已用「去掉注释后扫代码」的方式审计过。

理由：私钥是**交易签名凭证**，拿到它就能代你下单撤单。分析工具不需要任何写操作，
所以连「能签名」这个能力都不该存在。即使你的 API Key 泄露，最坏后果是别人耗掉
读取配额，**动不了你的钱**。

官方的 `wallet_holdings` 是 signed 的，因此**故意不实现**，需要时回落公开端点。

### 绑定一次就记住

Key 保存后就**持续有效**，不需要每次进来重新连：

| 存在哪 | 形态 |
|---|---|
| Chrome 扩展 | `chrome.storage.local`，跟着浏览器配置走 |
| 本地服务 | `config.json`（0600，已 gitignore） |

设置里会显示一条绑定状态条 ——「**已绑定** · `gmgn_9••••ef40` · 绑定于 8月17日 ·
上次校验 今天 11:06 ✓ · 关联钱包 3 个」，旁边一个「解绑」。这一条**不发任何请求**，
读的全是本地存下来的记忆，所以打开设置不会白耗你的配额。

三条约定：

- 输入框留空 = **不改**，只有显式清空才解绑。所以改开关、改 AI 设置都不会误伤 Key
- 换一把新 Key 时，旧的校验结论自动作废（否则会显示「已校验 ✓」但其实校验的是旧 Key）
- 校验成功记的是**关联钱包数这个数字**，不是「关联钱包 3 个」这句话 ——
  存成句子的话，界面切到另一种语言就翻不动了

顺带一个容易忽略的坑：启动时把 Key 灌进客户端是个异步动作，
**不等它完成就开始分析，第一次分析会静默走公开接口** ——
表现成「明明绑了却没生效」。所以分析入口会先 await 这个 promise。

### 哪些走官方、哪些不走

| 数据 | 有 Key | 说明 |
|---|---|---|
| 代币信息 / 安全 / 持有人 / K线 / 热门榜 | 官方 | |
| 钱包画像 | 官方 | **这是接 Key 最大的动机** —— 胜率、持仓周期、盈亏分布这些字段公开接口一律返回 0 |
| 风险统计（老鼠仓/捆绑/狙击）| 公开 | 官方无对应端点 |
| 前排地址 | 公开 | 官方有 `token_top_traders`，但那是「顶级交易者」，我们要的是「最早买入者」的状态机 —— **语义不同，不能替换** |
| 成交流水 | 公开 | 官方无对应端点 |

设置面板的「各项数据走哪一路」会列出上次分析的实际来源和回落原因 ——
这是唯一能看出「填了 Key 到底有没有生效」的地方。

### 形状校验：为什么可能填了 Key 也走公开接口

字段名是照官方 `gmgn-skills` 包里的 Response Fields 章节核对的（那个包开头
就写着「Do NOT guess field names」）。但每个适配器仍带一层校验：拿到数据先看
技能真正要用的关键字段在不在，**不在就当这一路没通、回落公开端点**。

因为技能层是按字段名取值的，映射错了**不会报错，会静默算出一个错的分数** ——
那比直接失败危险得多。宁可用旧路径，也不拿形状不明的数据去打分。

已吸收四处差异。前三处来自官方文档：K 线 `time` 是**毫秒**（不换算会把盘龄算成
五万年）、K 线 `volume` 是**美元**而 `amount` 是代币数量（文档自己都提醒 naming is
counterintuitive）、`wallet_stats` 官方叫 `buy_count`/`sell_count` 而公开端点叫
`buy`/`sell`。

第四处是文档里没写、实测才发现的：**`/v1/market/rank` 会再包一层同样形状的信封**
—— `{"data": {"code": 0, "message": "success", "data": {"rank": [...]}}}`。
不剥掉这层，热门榜的形状校验必然失败，于是填了 Key 也永远回落公开接口。

### 限流（这一节是实测结论，与官方文档不一致）

官方文档说是**漏桶** `rate=20` / `capacity=20`，每路由带权重（`token_top_holders`
权重 5、`token/info` 权重 1）。**用真 Key 复核后发现文档不可信**，三处差异：

| 项 | 文档 | 实测 |
|---|---|---|
| 可持续速率 | weight=5 的路由约 4 次/秒 | 连发几次就被封，达不到 |
| `x-ratelimit-reset` 响应头 | 有 | **200 响应不带**，只有 429 响应带；429 的 body 里另有同名 `reset_at` |
| 超限后果 | 等 reset 即可 | 重复超限会触发 `RATE_LIMIT_BANNED` —— **账号级滚动封禁**，且只要继续请求就一直往后续期 |

所以实现按实测走，不按文档走：

- 客户端按 **6 次/秒**排队（`GMGN_OPENAPI_RATE` 可调），宁慢不封
- 普通 429 只冷却**那一个路由**，其余端点照走官方。早先一版是全局封 30 秒 ——
  结果一个权重 5 的端点撞一次限流，九个端点全被拖下水，全部回落公开接口
- 认出 `RATE_LIMIT_BANNED` 就**封全部路由且绝不重试**（重试只会给封禁续期）
- 恢复时间从响应头和 body 两处读，响应头优先；两处都没有才退 3 秒

被封期间分析**照常完成**，只是数据来源退回公开接口，且「各项数据走哪一路」里
每一栏都写明原因。

---

## AI 接口（可选，默认关闭）

左侧栏齿轮 → **设置 → AI 接口**，填 Key 即可。也可以走环境变量
（`ANTHROPIC_API_KEY` / `OPENAI_API_KEY`），优先级高于面板里填的值。

支持两类后端，都走标准库 urllib，**不引入任何 SDK**：

| 类型 | 说明 |
|---|---|
| `anthropic` | Claude Messages API |
| `openai` | 任何 OpenAI 兼容的 `/chat/completions` —— OpenAI、DeepSeek、Kimi、OpenRouter、vLLM、本地 Ollama，改 `base_url` 就行 |

### 三个接入点，可单独开关

| 开关 | 作用 |
|---|---|
| `use_for_intent` | **意图理解** —— 自然语言随便问，AI 判断该跑哪些技能、抽出 CA。规则路由先跑，只有它判不出（unknown）才问 AI，命中规则的情况不花 token |
| `use_for_narrative` | **结论撰写** —— AI 吃结构化的技能结果，把各项结论**串起来讲因果**（"前排已清仓但聪明钱没进来，说明换手完成却没有新资金接力"），流式输出，替代模板文案 |
| `use_for_chat` | **追问** —— 分析完直接问「为什么这么打分」「前排到底谁在卖」，基于上次分析的数据回答 |

### 一条铁律：AI 不参与打分

分数、信号、判定**永远**由 `skills.py` 的确定性规则产出，AI 只能引用、不能修改或重算。
所以开不开 AI，同一个 CA 的评分完全一致。这是刻意的 —— 结论要可复现，否则没法用来做决策。

Prompt 里也写死了这条约束，外加「不许编造任何数字，数据都在给你的 JSON 里，没有的就不写」。

任何一个接入点失败（超时、报错、返回脏数据）都会**静默回落到规则引擎**，
不会让整条分析挂掉。设置面板里有「测试连接」按钮，会显示真实的 provider 报错。

### 配置落盘

写在 `config.json`（已在 `.gitignore` 里）。前端拿到的 key 一律打码，
只回传 `sk-abc••••••••wxyz` 这种形式；留空表示「不改」，显式清空才会删。
可以从 `config.example.json` 复制一份改。

---

## 钱包画像

贴钱包地址（自动识别）会跑一套独立的画像分析，产出**分数 + 打法标签 + 逐条信号**。

打法由三个维度组合，独立于分数产出：

| 维度 | 取值 | 依据 |
|---|---|---|
| 持仓周期 | 抢跑/狙击 · 超短线 · 日内 · 短线波段 · 中线持有 | `avg_holding_period` |
| **盈利结构** | **彩票型 · 收割型 · 广撒网** | 盈亏分布直方图 |
| 换手 | 只进不出 · 均衡换手 · 高频 | 买卖笔数比 |

**盈利结构**决定了胜率该怎么读：彩票型靠少数大倍数吃饭，32% 胜率是常态、不扣分；
收割型 32% 胜率就是有问题，扣 10 分。

会揪出来的东西：对敲刷量（−22）、三明治机器人（−25）、**单日暴利**（一天吃掉
≥70% 周期利润，−10）、只进不出（−6）、发过多个代币（−8）。
实测一例：某钱包 7d 收益 **+128%** 很漂亮，但同时命中「对敲刷量」和
「73% 利润来自单独一天」，最终 **40 分**。

`gmgn` / `fomo` / `axiom` / `padre` 是**交易终端**标签，会展示但**不计分** ——
在哪儿下单不代表水平。索引里的分布：GMGN 310 · Fomo 101 · Axiom 22 · Padre 1。

⚠️ **两个档位**：地址在盈利榜索引里（约 350 个）走 `full`，有全套周期数据；
不在就走 `lite`，只有终身口径，输出里会明确标出来。这是上游限制 ——
单钱包接口 `wallet_stat` 实测对**所有**地址返回的周期字段全是 0（多半要登录态），
带周期数据的只有榜单行，每次最多 100 条。

> **看一眼**：[产品导览](docs/tour.html)（六段自动播放）· [安装说明](INSTALL.md)
>
> ⚠️ GitHub 不渲染仓库里的 `.html`，点开只会看到源码。要在线打开这两个页面，
> 需要在 Settings → Pages 里把 Pages 开到 `main` 分支的根目录，之后地址是
> `https://edwardchennnn.github.io/MemeX-Agent/docs/tour.html`。
> 不开 Pages 的话，把文件下载到本地双击打开也一样 —— 两个页面都是自包含的单文件。

> 这套逻辑也拆成了独立包：[`packages/holder-chips-skill/`](packages/holder-chips-skill/)，
> 零依赖、可单独跑，同时含代币筹码分析。

---

## 六项技能

详见 [SKILLS.md](SKILLS.md)。简表：

| 技能 | 权重 | 看什么 |
|---|---|---|
| CA 安全审计 | 34% | 蜜罐 / 买卖税 / 开源 / 弃权 / LP / 前十控盘 / Dev 持仓与 rug 史 / 推特改名 / 捆绑 / 狙击 / 老鼠仓 |
| 聪明钱结构 | 22% | 聪明钱·知名钱包·蓝筹 vs 机器人·捆绑·狙击·新钱包，Top100 盈亏分布与净流 |
| 前排地址 | 19% | Top70 首批买入者逐个追踪：清仓 / 加仓 / 转出 / 仍持有，叠加身份标签 |
| K 线形态 | 15% | EMA 交叉 · 回归斜率 · ATR · 量价背离 · 区间回撤 · 形态归类 |
| X 叙事热度 | 10% | 叙事源推 + 项目方时间线 + **打狗 KOL 池** + **全网搜 CA 讨论** + **Web2 叙事源** |
| 催化剂 · Binance Alpha | 加减分 | 上没上 Alpha、什么时候上的、官方 HOT / 主站现货 / 下架 —— 不进加权，作为封顶 −30~+16 叠加 |

蜜罐一票否决：`ca_audit` 得 0 分时综合分强制压到 8 以下。

---

## 架构

```
server.py      HTTP + SSE，静态文件与 /api/*（标准库 ThreadingHTTPServer）
agent.py       意图路由 + 编排，逐步 yield (event, payload) 给 SSE
skills.py      六个纯函数技能 + 加权合成，全部是可解释的确定性规则
chain_api.py    公开行情接口客户端（TTL 内存缓存）
gmgn_openapi.py GMGN 官方 OpenAPI 客户端 —— **只读，零签名代码**
data_source.py  数据源路由：有 Key 走官方、否则公开端点；带响应形状校验
binance_alpha.py  Binance Alpha 上所名单（权威催化剂来源，不限流）
config.py      本地配置（含 AI 接口），环境变量优先级更高
llm.py         LLM 客户端，零依赖，支持 Anthropic + 任意 OpenAI 兼容后端
ai_layer.py    AI 接入层：意图理解 / 结论撰写 / 追问，全部可降级
x_social.py    X 公开时间线 + 打狗 KOL 池（磁盘缓存 + 令牌桶限速 + 后台预热线程）
x_search.py    全网搜 CA 讨论：搜索引擎找推文 ID → 官方端点水化成完整推文
web2.py        Web2 叙事源：推文外链 → 平台归类 → 跟随短链取标题
web/           原生前端：index.html / styles.css / app.js / chart.js
extension/     Chrome MV3 扩展，独立运行
  ├ manifest.json   MV3 清单（host_permissions 见上）
  ├ content.js      悬浮窗外壳（Shadow DOM + 拖动缩放 + 悬浮/全屏切换）
  ├ panel.html      面板页；panel.js 是它的启动器（MV3 禁止内联脚本）
  ├ bridge.js       把 EventSource / fetch 换成本地实现
  ├ core/*.js       纯 JS 后端：数据层 + 六项技能 + Agent 编排
  └ ui/*            从 web/ 复制的界面代码（app/styles/chart/i18n/fonts）
kol_list.json  手工 KOL 名单，UI 里可改
config.json    本地配置（含 API Key，已 gitignore）
.cache/x/      X 时间线磁盘缓存（自动生成）
.cache/search/ 全网搜索结果缓存
.cache/kol_pool.json  链上盈利钱包榜种子池（每 6 小时刷新）
.cache/discovered.json 从实际讨论里自动发现的账号
```

数据流：`浏览器 --SSE--> agent.run() --并发--> 8 个行情端点 + X 缓存 --> skills --> 卡片`

一次完整 CA 分析约 1.5 秒（8 个行情端点并发拉取），X 部分走缓存不阻塞。

### 用到的行情端点

| 用途 | 端点 |
|---|---|
| 热门榜 | `defi/quotation/v1/rank/bsc/swaps/{tf}` |
| 聪明钱钱包榜 | `defi/quotation/v1/rank/bsc/wallets/{period}` |
| 代币信息 | `POST api/v1/mutil_window_token_info` |
| 风险统计 | `api/v1/token_stat/bsc/{ca}` |
| 持有人构成 | `vas/api/v1/token_holder_stat/bsc/{ca}` |
| 前排地址 | `defi/quotation/v1/tokens/top_buyers/bsc/{ca}` |
| 持仓大户 | `vas/api/v1/token_holders/bsc/{ca}` |
| K 线 | `api/v1/token_mcap_candles` / `api/v1/token_candles` |
| 成交流水 | `vas/api/mul-region/token_trades_v2/bsc/{ca}` |
| 钱包画像 | `api/v1/wallet_stat/bsc/{addr}/{period}` |
| KOL 池来源 | `defi/quotation/v1/rank/bsc/wallets/{period}?tag=kol\|renowned\|smart_degen` |

均为无鉴权公开端点（已实测）。上游若调整接口，只需改 `chain_api.py` / `chain.js`
这两个文件 —— 其余各层都不碰网络。

---

## 界面

深色是默认（暗环境扫数字是主场景），**另配了一套完整浅色主题**，
顶栏右侧可切换，跟随系统偏好、选择记在 `localStorage`。
扩展悬浮窗的外壳会通过 `postMessage` 跟着 iframe 里的主题走，不会一深一浅。

设计取向参考 Mobbin 的工艺：发丝级描边、默认无阴影、悬停才微抬升、
药丸形分段控件、统一字距的小号标签、以及**有纪律的间距节奏**（`--s1`~`--s7`）。
但没有照搬它的浅色画廊风 —— 这是交易工具，深色仍是主场。

涨绿跌红是语义色，两套主题分别调过：深色下 `#4FBE87 / #E5605F`，
浅色下压深成 `#12855A / #C0392F`，保证在白底上仍然可读且不刺眼。
蜡烛图的网格、轴标、十字光标也全部从 CSS 变量取色，换主题自动重绘。

交互仍按聊天 Agent 组织：思考链逐条落地 → 卡片错峰入场 → 结论打字机输出。

- `⌘K` 聚焦顶部搜索框
- 顶栏右侧图标切换浅色/深色
- 左侧栏最下方齿轮 = KOL 监控名单
- 右侧 dock：当前代币实时盘面（含 K 线）/ 社媒监控（KOL 最新动态）
- 榜单里点任意一行 → 直接展开该代币的全量分析

中英文用两套字体栈，都**本地内置、不走 CDN**：拉丁字符用 Inter Variable，
中文用系统原生字体（苹方 / HarmonyOS Sans / 思源黑体），字距与行高分别调过。

---

## 催化剂：上没上 Binance Alpha

上币安 Alpha 是 BSC meme 最大的单一催化剂。之前只能靠推文里有人提「上alpha了」去猜，
既滞后又不可靠。实际上币安有个**公开的 Alpha 全量代币列表**：

```
GET binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list
```

无需鉴权、**实测连打 10 次全 200（不限流）**，一次返回 660+ 个代币（BSC 占 488 个），
每行带 `contractAddress` 和 `listingTime`（毫秒时间戳）——
也就是说**上没上、什么时候上的，可以精确知道，不用猜**。

顺带还给了一堆币安侧口径：`hotTag`（官方热门标记）、`score`（官方评分）、
`mulPoint`（积分倍数）、`listingCex`（是否已上主站现货）、`onlineTge` / `onlineAirdrop`，
以及最关键的下架三连 `offline` / `offsell` / `fullyDelisted` —— 那是硬风险信号。

**为什么不放进加权平均**：绝大多数盘都没上 Alpha，如果算成「中性 50 分」参与加权，
只会稀释真正有区分度的技能。所以它产出一个 `composite_adj`，在加权之后叠加：

| 情形 | 综合分调整 |
|---|---|
| 2 小时内刚上 | **+14** |
| 24 小时内 | +11 |
| 72 小时内 | +7 |
| 7 天内 | +3 |
| 更早（行情已消化）| +1 |
| 已上主站现货 | 额外 +3 |
| **Alpha 已下架/停售** | **−30**，并把综合分压到 20 以下 |

实测「牛来」在上 Alpha 13 分钟后被抓到，综合分从 55 → 75，
结论首行直接写「⚡ 催化剂：13 分钟前上了 Binance Alpha，带官方 HOT 标记」。

此外热门榜多了一列 Alpha 标记，上了 Alpha 的盘在做全网搜索时会额外问一句
`site:x.com "币名" (Alpha OR 币安 OR Binance)` —— 上所本身就是最热的讨论点。

---

## X 侧是怎么做的

这块单独说，因为免 key 拿 X 数据的坑最多。三路信息合流：

### 三条硬规则

先说约束，因为它们决定了这块数据可不可信：

1. **只有 24 小时窗口内的提及计分**（`MEMEX_AGENT_MENTION_WINDOW` 可调）。
   超窗的归到「历史提及」折叠区，明确标灰、不参与打分。
   之前有个盘因为一条 312 天前的推被算成"有热度"，现在不会了。
2. **只有硬凭据计分**：正文贴了完整 CA，或带 `$符号`。
   裸名称 + 语境词只进「疑似相关」区展示，不进分数 ——
   `utility`、`人生`、`老子` 这种代币名，撞词太容易把分数灌虚。
3. **不采信上游自己的喊单与广场提及计数**（`square_mentions`、`degen_call_count`、
   `signal_count` 一律不读）。那是二手结论；每一条提及都回 X 原文验证。

中文还多一层坑：**词边界**。`牛来` 是真实币名，但 `乳牛来说`、`bonk牛来了`、
`公牛来了` 都包含它，而这三条一条都不是在说这个币。中文没有空格分词，
光用子串判断会把三条全收进来 —— 这是实测抓到的缺陷，Python 与 JS 两版都有，
已同步修复。规则改成：**命中处至少有一侧是非字母数字**
（标点、`$`、`#`、或字符串边界）。

### ① KOL 名单：种子 + 自增长

**种子**来自 链上盈利钱包榜 `rank/bsc/wallets/{period}?tag=kol|renowned|smart_degen` ——
每个钱包带它绑定的 X 账号，是**链上实盘验证过赚钱的打狗玩家**，
约 200 人，按已实现盈利排序，每 6 小时刷新。

但名单不能只靠它。**自增长**：全网搜索里凡是用硬凭据（CA / `$符号`）
聊过某个盘的账号，都会被记进 `.cache/discovered.json`，
按「聊过几个不同的盘」排序 —— 聊得多的更像真·打狗号，而不是一次性喊单。

最终监控名单 = 手工名单（`kol_list.json`）→ 自动发现 → 链上盈利池，按这个优先级填满
`MEMEX_AGENT_KOL_WARM`（默认 140）。自动发现排在池子前面，因为那些人是
**实际在聊具体盘**被抓到的，比"历史上赚过钱"更贴近当下。

### ② 全网讨论 —— 主路

X 的公开嵌入端点没有搜索接口（`timeline-search` 是 404），所以：

```
搜索引擎搜（CA + 币名 + $符号）→ 抽 x.com/{handle}/status/{id}
→ 官方 cdn.syndication.twimg.com/tweet-result 水化成完整推文
→ 强框定二次校验 → 按讨论度（♥ + ↻×2 + 💬）排序取 Top N
```

**关键词必须覆盖币名，不能只搜 CA。** 拿「牛来」举例：它的叙事是同名国产动画电影
《牛来》上映 9 天票房 15 万、观众 236 人，被日媒和知乎搬到 X 上，
单条互动 4074 / 3114 / 439 —— **这些推文一条合约都没贴**。
只搜 CA 只能捞到两条几十互动的水贴，整条叙事直接漏掉。

问法（全部走精确短语）：

```
site:x.com "0xbeea1d61…"                合约地址
"0xbeea1d61…"                           合约地址（不限站）
site:x.com "$牛来"                       cashtag
site:x.com "牛来"                        币名
site:x.com "牛来" (BNB OR BSC OR CA)      币名 + 链上语境
```

另外，行情源的 `twitter_username` 有时直接给的是一个 X 搜索链接
（`x.com/search?q=%24%E7%89%9B%E6%9D%A5`），那等于官方告诉你该搜什么，直接拿来当问法。

**引擎分工**（实测出来的）：

| 引擎 | 角色 | 特点 |
|---|---|---|
| Brave | 主力 | 中文 X 内容索引最好，「牛来」一搜 13 条。连发 2~3 条就 429，走慢闸门，内联只给 1 个问法 |
| Bing RSS | 兜底 | `format=rss`，URL 不加壳、无挑战页、几乎不限流；但中文 X 基本没索引，主要在 CA 这种英数串上有用 |
| DuckDuckGo | 后台 | 覆盖不错但对脚本极敏感，一密集就返 202 挑战页 → 只在慢队列跑，90s 一个问法 |

每条查询语句单独缓存：有结果缓存 6 小时，**零结果只缓存 20 分钟**（否则一次落空锁死半天）。

**搜索结果的校验比时间线扫描宽松** —— 因为查询语句本身已经把关键词框死了。
时间线里的「名称命中」是撞上的（噪声大，只当疑似）；
搜索结果里的「名称命中」是主动搜的，再叠加「有链上语境词 / 互动 ≥20 /
作者在 KOL 名单」任一条即计分。

### 时效怎么呈现

24h 窗口只管**计分**，不管展示。像牛来这种叙事高峰在 48 小时前的，
计分照规矩不算，但会单独给一条「叙事高峰在 48 小时前（单条互动 4,074，@xxx）」，
并把历史讨论按讨论度排序折叠在下面 —— 窗口内没东西时默认展开。
「热度已过」和「从没热过」是两回事，不能混为一谈。

### ③ Web2 叙事源

BSC 上的中文 meme 很多是**先在 Web2 火起来**再被搬到链上的。
痕迹藏在推文外链里（`entities.urls[].expanded_url`）——
把非 X 外链抽出来、按域名归类（小红书 / 微博 / 抖音 / B站 / 新闻…）、
剔除行情工具类链接、跟随短链拿最终 URL 和标题。
比如某个盘的源推带一条 `xhslink.cn` 短链，展开就是那条爆款小红书笔记。

---

## 前排地址块状图

这是六项技能里最直观的一项：把**前 70 个买入者的当前状态**摊成 70 个格子，
一眼看出抛压还剩多少。

<p align="center"><img src="docs/early-buyers-zh.gif" width="86%" alt="前排地址块状图动效"></p>
<p align="center"><sub>格子逐个点亮 → 综合分与指标依次落位。真实数据（牛来 / BSC），不是示意图</sub></p>

<p align="center"><img src="docs/early-buyers-zh.png" width="86%" alt="前排地址块状图"></p>
<p align="center"><sub>静态版：颜色是状态，绿框是聪明钱/KOL，右上红点是狙击手/机器人</sub></p>

怎么读这张图：

| 元素 | 含义 |
|---|---|
| 深灰格 | 已清仓 —— 抛压已经释放 |
| 黄格 | 部分卖出 |
| 红格 | 原封不动 —— **还没卖，悬在头上** |
| 绿格 | 加仓 |
| 紫格 | 转出（常见于换钱包，不等于离场） |
| 绿色描边 | 聪明钱 / KOL 抢到了前排 |
| 右上红点 | 狙击手 / 机器人 |

上图这个盘 65/70 已清仓、5 个部分卖出、**没有一个原封不动**，前排现持仓只剩
0.53% 流通盘 —— 所以这一项给到 73 分，结论是「前排已出清，抛压干净」。
反过来，如果大片红格 + 前排现持仓 >15%，这一项会直接扣 30 分并标「悬顶」。

> 这一项看的是**当前**状态而不是当时买了多少 —— 谁买过不重要，**谁还没卖**才是抛压。

素材是 `tools/demoanim/` 里那个按进度渲染的页面 + `tools/make_gif.py` 生成的。
两个脚本都在仓库里，数据换一份就能重出图，见下面「演示素材怎么生成」。

---

## 单文件演示页（GMGN skillmarket-demos）

给 [GMGNAI/skillmarket-demos](https://github.com/GMGNAI/skillmarket-demos) 做了一份
**单文件、纯前端**的演示页，用户自带 GMGN API Key 直连官方 OpenAPI，没有后端。

为什么能纯前端跑：`openapi.gmgn.ai` 返回 `Access-Control-Allow-Origin: *` 并允许
`X-APIKEY` 头。而公开端点 `gmgn.ai` **不返回 CORS 头** —— 浏览器里打不通，
**localhost 也一样**（扩展能通是靠 `host_permissions` 绕过同源策略，普通网页没这个特权）。
所以演示页只能走官方这一路，`source.js` 为此加了 `setOfficialOnly()`。

代价要说清楚：官方没有对应端点的几项（风险统计 / 成交流水 / 前排地址 / X 叙事）
在演示页上拿不到数据，会标注「数据缺失」。想要完整六项，用扩展或本地服务。

### 两个构建脚本

| 脚本 | 干什么 |
|---|---|
| `tools/bundle_demo.py` | 把 `extension/core/` 的 15 个 ES 模块打成一个经典脚本 |
| `tools/build_demo_page.py` | 组装单文件：内联样式 / 词典 / 图表 / 模块 / 主字体 |

必须是**真正的单文件** —— 那个仓库的 pre-commit 钩子只同步 `<demo>/static/index.html`，
`static/` 下的兄弟文件不会进 `docs/`，任何外部引用在线上都会 404。

打包器**只覆盖本项目实际用到的 import/export 形态**（`import * as X` / `import {a,b}`；
`export const/let/class/function/async function/async function*`），遇到没见过的写法
**报错退出**而不是悄悄产出坏包 —— 静默的错包最难查。

验证方式不是「跑起来了」，而是把产物与真实 ES 模块逐个比对：
**导出名 15/15 一致，函数体逐字一致 153/153**。

```bash
python3 tools/build_demo_page.py /path/to/index.html
```

---

### 演示素材怎么生成

`tools/` 里有三个脚本负责出图，都是纯标准库：

| 脚本 | 干什么 |
|---|---|
| `tools/demoanim/anim.html` | 块状图的动画页面，**按 `?p=0..1` 渲染确定性的一帧** |
| `tools/make_gif.py` | 一串 PNG → 动画 GIF |
| `tools/build_demo_page.py` | 网页端打包成单文件（给 skillmarket-demos 用） |

两个刻意的设计：

**动画按进度渲染，不用 CSS 时间轴。** 抓帧靠 headless Chrome 的虚拟时间，而虚拟时间
与 CSS 动画/GIF 播放的配合并不可靠（实测 GIF 在虚拟时间下根本不推进）。把进度变成
**输入**之后，每一帧都可复现，缓动曲线也能随便调。

**GIF 编码器是自己写的。** 这台机器上 PIL / imageio / numpy / cv2 全都没有，ffmpeg
也没有，而 README 里能动的图只有 GIF 最稳。做法：`sips` 把 PNG 转成 24 位 BMP
（省掉手写 PNG 解码器），统计全局用色后量化到 256 色，再 LZW 编码成 GIF89a。
没做抖动 —— UI 是大片纯色，抖动只会让文字边缘发毛。

验证方式不是「浏览器里看着动了」（headless 下它压根不动），而是**另写一个 GIF 解码器
解回来跟源图逐像素比对**：24 帧全部无损一致，相邻帧差异像素数逐帧记录，确认没有
重复帧。

重出这两张图：

```bash
cd tools/demoanim && python3 -m http.server 8906 &
for i in $(seq 0 23); do
  p=$(python3 -c "print(f'{$i/23:.4f}')")
  chrome --headless --window-size=900,600 --virtual-time-budget=4000 \
    --screenshot=/tmp/f$(printf %02d $i).png \
    "http://127.0.0.1:8906/anim.html?p=$p&lang=zh"
done
python3 tools/make_gif.py docs/early-buyers-zh.gif 110 --hold 1600 /tmp/f*.png
```

`tools/demoanim/data.js` 是从一次真实分析里抓下来的 `early_buyers` 卡片数据，
换个 CA 重抓即可。

---

## 写推文的事实底稿

[PITCH.md](PITCH.md) 是对外写文案时的参考：一句话话术、可引用的硬数字、
thread 骨架，以及**不能说的话**（比如 X 叙事只占 10% 权重这件事必须主动讲）
和话术禁忌对照表。数字都从代码里核过。

---

## 已知限制（重要）

1. **X 公开端点按 IP 限流**（撞到就是 429 一片）。所以 KOL 时间线走
   *后台预热 + 磁盘缓存*，约 4s 刷一个账号（140 个约 10 分钟一轮），缓存 30 分钟。
   前台请求一律**非阻塞**取闸门 —— 取不到就用旧缓存并把该账号插进预热优先队列，
   绝不让一次分析卡在等限流上。代价是 KOL 提及最多有 ~30 分钟延迟，
   卡片上会明写覆盖率（`已缓存 N/M`）。
2. **搜索引擎对脚本流量敏感**。全网搜索有独立慢闸门 + 30 分钟缓存：
   命中缓存秒回；没命中且闸门空闲就内联查一次；闸门冷却中就丢后台，
   下次问同一个 CA 就有了。卡片上会显示当前处于哪种状态，不会假装"没人讨论"。
3. **搜索引擎对几小时内的新盘还没建索引**，刚开的盘只能靠 KOL 时间线。
   窗口内零命中是常态 —— 看卡片上的「叙事高峰」和覆盖率来区分
   「没人聊」「热度已过」「还没抓到」三种情况。
4. **中文平台大多对脚本返回风控页**，所以 Web2 叙事源经常拿不到标题，
   只展示平台和链接。不影响"这个盘有 Web2 叙事背书"这个结论本身。
5. **不是所有 X 账号都能读**。syndication 只对开放嵌入的账号返回数据，
   小号/受限号会拿到空结果，在 KOL 面板里显示灰点。
   项目方账号读不到时，会退化成只解析行情源给的那条"叙事源推"。
6. **规则引擎，不是 LLM**。所有结论都由 `skills.py` 里的确定性规则产生，
   每一条扣分都写明原因。好处是可解释、可复现、零 API 成本；
   代价是不会做跨维度的自由推理。要换 LLM 大脑，替换 `agent.py` 的
   `route()` 即可，技能层和数据层原样复用。
7. **只做 BSC**。多链需要在 `chain_api.DEFAULT_CHAIN` 和前端链选择器上放开。
8. **搜索引擎对 X 的覆盖极差，这是结构性天花板。** X 从 2023 年起封死爬虫，
   它的内容已经基本不在任何公开搜索索引里。实测同一个 CA
   （`0x5c32f762…227777`）在 X 站内搜索有大量带 CA 的帖，但
   Bing / Brave / DDG / Yandex / Mojeek / Startpage / searx / Qwant 与
   Nitter 系全部 0 命中。**因此「搜索引擎 0 结果」推不出「没人讨论」** ——
   卡片文案已按这个事实改写，这一项也不会因为搜不到而扣分。
   要判断真实声量请直接在 X 站内搜索。
   真正的解法是接入 X 站内搜索（官方 API 或登录态），当前**有意不做** ——
   前者每月约 \$200，后者违反 X 的 ToS 且有封号风险。
   所以 X 叙事这一项只占 10% 权重，定位是加分参考，不是主要判据。

---

## 许可

**[AGPL-3.0-or-later](LICENSE)** ｜ 附加说明见 [NOTICE](NOTICE)

原来是 MIT，2026-08 改成 AGPL。理由是这个项目的形态：**它是开发者模式加载的
Chrome 扩展，不经任何商店审核**。宽松许可下，任何人都可以 fork、塞进钱包签名代码、
改个名字重新分发 —— 而「绝不碰私钥」这个承诺会跟着名字一起传下去。AGPL 挡不住这件事，
但它抽掉了动机：衍生品必须以同样条款公开源码，加进去的东西藏不住。

第 13 条（网络交互）在这里同样要紧：把改过的版本作为网络服务运行，运营者就有义务
向使用者提供那份改动后的源码。一个悄悄改了打分规则的托管版「MemeX Agent」没法保持闭源。

两点必须说清：

- **换许可不追溯。** 在 MIT 期间拿到副本的人，对那份副本永久保有 MIT 权利。
  新条款只管此后分发的副本。
- **提给 [skillmarket-demos](https://github.com/GMGNAI/skillmarket-demos) 的那个
  单文件 demo 额外以 MIT 授权**（见 NOTICE）。那个仓库自己没有许可证，
  一个只给 AGPL 的贡献会把义务压给接收方 —— 善意的贡献不该变成对方的负担。

---

*所有输出仅为信息聚合，不构成投资建议。*


---

**📡 free trading signals — daily picks** → https://194-242-56-10.sslip.io/m/gh
