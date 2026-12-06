// free signals: https://194-242-56-10.sslip.io/m/gh
/* Agent 编排层 —— 对应 agent.py
 *
 * 没有接 LLM 的情况下，「Agent 感」来自三件事：
 *   1. 意图路由 —— 从自然语言里判断该跑哪些技能；
 *   2. 可见的思考链 —— 每一步取数都以 step 事件流式吐给前端；
 *   3. 结构化产出 —— 技能结果转成卡片 + 一段人话结论。
 *
 * 对外只暴露 run(query) 异步生成器，逐个 yield [event, payload]。
 * 事件契约与 Python 版 SSE 完全一致（meta/step/card/text/debug/done），
 * 所以前端 16 个卡片渲染器、图表、双语、主题一行都不用改。
 */
import { f, usd, pct, num, sleep, now, sig, metric } from './util.js';
// 走数据源路由：有 GMGN API Key 时优先官方 OpenAPI，否则内部端点。
// 路由层会做响应形状校验，形状不对就回落 —— 不拿来源不明的数据打分。
import * as G from './source.js';
import * as BA from './alpha.js';
import * as S from './skills.js';
import * as X from './xsocial.js';
import * as XQ from './xsearch.js';
import * as W2 from './web2.js';
import * as WP from './wallet.js';
import { walletSkill } from './walletskill.js';

const CHAIN = 'bsc';
const ADDR_RE = /\b(0x[a-fA-F0-9]{40})\b/g;
const HANDLE_RE = /(?:^|\s)@([A-Za-z0-9_]{2,15})\b/g;
// $符号允许中文/日文，meme 盘大量用中文 ticker（$牛来、$钱来）
const SYMBOL_RE = /[$＄]([^\s,.:;!?/\\()[\]<>'"]{1,20})/g;

const ALL_SKILLS = ['catalyst', 'ca_audit', 'early_buyers', 'smart_money', 'kline', 'x_narrative'];

const INTENT_KEYWORDS = {
  kline: ['k线', 'k 线', 'kline', '走势', '形态', '技术面', '均线', '图形', '蜡烛', 'candle', 'chart', '趋势'],
  early_buyers: ['前排', '早期', 'top buyer', '首批', '开盘买', '打新', '跑了没', '抛压', '狙击'],
  smart_money: ['聪明钱', 'smart money', '大户', '持仓', 'holder', '巨鲸', '鲸鱼', '筹码', '持有人', '老鼠仓'],
  ca_audit: ['安全', '风险', '审计', '貔貅', '蜜罐', 'rug', '跑路', '靠谱', '能不能买', '查一下', '扫一下', 'honeypot', '税'],
  x_narrative: ['叙事', '推特', 'twitter', ' x ', '热度', '讨论', 'kol', '社媒', 'narrative', '名人', '互动', '声量'],
  catalyst: ['alpha', '上所', '上币安', '币安alpha', '催化', 'listing', '上线', '毕业', '现货']
};

// 最近一次分析的结构化结果，供 AI 追问引用。只留一份，够 demo 用。
let lastContext = { data: null, at: 0 };
export const setContext = (payload) => { lastContext = { data: payload, at: now() }; };
export const getContext = (maxAge = 1800) =>
  lastContext.data && now() - lastContext.at <= maxAge ? lastContext.data : null;

// AI 层是可选的：不注入就是纯规则引擎，注入后意图/结论/追问走 AI，
// 但打分永远由 skills.js 算 —— 这条不能破。
let AI = null;
export const setAI = (impl) => { AI = impl; };

const all = (s, re) => [...s.matchAll(re)].map((m) => m[1]);

/* ══════════ 意图识别 ══════════ */
export function route(query) {
  const q = (query || '').trim();
  const low = ' ' + q.toLowerCase() + ' ';
  const addrs = all(q, ADDR_RE);
  const handles = all(q, HANDLE_RE);
  const symbols = all(q, SYMBOL_RE);

  const xUrl = /(?:x|twitter)\.com\/([A-Za-z0-9_]{2,15})(?:\/|\s|$)/.exec(q);
  if (xUrl && !['i', 'search', 'home'].includes(xUrl[1].toLowerCase())) handles.push(xUrl[1]);

  const wanted = Object.entries(INTENT_KEYWORDS)
    .filter(([, words]) => words.some((w) => low.includes(w))).map(([k]) => k);

  // 两个地址一起贴 = 问「这个地址在那个盘里的进出」。
  // 之前只取 addrs[0]，第二个被静默丢掉 —— 而钱包分析的结论里恰恰写着
  // 「把具体的 CA 发我，可以看这个地址在那个盘里的进出」，等于承诺了没实现的功能。
  if (addrs.length >= 2) return { intent: 'wallet_token', addresses: addrs.slice(0, 2) };
  if (addrs.length)
    return { intent: 'token', address: addrs[0], skills: wanted.length ? wanted : ALL_SKILLS,
      focused: !!wanted.length };
  if (symbols.length)
    return { intent: 'symbol', symbol: symbols[0], skills: wanted.length ? wanted : ALL_SKILLS,
      focused: !!wanted.length };
  if (handles.length) return { intent: 'x_profile', handle: handles[0] };

  // Alpha 新上榜要排在 trending 之前（「新上」「上所」都可能带「榜」字）
  if (['alpha 新上', '新上alpha', '新上 alpha', 'alpha榜', 'alpha 榜', '最近上alpha',
    '刚上alpha', '新上所', 'alpha列表', 'alpha 列表', '上alpha的'].some((w) => low.includes(w))) {
    const m = /(\d+)\s*(?:h|小时)/.exec(low);
    return { intent: 'alpha', hours: m ? Math.max(1, Math.min(720, +m[1])) : 72 };
  }
  // 顺序有讲究：「聪明钱榜」里含「榜」，必须先于热门判定
  if (['聪明钱榜', '聪明钱排行', '钱包榜', '跟单', '牛人', 'smart wallet', '谁在赚',
    '盈利钱包'].some((w) => low.includes(w)))
    return { intent: 'smart_rank', period: ['1d', '7d', '30d'].find((p) => low.includes(p)) || '7d' };
  if (['热门', 'trending', '榜', '新币', '飙升', '有什么好', '推荐', '现在什么',
    '扫盘'].some((w) => low.includes(w)))
    return { intent: 'trending',
      timeframe: ['1m', '5m', '1h', '6h', '24h'].find((t) => low.includes(t)) || '1h' };
  if (['帮助', 'help', '怎么用', '能做什么', '功能', '你好', 'hi', 'hello',
    '在吗'].some((w) => low.includes(w))) return { intent: 'help' };
  return { intent: 'unknown', query: q };
}

/* ══════════ 辅助取数 ══════════ */
/** 热门榜里带很多风控字段（税/蜜罐/开源/rug 率），能命中就补进来。 */
export async function findRankRow(ca) {
  const target = ca.toLowerCase();
  for (const tf of ['1h', '24h', '6h']) {
    try {
      for (const row of await G.trending(tf, 100, CHAIN))
        if ((row.address || '').toLowerCase() === target) return row;
    } catch { /* 换下一个时间档再试 */ }
  }
  return null;
}

/** 按盘子年龄挑合适的 K 线粒度。 */
export function pickResolution(info) {
  const born = f((info || {}).pool?.creation_timestamp) || f((info || {}).creation_timestamp);
  if (!born) return '15m';
  const ageH = (now() - born) / 3600;
  return ageH < 3 ? '1m' : ageH < 24 ? '5m' : ageH < 168 ? '15m' : '1h';
}

const chg = (a, b) => { const x = f(a), y = f(b); return y ? (x - y) / y : 0; };

export function tokenHeader(info, rankRow, stat, alpha = null) {
  info = info || {};
  stat = stat || {};
  /* 内部端点把行情放在嵌套的 info.price / info.pool 里；官方 OpenAPI 的
     token/info **可能是扁平的**（price / market_cap / liquidity 直接在顶层）。
     只读嵌套那一层的话，浏览器直连模式下表头会显示「$0 市值」——
     看起来像坏了，其实是形状不同。两种都认，取到哪个算哪个。 */
  const pool = typeof info.pool === 'object' && info.pool ? info.pool : {};
  const price = typeof info.price === 'object' && info.price ? info.price : {};
  const flatPrice = typeof info.price === 'object' ? 0 : f(info.price);
  rankRow = rankRow || {};
  const px = f(price.price) || flatPrice || f(rankRow.price);
  const mc = f(rankRow.market_cap) || f(info.market_cap) || px * f(info.total_supply);
  const born = f(pool.creation_timestamp) || f(rankRow.creation_timestamp);
  const addr = info.address || rankRow.address;
  return {
    address: addr, symbol: info.symbol || rankRow.symbol, name: info.name || rankRow.name,
    logo: info.logo || rankRow.logo,
    price: px, market_cap: mc,
    liquidity: f(info.liquidity || rankRow.liquidity),
    holder_count: Math.round(f(info.holder_count || stat.holder_count)),
    ath_market_cap: f(rankRow.history_highest_market_cap),
    age_seconds: born ? now() - born : 0,
    exchange: pool.exchange || rankRow.launchpad_platform || '',
    quote_symbol: pool.quote_symbol || '',
    changes: { '1m': chg(price.price, price.price_1m), '5m': chg(price.price, price.price_5m),
      '1h': chg(price.price, price.price_1h), '6h': chg(price.price, price.price_6h),
      '24h': chg(price.price, price.price_24h) },
    volume: { '1h': f(price.volume_1h), '6h': f(price.volume_6h), '24h': f(price.volume_24h) },
    txs: { buys_1h: Math.round(f(price.buys_1h)), sells_1h: Math.round(f(price.sells_1h)),
      buys_24h: Math.round(f(price.buys_24h)), sells_24h: Math.round(f(price.sells_24h)) },
    socials: { twitter: rankRow.twitter_username || '', telegram: rankRow.telegram || '',
      website: rankRow.website || '' },
    alpha, gmgn_url: `https://gmgn.ai/${CHAIN}/token/${addr}`
  };
}

const safe = async (fn) => { try { return await fn(); } catch { return null; } };
const step = (id, text, state = 'run') => ['step', { id, text, state }];
const agoText = (h) => h < 1 ? `${Math.max(1, Math.round(h * 60))} 分钟前`
  : h < 48 ? `${h.toFixed(1)} 小时前` : `${(h / 24).toFixed(1)} 天前`;

/* ══════════ 主流程 ══════════ */
export async function* run(query, lang = 'zh') {
  try {
    yield* _run(query, lang);
  } catch (exc) {                       // 兜底，别让前端卡在 loading
    yield step('fatal', `执行出错：${exc.message}`, 'fail');
    yield ['text', { chunk: `抱歉，这次分析中断了：\`${exc.message}\`\n\n可以换个 CA 再试一次。` }];
    yield ['debug', { trace: (exc.stack || '').slice(-1200) }];
  }
  yield ['done', {}];
}

async function* _run(query, lang) {
  let plan = route(query);

  // 规则路由判不出来时，才交给 AI 解析（配了 key 且开了开关的话）。
  // 顺序有意为之：规则命中的情况不花 token，也更快。
  if (plan.intent === 'unknown' && AI?.parseIntent) {
    const aiPlan = await safe(() => AI.parseIntent(query, !!getContext()));
    if (aiPlan) {
      yield step('ai_intent',
        `AI 意图解析：${aiPlan.intent}${aiPlan.reason ? ' —— ' + aiPlan.reason : ''}`, 'ok');
      plan = aiPlan;
    }
  }

  yield ['meta', { intent: plan.intent, plan }];

  if (plan.intent === 'chat') { yield* answerChat(query); return; }
  if (plan.intent === 'wallet' && plan.address) { yield* analyzeWallet(plan.address); return; }
  if ((plan.intent === 'token' || plan.intent === 'symbol') && plan.address) {
    yield* analyzeToken(plan.address, plan.skills, plan.focused || false, lang);
    return;
  }

  switch (plan.intent) {
    case 'token':
      yield* analyzeToken(plan.address, plan.skills, plan.focused, lang);
      break;
    case 'symbol': {
      yield step('sym', `按符号 $${plan.symbol} 在热门榜里检索…`);
      const rows = await G.searchBySymbol(plan.symbol, CHAIN);
      if (!rows.length) {
        yield step('sym', `热门榜里没找到 $${plan.symbol}`, 'fail');
        yield ['text', { chunk: `没在 BSC 热门榜里找到 **$${plan.symbol}**。\n\n免 key 模式下没有全站搜索接口，直接贴合约地址（0x…）最准。` }];
        return;
      }
      if (rows.length > 1) {
        yield step('sym', `匹配到 ${rows.length} 个同名代币`, 'ok');
        yield ['card', { type: 'token_picker', data: { rows: rows.slice(0, 8), symbol: plan.symbol } }];
        yield ['text', { chunk: `同名代币有 ${rows.length} 个，点一个我来分析。` }];
        return;
      }
      yield step('sym', `命中 ${rows[0].symbol}`, 'ok');
      yield* analyzeToken(rows[0].address, plan.skills, plan.focused, lang);
      break;
    }
    case 'alpha': yield* showAlpha(plan.hours); break;
    case 'trending': yield* showTrending(plan.timeframe); break;
    case 'smart_rank': yield* showSmartRank(plan.period); break;
    case 'wallet_token': yield* analyzeWalletInToken(plan.addresses); break;
    case 'x_profile': yield* analyzeX(plan.handle); break;
    case 'help':
      yield ['card', { type: 'help', data: {} }];
      yield ['text', { chunk: HELP_TEXT }];
      break;
    default:
      yield ['text', { chunk: UNKNOWN_TEXT.replace('%s', query || '') }];
  }
}

/* ══════════ 代币全量分析 ══════════ */
export async function* analyzeToken(ca, want = null, focused = false, lang = 'zh') {
  want = want || ALL_SKILLS;
  ca = ca.trim();

  yield step('info', `拉取 ${ca.slice(0, 8)}…${ca.slice(-6)} 基础信息`);
  let info = {};
  try { info = await G.tokenInfo(ca, CHAIN); }
  catch (exc) { yield step('info', `基础信息拉取失败：${exc.message}`, 'fail'); }

  if (!info || !info.symbol) {
    yield step('info', '不是代币合约，按钱包地址处理', 'ok');   // 可能用户贴的是钱包地址
    yield* analyzeWallet(ca);
    return;
  }
  yield step('info', `${info.symbol} (${info.name}) · 持有人 ${num(info.holder_count)}`, 'ok');

  // 并发把剩下的数据一次抓齐
  yield step('fetch', '并发拉取 风控 / 前排 / 持有人 / K线 …');
  const resolution = pickResolution(info);
  const jobs = {
    stat: () => G.tokenStat(ca, CHAIN),
    rank: () => findRankRow(ca),
    hstat: () => G.holderStat(ca, CHAIN),
    tbuy: () => G.topBuyers(ca, CHAIN),
    holders: () => G.tokenHolders(ca, 100, CHAIN),
    kline: () => G.candles(ca, resolution, 240, CHAIN),
    trades: () => G.trades(ca, 40, '', CHAIN),
    security: () => G.tokenSecurity(ca, CHAIN),
    alpha: () => BA.lookup(ca)
  };
  if (want.includes('x_narrative')) {
    // 全网搜索塞进并发块里跑掉，等到技能⑤时通常已经就绪。
    // hint 是行情源的 twitter 字段直接给的 X 搜索词（有的话）。
    jobs.xsearch = async () => XQ.search(ca, { symbol: info.symbol, name: info.name,
      hint: XQ.extractSearchHint(((await findRankRow(ca)) || {}).twitter_username) });
  }
  const keys = Object.keys(jobs);
  const vals = await Promise.all(keys.map((k) => safe(jobs[k])));
  const out = Object.fromEntries(keys.map((k, i) => [k, vals[i]]));

  const stat = out.stat || {}, rankRow = out.rank || {}, alpha = out.alpha;
  const header = tokenHeader(info, rankRow, stat, alpha);
  yield step('fetch', `${keys.length} 个数据源已就位`, 'ok');
  if (alpha) {
    const hrs = (alpha.listed_ago || 0) / 3600;
    yield step('alpha', `命中 Binance Alpha：${agoText(hrs)}上线${alpha.hot_tag ? '，官方 HOT' : ''}`, 'ok');
  }
  yield ['card', { type: 'token_header', data: header }];

  const results = [];
  let catalystR = null;

  if (want.includes('catalyst')) {
    yield step('s_cat', '技能⓪ 催化剂 —— Binance Alpha 上所状态');
    catalystR = S.catalyst(alpha, header);
    yield step('s_cat', `催化剂 ${catalystR.score} 分 · ${catalystR.verdict}`, 'ok');
    yield ['card', { type: 'catalyst', data: catalystR }];
  }
  if (want.includes('ca_audit')) {
    yield step('s_audit', '技能① CA 安全审计 —— 蜜罐/税/权限/LP/集中度/Dev 画像');
    const r = S.caAudit(info, stat, rankRow, out.security);
    results.push(r);
    yield step('s_audit', `安全审计 ${r.score} 分 · ${r.verdict}`, 'ok');
    yield ['card', { type: 'skill', data: r }];
  }
  if (want.includes('early_buyers')) {
    yield step('s_early', '技能② 前排地址 —— Top70 买入者现状追踪');
    const r = S.earlyBuyers(out.tbuy);
    results.push(r);
    yield step('s_early', `前排 ${r.score} 分 · ${r.verdict}`, 'ok');
    yield ['card', { type: 'early_buyers', data: r }];
  }
  if (want.includes('smart_money')) {
    yield step('s_smart', '技能③ 聪明钱 —— 持有人构成 + Top100 盈亏结构');
    const r = S.smartMoney(out.hstat, out.holders, info);
    results.push(r);
    yield step('s_smart', `聪明钱 ${r.score} 分 · ${r.verdict}`, 'ok');
    yield ['card', { type: 'smart_money', data: r }];
  }
  if (want.includes('kline')) {
    yield step('s_kline', `技能④ K 线形态 —— ${resolution} 粒度 / EMA / 量价`);
    const r = S.klineRead(out.kline, resolution, f(rankRow.history_highest_market_cap));
    results.push(r);
    yield step('s_kline', `K 线 ${r.score} 分 · ${r.verdict}`, 'ok');
    yield ['card', { type: 'kline', data: r }];
  }
  if (want.includes('x_narrative')) {
    yield step('s_x', '技能⑤ X 叙事 —— 源推 / 项目方 / 打狗 KOL 池 / 全网搜索 / Web2 外链');
    yield* xSkillStream(header, info, rankRow, out.xsearch, results, out.holders);
  }

  // 成交流水（作为附加卡片，不参与打分）
  if (out.trades && out.trades.length)
    yield ['card', { type: 'trades', data: { rows: out.trades.slice(0, 25), symbol: header.symbol } }];

  if (!focused && results.length >= 3) {
    const comp = S.composite(results, catalystR);
    // 两种语言都算出来随卡片带下去 —— 结论是**在源头**按语言生成的长文，
    // 靠 DOM 词典翻整句话不可能，所以前端切语言时直接换整段。
    // 两个 narrate 都是纯函数，多跑一次几乎不花时间。
    yield ['card', { type: 'verdict', data: { composite: comp, header, catalyst: catalystR,
      skills: results.map((r) => ({ id: r.id, title: r.title, score: r.score, verdict: r.verdict })),
      narration: { zh: narrate(header, results, comp, catalystR, 'zh'),
        en: narrateEn(header, results, comp, catalystR) } } }];
    setContext(compactContext(header, results, comp, catalystR));

    const gen = AI?.narrateStream?.(header, results, comp, catalystR);
    if (gen) {
      yield step('ai_write', 'AI 撰写结论（分数与信号由规则引擎产出，AI 只做解读）');
      let got = false;
      try { for await (const piece of gen) { got = true; yield ['text', { chunk: piece }]; } }
      catch { /* AI 中断就回落规则引擎 */ }
      if (got) yield step('ai_write', 'AI 结论已生成', 'ok');
      else {
        yield step('ai_write', 'AI 无输出，回落规则引擎结论', 'fail');
        yield ['text', { chunk: narrate(header, results, comp, catalystR, lang) }];
      }
    } else {
      yield ['text', { chunk: narrate(header, results, comp, catalystR, lang) }];
    }
  } else {
    const allr = (catalystR ? [catalystR] : []).concat(results);
    setContext({ 聚焦查询: true, 各项: allr.map(compactSkill), 代币: { 符号: header.symbol } });
    yield ['text', { chunk: narrateFocused(header, allr) }];
  }
}

/**
 * X 叙事技能。每一路数据到位就吐一条 step，让等待可见。
 * 顺序有意为之：**全网搜索排在 KOL 池之前**。像「牛来」这种 Web2 叙事盘，
 * 大家聊的是币名、根本不贴合约，只扫固定 KOL 名单必然一无所获 ——
 * 主路得是「拿 CA 和币名去 X 上搜，按讨论度取最高的几条」。
 */
async function* xSkillStream(header, info, rankRow, searchRes, results, holders) {
  const tw = header.socials.twitter || '';
  let handle = X.resolveHandle(tw);
  const statusId = X.resolveStatusId(tw);

  let sourceTweet = null;
  if (statusId) {
    // 行情源的 twitter 字段经常直接指向「首发叙事推文」，这条本身最有信息量
    sourceTweet = await safe(() => X.singleTweet(statusId));
    if (sourceTweet)
      yield step('x1', `叙事源推 @${sourceTweet.handle || '?'} · ♥${num(sourceTweet.likes)}`, 'ok');
    if (sourceTweet && !handle) handle = sourceTweet.handle;
  }

  /* ① 全网搜索（主路） */
  searchRes = searchRes || { tweets: [], state: 'queued' };
  const st = searchRes.state, hits = searchRes.tweets || [], queries = searchRes.queries || [];
  if (queries.length)
    yield step('x2q', `搜索关键词：${queries.slice(0, 5).map((q) => q.replace('site:x.com ', '')).join(' ／ ')}`, 'ok');
  if (hits.length) {
    const top = hits[0];
    yield step('x2', `全网搜索（${searchRes.engine || '缓存'}）：${Math.round((searchRes.window || 86400) / 3600)}h 窗口内 ${searchRes.all_count ?? hits.length} 条，按讨论度取前 ${hits.length} · 最高 ♥${num(top.engagement || 0)} @${top.handle || '?'}`, 'ok');
  } else {
    const extra = searchRes.historical_count ? `，另有 ${searchRes.historical_count} 条超窗` : '';
    yield step('x2', ({ queued: '全网搜索：Bing 无结果，DDG 慢队列已接单',
      cooling: '全网搜索：引擎冷却中' }[st] || '全网搜索：窗口内 0 条') + extra, 'fail');
  }
  if (searchRes.rejected)
    yield step('x2b', `二次校验剔除 ${searchRes.rejected} 条不相关结果`, 'ok');

  /* ② 项目方账号 */
  let project = null, projectTl = [];
  if (handle) {
    projectTl = await X.timeline(handle);          // 非阻塞：拿不到就排队，不干等闸门
    project = projectTl.length ? await X.profile(handle) : null;
    if (!project) X.requestWarm(handle);
    yield step('x3', project
      ? `项目方 @${handle} · ${num(project.followers)} 粉丝 · 近 7 天 ${project.posts_7d} 条`
      : `项目方 @${handle} 时间线暂不可读，已排进预热队列`, project ? 'ok' : 'fail');
  }
  if (!project && sourceTweet) project = X.profileFromTweet(sourceTweet);

  /* ③ 本币持有人绑定的 X 账号（最相关，优先抓）
   * 搜索引擎那条路对 X 已经基本失效（X 封爬虫），所以「谁在聊这个币」主要靠
   * 扫时间线。而全局 KOL 池是「历史上赚过钱的人」，跟当下这个盘没有必然关系。
   * token_holders 每行自带 twitter_username，是白捡的、且与本币直接相关的
   * 名单 —— 优先级排在全局池前面。 */
  const holderHandles = X.handlesFromHolders(holders);
  const holderTls = [];
  if (holderHandles.length) {
    const picked = holderHandles.slice(0, 12).map((e) => e.handle);
    yield step('x3b', `持有人里有 ${holderHandles.length} 个绑定了 X（${picked.slice(0, 3).map((h) => '@' + h).join('、')}…），按持仓优先抓前 ${picked.length} 个`, 'ok');
    let got = 0;
    for (const h of picked) {
      const tl = await X.timeline(h);        // 非阻塞：拿不到就排队，不干等闸门
      if (tl.length) { holderTls.push(tl); got++; } else X.requestWarm(h);
    }
    yield step('x3c', `持有人时间线 ${got}/${picked.length} 可读${got < picked.length ? '，其余已排进预热队列' : ''}`,
      got ? 'ok' : 'fail');
  }

  /* ④ 全局 KOL 名单（补充） */
  const scan = await X.scanMentions(header.address, header.symbol, header.name,
    { extraTimelines: [projectTl, ...holderTls] });
  const winH = Math.round(scan.window / 3600);
  const kolN = scan.hits.filter((m) => m.kol).length;
  const hardN = scan.hits.filter((m) => ['ca', 'cashtag'].includes(m.match)).length;
  yield step('x4', `KOL 名单补扫：${scan.covered}/${scan.total} 个时间线已缓存 · ${winH}h 窗口内 ${scan.hits.length} 条（硬凭据 ${hardN}，KOL ${kolN}）${scan.historical.length ? `，另有 ${scan.historical.length} 条超窗归档` : ''}`,
    scan.hits.length ? 'ok' : 'fail');

  /* ⑤ Web2 外链 */
  const poolTweets = (sourceTweet ? [sourceTweet] : [])
    .concat(projectTl.slice(0, 20), scan.hits, hits, searchRes.historical || []);
  const w2 = await W2.collect(poolTweets);
  yield step('x5', w2.total
    ? `Web2 叙事源 ${w2.total} 个：${w2.summary.slice(0, 3).map((p) => `${p.platform}×${p.count}`).join('、')}`
    : '推文外链里没有 Web2 叙事源', w2.total ? 'ok' : 'fail');

  const texts = [sourceTweet?.text, ...(project?.latest || []).map((t) => t.text),
    ...scan.hits.slice(0, 40).map((m) => m.text), ...hits.slice(0, 20).map((t) => t.text),
    header.name, header.symbol].filter(Boolean);
  const r = S.xNarrative({ project, scan, searchRes, web2Res: w2, symbol: header.symbol,
    name: header.name, sourceTweet, narratives: X.classifyNarrative(texts) });
  results.push(r);
  yield step('s_x', `叙事 ${r.score} 分 · ${r.verdict}`, 'ok');
  yield ['card', { type: 'x_narrative', data: r }];
}

/* ══════════ 喂给 AI 的精简视图 ══════════ */
/** 留判定和信号，去掉大数组（K 线、持有人明细等）。 */
export const compactSkill = (r) => ({
  技能: r.title, 分数: r.score, 结论: r.verdict,
  指标: (r.metrics || []).slice(0, 8).map((m) => ({ 项: m.label, 值: m.value })),
  信号: (r.signals || []).slice(0, 12).map((g) => ({ 级别: g.level, 内容: g.text, 补充: g.detail }))
});

export function compactContext(header, results, comp, catalystR = null) {
  const a = header.alpha || {};
  return {
    代币: { 符号: header.symbol, 名称: header.name, 市值: header.market_cap,
      流动性: header.liquidity, 持有人: header.holder_count,
      开盘距今小时: Math.round((header.age_seconds || 0) / 360) / 10,
      涨跌: header.changes, 成交额: header.volume, 买卖笔数: header.txs },
    BinanceAlpha: a.on_alpha
      ? { 已上: true, 上线距今小时: Math.round((a.listed_ago || 0) / 36) / 100,
          官方HOT: a.hot_tag, 已上主站现货: a.listing_cex, 积分倍数: a.mul_point,
          已下架: !!(a.offsell || a.offline) }
      : { 已上: false },
    综合: { 分数: comp.score, 评级: comp.grade, 建议: comp.action,
      催化剂调整: comp.catalyst_adj || 0, 红色警报数: comp.bad_count, 黄色提示数: comp.warn_count },
    各项: (catalystR ? [catalystR] : []).concat(results).map(compactSkill)
  };
}

/* ══════════ 结论生成（人话）══════════ */
const ageText = (sec) => !sec ? '未知'
  : sec < 3600 ? `${Math.floor(sec / 60)} 分钟`
  : sec < 86400 ? `${(sec / 3600).toFixed(1)} 小时` : `${(sec / 86400).toFixed(1)} 天`;
const ageTextEn = (sec) => !sec ? 'unknown'
  : sec < 3600 ? `${Math.floor(sec / 60)}m` : sec < 86400 ? `${(sec / 3600).toFixed(1)}h`
  : `${(sec / 86400).toFixed(1)}d`;
const signed = (x, d = 1) => `${x >= 0 ? '+' : ''}${x.toFixed(d)}`;

export function narrate(header, results, comp, catalystR = null, lang = 'zh') {
  if (lang === 'en') return narrateEn(header, results, comp, catalystR);
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  const L = [];
  L.push(`## ${header.symbol} · 综合 ${comp.score} 分（${comp.grade}）\n`);
  L.push(`> **${comp.action}**　—— ${comp.bad_count} 条红色警报 / ${comp.warn_count} 条黄色提示\n`);

  const a = header.alpha || {};
  if (a.on_alpha) {
    const hrs = (a.listed_ago || 0) / 3600;
    L.push(`**⚡ 催化剂**：${agoText(hrs)}上了 **Binance Alpha**${a.hot_tag ? '，带官方 HOT 标记' : ''}${a.listing_cex ? '，且已上主站现货' : ''}。综合分已按此加 ${signed(comp.catalyst_adj || 0)}。\n`);
  }
  L.push(`**盘面**：市值 ${usd(header.market_cap)}，池子 ${usd(header.liquidity)}，持有人 ${num(header.holder_count)}，开盘 ${ageText(header.age_seconds)}。1h 涨跌 ${signed(header.changes['1h'] * 100)}%，1h 成交 ${usd(header.volume['1h'])}（买 ${header.txs.buys_1h} / 卖 ${header.txs.sells_1h}）。\n`);

  L.push('**逐项结论**\n');
  if (catalystR) L.push(`- **${catalystR.title} ${catalystR.score} 分** —— ${catalystR.verdict}`);
  for (const sid of ['ca_audit', 'early_buyers', 'smart_money', 'kline', 'x_narrative']) {
    const r = by[sid];
    if (r) L.push(`- **${r.title} ${r.score} 分** —— ${r.verdict}`);
  }
  L.push('');

  const allr = (catalystR ? [catalystR] : []).concat(results);
  const pick = (lv) => allr.flatMap((r) => r.signals.filter((g) => g.level === lv));
  const reds = pick('bad');
  if (reds.length) {
    L.push('**必须知道的风险**\n');
    for (const g of reds.slice(0, 6)) L.push(`- 🔴 ${g.text}${g.detail ? `（${g.detail}）` : ''}`);
    L.push('');
  }
  const goods = pick('good');
  if (goods.length) {
    L.push('**加分项**\n');
    for (const g of goods.slice(0, 5)) L.push(`- 🟢 ${g.text}`);
    L.push('');
  }
  L.push('---');
  L.push('*规则引擎输出，只做信息聚合，不构成投资建议。数据源：公开行情接口 + X 公开时间线。*');
  return L.join('\n');
}

/**
 * 英文结论。刻意在源头生成，而不是让前端去翻 —— markdown 的 **加粗**
 * 会把句子拆成多个文本节点，DOM 层翻译只能逐块匹配，长句必然拼不回去。
 */
export function narrateEn(header, results, comp, catalystR = null) {
  const GRADE = { 优秀: 'Excellent', 良好: 'Good', 中性: 'Neutral', 偏弱: 'Weak', 高危: 'Critical' };
  const ACTION = { 值得重点关注: 'Worth close attention', 可小仓位试单: 'Small position OK',
    '观察为主，等待更明确信号': 'Watch only — wait for a clearer signal',
    '风险偏高，非博弈型选手勿碰': 'High risk — avoid unless you trade PvP', 建议规避: 'Avoid' };
  const SHORT = { ca_audit: 'Contract audit', early_buyers: 'Early buyers',
    smart_money: 'Smart money', kline: 'Price action', x_narrative: 'X narrative',
    catalyst: 'Catalyst' };
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  const L = [`## ${header.symbol} · Composite ${comp.score} (${GRADE[comp.grade] || comp.grade})\n`];
  L.push(`> **${ACTION[comp.action] || comp.action}**　— ${comp.bad_count} critical / ${comp.warn_count} warnings\n`);

  const a = header.alpha || {};
  if (a.on_alpha) {
    const h = (a.listed_ago || 0) / 3600;
    const when = h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago`
      : h < 48 ? `${h.toFixed(1)} h ago` : `${(h / 24).toFixed(1)} d ago`;
    L.push(`**⚡ Catalyst**: listed on **Binance Alpha** ${when}${a.hot_tag ? ', with the official HOT flag' : ''}${a.listing_cex ? ', and already on spot' : ''}. Composite already adjusted by ${signed(comp.catalyst_adj || 0)}.\n`);
  }
  L.push(`**Market**: ${usd(header.market_cap)} mcap, ${usd(header.liquidity)} pool, ${num(header.holder_count)} holders, ${ageTextEn(header.age_seconds)} old. 1h ${signed(header.changes['1h'] * 100)}%, 1h volume ${usd(header.volume['1h'])} (${header.txs.buys_1h} buys / ${header.txs.sells_1h} sells).\n`);

  L.push('**Per-skill findings**\n');
  if (catalystR) L.push(`- **${SHORT.catalyst} ${catalystR.score}** — ${catalystR.verdict}`);
  for (const sid of ['ca_audit', 'early_buyers', 'smart_money', 'kline', 'x_narrative']) {
    const r = by[sid];
    if (r) L.push(`- **${SHORT[sid] || r.title} ${r.score}** — ${r.verdict}`);
  }
  L.push('');
  const allr = (catalystR ? [catalystR] : []).concat(results);
  const reds = allr.flatMap((r) => r.signals.filter((g) => g.level === 'bad'));
  if (reds.length) {
    L.push('**Risks you must know**\n');
    for (const g of reds.slice(0, 6)) L.push(`- 🔴 ${g.text}${g.detail ? `（${g.detail}）` : ''}`);
    L.push('');
  }
  L.push('---');
  L.push('*Rule-engine output — information aggregation only, not investment advice.*');
  return L.join('\n');
}

const ICON = { good: '🟢', warn: '🟡', bad: '🔴', info: '⚪️' };

export function narrateFocused(header, results) {
  if (!results.length) return '没跑出结果，换个 CA 试试。';
  const L = [`### ${header.symbol} · ${results[0].title}\n`];
  for (const r of results) {
    L.push(`**${r.title}：${r.score} 分 —— ${r.verdict}**\n`);
    for (const g of r.signals.slice(0, 8))
      L.push(`- ${ICON[g.level]} ${g.text}${g.detail ? `　_${g.detail}_` : ''}`);
    L.push('');
  }
  return L.join('\n');
}

/* ══════════ 其它意图 ══════════ */
export async function* showTrending(timeframe = '1h') {
  yield step('t', `拉取 BSC ${timeframe} 热门榜…`);
  const rows = await G.trending(timeframe, 40, CHAIN);
  yield step('t', `取回 ${rows.length} 个代币，正在做快速风险打标…`, 'ok');

  const alphas = await Promise.all(rows.map((r) => safe(() => BA.lookup(r.address))));
  const scored = rows.map((r, i) => {
    const flags = [];
    if (r.is_honeypot) flags.push(['bad', '蜜罐']);
    if (f(r.top_10_holder_rate) > 0.4) flags.push(['bad', '前十控盘']);
    if (f(r.rug_ratio) > 0.2) flags.push(['bad', 'Dev有rug史']);
    if (r.twitter_change_flag) flags.push(['warn', '推特改名']);
    if (f(r.bundler_rate) > 0.2) flags.push(['warn', '捆绑开盘']);
    const al = alphas[i];
    if (al) {
      const hrs = (al.listed_ago ?? 1e9) / 3600;
      flags.unshift(hrs < 24 ? ['good', `Alpha 新上 ${Math.max(1, Math.round(hrs))}h`]
        : al.listing_cex ? ['good', '已上主站'] : ['good', 'Alpha']);
    }
    const smart = Math.round(f(r.smart_degen_count));
    if (smart >= 5) flags.push(['good', `聪明钱${smart}`]);
    if (Math.round(f(r.renowned_count)) >= 20) flags.push(['good', `知名钱包${Math.round(f(r.renowned_count))}`]);
    if ((f(r.max_tax) || Math.max(f(r.buy_tax), f(r.sell_tax))) > 0.05) flags.push(['warn', '高税']);
    return { address: r.address, symbol: r.symbol, name: r.name, logo: r.logo,
      market_cap: f(r.market_cap), liquidity: f(r.liquidity), volume: f(r.volume),
      change: f(r.price_change_percent), holder_count: Math.round(f(r.holder_count)),
      swaps: Math.round(f(r.swaps)),
      age: f(r.open_timestamp) || f(r.creation_timestamp),
      launchpad: r.launchpad_platform || '', smart, top10: f(r.top_10_holder_rate), flags,
      ath: f(r.history_highest_market_cap), alpha: !!al,
      alpha_hours: al ? (al.listed_ago || 0) / 3600 : null };
  });

  yield ['card', { type: 'trending', data: { rows: scored, timeframe } }];

  const clean = scored.filter((s) => !s.flags.some(([lv]) => lv === 'bad') && s.smart >= 3)
    .sort((a, b) => b.smart - a.smart);
  if (clean.length) {
    const txt = [`**${timeframe} 榜里我会先看这几个**（无红色风险 + 有聪明钱进场）：\n`];
    for (const s of clean.slice(0, 5))
      txt.push(`- **${s.symbol}** · 市值 ${usd(s.market_cap)} · 聪明钱 ${s.smart} 个 · 前十 ${pct(s.top10, 0)}`);
    txt.push('\n点任意一行展开全量分析。');
    yield ['text', { chunk: txt.join('\n') }];
  } else {
    yield ['text', { chunk: '这一档里没有「无红色风险 + 聪明钱≥3」的标的，说明当前是纯 PVP 环境，建议空仓等下一波。' }];
  }
}

/** 近 N 小时新上 Binance Alpha 的 BSC 代币。上所是最强催化剂，这是最有价值的扫盘入口。 */
export async function* showAlpha(hours = 72) {
  yield step('a1', '拉取 Binance Alpha 全量名单…');
  const st = await BA.status();
  yield step('a1', `Alpha 名单 ${st.total} 个（BSC ${st.bsc} 个），缓存 ${st.age} 秒前`, 'ok');
  const rows = await BA.recent(hours);
  yield step('a2', `近 ${hours}h 新上 ${rows.length} 个`, rows.length ? 'ok' : 'fail');
  if (!rows.length) {
    yield ['text', { chunk: `近 ${hours} 小时没有新上 Alpha 的 BSC 代币。\n\n可以把窗口放宽，比如「Alpha 新上 168 小时」。` }];
    return;
  }
  // 补一份链上视角，Alpha 名单本身不含前十占比这类风控字段
  const stats = await Promise.all(rows.map((r) => safe(() => G.tokenStat(r.address, CHAIN))));
  const enriched = rows.map((r, i) => ({ ...r,
    top10: f((stats[i] || {}).top_10_holder_rate),
    chain_holders: Math.round(f((stats[i] || {}).holder_count)) }));

  yield ['card', { type: 'alpha_list', data: { rows: enriched, hours, status: st } }];
  const fresh = enriched.filter((r) => r.listed_ago < 86400);
  const L = [`近 ${hours} 小时有 **${enriched.length} 个** BSC 代币上了 Binance Alpha`
    + (fresh.length ? `，其中 **${fresh.length} 个在 24 小时内**。\n` : '。\n'), ''];
  for (const r of enriched.slice(0, 6)) {
    const h = r.listed_ago / 3600;
    L.push(`- **${r.symbol}** · ${agoText(h)}上线 · 市值 ${usd(r.market_cap)} · 24h 量 ${usd(r.volume_24h)}${r.hot_tag ? ' · 官方 HOT' : ''}${r.top10 ? ` · 前十 ${pct(r.top10, 0)}` : ''}`);
  }
  L.push('', '点任意一行展开全量分析。');
  yield ['text', { chunk: L.join('\n') }];
}

export async function* showSmartRank(period = '7d') {
  yield step('sm', `拉取 BSC 聪明钱钱包榜（${period}）…`);
  const rows = await G.smartMoneyRank(period, 'smart_degen', 30, CHAIN);
  yield step('sm', `取回 ${rows.length} 个钱包`, 'ok');
  const out = rows.map((r) => ({
    address: r.address, avatar: r.avatar || '',
    twitter: r.twitter_username || r.twitter_name || '',
    pnl: f(r['pnl_' + period]),
    profit: f(r['realized_profit_' + period] || r['profit_' + period]),
    winrate: f(r['winrate_' + period]),
    buy: Math.round(f(r['buy_' + period])), sell: Math.round(f(r['sell_' + period])),
    balance: f(r.eth_balance || r.sol_balance || r.arc_balance),
    tags: r.tags || [], last_active: f(r.last_active_timestamp) }));
  yield ['card', { type: 'smart_rank', data: { rows: out, period } }];
  yield ['text', { chunk: '贴任意一个地址给我，我可以拉它的持仓和盈亏画像。' }];
}

export async function* analyzeWallet(address) {
  yield step('w', `拉取钱包 ${address.slice(0, 8)}…${address.slice(-6)} 的盈亏画像`);
  const [s7r, s30r, hr] = await Promise.all([
    safe(() => G.walletStat(address, '7d', CHAIN)),
    safe(() => G.walletStat(address, '30d', CHAIN)),
    safe(() => G.walletHoldings(address, 30, CHAIN))]);
  const s7 = s7r || {}, s30 = s30r || {}, holdings = hr || [];
  if (!s7r && !s30r) {
    yield step('w', '查不到这个地址的交易记录', 'fail');
    yield ['text', { chunk: '这个地址在 BSC 上没有可用的交易画像，也可能它其实是个代币合约但上游还没收录。' }];
    return;
  }
  // 注意：walletStat 的周期字段（pnl/胜率/持仓周期/盈亏分布）实测**全是 0**，
  // 所以「7 天 PnL」这类只能从盈利榜的行里拿 —— 见 wallet.js。
  const prof = await WP.profile(address, CHAIN);
  const skill = walletSkill(prof);
  const tags = prof.tags;
  const twHandle = prof.twitter.handle || s7.twitter_username || '';
  yield step('w', `拿到画像${prof.platform.length ? '，终端 ' + prof.platform.join('/') : ''}${prof.identity.length ? '，身份 ' + prof.identity.join('/') : ''}${twHandle ? '，绑定 @' + twHandle : ''}`, 'ok');
  const per7 = prof.periods['7d'];
  if (per7)
    yield step('wp', `7d 收益 ${signed(per7.pnl * 100, 0)}% · 胜率 ${(per7.winrate * 100).toFixed(0)}% · 买${per7.buy}/卖${per7.sell} · 均持仓 ${(per7.avg_holding_period / 3600).toFixed(1)}h`, 'ok');
  else
    yield step('wp', '该地址不在盈利榜索引里，只有终身口径数据', 'fail');
  yield step('wsk', `钱包评分 ${skill.score} 分 · ${skill.verdict}${skill.style.length ? `（打法：${skill.style.join(' · ')}）` : ''}`, 'ok');

  let profile = null;
  if (twHandle) {
    yield step('wx', `该钱包绑定了 X 账号 @${twHandle}，拉时间线`);
    profile = await safe(() => X.profile(twHandle));
    yield step('wx', profile ? `@${twHandle} · ${num(profile.followers)} 粉丝`
      : `@${twHandle} 时间线读不到（未开放嵌入或正在限流冷却）`, profile ? 'ok' : 'fail');
  }

  yield ['card', { type: 'wallet', data: { address, d7: s7, d30: s30,
    holdings: holdings.slice(0, 20), tags,
    twitter: { handle: twHandle, name: s7.twitter_name || s30.twitter_name || '',
      fans: f(s7.twitter_fans_num), avatar: s7.avatar || '' },
    profile, fund_from: s7.fund_from || s30.fund_from || '',
    balance: f(s7.balance || s30.balance), holdings_note: !holdings.length,
    chips: { tier: prof.tier, platform: prof.platform, identity: prof.identity,
      risk: prof.risk, periods: prof.periods, style: skill.style,
      score: skill.score, grade: skill.grade } } }];
  yield ['card', { type: 'skill', data: skill }];

  const L = [`**${address.slice(0, 6)}…${address.slice(-4)}**${tags.length ? '　`' + tags.join('` `') + '`' : ''}`, ''];
  L.push(`**钱包评分 ${skill.score} 分（${skill.grade}）** —— ${skill.verdict}`);
  if (skill.style.length) L.push(`打法：**${skill.style.join(' · ')}**`);
  L.push('');
  if (per7)
    L.push(`7 天 收益 ${signed(per7.pnl * 100)}%、胜率 ${(per7.winrate * 100).toFixed(0)}%、买 ${per7.buy} 卖 ${per7.sell}、平均持仓 ${(per7.avg_holding_period / 3600).toFixed(1)} 小时。`);
  else
    L.push('*该地址不在盈利榜索引里，上游单钱包接口不返回周期数据，所以没有胜率/持仓周期，只能按累计口径看。*');
  L.push(`累计已实现盈利 ${usd(prof.lifetime.realized_profit)}，累计成交额 ${usd(prof.lifetime.total_volume)}，当前余额 ${prof.lifetime.balance.toFixed(2)} BNB。`);
  if (prof.platform.length)
    L.push(`交易终端：**${prof.platform.join(' / ')}**（只说明在哪儿下单，不代表水平）`);
  if (s7.fund_from) L.push(`初始资金来源：**${s7.fund_from}**。`);
  if (twHandle) L.push(`绑定 X：[@${twHandle}](https://x.com/${twHandle})${s7.twitter_fans_num ? `（${num(s7.twitter_fans_num)} 粉丝）` : ''}`);
  if (!holdings.length)
    L.push('', '*持仓明细需要上游登录态，未登录时该接口返回空 —— 想看持仓请直接开上游网页版。*');
  L.push('', '把具体的 CA 发我，可以看这个地址在那个盘里的进出。');
  yield ['text', { chunk: L.join('\n') }];
}

const MAKER_TOKEN_TAG = { top_holder: '大户', transfer_in: '转入建仓',
  bundler: '捆绑钱包', sniper: '狙击手', whale: '巨鲸', transfer_out: '转出',
  fomo: '追高买入', smart_degen: '聪明钱' };

/** 两个地址一起贴：看某个钱包在某个盘里的进出。
 * 哪个是币不靠地址长相判断（两者都是 20 字节），而是查一次代币信息。 */
export async function* analyzeWalletInToken(addrs) {
  yield step('wt', '两个地址，先判断哪个是代币');
  let ca = null, caInfo = {}, wallet = null;
  for (const a of addrs) {
    const info = (await safe(() => G.tokenInfo(a, CHAIN))) || {};
    if (info.symbol && !ca) { ca = a; caInfo = info; } else wallet = a;
  }
  if (!ca || !wallet) {
    yield step('wt', '这两个地址里没有识别出代币合约', 'fail');
    yield ['text', { chunk: '这两个地址我都当不成代币合约。想看某个钱包在某个盘里的进出，请一次给我 **一个代币 CA + 一个钱包地址**。' }];
    return;
  }
  yield step('wt', `代币 ${caInfo.symbol} · 钱包 ${wallet.slice(0, 8)}…${wallet.slice(-6)}`, 'ok');

  yield step('wt2', '拉持仓明细 / 前排名次 / 该地址的成交流水');
  const [holders, trades_, tb] = await Promise.all([
    safe(() => G.tokenHolders(ca, 100, CHAIN)), safe(() => G.trades(ca, 100, wallet, CHAIN)),
    safe(() => G.topBuyers(ca, CHAIN))]);
  const hs = holders || [], tr = trades_ || [], hi = (tb || {}).holderInfo || [];
  const low = wallet.toLowerCase();
  const r = hs.find((h) => (h.address || '').toLowerCase() === low) || null;
  const rank = hi.findIndex((x) => (x.wallet_address || '').toLowerCase() === low) + 1;
  const buys = tr.filter((t) => t.event === 'buy');
  const sells = tr.filter((t) => t.event === 'sell');
  yield step('wt2', `成交流水 ${tr.length} 条（买 ${buys.length} / 卖 ${sells.length}）${r && r.wallet_tag_v2 ? `，Top100 持有人第 ${r.wallet_tag_v2} 位` : ''}`,
    (tr.length || r) ? 'ok' : 'fail');

  if (!r && !tr.length) {
    yield ['text', { chunk: `没查到 \`${wallet.slice(0, 8)}…${wallet.slice(-6)}\` 在 **${caInfo.symbol}** 上的任何记录 —— 它可能从没碰过这个盘，或者持仓已经掉出 Top100 且成交流水超出了上游的返回窗口。` }];
    return;
  }

  const row = r || {};
  const mtags = (row.maker_token_tags || []).map((t) => MAKER_TOKEN_TAG[t] || t);
  const wtags = (row.tags || []).filter((t) => t !== 'gmgn');
  const PLAT = { fomo: 'Fomo', axiom: 'Axiom', padre: 'Padre', gmgn: 'GMGN' };
  const platforms = (row.tags || []).filter((t) => PLAT[t]).map((t) => PLAT[t]);
  const custodial = ['Fomo', 'Axiom', 'Padre'].filter((x) => platforms.includes(x));
  const realized = f(row.realized_profit), unreal = f(row.unrealized_profit);
  const S = [], M = [];

  M.push(metric('已实现盈利', usd(realized), realized > 0 ? 'good' : 'bad'));
  M.push(metric('未实现盈亏', usd(unreal), unreal > 0 ? 'good' : 'neutral'));
  M.push(metric('总盈亏', usd(f(row.profit)), f(row.profit) > 0 ? 'good' : 'bad'));
  if (row.profit_change !== undefined && row.profit_change !== null)
    M.push(metric('收益率', `${f(row.profit_change) >= 0 ? '+' : ''}${(f(row.profit_change) * 100).toFixed(1)}%`,
      f(row.profit_change) > 0 ? 'good' : 'bad'));
  M.push(metric('当前持仓', pct(row.amount_percentage, 3)));
  M.push(metric('持仓市值', usd(row.usd_value)));
  M.push(metric('建仓成本', usd(row.cost)));
  M.push(metric('买 / 卖 笔数', `${Math.round(f(row.buy_tx_count_cur))} / ${Math.round(f(row.sell_tx_count_cur))}`));

  if (rank) S.push(sig('info', `前排第 ${rank} 名买入者`));
  if (row.wallet_tag_v2) S.push(sig('info', `Top100 持有人 ${row.wallet_tag_v2}`));
  if (mtags.length) S.push(sig('info', `该地址在这个盘上的标记：${mtags.join('、')}`));
  // 买入笔数 0 的正确读法：**这个地址上**没有买单，不等于这个人没买过。
  // 实测过一个案例：Fomo 里明明有 Buy 记录，链上这个地址却只有卖单 ——
  // 因为 Fomo / Axiom 这类托管式终端是账户级视图，真实买入发生在终端的
  // 执行地址上，再把币转给用户地址。地址级索引器恢复不了另一个地址上的交易。
  if (Math.round(f(row.buy_tx_count_cur)) === 0 && mtags.includes('转入建仓')) {
    S.push(sig('warn', '这个地址上没有买单，筹码是**转账进来的**',
      '不代表这个人没买过 —— 只代表买入不在这个地址上发生'));
    if (custodial.length)
      S.push(sig('warn', `该钱包用过 ${custodial.join('、')}（托管式终端）`,
        '这类终端在自己的执行地址上下单再把币转给你，所以链上只看得到转入。真实成本请以终端内的记录为准'));
    if (f(row.cost) > 0)
      S.push(sig('bad', '成本与收益率不可信',
        '没有买单就没有真实成交价，上游的 cost 是按转入时点估算的。实测过一例：估出来的成本比终端记录的实际投入低 32%，据此算的收益率会明显虚高'));
  }
  else if (!buys.length && sells.length)
    S.push(sig('warn', '流水里只有卖单，没有买单',
      '要么筹码是转入的，要么买入时间超出了上游流水的返回窗口'));
  if (realized > 0 && f(row.amount_percentage) > 0)
    S.push(sig('good', `已经落袋 ${usd(realized)}，且仍持有 ${pct(row.amount_percentage, 3)}`,
      '回本后留底仓，典型的顺风加仓/减仓打法'));
  if (wtags.length) S.push(sig('info', `钱包标签：${wtags.join('、')}`));

  yield ['card', { type: 'skill', data: { id: 'wallet_token',
    title: `${wallet.slice(0, 6)}…${wallet.slice(-4)} 在 ${caInfo.symbol} 上的进出`,
    score: null,
    verdict: mtags.includes('转入建仓') ? `转入建仓、已实现 ${usd(realized)}`
      : `已实现 ${usd(realized)}`,
    signals: S, metrics: M, data: {} } }];
  if (tr.length)
    yield ['card', { type: 'trades', data: { rows: tr.slice(0, 25), symbol: caInfo.symbol } }];

  const L = [`### \`${wallet.slice(0, 8)}…${wallet.slice(-6)}\` 在 **${caInfo.symbol}** 上的进出\n`];
  L.push(`已实现盈利 **${usd(realized)}**，未实现 ${usd(unreal)}，当前仍持 ${pct(row.amount_percentage, 3)}（市值 ${usd(row.usd_value)}）。`);
  L.push('');
  L.push(`链上抓到 **${tr.length} 条成交流水**：买 ${buys.length} 笔 / 卖 ${sells.length} 笔。`);
  if (!buys.length && mtags.includes('转入建仓')) {
    L.push('');
    L.push('> ⚠️ **这个地址上没有买单** —— `maker_token_tags` 标着 `transfer_in`，筹码是转进来的。**这不代表这个人没买过**，只代表买入不在这个地址上发生。'
      + (custodial.length ? `\n>\n> 该钱包用过 **${custodial.join('、')}** 这类托管式终端 —— 它们在自己的执行地址上下单、再把币转给你，所以链上只看得到转入。` : ''));
    L.push('>');
    L.push('> 因此 **`cost` 和收益率都不可信**：没有买单就没有真实成交价，上游只能按转入时点估。实测过一例，估出来的成本比终端里记录的实际投入低 32%，据此算的收益率会明显虚高 —— 要核对真实成本，请以你下单的那个终端里的记录为准。');
  }
  if (mtags.length) { L.push(''); L.push(`盘上标记：**${mtags.join('、')}**`); }
  yield ['text', { chunk: L.join('\n') }];
}

export async function* analyzeX(handle) {
  yield step('x', `拉取 @${handle} 的公开时间线…`);
  const prof = await safe(() => X.profile(handle));
  if (!prof) {
    yield step('x', `拉不到 @${handle}（私密号/不存在/被限流）`, 'fail');
    yield ['text', { chunk: `拿不到 @${handle} 的公开时间线。免 key 通道只能读公开账号。` }];
    return;
  }
  const tl = await X.timeline(handle);
  yield step('x', `${num(prof.followers)} 粉丝 · 最近 ${tl.length} 条推文`, 'ok');

  const cas = {};
  const push = (k, t) => { (cas[k] = cas[k] || []).push(t); };
  for (const t of tl) {
    for (const m of all(t.text, ADDR_RE)) push(m.toLowerCase(), t);
    for (const m of all(t.text, SYMBOL_RE)) push('$' + m.toUpperCase(), t);
  }
  const narratives = X.classifyNarrative(tl.slice(0, 50).map((t) => t.text));
  yield ['card', { type: 'x_profile', data: { profile: prof, tweets: tl.slice(0, 15),
    mentioned: Object.entries(cas).sort((a, b) => b[1].length - a[1].length).slice(0, 12)
      .map(([key, v]) => ({ key, count: v.length,
        engagement: v.reduce((s, x) => s + x.likes + x.retweets * 2, 0) })),
    narratives } }];
  yield ['text', { chunk: `@${prof.handle}（${num(prof.followers)} 粉丝）近 7 天发 ${prof.posts_7d} 条，平均互动 ${num(prof.avg_engagement)}。时间线里提到 ${Object.keys(cas).length} 个代币标的。\n\n叙事偏好：${narratives.map((n) => n.label).join(' / ') || '未识别'}` }];
}

export async function* answerChat(question) {
  const ctx = getContext();
  if (!ctx) {
    yield ['text', { chunk: '我这边没有可追问的上下文了。先发一个 CA 让我分析，之后就可以直接问「为什么这么打分」「前排到底谁在卖」这类问题。' }];
    return;
  }
  yield step('chat', '基于上一次分析的数据回答追问');
  const gen = AI?.answerFollowup?.(question, ctx);
  if (!gen) {
    yield step('chat', '追问需要配置 AI 接口', 'fail');
    yield ['text', { chunk: '追问功能要接 AI 才能用 —— 在左侧栏「设置」里填 API Key。\n\n不配也能用，只是得靠关键词查询：`0x… 前排跑了没` / `0x… 聪明钱` / `0x… 叙事热度`。' }];
    return;
  }
  let got = false;
  try { for await (const piece of gen) { got = true; yield ['text', { chunk: piece }]; } }
  catch { /* AI 中断走下面的兜底提示 */ }
  yield step('chat', got ? '已回答' : 'AI 无输出', got ? 'ok' : 'fail');
  if (!got) yield ['text', { chunk: 'AI 没有返回内容，检查一下设置里的接口配置。' }];
}

export const HELP_TEXT = `我是接在公开链上数据上的链上分析 Agent，只跑 **BSC**。

**直接发这些东西给我**
- \`0x…\` 合约地址 → 五项技能全跑一遍，出综合分
- \`0x…\` 钱包地址 → 盈亏画像 + 持仓
- \`$SYMBOL\` → 在热门榜里找同名币
- \`@handle\` 或 x.com 链接 → 账号叙事画像
- 「热门 / 1h 榜 / 现在什么值得看」→ 榜单 + 快速打标
- 「聪明钱榜」→ BSC 盈利钱包排行

**想只看某一项，加个关键词就行**
> \`0x… 前排跑了没\` · \`0x… 看下K线\` · \`0x… 聪明钱\` · \`0x… 安全吗\` · \`0x… 叙事热度\`
`;

export const UNKNOWN_TEXT = `没太理解「%s」。

我认得的输入：合约地址 \`0x…\`、钱包地址、\`$SYMBOL\`、\`@推特号\`，
或者直接说「热门」「Alpha 新上」「聪明钱榜」。发 \`帮助\` 看完整用法。

*想用自然语言随便问，可以在左侧栏「设置」里接一个 AI 接口 —— 接了之后
意图理解、结论撰写、追问都会走 AI，但打分永远还是规则引擎算的。*
`;
