# MemeX Agent · Chrome 扩展

在 gmgn.ai 页面上唤出一个**可拖动、可缩放、可最大化**的分析悬浮窗。
**独立运行 —— 不需要装 Python，也不需要跑本地服务。**

## 装法

1. Chrome 打开 `chrome://extensions/`
2. 右上角开 **开发者模式**
3. 点 **加载已解压的扩展程序**，选中这个 `extension/` 目录
4. 装好直接用。首次装上会弹权限提示，见下面「权限说明」

## 用法

| 操作 | 效果 |
|---|---|
| 点扩展图标 / `Alt+G` | 开合悬浮窗 |
| 在 gmgn 代币页打开 | **自动带入当前页面的 CA 直接分析** |
| 页面内切换代币 | 悬浮窗跟着切（每 0.9s 检查一次路由变化）|
| 选中一段文字右键 | 「用 MemeX Agent 分析」，会自动从选区里抠 CA |
| 贴**钱包地址** | 自动识别，出钱包画像：盈亏 / 打法 / 风险评分，支持 GMGN / Fomo / Axiom / Padre 等终端 |
| 拖标题栏 | 移动；双击标题栏 = 最大化/还原 |
| 拖左边 / 下边 / 左下角 | 缩放（最小 380×320）|
| `─` 按钮 | 收起成悬浮球，点球展开 |
| `↗` 按钮 | 在新标签页打开完整版（左右面板全展开）|
| 非 gmgn 页面点图标 | 自动改用 Chrome 侧边栏 |

位置、尺寸、KOL 名单、AI 接口配置都记在 `chrome.storage.local`。

## 架构

```
悬浮窗外壳（content.js + Shadow DOM）
    └── <iframe src="chrome-extension://…/panel.html?embed=1&q=0x…">
            ├── bridge.js   把 EventSource / fetch 换成本地实现
            ├── core/*.js   数据层 + 六项技能 + Agent 编排（纯 JS，无依赖）
            └── ui/*        与网页版同一份界面代码，一行未改
```

**为什么还是 iframe**：Shadow DOM 隔离样式，iframe 隔离脚本与布局。
gmgn 的全局样式相当激进，不隔离面板会被冲掉。

**MV3 的 CSP 会拦掉内联事件处理器**：`script-src 'self'` 下，
HTML 里的 `onclick="…"` / `onerror="…"` **一律不执行**。所以 UI 里这两类行为
必须走事件委托 —— 图片加载失败隐藏用 `document.addEventListener('error', …, true)`
（error 不冒泡但会捕获），折叠开合用 `.fold-head` 的委托点击。
在网页版里两种写法效果一样，在扩展里只有委托这一种能用。

**Web2 叙事源在扩展里不取标题**：只有 manifest 声明过的域名能 fetch，
而叙事源天然是任意站点（小红书 / 微博 / reddit / 新闻…），不可能全声明。
硬发一遍只会必然失败 + 在控制台刷一堆 CORS 报错，所以扩展环境直接跳过，
降级成「只展示平台和链接」—— 这本来就是可接受的降级。

**为什么用 bridge 而不是改 app.js**：`ui/app.js` 是对着 server.py 的 HTTP/SSE
接口写的（1365 行，16 个卡片渲染器 + canvas 蜡烛图 + 双语层）。与其改它，
不如在它下面把 `EventSource` 和 `fetch` 两个浏览器 API 换掉 ——
事件名和 JSON 结构与 SSE 完全一致，渲染层零改动。

**拖动时给 iframe 加 `pointer-events:none`**：否则指针一进内容区就被 iframe 吃掉，
鼠标会"脱手"。

## 两种运行模式

| 模式 | 说明 |
|---|---|
| **内置引擎**（默认）| 分析逻辑跑在 `core/*.js` 里，直连公开接口。装上即用 |
| 本地服务 | 在「本地服务没连上」那一屏填 `http://127.0.0.1:8899` 保存，即切到 Python 版 |

两种模式的分析结果一致 —— `core/*.js` 与 Python 版逐分对齐过（同一 CA 六项技能
分数、信号条数完全相同）。

## GMGN 官方 OpenAPI（可选）

设置 → **数据源** 填 Key，主要数据改走官方正式接口。不填也能用，默认公开端点。

⚠️ **只填 API Key，不要填私钥** —— 私钥是交易签名凭证，本扩展只读，
代码里零签名逻辑、设置里无私钥输入框。详见主 README 的同名章节。

## 权限说明

| 权限 | 用途 |
|---|---|
| `storage` | 悬浮窗位置尺寸、KOL 名单、AI 接口配置、各类缓存 |
| `activeTab` + `scripting` | 扩展刚装上、页面还没刷新时现场注入内容脚本 |
| `contextMenus` | 右键分析选中的 CA |
| `sidePanel` | 非 gmgn 页面的兜底入口 |

`host_permissions` —— 独立运行必须直连这些域名，装机时 Chrome 会提示
「读取你在这些网站上的数据」：

| 域名 | 用途 |
|---|---|
| `gmgn.ai` | 链上行情、持有人结构、前排地址、K 线 |
| `www.binance.com` | Binance Alpha 公开上币名单（催化剂技能）|
| `syndication.twitter.com` | X 公开时间线嵌入端点 |
| `cdn.syndication.twimg.com` | X 单条推文水化（拿真实互动数）|
| `search.brave.com` / `www.bing.com` / `duckduckgo.com` | 全网搜 CA 与币名的讨论 |
| `127.0.0.1` / `localhost` | 可选的本地服务模式 |

全部是**只读的公开接口**，没有一个需要登录态，也不会把你的浏览数据发到任何地方。
AI 接口是可选的，Key 存在 `chrome.storage.local`，只发往你自己填的那个 base_url。
