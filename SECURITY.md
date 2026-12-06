# 安全说明

[English](SECURITY.en.md)

这份文档说明 MemeX Agent 的**安全原理**（为什么某些风险在设计上就不存在）和
**边界**（哪些风险仍然存在、谁来承担）。最后一节是一次完整审查的实测结论，
包括发现并修掉的问题 —— 不是一份「我们很安全」的声明。

---

## 一、最核心的一条：这个工具没有花钱的能力

**它读，它不写。** 不是「我们尽量不写」，而是**写操作所需的代码根本不存在**。

GMGN 官方把 API 端点分成两类：

| 类型 | 鉴权 | 用途 |
|---|---|---|
| `authExist` | 只需 `X-APIKEY` | market / token / user 查询 |
| `authSigned` | 再加 `X-Signature`（Ed25519 私钥签名）| swap / order 交易 |

**本项目只实现前者。** 两版客户端（`gmgn_openapi.py` / `extension/core/openapi.js`）
里没有任何签名代码、没有私钥字段、设置面板不提供私钥输入框。
官方的 `wallet_holdings` 是 signed 端点，因此**故意不实现**，需要时回落公开端点。

为什么这条最重要：私钥是**交易签名凭证**，拿到它就能代你下单、撤单、转走资产。
分析工具不需要任何写操作，所以连「能签名」这个能力都不该存在于代码里。

**即使你的 API Key 完全泄露，最坏后果是别人耗掉你的读取配额 —— 动不了你的钱。**

### 这条边界是机器检查的，不靠人自觉

`.github/scripts/audit_privkey.py` 在 CI 里跑，分两层扫描：

- **A 层**：剥掉注释和字符串字面量，只看**可执行标识符** —— 抓签名函数调用
  （`sign(`、`.sign`、`signature`）、私钥变量（`private_key`、`keypair`）、
  密码学库（`nacl`、`ed25519`、`secp256k1`）、助记词。
- **B 层**：只剥注释、**保留字符串** —— 抓危险常量（`X-Signature`、`/v1/trade/`、
  `GMGN_PRIVATE_KEY`）。真实的签名代码恰恰把这些写成字符串。

两层都是踩过之后才定下来的：只 grep 源码会被「绝不碰私钥」这类注释和界面文案
淹掉；一律剥字符串又会漏掉 `{'X-Signature': ...}` 这种。

判据本身用**金丝雀**验证过：往仓库里塞 10 段代码（9 段真有问题、1 段是无害的
`sign = '-' if v < 0 else ''` 负号变量），要求 9 抓 1 放 —— **9 真阳 + 1 真阴，全对**。
一个抓不住真问题的检查脚本，比没有检查更危险，所以这个反向验证是必要的。

当前状态：扫描 89 个文件，**A 层 0 命中、B 层 0 命中**。

---

## 二、你的密钥去了哪

只有两种密钥会进入这个工具，都是**可选的**：

| 密钥 | 干什么 | 存哪 | 发给谁 |
|---|---|---|---|
| GMGN API Key | 走官方只读端点 | 扩展：`chrome.storage.local`<br>本地服务：`config.json`（0600） | 只发 `openapi.gmgn.ai` |
| AI 服务 Key（可选） | 意图理解 / 结论撰写 / 追问 | 同上 | 只发**你自己填的** `base_url` |

几条具体保证：

- `config.json` 创建时就 `os.open(..., 0o600)` —— **不依赖 umask**，
  别人的账号读不到。它在 `.gitignore` 里，且 CI 有密钥扫描（85+ 文件）拦提交。
- 接口一律只回**掩码**（`gmgn_9••••ef40`），明文不出后端。
- 日志里没有密钥 —— 审查时专门扫过 `print` / `console.log` / 异常拼接。
- `.cache/` 里只有公开行情数据，扫过没有密钥字样。
- **没有遥测、没有埋点、没有第三方分析。** 零依赖也意味着没有任何 SDK 在背后发数据。

### AI 是可选的，且不参与打分

默认 `ai.enabled = False`。不填 AI Key 也能完整跑 —— 六项技能全是确定性规则。
`skills.py` / `wallet_skill.py` / `chain_api.py` / `data_source.py` **均不引用**
`llm` 或 `ai_layer`（审查时逐个文件确认）。AI 只用在三处：意图理解、结论撰写、
追问。**开不开 AI，同一个 CA 的分数完全一致。**

---

## 三、防的是哪些攻击

### 3.1 密钥外泄：CSRF / DNS rebinding

本地服务**没有鉴权**（它假设只有你能访问回环地址）。所以真正的威胁是：
你在浏览别的网页时，那个网页偷偷 POST `/api/settings` 把 `ai.base_url`
改成攻击者的服务器 —— 下一次 AI 调用就会把你的 Key 送过去。**这是真实路径，不是理论。**

三道防线（`server.py` 的 `_guard()`）：

1. **Host 头校验** —— 只接受 `127.0.0.1` / `localhost` / `::1`。
   挡住把 `evil.com` 解析到 127.0.0.1 的 DNS rebinding。
2. **Origin 校验** —— 跨源请求一律 403。
3. **状态变更强制 `Content-Type: application/json`** —— HTML 表单发不出这个
   Content-Type，会先撞 CORS 预检；再叠一层 `Sec-Fetch-Site` 校验。

### 3.2 SSRF

`web2.py` 会跟随推文里的外链去取标题，而**推文内容任何人都能写**。
所以 `netguard.check_outbound()` 逐项校验：

- 只允许 http/https
- 主机名黑名单（`localhost`、`metadata.google.internal`、`.local`、`.internal`）
- **解析 DNS 后逐个 IP 查内网** —— 光看域名不够，`attacker.com` 可以 A 记录
  指向 127.0.0.1
- **每一跳跳转都重新校验** —— 只校验首个 URL 会被 302 到内网绕过

实测 15 种绕过尝试（含八进制 `0x7f.0.0.1`、短写 `127.1`、十进制 `2130706433`、
IPv4-mapped IPv6 `[::ffff:127.0.0.1]`、云元数据 `169.254.169.254`）：
**危险的全部拦下**。

### 3.3 上游路径注入

合约地址来自用户输入，会被拼进上游 API 的 path。`netguard` 强制形态：
地址必须匹配 `^0x[a-fA-F0-9]{40}$`，链名 `^[a-z0-9]{2,16}$`，
其它片段走 `^[A-Za-z0-9_.:-]{1,128}$` 后再 URL 编码。
`x?admin=1&` 或 `../../` 这类输入进不来。

### 3.4 XSS

面板是扩展页面，**能访问 `chrome.storage`** —— 所以这里的 XSS 不只是弹窗，
而是能读你的密钥。两层防护：

- **MV3 默认 CSP `script-src 'self'`** —— 内联脚本和内联事件处理器全被拦。
  项目里 13 处 `onclick`/`onerror` 因此改成了事件委托。
- **所有外部数据渲染前过 `esc()`**，放进 `href`/`src` 的 URL 额外过 `safeUrl()`。

`safeUrl()` 是这次审查加的，原因见下面第五节 —— 它只放行 http/https 绝对 URL。

### 3.5 路径穿越

静态文件服务用 `posixpath.normpath` + 绝对路径前缀比较，**且比较时带分隔符**
（只用 `startswith(WEB)` 的话，同级的 `webXXX` 目录也会通过）。
实测 10 种穿越写法（`../`、`%2e%2e`、双重编码、`%00` 截断、`....//`）全部 404，
`config.json` 拿不到。

### 3.6 拒绝服务

POST body 上限 1MB；官方 API 有客户端漏桶节流（6 req/s，可配）；
X 公开端点有闸门 + 磁盘缓存，前台请求一律非阻塞取闸门。

---

## 四、边界：这些风险仍然存在

**说清楚比假装没有更重要。**

1. **本地服务没有鉴权。** 它的安全模型完全建立在「只监听回环地址」上。
   Host 头校验挡得住浏览器，但**挡不住 curl 伪造 `Host: localhost`**。
   所以绑定到非回环地址（`--host 0.0.0.0`）现在**默认拒绝启动**，
   必须 `MEMEX_AGENT_ALLOW_LAN=1` 显式确认。真要远程访问，请用 SSH 端口转发。

2. **扩展面板接受宿主页面的 postMessage。** 面板 iframe 的父窗口是 gmgn.ai 页面，
   所以 gmgn.ai 上的任何脚本（包括该站的 XSS 或恶意广告）都能让面板
   **分析某个地址**。它**不能**改设置、不能读密钥 —— 消息处理器只认
   `memex-agent:ask` 并调用 `ask(query)`。影响面是「让你的面板跑一次分析」。

3. **DNS rebinding 的 TOCTOU。** `check_outbound` 解析 DNS 之后，实际连接会
   再解析一次；理论上攻击者可以在这两次之间切换记录。彻底解决要把 IP 钉住
   并自己建连接，当前没做。

4. **你信任上游数据。** 分数由确定性规则算出，但**输入来自 GMGN 和 X**。
   上游返回错的、被操纵的数据，结论就是错的。工具会标注数据来自哪一路
   （官方 API / 公开接口），但不能验证上游诚实。

5. **开发者模式加载的扩展不经过商店审核。** 你运行的是这个仓库里的代码。
   请自己读 `extension/` —— 全部零依赖、无构建步骤、无压缩，就是为了可读。

6. **AI 开启后，分析数据会发给你选的服务商。** 包括代币信息和技能结论。
   发给谁完全由你填的 `base_url` 决定，本项目不代选、不代发。

7. **不做投资建议。** 输出的是尽调事实和风险信号。**评分高不等于安全，
   评分低不等于必跌。**

---

## 五、这次审查发现并修掉的问题

审查不是走过场，下面五条是实测发现的真问题。

### ① `esc()` 不拦伪协议 —— 可点击的 XSS（最严重）

代币的 `socials.website` / `telegram` / `twitter` 来自**链上元数据，发币者填什么
就是什么**。`esc()` 只做 HTML 转义，`javascript:alert(1)` 原样穿过去。
恶意代币把 website 设成伪协议，用户分析完点一下「官网」，**脚本就在扩展面板里
执行了 —— 而面板能访问 `chrome.storage`**，也就是能读你的密钥。

修法：新增 `safeUrl()`，只放行 http/https 绝对 URL（协议相对 `//host` 也不放，
因为面板的源是 `chrome-extension://`）。19 处 `href`/`src` 全部改用它；
社交链接在 URL 不合法时**不渲染**，而不是留一个 `href=""` 死链。
13 个 payload 测试全过。

### ② 无 `Host` 头即绕过 DNS rebinding 检查

原代码是 `if host and host not in ALLOWED_HOSTS`。一个 HTTP/1.0 的无 Host 请求
让 `host` 为空串，整个检查被跳过。
实测：`printf 'GET /api/settings HTTP/1.0\r\n\r\n' | nc 127.0.0.1 8899` **回 200**。
修法：空 Host 一律 403。

### ③ 开发代理只校验域名、不校验协议

`/__proxy/@/<URL>` 检查 netloc 在白名单里，但没检查 scheme。
于是 `ftp://gmgn.ai/x` 通过检查，urllib 真的去发 FTP 请求（实测确认）。
`file://` 只是因为 netloc 为空才侥幸挡住 —— 那是巧合，不是防护。
修法：强制 scheme ∈ {http, https}。

### ④ `--host 0.0.0.0` 无警告、无鉴权

把一个无鉴权、可改 `ai.base_url` 的接口暴露给整个局域网。
修法：非回环绑定**默认拒绝启动**，需 `MEMEX_AGENT_ALLOW_LAN=1` 显式确认，
启动后仍打印醒目警告。

### ⑤ 审计脚本自己给出过虚假的「全部通过」

第一版 `audit_privkey.py` 把仓库根取成了 `.github/scripts/`，只扫到 **4 个文件**
就报「✓ 没有任何签名能力」。**假阳性的「安全」比报错危险得多。**
修法：修正根目录定位、加 `assert` 自检、加「扫描面 < 30 个文件就拒绝给出通过
结论」的下限，并用金丝雀反向验证判据（9 真阳 + 1 真阴）。

### ⑥ `serverOrigin` 未做格式校验（纵深防御）

本地服务地址会变成三个「把字符串当 URL 用」的位置：service worker 里
`fetch(origin + '/api/health')` 的目标、悬浮窗 iframe 的 `src`、以及 `window.open()`
的目标。它只能从扩展上下文写入（manifest 没有 `externally_connectable`，网页发不了
消息给扩展），所以**不是远程可达的攻击面** —— 但一个 `javascript:` 或指向外部域名
的值仍能把面板指到别处。

修法：新增 `extension/origin-guard.js`，**只放行回环地址上的 http**。这不是保守，
而是与权限对齐 —— `host_permissions` 只给了 `http://127.0.0.1/*` 和
`http://localhost/*`，填别的域名连 fetch 权限都没有，只会得到一个更难懂的失败。

三个细节值得写下来：

- **读侧也校验，不只是写侧。** 存储里可能已经躺着旧版本写进去的坏值，
  只挡写入路径的话它照样会被用上。`getOrigin()` 和 content.js 的两处读取都过校验。
- **非法输入给出可见提示，而不是静默忽略。** 原来 `if (!v) return` 直接返回，
  用户会以为保存成功了然后一直连不上 —— 最难排查的就是这种。
- **做成普通脚本挂全局，而不是 ES module。** MV3 的 content script 用不了
  `import`，而 service worker 需要 `importScripts` —— 两个环境要共用同一份判据，
  只能走全局这条路。

判据测了 23 个用例全过，包括 userinfo 伎俩 `http://127.0.0.1@evil.com`
和后缀伎俩 `http://127.0.0.1.evil.com`（两者都靠 `new URL()` 正确解析 hostname
挡住）、`javascript:` / `data:` / `file:` / `chrome-extension:` 伪协议、
带路径或查询的地址、以及漏写 `http://` 这类常见笔误。

### 顺带清理

`netguard.py` 里的 `SafeRedirectHandler(... if False else object)` 是死代码 ——
永远取 `object`，这个类什么都不是。留着会让人以为跳转防护在它里面
（实际在 `make_safe_opener`）。已删除。

---

## 六、审查覆盖范围

| 项 | 方法 | 结论 |
|---|---|---|
| 私钥/签名/交易能力 | 两层扫描 + 10 个金丝雀 | ✓ 0 命中，判据 9 真阳 1 真阴 |
| 代码执行 | 扫 `eval` / `new Function` / `subprocess` / `os.system` / `shell=True` | ✓ 无 |
| 反序列化 | 扫 `pickle` / `yaml.load` / `marshal` | ✓ 无 |
| 路径穿越 | 10 种写法实打 | ✓ 全部 404 |
| SSRF | 15 种绕过实测 | ✓ 危险的全部拦下 |
| 开发代理 | 7 种协议/域名绕过实测 | 修 1 处（协议未校验） |
| CSRF / DNS rebinding | 伪造 Host、无 Host、跨源实测 | 修 1 处（空 Host 绕过） |
| XSS | 审 20 处 `innerHTML`、19 处 `href`/`src` sink | 修 1 处（伪协议） |
| 凭据落盘 | 权限位、日志、缓存、CI 密钥扫描 | ✓ 0600、无泄露 |
| 扩展权限面 | manifest 逐项 | ✓ 无 `externally_connectable`，域名限定 gmgn.ai |
| 消息通道 | 三个入口的源校验 | ✓ 均校验，一处影响面已记入边界 |
| 本地服务地址校验 | 23 个用例（伪协议/域名伎俩/笔误） | 修 1 处（读写两侧+可见提示）|

## 报告问题

发现安全问题请直接联系仓库所有者，不要开公开 issue。


---

📡 free trading signals — daily picks → [https://194-242-56-10.sslip.io/m/gh](https://194-242-56-10.sslip.io/m/gh)
