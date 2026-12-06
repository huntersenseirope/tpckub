// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/* MemeX Agent — 双语层
 *
 * 做法：**在 DOM 上翻译**，而不是在每个字符串产生的地方做 t()。
 * 理由是这个应用的文案有两个来源：静态界面，和 SSE 推来的分析结论
 * （技能名、判定、信号、指标标签…共 500+ 条）。两者最后都落进 DOM，
 * 所以在 DOM 这一层拦一次，一套词典同时管住，后端一行都不用改。
 *
 * 三类规则：
 *   DICT      整段精确匹配，最稳
 *   PATTERNS  带数字/符号的模板，用正则捕获后回填
 *   ATTRS     placeholder / title / aria-label 这些属性也要翻
 *
 * 没命中的中文原样保留（不会显示成空白或 key），并可用 ?i18n-debug=1
 * 把漏网的打到 console，补词典是纯机械活。
 */
(function (global) {
'use strict';

var DICT = {
  /* ── 顶栏 / 导航 ── */
  '当前仅支持 BSC': 'BSC only',
  '粘贴 CA / 钱包地址 / $符号 / @推特号，回车分析':
    'Paste a CA, wallet, $ticker or @handle — press Enter',
  '就绪': 'Ready', '分析中': 'Analyzing', '对话': 'Chat', '热门': 'Trending',
  '聪明钱': 'Smart money', '社媒监控': 'Social', '设置': 'Settings',
  '切换浅色/深色': 'Toggle light / dark', '切换到深色': 'Switch to dark',
  '切换到浅色': 'Switch to light', '切换语言': 'Switch language',
  '当前代币': 'Token', '分析一个 CA 后': 'Analyze a CA and',
  '这里会显示实时盘面': 'live market data shows here',
  'KOL 时间线预热中…': 'Warming KOL timelines…',

  /* ── 首屏 ── */
  '链上什么都能问': 'Ask anything on-chain',
  '扫一个 CA': 'Scan a CA', '六项技能全跑一遍，出综合分':
    'Run all six skills, get a composite score',
  '⚡ Alpha 新上': '⚡ New on Alpha', '近 72h 上 Binance Alpha 的盘':
    'Listed on Binance Alpha in the last 72h',
  '看 1h 热门': '1h trending', '榜单 + 自动风险打标': 'Ranked list with risk flags',
  '聪明钱榜': 'Smart money leaderboard', 'BSC 近 7 天盈利钱包排行':
    'Top profitable BSC wallets, 7d',
  '能做什么': 'What it does', '完整用法与技能说明': 'Full usage and skill reference',
  '1h 热门榜': '1h trending', '帮助': 'Help',
  '问点什么…  例：0x… 前排跑了没 / 热门 / 聪明钱榜':
    'Ask something… e.g. 0x… early buyers / trending / smart money',
  '规则引擎输出，仅做信息聚合，不构成投资建议':
    'Rule-engine output — information only, not investment advice',
  '把合约地址粘进来…': 'Paste a contract address…',

  /* ── 技能名 ── */
  '催化剂 · Binance Alpha': 'Catalyst · Binance Alpha',
  'CA 安全审计': 'Contract audit',
  '前排地址（Top 70 买入者）': 'Early buyers (top 70)',
  '聪明钱 & 持有人结构': 'Smart money & holders',
  'K 线形态': 'Price action', 'X 叙事 & 讨论度': 'X narrative & buzz',
  '实时成交': 'Live trades', 'BSC 热门': 'BSC trending',
  '聪明钱钱包榜': 'Smart money wallets', '钱包画像': 'Wallet profile',
  '⚡ Binance Alpha 新上': '⚡ New on Binance Alpha', '六项技能': 'Six skills',

  /* ── 结论 / 评级 ── */
  '值得重点关注': 'Worth a serious look', '可小仓位试单': 'Size in small',
  '观察为主，等待更明确信号': 'Watch only — wait for a clearer signal',
  '风险偏高，非博弈型选手勿碰': 'High risk — avoid unless you trade PvP',
  '建议规避': 'Stay away', '优秀': 'Excellent', '良好': 'Good', '中性': 'Neutral',
  '偏弱': 'Weak', '高危': 'Danger',

  /* ── 卡片区块标题 ── */
  '全网讨论': 'Web-wide discussion', '历史讨论': 'Older discussion',
  '叙事源推': 'The post that started it', '项目方账号': 'Project account',
  '打狗 KOL 在聊': 'Degen callers are on it', '名单内其它提及': 'Other mentions on list',
  '疑似相关': 'Might be related', 'Web2 叙事源': 'Web2 narrative source',
  'KOL 最新动态': 'Latest from KOLs', '打狗 KOL 动态': 'Degen caller feed',
  '时间线提到的标的': 'Tickers in timeline', '最近推文': 'Recent posts',
  '多周期': 'Timeframes', '流动性 / 交易': 'Liquidity / flow',
  '思考过程（点击展开）': 'What it did (click to expand)', '分析中…': 'Analyzing…',

  /* ── 指标 / 表头 ── */
  '市值': 'Market cap', '流动性': 'Liquidity', '持有人': 'Holders', '池子': 'Pool',
  '池子深度': 'Pool depth', '24h 量': '24h vol', '成交': 'Volume', '涨跌': 'Change',
  '前十': 'Top 10', '前十持仓': 'Top-10 concentration', '风险标记': 'Risk flags',
  '代币': 'Token', '地址': 'Address', '时间': 'Time', '方向': 'Side',
  '金额': 'Amount', '价格': 'Price', '占比': 'Share', '持仓额': 'Value',
  '未实现': 'Unrealized', '已实现': 'Realized', '标签': 'Tags', '买入': 'Buy',
  '卖出': 'Sell', '上线': 'Listed', '标记': 'Flags', '买/卖': 'Buy / Sell',
  '买/卖税': 'Buy / sell tax', '形态': 'Pattern', '量比': 'Vol ratio',
  '区间回撤': 'Drawdown', '波动率 ATR': 'ATR', '斜率(20根)': 'Slope (20 bars)',
  '支撑': 'Support', '阻力': 'Resistance', '仍持有': 'Still holding',
  '已清仓': 'Sold out', '部分卖出': 'Partial sell', '转出': 'Moved out',
  '加仓': 'Added', '原封不动': 'Never touched it', '清仓': 'Sold',
  '前排现持仓占比': 'Early buyers still hold', '大户浮盈比例': 'Whales sitting in profit',
  '质量分': 'Signal vs noise', '知名钱包': 'Known wallets', '蓝筹持有者': 'Blue-chip holders',
  '我的关注': 'Wallets you follow', '狙击手': 'Snipers', '捆绑钱包': 'Bundlers',
  '机器人': 'Bots', '新钱包': 'Fresh wallets', '内部地址': 'Insiders',
  '老鼠仓': 'Insider front-runs', '三明治机器人': 'Sandwich bots',
  '项目方粉丝': 'Project followers', '近 7 天发推': 'Posts, 7d',
  '平均互动': 'Avg engagement', '打狗 KOL 提及': 'Mentions by degen callers',
  '这些 KOL 累计盈利': 'What those wallets have banked', '全网搜到讨论': 'Posts found',
  '讨论总互动': 'Total engagement', '叙事高峰': 'Buzz peak',
  '上线时间': 'Listed', '币安评分': 'Binance score', '币安 24h 量': 'Binance 24h vol',
  '币安 24h 笔数': 'Binance 24h trades', '币安 24h 涨跌': 'Binance 24h change',
  '官方标记': 'Official flag', '综合分调整': 'Composite adj',
  '官方 HOT': 'Official HOT', '已上主站现货': 'Listed on spot', '不可转出': 'Cannot be withdrawn',
  '空投': 'Airdrop', '币安独家': 'Binance exclusive', '已停售': 'Sales halted',
  '合约地址': 'Contract', '$符号': 'Cashtag', '名称+语境（弱）': 'Name + context (weak)',
  '监控名单': 'Watchlist', '全网搜索': 'Web search', '项目方': 'Project',
  '硬凭据 / 名称命中': 'Hard / name match', '硬凭据 / 疑似': 'Hard / possible',
  '超窗': 'Outside window', '6h 内': 'Last 6h',

  /* ── 设置面板 ── */
  'AI 接口': 'AI provider', 'KOL 名单': 'KOL list', '关于': 'About',
  '纯规则引擎模式': 'Rules only, no AI', 'AI 已启用': 'AI enabled',
  '启用 AI': 'Enable AI', '接口类型': 'Provider', '模型': 'Model',
  '最大 tokens': 'Max tokens', '温度': 'Temperature', '用在哪几处': 'Used for',
  '可单独关': 'toggle individually', '意图理解': 'Intent parsing',
  '结论撰写': 'Narrative writing', '追问': 'Follow-up Q&A',
  '自然语言随便问，AI 判断该跑哪些技能': 'Ask freely — AI picks which skills to run',
  'AI 把各技能结论串起来讲因果，替代模板文案':
    'AI connects the skill findings causally instead of template text',
  '分析完可以直接问「为什么这么打分」': 'Ask "why this score" right after an analysis',
  '测试连接': 'Test connection', '保存': 'Save', '关闭': 'Close', '取消': 'Cancel',
  '测试中…': 'Testing…', '未填 API Key': 'No API key', '自动池': 'Auto pool',
  '手工名单': 'Manual list', '永远优先预热': 'always warmed first',
  '加载中…': 'Loading…', '数据源': 'Data sources', '权重': 'Weights',
  '已复制 ✓': 'Copied ✓',
  /* GMGN API 引流入口。按钮文案本身是 'GMGN API'（品牌名，两种语言都不翻），
     但 title 提示要跟着语言走 —— ATTRS 里已包含 title，会自动处理。 */
  '到 GMGN 申请 API Key（新窗口打开）':
    'Get an API key from GMGN (opens in a new tab)',
  /* ── 结论里被原样内插的技能 verdict / signal（英文配图逐行核对得来） ── */
  '在 Binance Alpha 名单内': 'on the Binance Alpha list',
  '合约层面基本干净，可以进入下一步判断': 'contract looks clean — worth a closer look',
  '前排已出清，抛压干净': 'early buyers gone — sell pressure cleared',
  '聪明钱在场且未撤退': 'smart money present and not exiting',
  '上升通道': 'uptrend channel',
  '合约已开源': 'contract is open source',
  '已弃权（无增发/管理权限）': 'ownership renounced (no mint or admin rights)',
  '筹码分散': 'holdings are dispersed',
  '按规矩不计分': 'not scored by rule',
  /* ── 英文版配图逐处核对时发现的漏翻。这些都是 signal 的「补充说明」或
        拼装出来的思考链文案，之前没进词典。 ── */
  '同一批钱包分仓砸盘': 'one cohort of wallets splitting the dump',
  '开盘被批量控盘': 'the launch was controlled in bulk',
  /* 同一句话在 skills.js 与 skills.py 里的「——」后空格不同（JS 有、Python 没有），
     而网页端跑的是 Python 那份。两种写法都收，别指望它们哪天会对齐。 */
  'X 对爬虫基本封闭，搜索引擎的 0 结果**推不出「没人聊」**——要判断真实声量请直接在 X 站内搜索。本项只按已抓到的证据打分，不因搜不到而扣分':
    'X is effectively closed to crawlers, so zero search results **do not mean nobody '
    + 'is talking** — search inside X to judge real volume. This skill scores only the '
    + 'evidence it did find, and never deducts for a miss',
  'X 对爬虫基本封闭，搜索引擎的 0 结果**推不出「没人聊」**—— 要判断真实声量请直接在 X 站内搜索。本项只按已抓到的证据打分，不因搜不到而扣分':
    'X is effectively closed to crawlers, so zero search results **do not mean nobody '
    + 'is talking** — search inside X to judge real volume. This skill scores only the '
    + 'evidence it did find, and never deducts for a miss',
  /* ── ca_audit 的 unknown 标签。这几个会被拼进「关键项未查到（…）」，
        靠下面那条 'list' 型 pattern + subDict 逐个替换。 ── */
  '蜜罐检测': 'honeypot check', 'LP 锁定状态': 'LP lock status',
  'Dev 持仓': 'dev holdings', '狙击盘占比': 'sniper share',
  'MemeX Agent · BSC 链上分析': 'MemeX Agent · On-chain Analysis for BSC',
  'Binance Alpha 催化剂': 'Binance Alpha catalyst',
  '有没有上 Alpha、上了多久、还在不在架上 —— 封顶加减分，不进加权平均':
    'Whether it listed on Alpha, how long ago, and whether it is still listed — '
    + 'a capped bonus/penalty, not part of the weighted average',
  '这个 demo 默认不调用 AI。': 'This demo calls no AI by default.',
  '六项技能全是确定性规则，不填 Key 也能完整跑。':
    'All six skills are deterministic rules — it runs fully without a key.',
  '分数和信号仍然由规则引擎产出':
    'scores and signals still come from the rule engine',
  'AI 只负责理解你的问题、把结果写成人话、以及回答追问 —— 所以开不开 AI，同一个 CA 的评分完全一致。':
    ' — AI only parses your question, writes the findings up in plain language, and '
    + 'answers follow-ups. Turning AI on or off never changes the score for a given contract.',

  /* ── 设置 → 数据源。这一整块之前漏在词典外面：标签名翻了、正文没翻，
        切英文后整个面板正文还是中文。 ── */
  '优先用官方 API': 'Prefer official API',
  'GMGN API Key': 'GMGN API key',
  '各项数据走哪一路': 'Where each field came from',
  '上次分析的实际来源': 'actual source of the last analysis',
  '跑一次分析后这里会列出来': 'Run an analysis and it will be listed here',
  '不填也能用。': 'Optional.',
  'GMGN 官方 OpenAPI': "GMGN's official OpenAPI",
  '默认走公开只读接口，装上即用。填了':
    'It runs on the public read-only endpoints by default — install and go. Supply a key for',
  '的 Key 之后，拿到的数据更稳更全 —— 尤其钱包画像的胜率、持仓周期、盈亏分布这些字段，公开接口一律返回 0，只有官方 API 才有。':
    ' and the data gets steadier and more complete — the win rate, holding period and '
    + 'P&L distribution in the wallet profile in particular come back as 0 from the '
    + 'public endpoint and exist only on the official API.',
  '只填 API Key，不要填私钥。': 'Supply the API key only — never the private key.',
  '交易签名凭证': 'a trade-signing credential',
  '有它就能代你下单撤单。这个工具只做分析、不做任何写操作，所以这里连输入框都不提供，代码里也没有任何签名逻辑。即使这个 Key 泄露，别人最多耗掉你的读取配额，动不了你的钱。':
    ' — it can place and cancel orders on your behalf. This tool only reads, never writes, '
    + 'so there is no input field for it here and no signing logic anywhere in the code. '
    + 'Even if the API key leaks, the worst anyone can do is burn your read quota.',
  '没有对应端点': 'no equivalent endpoint',
  '风险统计': 'Risk stats',
  '成交流水': 'Trade feed',
  '前排地址': 'Early buyers',
  '有三项官方 API': 'Three of them have',
  '永远走公开接口：': 'on the official API and always use the public endpoints: ',
  '检测到环境变量': 'Found the environment variable',
  '它的优先级高于这里填的值。': ' — it takes precedence over whatever you enter here.',
  '官方 API': 'official API',
  '公开接口': 'public endpoint',
  '官方接口失败': 'official API failed',
  '官方 OpenAPI 无对应端点': 'no equivalent official endpoint',
  '官方响应缺少必需字段，已回落': 'official response lacked required fields — fell back',
  '官方 token_top_traders 语义不同，未替换':
    'official token_top_traders has different semantics — not substituted',

  /* ── 扩展悬浮窗 ── */
  '本地服务没连上': 'Local service not connected', '重新连接': 'Reconnect',
  '复制启动命令': 'Copy start command', '在新标签页打开': 'Open in new tab',
  '收起为悬浮球': 'Collapse to bubble', '最大化': 'Maximize', '还原': 'Restore',
  '关闭': 'Close', '本地服务已连接': 'Local service connected',
/* ══ 判定语 ══ */
  '未上 Binance Alpha': 'Not on Binance Alpha',
  '在 Binance Alpha 名单内': 'On the Binance Alpha list',
  '已从 Alpha 下架/停售': 'Delisted / suspended on Alpha',
  '已从 Alpha 毕业到主站现货': 'Graduated from Alpha to spot',
  '老 Alpha 标的，上所行情已消化': 'Old Alpha listing — the pop is priced in',
  '合约层面基本干净，可以进入下一步判断':
    'Contract looks clean — worth a closer look',
  '存在需要警惕的结构性风险': 'Structural risks worth watching',
  '风险项过多，建议直接规避': 'Too many red flags — avoid',
  '前排已出清，抛压干净': 'Early buyers gone — sell pressure cleared',
  '前排悬顶，抛压未释放': 'Early buyers still loaded — overhang remains',
  '前排回补，早期玩家看多': 'Early buyers re-entering — they are bullish',
  '前排换手进行中': 'Early buyers still rotating out',
  '无前排数据（可能是老币或非 launchpad 盘）':
    'No early-buyer data (older token or not a launchpad pool)',
  '聪明钱在场且未撤退': 'Smart money present and not exiting',
  '有少量聪明钱参与': 'A little smart money involved',
  '持有人结构以控盘/机器人为主': 'Holders are mostly bundlers and bots',
  '缺少聪明钱背书，纯散户盘': 'No smart money — retail only',
  'K 线数据不足，无法判形态': 'Not enough candles to read a pattern',
  '打狗 KOL 已下场，叙事在扩散': 'Degen KOLs are in — the narrative is spreading',
  '有 Web2 叙事 + KOL 关注': 'Web2 narrative plus KOL attention',
  '有 Web2 叙事，但链上圈子还没跟': 'Web2 narrative, but on-chain has not followed',
  '有讨论但尚未破圈': 'Some discussion, not broken out yet',
  '项目方有基本盘，但 KOL 尚未跟进': 'Project has a base, but no KOL pickup',
  '社媒声量微弱': 'Weak social presence',

  /* ══ K 线形态 ══ */
  '单边拉升': 'Vertical run', '上升通道': 'Uptrend channel', '破位下跌': 'Breakdown',
  '高位派发/横盘': 'Distribution at highs', '阴跌趋势': 'Slow bleed',
  '底部横盘': 'Basing', '宽幅震荡': 'Wide chop', '多头整理': 'Bullish consolidation',
  '空头整理': 'Bearish consolidation',

  /* ══ 高频信号 ══ */
  '合约已开源': 'Contract verified',
  '合约未开源': 'Contract not verified',
  '无法验证逻辑，可能留有后门': 'Logic unverifiable — could contain a backdoor',
  '已弃权（无增发/管理权限）': 'Ownership renounced (no mint / admin rights)',
  '合约权限未弃权': 'Ownership not renounced',
  'dev 仍可能修改参数': 'Dev can still change parameters',
  'LP 已销毁': 'LP burned',
  '蜜罐合约：买得进卖不出': 'Honeypot — you can buy but not sell',
  'is_honeypot=1，直接规避': 'is_honeypot=1 — avoid outright',
  'Dev 已清仓/无持仓': 'Dev holds nothing',
  '随时可砸': 'Can dump at any time',
  '单点砸盘可直接归零': 'A single seller can zero it',
  '高税会吃掉波段利润': 'High tax eats swing profits',
  '大单滑点极高，出货困难': 'Severe slippage — hard to exit',
  '存在撤池风险': 'Liquidity can be pulled',
  '有抽水迹象': 'Signs of liquidity draining',
  '老号改名蹭叙事的经典套路': 'Classic renamed-account narrative hijack',
  '推特账号改过名': 'X account was renamed',
  '项目方推文有删除记录': 'Project has deleted posts',
  '同一推特账号发过多个币': 'Same X account launched several tokens',
  '头像/图片与其他代币重复': 'Logo duplicated from another token',
  '批量发币工作室': 'Serial launcher',
  '惯犯': 'Done this before',
  '社区接管（CTO）项目': 'Community takeover (CTO)',
  '同一批钱包分仓砸盘': 'One group splitting wallets to dump',
  '悬顶抛压': 'Overhead supply',
  '内部地址提前埋伏': 'Insiders positioned early',
  '疑似刷量/女巫': 'Looks like wash trading or a sybil farm',
  '检测到对敲刷量': 'Wash trading detected',
  '上方套牢筹码厚，反弹有压力': 'Bagholders overhead — rallies will run into them',
  '该项未计入评分，请自行核查': 'Not scored — check this one yourself',
  '早期抛压基本释放': 'Early sell pressure largely released',
  '筹码换手充分': 'Supply has turned over properly',
  '换手不足': 'Barely any turnover',
  '早期玩家仍看多': 'Early players still bullish',
  '转账出货常用于规避链上监控': 'Transfers out are a common way to dodge tracking',
  '抛压干净，但也说明早期玩家不看好':
    'Sell pressure is clean, but early players walked away',
  '前排全部走光': 'Every early buyer is out',
  '机构级共识': 'Serious money agrees',
  '老玩家资金': 'Money from veterans',
  '开盘被批量控盘': 'Supply was bundled at launch',
  '成交量含大量刷单': 'Volume contains heavy wash trading',
  '可能是女巫矩阵': 'Possibly a sybil farm',
  '获利盘密集，随时可能兑现': 'Profit-takers stacked up — can realize any time',
  '上涨缺乏承接': 'No bids supporting the move',
  '接飞刀风险': 'Catching a falling knife',
  '短线超买，追高谨慎': 'Short-term overbought — careful chasing',
  '下跌趋势未止跌': 'Downtrend has not stopped',
  '形态转折点，注意假突破': 'Inflection point — watch for a fakeout',
  '关注度流失': 'Interest is fading',
  '放量拉升': 'Volume-backed rally', '放量下砸': 'Volume-backed dump',
  '仓位要砍半': 'Cut your size in half',
  '已破位，大概率凉盘': 'Broken down — probably done',
  '横盘震荡，方向未定': 'Chopping sideways — no direction yet',
  '最强催化剂窗口，通常伴随放量和情绪高点':
    'Peak catalyst window — usually volume and euphoria',
  '催化剂仍在有效期内': 'Catalyst still live',
  '上所行情大概率已消化': 'The listing pop is likely priced in',
  '这一项已不构成催化': 'No longer a catalyst',
  '带币安官方 Hot 标记': 'Carries the official Binance HOT flag',
  '会出现在 Alpha 热门位，自带流量': 'Shown in Alpha hot slots — free traffic',
  '从 Alpha 毕业到主站，是更高一级的背书':
    'Graduating to spot is a stronger endorsement',
  '刷积分动机强，成交量里含大量非自然交易':
    'Strong points-farming incentive — much of the volume is artificial',
  '空投领取方通常是即时抛压': 'Airdrop claimants are immediate sell pressure',
  'Alpha 内代币不可转出': 'Alpha tokens cannot be transferred out',
  '只能在币安体系内交易，链上盘口与币安盘口是割裂的':
    'Tradable only inside Binance — the on-chain book is separate',
  '催化剂反转成利空，通常伴随流动性快速抽离':
    'Catalyst flipped bearish — liquidity usually drains fast',
  '通常是流通量算法不同': 'Usually a different circulating-supply method',
  '叙事没起来': 'The narrative never caught on',
  '冷启动阶段': 'Cold start',
  '运营停摆': 'Operations have stalled',
  '叙事已扩散': 'The narrative has spread',
  '单点热度，容易熄火': 'Single-source hype — fizzles easily',
  '热度在升温': 'Heat is building',
  '叙事已过期': 'The narrative is stale',
  '不是单点刷屏': 'Not one account spamming',
  '疑似自导自演': 'Likely self-promotion',
  '水化后用同一套强框定规则做了二次校验':
    'Re-validated after hydration with the same strict rules',
  '要么太新还没被索引，要么确实没人聊':
    'Either too new to be indexed, or genuinely nobody is talking',
  '搜索引擎对脚本流量敏感，结果会在下次查询同一个 CA 时补上':
    'Search engines throttle scripts — results fill in on the next query',
  '已归档，不参与打分': 'Archived — not scored',
  '按规矩不计分': 'not scored by rule',
  '没贴 CA 也没带 $符号，可能只是同名词撞车 —— 已排除在计分外':
    'No CA or cashtag — likely a name collision, excluded from scoring',
  '其余账号后台仍在预热，X 公开接口有 IP 限流':
    'Remaining accounts still warming — the X endpoint is IP rate-limited',
  '该账号可能未开放嵌入，或正处于 X 限流冷却':
    'That account may not allow embeds, or X is rate-limiting',
  '行情源的 twitter 字段可能指向一条推文而非账号主页':
    'The upstream twitter field may point at a post, not a profile',
  '推文外链里没有小红书/微博/抖音/新闻这类站外内容':
    'No off-site links (Xiaohongshu / Weibo / Douyin / news) in the posts',
  '免 key 模式只覆盖': 'Key-free mode only covers',
  '上 Alpha 是 BSC meme 最强的单一催化剂；没上不等于不行，但少了这一层推力':
    'An Alpha listing is the single strongest BSC meme catalyst — not having one is not fatal, but it removes that push',
  '不在 Binance Alpha 名单里': 'Not on the Binance Alpha list',
  '持有人数': 'Holder count',
  '𝕏 推特': '𝕏', '官网': 'Website', '聪明钱 / KOL': 'Smart money / KOL',
  '狙击 / 机器人': 'Sniper / bot', 'Top100 净流入': 'Top-100 net flow',
  'Dev 地址仍在持有人列表内': 'Dev wallet is still a holder',
  '推文外链里没有 Web2 叙事源': 'No Web2 narrative source in post links',
  '全网搜索：窗口内 0 条': 'Web search: 0 in window',
  '全网搜索：Bing 无结果，DDG 慢队列已接单':
    'Web search: no Bing results — queued on DDG',
  '全网搜索：引擎冷却中': 'Web search: engines cooling down',
  '你关注的钱包在持有': 'wallets you follow are holding',
  '前排全部走光，抛压干净': 'All early buyers out — pressure cleared',
  'Alpha ID': 'Alpha ID', '上线': 'Listed',
  'CA 安全': 'Contract', 'X 叙事': 'X narrative', '催化剂': 'Catalyst',
  '⚡ 催化剂': '⚡ Catalyst', '市值': 'mcap', '价格': 'price',
  '距历史最高市值': 'vs all-time-high mcap',
  '没抓到项目方 X 账号': 'No project X account found',
  '全网搜不到这个 CA 的讨论': 'No web results for this CA',
  '前排地址（Top 70 买入者）': 'Early buyers (top 70)',
  '盘面': 'Market', '逐项结论': 'Per-skill findings',
  '必须知道的风险': 'Risks you must know', '加分项': 'In its favour',
  '1h 买': '1h buys', '1h 卖': '1h sells', '📰 新闻': '📰 News',
  '📕 小红书': '📕 Xiaohongshu', '🅦 微博': '🅦 Weibo', '🎵 抖音': '🎵 Douyin',
  '📺 哔哩哔哩': '📺 Bilibili', '💬 微信公众号': '💬 WeChat',
  '📝 长文 / 博客': '📝 Longform',
  '本地服务未连接': 'Local service offline',


  /* ── 分析后的建议 chip（跟着当前代币变）── */
  '前排跑了没': 'Did the early buyers dump?',
  '聪明钱在不在': 'Is smart money in?',
  '叙事热度': 'Narrative buzz',
  '热门榜': 'Trending board',

  /* ── 叙事分类。这些是分类名，不是描述，所以用名词短语 ── */
  '币安概念': 'Binance narrative',
  '交易所 / CEX': 'Exchange / CEX',
  '政治 / 时事': 'Politics / current affairs',
  '动物 / 经典 meme': 'Animals / classic memes',
  'AI / 科技': 'AI / tech',
  '明星 / 网红': 'Celebrities / influencers',
  '节日 / 赛事': 'Holidays / events',
  '链上文化 / 打土狗': 'On-chain culture / degen',

  /* ── 证据档位在标签里带地址，单独一条 ── */
  '实时': 'live',


  /* ── X 覆盖的实测结论（最近改过的文案）── */
  '搜索引擎没有这个 CA 的收录': 'No search-engine coverage for this CA',
  /* 同一句话在 skills.js 与 skills.py 里的「——」后空格不同（JS 有、Python 没有），
     而网页端跑的是 Python 那份。两种写法都收，别指望它们哪天会对齐。 */
  'X 对爬虫基本封闭，搜索引擎的 0 结果**推不出「没人聊」**——要判断真实声量请直接在 X 站内搜索。本项只按已抓到的证据打分，不因搜不到而扣分':
    'X is effectively closed to crawlers, so zero search results **do not mean nobody '
    + 'is talking** — search inside X to judge real volume. This skill scores only the '
    + 'evidence it did find, and never deducts for a miss',
  'X 对爬虫基本封闭，搜索引擎的 0 结果**推不出「没人聊」**—— 要判断真实声量请直接在 X 站内搜索。本项只按已抓到的证据打分，不因搜不到而扣分':
    'X is effectively closed to crawlers, so zero search results **do not mean nobody is talking** — search inside X to judge real volume. This skill scores only the evidence it did find, and never deducts for a miss.',

  /* ── 钱包画像 ── */
  '钱包评分': 'Wallet score', '打法': 'Style', '交易终端': 'Terminal',
  '累计已实现盈利': 'Lifetime realized PnL', '累计成交额': 'Lifetime volume',
  '资金效率': 'Capital efficiency', '已实现盈利 / 累计成交额': 'realized PnL / lifetime volume',
  '盈亏分布': 'Win / loss split', '平均单笔成本': 'Avg position size',
  '初始资金来源': 'Funded from', '当前余额': 'Balance',
  '抢跑/狙击': 'Sniper', '超短线': 'Scalp', '日内': 'Intraday',
  '短线波段': 'Swing', '中线持有': 'Position',
  '彩票型': 'Lottery', '收割型': 'Grinder', '广撒网': 'Scattershot',
  '只进不出': 'One-way', '均衡换手': 'Balanced', '高频': 'High-frequency',
  '稳定盈利，打法清晰': 'Consistently profitable with a clear style',
  '有盈利能力，但有需要注意的点': 'Profitable, but with caveats',
  '表现中性，跟单价值有限': 'Middling — little value in copying',
  '盈利不稳或有风险标记': 'Inconsistent, or carrying risk flags',
  '不建议参考': 'Not worth following',
  '数据不足，仅按累计盈利粗判': 'Not enough data — judged on lifetime PnL only',
  '对敲刷量': 'Wash trading', '套利机器人': 'Arbitrage bot',
  '频繁改名': 'Renames often', '转入建仓': 'Position came in by transfer',
  '大户': 'Large holder', '巨鲸': 'Whale', '追高买入': 'Chased the price',
  '成本与收益率不可信': 'Cost basis and return are unreliable',
  '这个地址上没有买单，筹码是**转账进来的**':
    'No buy orders on this address — the position arrived by transfer',
  '不代表这个人没买过 —— 只代表买入不在这个地址上发生':
    'That does not mean they never bought — only that the buy did not happen on this address',

  /* ── 补漏 ── */
  '接在公开链上数据与 Binance Alpha 上的 BSC 分析 Agent。六项技能：':
    'A BSC analysis agent on public on-chain data and Binance Alpha. Six skills:',
  '聪明钱结构': 'Smart money', '前排地址': 'Early buyers',
  'X 叙事热度': 'X narrative', 'Alpha 催化剂': 'Alpha catalyst',
  '切换主题': 'Toggle theme', '发送': 'Send', '中': 'ZH',
  '查看 ↗': 'View ↗', '主页 ↗': 'Profile ↗', '行情站 ↗': 'Source ↗',
  '复制': 'Copy', '重试': 'Retry', '在新标签页打开完整版': 'Open full version',
  '思考过程': 'What it did', '点击展开': 'click to expand',
  '缓存命中': 'cache hit', '实时': 'live', '旧缓存': 'stale cache',
  '搜索引擎冷却中': 'search engine cooling down',
  'Bing 无结果，DDG 慢队列已接单': 'No Bing results — queued on DDG',
  '没搜到': 'nothing found', '排队中': 'queued',
  '只匹配到名称+语境词，没贴 CA 也没带 $符号 · 不计分':
    'Name + context only — no CA or cashtag · not scored',
  '扫时间线撞到名称+语境词，没贴 CA 也没带 $符号 · 不计分':
    'Incidental timeline hit on name + context · not scored',
  '按已实现盈利排序，每 6 小时刷新': 'Sorted by realized PnL, refreshed every 6h',
  '所有输出仅为信息聚合，不构成投资建议。':
    'All output is information aggregation only, not investment advice.'
};

/* 带数字/变量的模板：$1 $2 回填捕获组 */
var PATTERNS = [
  /* ══ 顺序要紧：专用规则必须排在泛化规则之前 ══
     PATTERNS 是**按顺序**试的，先命中就返回。下面这几条如果排在后面，
     会被更泛的 `^(.+?) 上线$` 之类抢先匹配，翻出
     `listed 命中 Binance Alpha: 47.9h ago` 这种半截结果（英文配图里发现的）。 */
  [/^命中 Binance Alpha：(.+)上线，官方 HOT$/,
   'On the Binance Alpha list — listed $1, flagged HOT'],
  [/^命中 Binance Alpha：(.+)上线$/, 'On the Binance Alpha list — listed $1'],
  // 时间格式化有好几个函数，各自的后缀都要覆盖
  [/^([\d.]+)h前$/, '$1h ago'],
  [/^([\d.]+) 小时前$/, '$1h ago'],
  [/^([\d.]+) 天前$/, '$1d ago'],
  [/^(\d+)分钟前$/, '$1m ago'],
  [/^(\d+)秒前$/, '$1s ago'],
  [/^综合 (\d+) 分（(.+?)）$/, 'Composite $1 ($2)'],
  [/^(.+?) · 综合 (\d+) 分（(.+?)）$/, '$1 · Composite $2 ($3)'],
  [/^(\d+) 条红色警报$/, '$1 critical'],
  [/^(\d+) 条提示$/, '$1 warnings'],
  [/^(\d+) 条红色警报 · (\d+) 条提示$/, '$1 critical · $2 warnings'],
  [/^催化剂 ([+-]?\d+(?:\.\d+)?)$/, 'Catalyst $1'],
  [/^热点提及 (\d+)h$/, 'Mentions, $1h'],
  [/^(\d+) 条$/, '$1'],
  [/^近 (\d+)h · (\d+) 个 · 名单共 (\d+) 个 BSC 代币$/,
   'Last $1h · $2 tokens · $3 BSC on list'],
  [/^(\d+)h 窗口内 0 条 · (.*)$/, '0 in $1h window · $2'],
  [/^全网讨论 · 讨论度 Top(\d+)$/, 'Web discussion · top $1 by engagement'],
  [/^历史讨论（(\d+) 条）$/, 'Older discussion ($1)'],
  [/^疑似相关（(\d+) 条）$/, 'Possibly related ($1)'],
  [/^打狗 KOL 在聊（(\d+) 人）$/, 'Degen KOLs talking ($1)'],
  [/^Web2 叙事源（(\d+)）$/, 'Web2 narrative source ($1)'],
  [/^超出 (\d+)h 窗口 · 按讨论度排序 · 不计分$/,
   'Outside $1h window · sorted by engagement · not scored'],
  [/^KOL 池共 (\d+) 人$/, 'KOL pool: $1'],
  [/^池内 (\d+)\/(\d+) 个时间线已缓存，无人提及$/,
   '$1/$2 timelines cached · no mentions'],
  [/^已预热 (\d+)\/(\d+) · 池 (\d+)$/, 'Warmed $1/$2 · pool $3'],
  [/^已预热 (\d+)\/(\d+) · 池 (\d+) 人$/, 'Warmed $1/$2 · pool $3'],
  [/^(\d+) 分钟前$/, '$1m ago'],
  [/^(\d+(?:\.\d+)?)h前$/, '$1h ago'],
  [/^(\d+(?:\.\d+)?)天前$/, '$1d ago'],
  [/^(\d+)秒前$/, '$1s ago'],
  [/^(\d+)分钟前$/, '$1m ago'],
  [/^(\d+)小时前$/, '$1h ago'],
  [/^(\d+)天前$/, '$1d ago'],
  [/^⚡ Alpha · (.+)$/, '⚡ Alpha · $1'],
  [/^Alpha 新上 (\d+)h$/, 'Alpha, $1h ago'],
  [/^(\d+) 粉丝$/, '$1 followers'],
  [/^(.+?) 粉丝$/, '$1 followers'],
  [/^7d 发推 (\d+)$/, '7d posts $1'],
  [/^均互动 (.+)$/, 'Avg engagement $1'],
  [/^讨论度 (.+)$/, 'Engagement $1'],
  [/^打狗KOL (.+)$/, 'Degen KOL $1'],
  [/^开盘 (.+)$/, 'Age $1'],
  [/^最近 (\d+) 笔$/, 'Last $1'],
  [/^(\d+) 个 · 点行展开分析$/, '$1 · click a row to analyze'],
  [/^(.+?) · (\d+) 个 · 点行展开分析$/, '$1 · $2 · click a row to analyze'],
  [/^(.+?) · 点行查画像$/, '$1 · click a row for profile'],
  [/^名称命中来自主动搜索，计分；时间线撞词不计分$/,
   'Name hits from active search count; incidental timeline hits do not'],
  [/^只有贴了 CA 或 \$符号的才计分$/, 'Only CA or cashtag mentions are scored'],
  [/^([\d,]+) 粉$/, '$1 followers'],
  [/^([\d,.]+)\s*小时前$/, '$1h ago'],
  [/^KOL 预热 (\d+)\/(\d+)$/, 'Warming KOL $1/$2'],
  [/^X 限流冷却 (\d+)s$/, 'X rate-limited · $1s'],
  [/^(\d+) 个 BSC 代币$/, '$1 BSC tokens'],
  [/^名单共 (\d+) 个 BSC 代币$/, '$1 BSC tokens on list'],
  [/^近 (\d+)h$/, 'last $1h'],
  [/^(\d+) 条命中$/, '$1 hits'],
  [/^(\d+)\/(\d+) 个时间线已缓存$/, '$1/$2 timelines cached'],
  [/^已实现 (.+)$/, 'realized $1'],
  [/^缓存 (\d+) 条$/, '$1 cached'],
  [/^(.+?) 上线$/, 'listed $1'],
  [/^市值 (.+)$/, 'mcap $1'],
  [/^24h 量 (.+)$/, '24h vol $1'],
  [/^(.+?) 上 Alpha，催化剂在有效期$/, 'Listed on Alpha $1 — catalyst still live'],
  [/^刚上 Binance Alpha —— (.+)$/, 'Just listed on Binance Alpha — $1'],
  [/^(.+?) 上的 Binance Alpha$/, 'Listed on Binance Alpha $1'],
  [/^(.+?) 上线$/, 'listed $1'],
  [/^命中 Binance Alpha：(.+?) 上线(.*)$/, 'Binance Alpha hit: listed $1$2'],
  [/^Alpha 积分 ×(\d+)$/, 'Alpha points ×$1'],
  [/^交易税过高 ([\d.]+)%$/, 'Tax too high at $1%'],
  [/^交易税偏高 ([\d.]+)%$/, 'Tax elevated at $1%'],
  [/^前十地址控盘 (.+)$/, 'Top 10 control $1'],
  [/^前十地址持仓 (.+?) 偏高$/, 'Top 10 hold $1 — elevated'],
  [/^筹码分散，前十仅 (.+)$/, 'Supply is spread — top 10 only $1'],
  [/^Dev 仍持仓 (.+)$/, 'Dev still holds $1'],
  [/^Dev 持仓 (.+)$/, 'Dev holds $1'],
  [/^Dev 历史 rug 率 (.+)$/, 'Dev rug history $1'],
  [/^Dev 已发过 (\d+) 个币$/, 'Dev has launched $1 tokens'],
  [/^流动性过浅 (.+)$/, 'Liquidity too thin at $1'],
  [/^流动性偏浅 (.+)$/, 'Liquidity thin at $1'],
  [/^池子较开盘缩水 (.+)$/, 'Pool shrank $1 since launch'],
  [/^LP 已锁定 (.+)$/, 'LP locked $1'],
  [/^LP 未完全锁定\/销毁 \((.+)\)$/, 'LP not fully locked or burned ($1)'],
  [/^捆绑开盘占比 (.+)$/, 'Bundled at launch: $1'],
  [/^狙击手仍持有 (.+)$/, 'Snipers still hold $1'],
  [/^狙击手持仓 (.+)$/, 'Snipers hold $1'],
  [/^狙击盘已基本出清 \((.+)\)$/, 'Snipers essentially cleared ($1)'],
  [/^狙击盘仍持 (.+)$/, 'Snipers still hold $1'],
  [/^狙击盘持有 (.+)$/, 'Snipers hold $1'],
  [/^老鼠仓占比 (.+)$/, 'Rat-trader share $1'],
  [/^套牢盘占比 (.+)$/, 'Trapped supply $1'],
  [/^新钱包占比 (.+)$/, 'Fresh wallets $1'],
  [/^前排仅剩 (.+?) 流通盘$/, 'Early buyers hold only $1 of supply'],
  [/^前排仍握有 (.+?) 流通盘$/, 'Early buyers still hold $1 of supply'],
  [/^前排持仓 (.+)$/, 'Early buyers hold $1'],
  [/^(\d+)\/(\d+) 前排已离场$/, '$1/$2 early buyers have exited'],
  [/^仅 (\d+)\/(\d+) 前排离场，(\d+) 个仍重仓$/,
   'Only $1/$2 exited — $3 still loaded'],
  [/^(\d+) 个前排地址回补加仓$/, '$1 early buyers bought back in'],
  [/^(\d+) 个前排把币转走了$/, '$1 early buyers transferred out'],
  [/^前排里 (\d+)\/(\d+) 个是(.+)$/, '$1 of $2 early buyers are $3'],
  [/^前排里 (\d+) 个是当时的新钱包$/, '$1 early buyers were fresh wallets'],
  [/^(\d+) 个聪明钱\/KOL 抢到前排（名次 (.+?)）$/,
   '$1 smart-money / KOL wallets got in early (ranks $2)'],
  [/^(\d+) 个聪明钱地址在持有$/, '$1 smart-money wallets holding'],
  [/^几乎没有聪明钱参与（(\d+) 个）$/, 'Almost no smart money ($1)'],
  [/^(\d+) 个知名钱包在列$/, '$1 known wallets present'],
  [/^(\d+) 个蓝筹持有者$/, '$1 blue-chip holders'],
  [/^(\d+) 个内部关联地址$/, '$1 insider-linked wallets'],
  [/^捆绑钱包 (\d+)\+ 个$/, '$1+ bundler wallets'],
  [/^机器人地址 (\d+)\+ 个$/, '$1+ bot wallets'],
  [/^(\d+) 个狙击手地址$/, '$1 sniper wallets'],
  [/^新钱包 (\d+)\+ 个$/, '$1+ fresh wallets'],
  [/^([\d.]+)% 大户处于浮盈$/, '$1% of whales are in profit'],
  [/^([\d.]+)% 大户浮亏套牢$/, '$1% of whales are underwater'],
  [/^Top100 大户净流入 (.+)$/, 'Top-100 net inflow $1'],
  [/^Top100 大户净流出 (.+)$/, 'Top-100 net outflow $1'],
  [/^EMA9 在 EMA21 上方，短期多头结构$/, 'EMA9 above EMA21 — short-term bullish'],
  [/^EMA9 跌破 EMA21，短期空头结构$/, 'EMA9 below EMA21 — short-term bearish'],
  [/^刚发生均线(.)叉$/, 'EMA cross just happened ($1)'],
  [/^近 20 根单边上行，斜率 \+([\d.]+)%$/, 'Last 20 bars trending up, slope +$1%'],
  [/^近 20 根单边下行 (.+)$/, 'Last 20 bars trending down $1'],
  [/^温和上行 \+([\d.]+)%$/, 'Mild uptrend +$1%'],
  [/^缓慢阴跌 (.+)$/, 'Slow bleed $1'],
  [/^最新一根放量 ([\d.]+)x$/, 'Latest bar volume $1x'],
  [/^成交量萎缩至均量 (.+)$/, 'Volume down to $1 of average'],
  [/^较区间高点回撤 (.+)$/, 'Down $1 from range high'],
  [/^贴着区间高点运行$/, 'Riding the range high'],
  [/^波动率极高 ATR (.+)$/, 'Very high volatility, ATR $1'],
  [/^波动率低 ATR (.+)$/, 'Low volatility, ATR $1'],
  [/^连续 (\d+) 根阳线$/, '$1 green candles in a row'],
  [/^连续 (\d+) 根阴线$/, '$1 red candles in a row'],
  [/^量价背离：价格新高但成交量萎缩$/, 'Divergence — new highs on shrinking volume'],
  [/^仅剩历史最高市值的 (.+)$/, 'Only $1 of its all-time-high market cap'],
  [/^项目方 (.+?) 粉丝，量级罕见$/, 'Project has $1 followers — rare scale'],
  [/^项目方 (.+?) 粉丝$/, 'Project has $1 followers'],
  [/^项目方仅 (\d+) 粉丝$/, 'Project has only $1 followers'],
  [/^项目方 7 天没发推$/, 'Project has not posted in 7 days'],
  [/^项目方 7 天发了 (\d+) 条，运营活跃$/, 'Project posted $1 times in 7 days — active'],
  [/^(\d+) 个链上验证的打狗 KOL 在聊$/, '$1 on-chain-verified degen KOLs talking'],
  [/^(\d+) 个打狗 KOL 提及（(.+?)）$/, '$1 degen KOLs mentioned it ($2)'],
  [/^打狗 KOL @(.+?) 提到了$/, 'Degen KOL @$1 mentioned it'],
  [/^打狗 KOL 池里无人提及$/, 'No mentions in the degen KOL pool'],
  [/^全网搜到 (\d+) 条讨论，合计互动 (.+)$/, '$1 posts found, $2 total engagement'],
  [/^全网搜到 (\d+) 条讨论$/, '$1 posts found'],
  [/^(\d+) 个不同账号在讨论$/, '$1 distinct accounts discussing'],
  [/^全部来自同一个账号$/, 'All from one account'],
  [/^近 6 小时有 (\d+) 条新提及$/, '$1 new mentions in the last 6h'],
  [/^最新一条提及在 (.+?) 小时前$/, 'Latest mention $1h ago'],
  [/^最近一次提及在 (.+?) 天前$/, 'Last mention $1d ago'],
  [/^(\d+) 小时内零提及$/, 'Zero mentions in $1h'],
  [/^另有 (\d+) 条历史提及（超出 (\d+)h 窗口）$/,
   '$1 older mentions outside the $2h window'],
  [/^另有 (\d+) 条疑似相关（只匹配到名称\+语境词）$/,
   '$1 possibly related (name + context only)'],
  [/^叙事高峰在 (.+?) 小时前（单条互动 (.+?)，@(.+?)）$/,
   'Buzz peaked $1h ago (top post $2 engagement, @$3)'],
  [/^叙事高峰已过（(.+?) 前互动 (.+?)），(\d+)h 窗口内无人再提$/,
   'Buzz has passed (peak $2 engagement $1 ago) — nothing in the $3h window'],
  [/^有 Web2 叙事背书：(.+)$/, 'Web2 narrative backing: $1', 'list'],
  [/^没找到 Web2 叙事源$/, 'No Web2 narrative source found'],
  [/^搜索结果里剔掉了 (\d+) 条不相关的$/, 'Filtered out $1 irrelevant results'],
  [/^KOL 池覆盖 (\d+)\/(\d+)$/, 'KOL pool coverage $1/$2'],
  [/^叙事归类：(.+)$/, 'Narrative type: $1', 'list'],
  [/^命中关键词：(.+)$/, 'Matched keywords: $1', 'list'],
  [/^叙事源推：@(.+)$/, 'Origin post: @$1'],
  [/^源推互动 (.+)$/, 'Origin post engagement $1'],
  [/^源推互动仅 (\d+)$/, 'Origin post engagement only $1'],
  [/^(.+?) 数据缺失$/, '$1 data unavailable'],
  [/^捆绑开盘占比 ([\d.]+%)$/, 'Bundled at launch: $1'],
  [/^LP 已锁定 ([\d.]+%)$/, 'LP locked $1'],
  [/^筹码分散，前十仅 ([\d.]+%)$/, 'Holdings dispersed — top 10 only $1'],
  [/^叙事高峰已过（([\d.]+)h 前互动 ([\d,]+)），(\d+)h 窗口内无人再提$/,
   'buzz has passed (peak $2 engagement $1h ago) — nothing in the $3h window'],
  [/^([\d.]+)h ago 上的 Binance Alpha$/, 'Listed on Binance Alpha $1 ago'],
  /* 下面几条都是运行时拼出来的，整句进不了词典 —— 英文版配图里逐个抓出来的。 */
  [/^捆绑钱包 (\d+\+?) 个$/, '$1 bundler wallets'],
  [/^(\d+) 小时内零提及$/, 'Zero mentions in $1h'],
  [/^有 (\d+) 条历史讨论，最近一条在 ([\d.]+) 小时前 —— 按规矩不计分$/,
   '$1 older posts, latest $2h ago — not scored by rule'],
  [/^最新一条提及在 ([\d.]+) 小时前$/, 'Latest mention $1h ago'],
  /* 这一条是拼装出来的（`关键项未查到（${unknown.join('、')}），…`），
     整句进不了词典。标 'list' 让括号里的项走 subDict 逐个替换。 */
  [/^关键项未查到（(.+?)），不足以判断安全性$/,
   'Key checks unavailable ($1) — not enough to judge safety', 'list'],
  [/^(\d+) 个数据源已就位$/, '$1 data sources ready'],
  [/^(.+?) \((.+?)\) · 持有人 ([\d,]+)$/, '$1 ($2) · $3 holders'],
  [/^安全审计 (\d+) 分 · (.+)$/, 'Contract audit $1 — $2'],
  [/^前排 (\d+) 分 · (.+)$/, 'Early buyers $1 — $2'],
  [/^聪明钱 (\d+) 分 · (.+)$/, 'Smart money $1 — $2'],
  [/^K 线 (\d+) 分 · (.+)$/, 'Price action $1 — $2'],
  [/^叙事 (\d+) 分 · (.+)$/, 'Narrative $1 — $2'],
  [/^催化剂 (\d+) 分 · (.+)$/, 'Catalyst $1 — $2'],
  [/^(.+?) · 开盘 (.+)$/, '$1 · age $2'],
  [/^拉取 (.+?) 基础信息$/, 'Fetching basics for $1'],
  [/^并发拉取 风控 \/ 前排 \/ 持有人 \/ K线 …$/,
   'Fetching risk / early buyers / holders / candles in parallel…'],
  [/^搜索关键词：(.+)$/, 'Search terms: $1'],
  [/^KOL 名单补扫：(\d+)\/(\d+) 个时间线已缓存 · (\d+)h 窗口内 (\d+) 条（硬凭据 (\d+)，KOL (\d+)）$/,
   'KOL sweep: $1/$2 timelines cached · $4 in $3h window (hard $5, KOL $6)'],
  [/^二次校验剔除 (\d+) 条不相关结果$/, 'Re-validation dropped $1 irrelevant results'],
  [/^全网搜索（(.+?)）：(\d+)h 窗口内 (\d+) 条，按讨论度取前 (\d+) · 最高 ♥(.+?) @(.+)$/,
   'Web search ($1): $3 in $2h window, top $4 by engagement · peak ♥$5 @$6'],
  [/^全网搜索命中缓存：(\d+) 条讨论$/, 'Web search cache hit: $1 posts'],
  [/^项目方 @(.+?) 时间线暂不可读，已排进预热队列$/,
   'Project @$1 timeline unreadable — queued for warming'],
  [/^项目方 @(.+?) · (.+?) 粉丝 · 近 7 天 (\d+) 条$/,
   'Project @$1 · $2 followers · $3 posts in 7d'],
  [/^Web2 叙事源 (\d+) 个：(.+)$/, '$1 Web2 narrative sources: $2', 'list'],
  [/^(.+?) ×(\d+)$/, '$1 ×$2'],
  [/^但 (\d+) 个已清仓$/, 'but $1 already sold'],
  [/^其中 (\d+) 个还没走$/, '$1 of them still holding'],
  [/^(\d+) 个挤在前 20$/, '$1 in the top 20'],
  [/^(\d+) 个前排地址加仓$/, '$1 early buyers added'],
  [/^(\d+) 个你关注的钱包在持有$/, '$1 wallets you follow are holding'],
  [/^Alpha 名单 (\d+) 个（BSC (\d+) 个），缓存 (\d+) 秒前$/,
   'Alpha list: $1 tokens ($2 on BSC), cached $3s ago'],
  [/^近 (\d+)h 新上 (\d+) 个$/, '$1h window: $2 new listings'],
  [/^拉取 Binance Alpha 全量名单…$/, 'Fetching the full Binance Alpha list…'],
  [/^拉取 BSC (.+?) 热门榜…$/, 'Fetching BSC $1 trending…'],
  [/^取回 (\d+) 个代币，正在做快速风险打标…$/,
   'Got $1 tokens — tagging risks…'],
  [/^拉取 BSC 聪明钱钱包榜（(.+?)）…$/, 'Fetching BSC smart-money wallets ($1)…'],
  [/^取回 (\d+) 个钱包$/, 'Got $1 wallets'],
  [/^⚡ Alpha · (.+?)前 · HOT$/, '⚡ Alpha · $1 ago · HOT'],
  [/^⚡ Alpha · (.+?)前$/, '⚡ Alpha · $1 ago'],
  [/^(.+?)h前 · HOT$/, '$1h ago · HOT'],
  [/^(.+?)，官方 HOT$/, '$1 · official HOT'],
  [/^(.+?) · 最近 (\d+) 笔$/, '$1 · last $2 trades'],
  [/^(.+?) \/ 100$/, '$1 / 100'],
  [/^支撑 (.+)$/, 'Support $1'],
  [/^阻力 (.+)$/, 'Resistance $1'],
  [/^(.+?) · 市值$/, '$1 · mcap'],
  [/^(.+?) · 价格$/, '$1 · price'],
  [/^—— (\d+) 条红色警报 \/ (\d+) 条黄色提示$/, '— $1 critical / $2 warnings'],
  [/^已覆盖 (\d+)\/(\d+) 个账号的时间线$/, 'Covered $1/$2 account timelines'],
  [/^(\d+) 条红色警报 \/ (\d+) 条黄色提示$/, '$1 critical / $2 warnings'],
  [/^全网搜索：(\d+)h 窗口内 (\d+) 条$/, 'Web search: $2 in $1h window'],
  [/^全网搜索：窗口内 (\d+) 条，另有 (\d+) 条超窗$/,
   'Web search: $1 in window, $2 outside'],
  [/^窗口内 (\d+) 条，另有 (\d+) 条超窗$/, '$1 in window, $2 outside'],
  [/^([\d,]+) 互动 · (.+)$/, '$1 engagement · $2'],
  [/^有 (\d+) 条历史讨论，最近一条在 (.+?) 小时前 —— 按规矩不计分$/,
   '$1 older posts, latest $2h ago — not scored by rule'],
  [/^(.+?) 市值$/, '$1 mcap'],
  [/^技能(.) (.+)$/, 'Skill $1 $2']
,
  /* ── 覆盖之前漏掉的实际输出 ── */
  // 「命中 Binance Alpha：27.6 小时前上线」—— 上线前面没空格，旧 pattern 匹配不到
  [/^命中 Binance Alpha：(.+?)上线(.*)$/, 'Binance Alpha hit: listed $1$2'],
  [/^持有人里有 (\d+) 个绑定了 X（(.+?)…），按持仓优先抓前 (\d+) 个$/,
   '$1 holders have an X account ($2…) — fetching the top $3 by position size'],
  [/^持有人时间线 (\d+)\/(\d+) 可读，其余已排进预热队列$/,
   '$1/$2 holder timelines readable — the rest are queued for warming'],
  [/^持有人时间线 (\d+)\/(\d+) 可读$/, '$1/$2 holder timelines readable'],
  [/^钱包评分 (\d+) 分 · (.+?)（打法：(.+?)）$/, 'Wallet score $1 — $2 (style: $3)'],
  [/^钱包评分 (\d+) 分 · (.+)$/, 'Wallet score $1 — $2'],
  [/^拿到画像，终端 (.+?)，身份 (.+?)，绑定 @(.+)$/,
   'Profile loaded — terminal $1, tagged $2, X @$3'],
  [/^拿到画像，终端 (.+?)，绑定 @(.+)$/, 'Profile loaded — terminal $1, X @$2'],
  [/^7d 收益 ([+-]?\d+)% · 胜率 (\d+)% · 买(\d+)\/卖(\d+) · 均持仓 ([\d.]+)h$/,
   '7d return $1% · win rate $2% · $3 buys / $4 sells · avg hold $5h'],
  [/^该地址不在盈利榜索引里，只有终身口径数据$/,
   'Not in the profit-leaderboard index — lifetime figures only'],
  [/^成交流水 (\d+) 条（买 (\d+) \/ 卖 (\d+)），Top100 持有人第 (.+?) 位$/,
   '$1 trades ($2 buys / $3 sells) · holder rank $4'],
  [/^成交流水 (\d+) 条（买 (\d+) \/ 卖 (\d+)）$/, '$1 trades ($2 buys / $3 sells)'],
  [/^代币 (.+?) · 钱包 (.+)$/, 'Token $1 · wallet $2'],
  [/^两个地址，先判断哪个是代币$/, 'Two addresses — working out which is the token'],
  [/^(.+?) · (0x[0-9a-fA-F]+…[0-9a-fA-F]+)$/, '$1 · $2'],
  [/^实时 · (.+)$/, 'live · $1'],
  [/^缓存 · (.+)$/, 'cached · $1']
];

var ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
var LANGS = { zh: 'zh-CN', en: 'en' };
var current = 'zh';
var missing = Object.create(null);
var debug = /[?&]i18n-debug=1/.test(location.search);

/* 列表型捕获的处理：像「叙事归类：币安概念 / 交易所 / CEX / AI / 科技」这样，
   整串不在词典里，但每一项都在。不能简单按 ' / ' 切 —— 分类名本身就含
   ' / '（「交易所 / CEX」），切了就碎。所以改成**按最长词典键优先做子串替换**，
   只对显式标了 'list' 的 pattern 生效，避免污染普通整段匹配。 */
var _byLen = null;
function subDict(text) {
  if (!_byLen) {
    _byLen = Object.keys(DICT).filter(function (k) { return /[一-鿿]/.test(k); });
    _byLen.sort(function (a, b) { return b.length - a.length; });
  }
  var out = text, hit = false;
  for (var i = 0; i < _byLen.length; i++) {
    var k = _byLen[i];
    if (out.indexOf(k) >= 0) { out = out.split(k).join(DICT[k]); hit = true; }
  }
  // 中文顿号在英文里应当是逗号。词典逐项替换完还留着「、」的话，
  // 出来就是 `honeypot check、LP lock status` 这种中英混排。
  if (hit) out = out.replace(/、/g, ', ');
  return hit ? out : null;
}

/* 「正文（补充）」「正文 —— 补充」「正文：补充」三种拼接形式 */
/* 拆分「拼装句」的形态。顺序即优先级。
   半角括号那一条是后加的：Python 的结论生成器会把全角（）转成半角 ( )，
   只认全角的话 `Bundled at launch: 33.2% (同一批钱包分仓砸盘)` 永远拆不开。
   半角括号在英文里很常见，按理有误伤风险 —— 但上面那道「含中文的一半必须
   真能翻，否则不拆」的保护仍然生效，所以纯英文的括号不会被动。 */
var COMBO = [/^(.+?)（(.+?)）$/, /^(.+?)\s+——\s+(.+)$/, /^(.+?)：\s*(.+)$/,
             /^(.+?)\s+\((.+?)\)$/];

function translate(text, depth) {
  depth = depth || 0;
  if (current === 'zh') return null;
  var t = String(text);
  var trimmed = t.trim();

  /* 只由中文标点组成的文本节点要单独处理。
     起因：`<b>Alpha 催化剂</b>。</p>` 里那个句号是**标签外面的独立文本节点**，
     内容只有「。」。而下面那道判断问的是「有没有汉字」，而「。」(U+3002)
     不在 一-鿿 区间，于是直接被跳过 —— 英文界面里就留下 `Alpha catalyst。`。
     这个形态（标点写在标签外）以后还会出现，所以修在这一层而不是改 HTML。 */
  if (trimmed && !/[一-鿿]/.test(trimmed) && /^[。，、；：！？（）【】《》…—]+$/.test(trimmed)) {
    var mapped = trimmed.replace(/[。，、；：！？（）【】《》…—]/g, function (c) {
      return { '。': '.', '，': ',', '、': ',', '；': ';', '：': ':', '！': '!',
        '？': '?', '（': '(', '）': ')', '【': '[', '】': ']',
        '《': '"', '》': '"', '…': '…', '—': '—' }[c] || c;
    });
    return t.replace(trimmed, mapped);
  }

  if (!trimmed || !/[一-鿿]/.test(trimmed)) return null;
  if (DICT[trimmed]) return t.replace(trimmed, DICT[trimmed]);

  // 列表项常带前导分隔符（"· 3小时前"），剥掉再匹配、翻完贴回去
  var lead = '';
  var core = trimmed;
  // 前导分隔符要连着一起剥干净，两点：
  //   · 可能连写（结论里的「—— 」是两个 em dash），所以用 +
  //   · **可能是 emoji**（风险行是「🔴 捆绑开盘占比 …」）—— 不剥的话 core 带着
  //     🔴 前缀，永远查不到词典。这条漏了很久，风险段一直是中文。
  var lm = trimmed.match(
    /^((?:[·•\-—|]|[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]|\u{FE0F})+\s*)(.+)$/u);
  if (lm) { lead = lm[1]; core = lm[2]; }
  if (lead && DICT[core]) return t.replace(trimmed, lead + DICT[core]);

  /* 组合形式要在 PATTERNS **之前**试一次 —— 因为像 `^捆绑开盘占比 (.+)$` 这种
     pattern 的 (.+) 会贪婪吃掉后面的「（补充说明）」，匹配成功后就轮不到回退了，
     结果是前半截翻了、括号里还是中文。
     但只在**两半都能翻**时才拆：这是「确实是拼起来的」的强信号。
     否则会误伤 `前排地址（Top 70 买入者）` 这类本身就是完整词条的。 */
  for (var ci = 0; depth < 2 && ci < COMBO.length; ci++) {
    var em = core.match(COMBO[ci]);
    if (!em) continue;
    /* 一侧本来就没有中文时，它已经是英文了，应当原样保留而不是判成「翻不动」。
       起因：Python 的结论生成器只本地化「骨架」，技能的 verdict / signal 是原样
       内插的中文，于是每行长成「**Catalyst 80** — 在 Binance Alpha 名单内」——
       左半没中文 → translate 返回 null → 整行拒绝拆分 → 右半永远翻不到。
       放开这一处，一整批「英文骨架 + 中文内容」的行就都能翻了。
       保护仍在：含中文的那一半必须真能翻，否则不拆 —— 所以
       `前排地址（Top 70 买入者）` 这类本身就是完整词条的不会被误伤。 */
    var hasCjk = function (x) { return /[一-鿿]/.test(x); };
    var ea = hasCjk(em[1]) ? translate(em[1], depth + 1) : em[1];
    var eb = hasCjk(em[2]) ? translate(em[2], depth + 1) : em[2];
    if (ea === null || eb === null) continue;
    return t.replace(trimmed, lead + (ci === 0 ? ea + ' (' + eb + ')'
      : ci === 1 ? ea + ' — ' + eb : ea + ': ' + eb));
  }

  for (var i = 0; i < PATTERNS.length; i++) {
    var m = core.match(PATTERNS[i][0]);
    if (m) {
      // 捕获组里可能还是中文（"Listed on Alpha 17.7 小时前"），递归翻一次再回填
      var listy = PATTERNS[i][2] === 'list';
      var out = PATTERNS[i][1].replace(/\$(\d)/g, function (_, n) {
        var g = m[+n];
        if (g == null) return '';
        if (depth < 2 && /[一-鿿]/.test(g)) {
          var sub = translate(g, depth + 1);
          if (sub !== null) return sub;
          // 整段翻不动就退一步：按词典键逐个替换（只对 list 型 pattern）
          if (listy) { var ls = subDict(g); if (ls !== null) return ls; }
        }
        return g;
      });
      return t.replace(trimmed, lead + out);
    }
  }
  // 组合形式的回退：结论 markdown 会把「信号正文（补充说明）」拼成一条，
  // 整段当然查不到，但两半各自都在词典里。拆开翻完再拼回去。
  // —— 也覆盖「正文 —— 补充」这种破折号分隔。
  if (depth < 2) {
    for (var c = 0; c < COMBO.length; c++) {
      var cm = core.match(COMBO[c]);
      if (!cm) continue;
      var a = translate(cm[1], depth + 1);
      var b = translate(cm[2], depth + 1);
      if (a === null && b === null) continue;
      var L = (a === null ? cm[1] : a), R = (b === null ? cm[2] : b);
      var joined = c === 0 ? L + ' (' + R + ')'
                 : c === 1 ? L + ' — ' + R
                 : L + ': ' + R;
      return t.replace(trimmed, lead + joined);
    }
  }
  if (debug) missing[trimmed] = (missing[trimmed] || 0) + 1;
  return null;
}

function walk(root) {
  if (current === 'zh' || !root) return;
  var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  var nodes = [], n;
  while ((n = w.nextNode())) nodes.push(n);
  nodes.forEach(function (node) {
    if (node.parentNode && /^(SCRIPT|STYLE|CODE|PRE)$/.test(node.parentNode.nodeName)) return;
    var out = translate(node.nodeValue);
    if (out !== null) {
      if (!node.__zh) node.__zh = node.nodeValue;
      node.nodeValue = out;
    }
  });
  var els = root.querySelectorAll ? root.querySelectorAll('[placeholder],[title],[aria-label],[alt]') : [];
  Array.prototype.forEach.call(els, function (el) {
    // 兜底：单个元素/属性出问题不能再次拖垮整轮遍历（就是上面那个 bug 的教训）
    try { translateAttrs(el); } catch (e) {}
  });
}

function translateAttrs(el) {
  ATTRS.forEach(function (a) {
      var v = el.getAttribute && el.getAttribute(a);
      if (!v) return;
      var out = translate(v);
      if (out !== null) {
        var bk = bakKey(a);
        if (!el.dataset[bk]) el.dataset[bk] = v;
        el.setAttribute(a, out);
      }
  });
}

/* dataset 的 key 不能含连字符：'zh' + 'aria-label' 会得到 dataset['zharia-label']，
   浏览器直接抛 SyntaxError。这一抛把整个属性遍历打断，后果是页面**半截翻译** ——
   chips、输入框 placeholder 全留在中文。改成统一走 camelCase。 */
function bakKey(attr) {
  return 'zh' + attr.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); })
                    .replace(/^([a-z])/, function (_, c) { return c.toUpperCase(); });
}

function restore(root) {
  var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  var n;
  while ((n = w.nextNode())) if (n.__zh) { n.nodeValue = n.__zh; delete n.__zh; }
  Array.prototype.forEach.call(root.querySelectorAll('*'), function (el) {
    ATTRS.forEach(function (a) {
      var k = bakKey(a);
      if (el.dataset && el.dataset[k]) { el.setAttribute(a, el.dataset[k]); delete el.dataset[k]; }
    });
  });
}

/* 环境推断出来的语言不落盘，用户点过按钮才算数 */
function forget() {
  try { localStorage.removeItem('memex-lang'); } catch (e) {}
}

/* <title> 在 <head> 里，而 walk() 遍历的是 document.body —— 它永远碰不到标题。
   结果是切成英文后浏览器标签页仍显示中文（英文版截图里发现的）。单独处理。 */
var titleZh = null;
function syncTitle() {
  if (titleZh === null) titleZh = document.title;
  if (current === 'zh') { document.title = titleZh; return; }
  var out = DICT[titleZh.trim()];
  if (out) document.title = out;
}

function setLang(lang) {
  var next = lang === 'en' ? 'en' : 'zh';
  if (next === current) return;
  if (next === 'zh') { current = 'zh'; restore(document.body); }
  else { current = 'en'; walk(document.body); }
  syncTitle();
  document.documentElement.setAttribute('lang', LANGS[current]);
  try { localStorage.setItem('memex-lang', current); } catch (e) {}
  var b = document.getElementById('lang-btn');
  if (b) {
    b.textContent = current === 'en' ? '中' : 'EN';
    b.title = current === 'en' ? '切换到中文' : 'Switch to English';
  }
  if (window.parent !== window) {
    try { window.parent.postMessage({ type: 'memex-agent:lang', lang: current }, '*'); }
    catch (e) {}
  }
  // 广播出去 —— 结论那段长文是在**源头**按语言生成的（长句子没法靠 DOM 词典翻），
  // 所以切语言时 app.js 得把整段换掉，不能指望这一层。
  try { document.dispatchEvent(new CustomEvent('memex:lang', { detail: { lang: current } })); }
  catch (e) {}
}

/* 新渲染出来的节点（卡片、流式文本）也要过一遍。
   ⚠️ 必须节流：结论是打字机效果，每 16ms 就把 .md 整段 innerHTML 重写一次，
   如果每次都全子树遍历，几百次下来会把渲染线程堵死（实测直接卡住）。
   所以把待处理节点攒起来，用 rAF + 120ms 去抖批量跑，并对同一节点去重。 */
var pending = new Set();
var scheduled = 0;

function flush() {
  scheduled = 0;
  if (current === 'zh' || !pending.size) { pending.clear(); return; }
  var batch = Array.from(pending);
  pending.clear();
  // 只处理仍在文档里、且没有祖先也在本批次中的节点，避免重复遍历
  batch.forEach(function (n) {
    if (!n.isConnected) return;
    for (var i = 0; i < batch.length; i++) {
      if (batch[i] !== n && batch[i].nodeType === 1 && batch[i].contains(n)) return;
    }
    if (n.nodeType === 1) walk(n);
    else if (n.nodeType === 3) {
      var out = translate(n.nodeValue);
      if (out !== null) { if (!n.__zh) n.__zh = n.nodeValue; n.nodeValue = out; }
    }
  });
}

function schedule() {
  if (scheduled) return;
  // 不能套 requestAnimationFrame —— 页面在后台标签页时 rAF 不触发，
  // 动态卡片就永远不会被翻译（踩过）。直接在 timeout 里跑。
  scheduled = setTimeout(flush, 120);
}

var mo = new MutationObserver(function (recs) {
  if (current === 'zh') return;
  for (var i = 0; i < recs.length; i++) {
    var r = recs[i];
    for (var j = 0; j < r.addedNodes.length; j++) {
      var n = r.addedNodes[j];
      if (n.nodeType === 1 || n.nodeType === 3) pending.add(n);
    }
    if (r.type === 'characterData' && r.target) pending.add(r.target);
  }
  if (pending.size) schedule();
});

/* 初始语言的判定顺序 —— 越靠前越"明确表达过意愿"：
     1. URL ?lang=        扩展会把宿主页面的语言带进来
     2. localStorage      用户上次手动切过
     3. <html lang>       页面自己声明的语言（嵌在别人页面里时最准）
     4. navigator.languages  浏览器偏好列表，按顺序找第一个能识别的
     5. 兜底 zh
   只有 1、2 是"用户意愿"，3、4 属于环境推断，所以不写回 localStorage，
   避免把一次偶然的环境判断固化成永久选择。 */
function detectLang() {
  var q = new URLSearchParams(location.search).get('lang');
  if (q === 'en' || q === 'zh') return { lang: q, explicit: true };
  var saved = null;
  try { saved = localStorage.getItem('memex-lang'); } catch (e) {}
  if (saved === 'en' || saved === 'zh') return { lang: saved, explicit: true };

  var docLang = (document.documentElement.getAttribute('lang') || '').toLowerCase();
  if (docLang) {
    if (docLang.indexOf('zh') === 0) return { lang: 'zh', explicit: false };
    if (/^[a-z]{2}/.test(docLang)) return { lang: 'en', explicit: false };
  }
  var list = navigator.languages && navigator.languages.length
    ? navigator.languages : [navigator.language || ''];
  for (var i = 0; i < list.length; i++) {
    var L = String(list[i] || '').toLowerCase();
    if (L.indexOf('zh') === 0) return { lang: 'zh', explicit: false };
    if (/^[a-z]{2}/.test(L)) return { lang: 'en', explicit: false };
  }
  return { lang: 'zh', explicit: false };
}

function init() {
  var det = detectLang();
  var want = det.lang;
  document.documentElement.setAttribute('lang', LANGS[want === 'en' ? 'en' : 'zh']);
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  if (want === 'en') { setLang('en'); if (!det.explicit) forget(); }
  var b = document.getElementById('lang-btn');
  if (b) {
    b.textContent = current === 'en' ? '中' : 'EN';
    b.onclick = function () { setLang(current === 'en' ? 'zh' : 'en'); };
  }
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent || e.source === window) return;
    if ((e.data || {}).type === 'memex-agent:setlang') setLang(e.data.lang);
  });
}

global.I18N = {
  init: init, setLang: setLang,
  get lang() { return current; },
  missing: function () { return missing; },
  coverage: function () {
    return { dict: Object.keys(DICT).length, patterns: PATTERNS.length,
             missing: Object.keys(missing).length };
  }
};
})(window);
