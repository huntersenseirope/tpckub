/* X（推特）数据层 —— 对应 x_social.py，免 API Key。
 *
 * 两条公开通道，都是官方给第三方做嵌入用的端点，无需鉴权：
 *   1. syndication.twitter.com/srv/timeline-profile/screen-name/{handle}
 *      → 内嵌 __NEXT_DATA__ 的 HTML，含该账号最近 ~100 条推文与互动数。
 *        按 IP 严格限流，密集并发直接 429 一片 → 令牌桶 + 持久化缓存 + 后台预热。
 *   2. cdn.syndication.twimg.com/tweet-result?id={id}
 *      → 单条推文详情，限流宽松得多，水化走独立松闸门可以并发。
 *
 * KOL 名单不靠拍脑袋列名人：上游钱包榜 tag=kol|renowned|smart_degen 带每个钱包
 * 绑定的 X 账号，这些是链上实盘验证过的打狗 KOL，按已实现盈利排序。
 *
 * 与 Python 版的差异：线程 → 异步任务；磁盘 .cache/ → store（chrome.storage.local）。
 * 行为契约（TTL、窗口、闸门参数、匹配规则）保持一字不差。
 */
import { Gate, sleep, now, netFetch } from './util.js';
import { store } from './store.js';
import { smartMoneyRank } from './chain.js';

const TIMELINE_TTL = 30 * 60;      // 时间线缓存多久算新鲜
const STALE_OK = 12 * 3600;        // 超过这个岁数就不再拿来用
const MIN_INTERVAL = 4.0;          // timeline 端点两次请求最小间隔（秒）
const COOLDOWN_ON_429 = 180.0;
const POOL_TTL = 6 * 3600;
export const WARM_LIMIT = 140;
// 热点提及有效期。meme 盘节奏快，超过这个窗口的讨论只归档不计分。
export const MENTION_WINDOW = 24 * 3600;
export const HOT_WINDOW = 6 * 3600;
const DISCOVERED_SLOTS = 20;

const TL_BASE = 'https://syndication.twitter.com/srv/timeline-profile/screen-name/';
const TWEET_BASE = 'https://cdn.syndication.twimg.com/tweet-result';

export const gate = new Gate(MIN_INTERVAL, COOLDOWN_ON_429, 'timeline');
export const tweetGate = new Gate(0.12, 60, 'tweet');   // 松：只防雪崩，不防限流

// 后台预热会一直占着 timeline 闸门，前台如果也 wait 就会被饿死。
// 前台一律非阻塞取闸门，取不到就把 handle 丢进优先队列让预热任务下一轮先抓。
const priorityQ = [];
export function requestWarm(handle) {
  const h = resolveHandle(handle);
  if (h && !priorityQ.includes(h)) priorityQ.push(h);
}
const takePriority = () => priorityQ.splice(0, priorityQ.length);

/* ── 缓存 ── */
const mem = new Map();
const ckey = (h) => 'x:tl:' + h.toLowerCase().replace(/[^a-z0-9_]/g, '_');

async function cacheRead(handle) {
  const k = handle.toLowerCase();
  if (mem.has(k)) return mem.get(k);
  const doc = await store.get(ckey(handle));
  if (doc) mem.set(k, doc);
  return doc;
}
async function cacheWrite(handle, tweets, ok = true) {
  const doc = { handle, fetched_at: now(), ok, tweets };
  mem.set(handle.toLowerCase(), doc);
  await store.set(ckey(handle), doc);
  return doc;
}
export async function cacheAge(handle) {
  const doc = await cacheRead(handle);
  return doc ? now() - (doc.fetched_at || 0) : null;
}

/* ── HTTP ── */
async function fetchText(url, timeout = 15000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await netFetch(url, { signal: ac.signal, headers: {
      accept: 'text/html,application/json,*/*', referer: 'https://platform.twitter.com/' } });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return await r.text();
  } finally { clearTimeout(timer); }
}

/* ── 链接解析 ── */
const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const SKIP_PATHS = new Set(['i', 'search', 'hashtag', 'home', 'explore', 'intent', 'share', 'compose']);

export function resolveHandle(x) {
  if (!x) return null;
  let s = String(x).trim();
  if (s.startsWith('@')) s = s.slice(1);
  if (!s.includes('/') && HANDLE_RE.test(s)) return s;
  const m = /(?:twitter\.com|x\.com)\/([^/?#]+)/i.exec(s);
  if (!m) return null;
  let h;
  try { h = decodeURIComponent(m[1]); } catch { return null; }
  if (SKIP_PATHS.has(h.toLowerCase()) || !HANDLE_RE.test(h)) return null;
  return h;
}
export function resolveStatusId(url) {
  const m = /\/status(?:es)?\/(\d+)/.exec(String(url || ''));
  return m ? m[1] : null;
}

/* ── 归一化 ── */
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

export function parseTs(s) {
  if (!s) return 0;
  s = String(s);
  let m = /^\w{3} (\w{3}) (\d{2}) (\d{2}):(\d{2}):(\d{2}) [+-]\d{4} (\d{4})/.exec(s);
  if (m) return Date.UTC(+m[6], MONTHS[m[1]] ?? 0, +m[2], +m[3], +m[4], +m[5]) / 1000;
  m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
  return 0;
}

/** 抽外链 —— Web2 叙事源就是从这里挖出来的（小红书 / 微博 / 抖音 / 新闻…） */
const outbound = (ents) => ((ents || {}).urls || [])
  .map((u) => u.expanded_url || u.url)
  .filter((ex) => ex && !ex.includes('twitter.com') && !ex.includes('x.com'));

function normTweet(t) {
  const user = t.user || {};
  const handle = user.screen_name;
  const id = t.id_str || String(t.id || '');
  return { id, text: t.full_text || t.text || '', created_at: t.created_at,
    ts: parseTs(t.created_at),
    likes: +(t.favorite_count || 0), retweets: +(t.retweet_count || 0),
    replies: +(t.reply_count || t.conversation_count || 0), quotes: +(t.quote_count || 0),
    lang: t.lang, handle, author: user.name, followers: +(user.followers_count || 0),
    verified: !!(user.is_blue_verified || user.verified),
    avatar: user.profile_image_url_https || '', links: outbound(t.entities),
    url: handle ? `https://x.com/${handle}/status/${id}` : null };
}

/* ── 拉取 ── */
const NEXT_DATA_RE = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/;

export async function refreshTimeline(handle, { force = false, wait = true, priority = 0 } = {}) {
  handle = resolveHandle(handle);
  if (!handle) return [];
  const doc = await cacheRead(handle);
  if (doc && !force && now() - (doc.fetched_at || 0) < TIMELINE_TTL) return doc.tweets || [];
  if (!await gate.acquire(wait, priority)) {
    requestWarm(handle);                 // 排到预热任务的插队位，下一轮优先抓
    return (doc || {}).tweets || [];
  }

  let html;
  try {
    html = await fetchText(TL_BASE + encodeURIComponent(handle));
  } catch (e) {
    if (e.status === 429) gate.penalise();
    if (doc) return doc.tweets || [];
    await cacheWrite(handle, [], false);
    return [];
  }
  gate.succeed();

  let tweets = [];
  const m = NEXT_DATA_RE.exec(html);
  if (m) {
    try {
      const data = JSON.parse(m[1]);
      const entries = ((data.props || {}).pageProps || {}).timeline?.entries || [];
      for (const e of entries) {
        if (e.type !== 'tweet') continue;
        const tw = (e.content || {}).tweet;
        if (tw) tweets.push(normTweet(tw));
      }
    } catch { tweets = []; }
  }
  await cacheWrite(handle, tweets, !!tweets.length);
  return tweets;
}

/** 读时间线。默认非阻塞：缓存过期且闸门被占就用旧缓存 + 排队，绝不干等。 */
export async function timeline(handle, { allowNetwork = true, blocking = false } = {}) {
  handle = resolveHandle(handle);
  if (!handle) return [];
  const doc = await cacheRead(handle);
  const age = doc ? now() - (doc.fetched_at || 0) : null;
  if (doc && age !== null && age < TIMELINE_TTL) return doc.tweets || [];
  if (allowNetwork) {
    const fresh = await refreshTimeline(handle, { wait: blocking });
    if (fresh.length) return fresh;
  }
  if (doc && age !== null && age < STALE_OK) return doc.tweets || [];
  return [];
}

/** 单条推文水化。走松闸门，可以并发调用。 */
export async function singleTweet(statusId) {
  if (!statusId) return null;
  const key = 'tweet:' + statusId;
  const hit = mem.get(key);
  if (hit && now() - hit.fetched_at < 1800) return hit.tweet;
  if (!await tweetGate.acquire(true, 1)) return null;

  let doc;
  try {
    doc = JSON.parse(await fetchText(`${TWEET_BASE}?id=${encodeURIComponent(statusId)}&lang=en&token=a`));
  } catch (e) {
    if (e.status === 429) tweetGate.penalise();
    return null;
  }
  const user = doc.user || {}, ents = doc.entities || {};
  const out = { id: doc.id_str || String(statusId), text: doc.text || '',
    created_at: doc.created_at, ts: parseTs(doc.created_at),
    likes: +(doc.favorite_count || 0), retweets: +(doc.conversation_count || 0),
    replies: +(doc.conversation_count || 0), quotes: 0, lang: doc.lang,
    handle: user.screen_name, author: user.name, followers: +(user.followers_count || 0),
    verified: !!(user.is_blue_verified || user.verified),
    avatar: user.profile_image_url_https || '', links: outbound(ents),
    media: (ents.media || []).map((m) => m.expanded_url).filter(Boolean),
    url: `https://x.com/${user.screen_name || 'i'}/status/${statusId}` };
  mem.set(key, { fetched_at: now(), tweet: out });
  return out;
}

export async function profile(handle, opts = {}) {
  const tl = await timeline(handle, opts);
  if (!tl.length) return null;
  const t0 = now();
  const recent = tl.filter((t) => t.ts && t0 - t.ts < 7 * 86400);
  const eng = tl.slice(0, 30).map((t) => t.likes + t.retweets + t.replies + t.quotes);
  return { handle: tl[0].handle, name: tl[0].author, avatar: tl[0].avatar,
    followers: tl[0].followers, verified: tl[0].verified, posts_7d: recent.length,
    avg_engagement: eng.length ? Math.round(eng.reduce((a, b) => a + b, 0) / eng.length) : 0,
    cache_age: await cacheAge(handle), latest: tl.slice(0, 5), partial: false };
}

export function profileFromTweet(t) {
  if (!t || !t.handle) return null;
  return { handle: t.handle, name: t.author, avatar: t.avatar || '',
    followers: t.followers || 0, verified: !!t.verified, posts_7d: 0,
    avg_engagement: (t.likes || 0) + (t.retweets || 0),
    latest: [t], partial: true, cache_age: 0 };
}

/* ══════════ KOL 池：从链上盈利榜反推真实打狗 KOL ══════════ */
const DEFAULT_KOLS = ['cz_binance', 'heyibinance', 'binance', 'BNBCHAIN',
  'PancakeSwap', 'gmgnai', 'lookonchain'];

const POOL_KEY = 'x:pool', KOL_KEY = 'x:kols', DISC_KEY = 'x:discovered';
let poolCache = null, discCache = null, manualCache = null;

async function poolRead() {
  if (poolCache) return poolCache;
  poolCache = await store.get(POOL_KEY);
  return poolCache;
}

/** 拉链上盈利钱包榜里绑定了 X 的地址，按已实现盈利排序存成 KOL 池。 */
export async function refreshKolPool(force = false) {
  const doc = await poolRead();
  if (doc && !force && now() - (doc.fetched_at || 0) < POOL_TTL) return doc;

  const pool = {};
  const jobs = [];
  for (const tag of ['kol', 'renowned', 'smart_degen'])
    for (const period of ['1d', '7d', '30d'])
      jobs.push(smartMoneyRank(period, tag, 100).then((rows) => ({ tag, period, rows }))
        .catch(() => null));

  for (const job of await Promise.all(jobs)) {
    if (!job) continue;
    const { tag, period, rows } = job;
    for (const r of rows || []) {
      const h = resolveHandle((r.twitter_username || '').trim());
      if (!h) continue;
      const k = h.toLowerCase();
      const e = pool[k] || (pool[k] = { handle: h, name: r.twitter_name || h,
        avatar: r.avatar || '', tags: [], profit: 0, pnl: 0, wallet: r.address });
      if (!e.tags.includes(tag)) e.tags.push(tag);
      e.profit = Math.max(e.profit, +(r['realized_profit_' + period] || 0) || 0);
      e.pnl = Math.max(e.pnl, +(r['pnl_' + period] || 0) || 0);
    }
  }

  const kols = Object.values(pool).sort((a, b) => b.profit - a.profit);
  const out = { fetched_at: now(), kols };
  if (kols.length) { poolCache = out; await store.set(POOL_KEY, out); }
  return out;
}

export async function kolPool() { return ((await poolRead()) || {}).kols || []; }

export async function poolMeta(handle) {
  if (!handle) return null;
  const low = handle.toLowerCase();
  return (await kolPool()).find((k) => k.handle.toLowerCase() === low) || null;
}

/** 用户手工名单。 */
export async function loadKols() {
  if (manualCache) return manualCache;
  const data = await store.get(KOL_KEY);
  const handles = ((data || {}).handles || []).map(resolveHandle).filter(Boolean);
  manualCache = handles.length ? handles : [...DEFAULT_KOLS];
  return manualCache;
}
export async function saveKols(handles) {
  const clean = [];
  for (const h of handles) {
    const r = resolveHandle(h);
    if (r && !clean.includes(r)) clean.push(r);
  }
  manualCache = clean;
  await store.set(KOL_KEY, { handles: clean });
  return clean;
}

/**
 * 最终监控名单 = 手工名单 + 自动发现 + 链上盈利钱包榜池，按这个优先级。
 * 自动发现排在池子前面：那些人是实际在聊具体盘被抓到的，
 * 比「历史上赚过钱」更贴近当下热点。
 */
export async function activeKols(limit = WARM_LIMIT) {
  const out = [], seen = new Set();
  const push = (h) => {
    if (!h || seen.has(h.toLowerCase()) || out.length >= limit) return;
    seen.add(h.toLowerCase()); out.push(h);
  };
  for (const h of await loadKols()) push(h);
  for (const e of await discoveredKols(DISCOVERED_SLOTS)) push(e.handle);
  for (const k of await kolPool()) push(k.handle);
  return out;
}

export async function sourceOf(handle) {
  const low = (handle || '').toLowerCase();
  if ((await loadKols()).some((h) => h.toLowerCase() === low)) return 'manual';
  if ((await discoveredKols(DISCOVERED_SLOTS)).some((e) => e.handle.toLowerCase() === low))
    return 'discovered';
  return 'pool';
}

export async function kolStatus() {
  const manual = new Set((await loadKols()).map((h) => h.toLowerCase()));
  const list = await activeKols();
  const out = [];
  for (const h of list) {
    const doc = (await cacheRead(h)) || {};
    const tl = doc.tweets || [];
    const meta = (await poolMeta(h)) || {};
    out.push({ handle: h, manual: manual.has(h.toLowerCase()), source: await sourceOf(h),
      cached: !!doc.fetched_at, ok: !!doc.ok, count: tl.length,
      age: doc.fetched_at ? Math.round(now() - doc.fetched_at) : null,
      followers: tl.length ? tl[0].followers : 0,
      avatar: tl.length ? tl[0].avatar : (meta.avatar || ''),
      name: (tl.length ? tl[0].author : meta.name) || h,
      profit: meta.profit || 0, tags: meta.tags || [] });
  }
  const pool = await kolPool();
  return { kols: out, ready: out.filter((r) => r.ok).length, total: out.length,
    pool_size: pool.length, discovered_size: Object.keys(await discRead()).length,
    pool_age: Math.round(now() - (((await poolRead()) || {}).fetched_at || 0)),
    gate: gate.status(), tweet_gate: tweetGate.status() };
}

export async function kolFeed(limit = 40) {
  const rows = [];
  for (const h of await activeKols()) {
    const doc = await cacheRead(h);
    if (!doc) continue;
    const meta = await poolMeta(h);
    for (const t of (doc.tweets || []).slice(0, 12)) {
      const r = { ...t };
      if (meta) r.kol = { profit: meta.profit, tags: meta.tags };
      rows.push(r);
    }
  }
  rows.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return rows.slice(0, limit);
}

/* ══════════ 提及扫描（只读缓存，不阻塞）══════════ */
export const ADDR_RE = /0x[a-fA-F0-9]{40}/g;

// 裸符号必须配上这些上下文词才算数，否则「牛来」「utility」这种会把无关推文全捞进来
export const CONTEXT_WORDS = ['bsc', 'bnb', 'binance', '币安', 'ca:', '合约', 'contract',
  'pancake', 'four.meme', 'fourmeme', 'flap', 'gmgn', 'dexscreener', 'dextools',
  'meme', '土狗', '金狗', '打狗', '内盘', '外盘', '埋伏', '上车',
  '市值', 'mcap', 'market cap', 'presale', '貔貅', 'gem', 'ape', 'degen'];

// 太泛的符号，即使带语境词也不认裸匹配
const GENERIC_SYMBOLS = new Set(['bnb', 'bsc', 'eth', 'btc', 'sol', 'ca', 'dev', 'gm',
  'ai', 'meme', 'dog', 'cat', 'pepe', 'moon', 'pump', 'up', 'new', 'usd', 'usdt',
  'the', 'and', 'for', 'you', 'coin', 'token', 'test', 'buy', 'sell', 'hold', 'king',
  'queen', 'cash', 'gold', 'utility', 'value', 'power', 'money', 'life', 'love',
  'time', 'world', 'future', 'trump', 'elon', 'musk', 'baby', 'safe', 'star', 'fire',
  'green', 'red', '人生', '老子', '世界', '未来', '时间', '中国', '美国', '自由',
  '梦想', '生活', '牛市', '熊市', '行情', '价格', '交易', '赚钱', '财富']);

const PROXIMITY = 40;      // 裸符号与语境词的最大字符距离
const TIER_LABEL = { ca: '合约地址', cashtag: '$符号', context: '名称+语境（弱）' };
const TIER_WEIGHT = { ca: 1.0, cashtag: 0.9, context: 0.35 };
const HARD_TIERS = ['ca', 'cashtag'];

const isAscii = (s) => /^[\x00-\x7F]*$/.test(s);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const otherAddrs = (low, caLow) =>
  (low.match(ADDR_RE) || []).filter((a) => a !== caLow);

const WORDISH = /[\p{L}\p{N}]/u;

/**
 * 找裸符号出现的位置，并要求它是一个**独立的词**。
 *
 * ascii 符号要求原文里是全大写（$MARS / MARS）—— 小写的 utility、value
 * 绝大多数是在说那个英文单词本身，不是在说这个币；正则的两个 lookaround
 * 同时把词边界也管了。
 *
 * 中文没有空格分词，光用 indexOf 会把「乳牛来说」「bonk牛来了」「公牛来了」
 * 全当成「牛来」的提及 —— 这是实测抓到的误报。规则改成：
 * 命中处**至少有一侧**是非字母数字（标点、空格、$、#、或字符串边界）。
 *   乳牛来说 → 两侧都是汉字，拒
 *   $牛来 / #牛来 / 「牛来上阿尔法了」 → 有一侧是符号或开头，收
 */
export function boundedHit(text, cand) {
  if (!cand) return null;
  if (isAscii(cand)) {
    const m = new RegExp(`(?<![A-Za-z0-9])${reEsc(cand.toUpperCase())}(?![A-Za-z0-9])`).exec(text);
    return m ? m.index : null;
  }
  const low = (text || '').toLowerCase(), c = cand.toLowerCase();
  for (let i = low.indexOf(c); i >= 0; i = low.indexOf(c, i + 1)) {
    const prev = i > 0 ? low[i - 1] : '';
    const next = i + c.length < low.length ? low[i + c.length] : '';
    if (!WORDISH.test(prev) || !WORDISH.test(next)) return i;
  }
  return null;
}

/**
 * 强框定匹配器。宁可漏，不可错 —— 三档证据：
 *   ca       正文出现完整合约地址      → 硬凭据，计分
 *   cashtag  出现 $SYMBOL              → 硬凭据，计分
 *   context  裸符号 + 语境词           → 弱匹配，只展示不计分
 * 排他规则：正文只提了别的 CA 而没提我们这个，整条丢掉 —— 这一条砍掉的误报最多。
 * 返回 [tier, evidence] 或 null。
 */
export function buildMatcher(ca, symbol, name = null) {
  const caLow = (ca || '').toLowerCase();
  const sym = (symbol || '').replace(/^\$+/, '').trim().toLowerCase();
  const nm = (name || '').trim().toLowerCase();

  return function match(text) {
    text = text || '';
    const low = text.toLowerCase();
    if (caLow && low.includes(caLow)) return ['ca', caLow.slice(0, 10) + '…' + caLow.slice(-6)];
    if (otherAddrs(low, caLow).length) return null;   // 在贴别的合约，不是在聊这个盘
    if (sym && low.includes('$' + sym)) return ['cashtag', '$' + sym];

    const ctxHits = CONTEXT_WORDS.filter((w) => low.includes(w))
      .map((w) => [w.trim(), low.indexOf(w)]);
    if (ctxHits.length < 2) return null;              // 语境不足，裸匹配一律不认

    for (const cand of [sym, nm]) {
      if (!cand || GENERIC_SYMBOLS.has(cand) || cand.length < 2) continue;
      if (isAscii(cand) && cand.length < 4) continue;
      const pos = boundedHit(text, cand);
      if (pos === null) continue;
      const near = ctxHits.find(([, i]) => Math.abs(i - pos) <= PROXIMITY);
      if (!near) continue;
      return ['context', `${cand} + ${near[0]}`];
    }
    return null;
  };
}

/** 给命中的推文打上证据、时效、来源标记，供打分和 UI 直接用。 */
export function decorate(t, tier, evidence, source, meta = null) {
  const row = { ...t, match: tier, match_label: TIER_LABEL[tier] || tier, evidence,
    hard: HARD_TIERS.includes(tier), weight: TIER_WEIGHT[tier] ?? 0.35, source };
  const age = t.ts ? now() - t.ts : null;
  row.age_sec = age;
  row.heat = age !== null && age <= HOT_WINDOW ? 'hot'
    : age !== null && age <= MENTION_WINDOW ? 'warm' : 'old';
  if (meta) row.kol = { profit: meta.profit, tags: meta.tags, wallet: meta.wallet };
  return row;
}

/**
 * 从持有人列表里白捡 X 账号。
 *
 * `token_holders` 的每一行自带 `twitter_username` —— 我们每次分析本来就拉
 * 100 条，所以这一步**零额外请求**。实测「金融便利店」100 个持有人里有 16 个
 * 带账号，其中 10 个不在全局 KOL 池里。
 *
 * 这批人的优先级应该高于全局池：持有这个币的人比「历史上赚过钱的人」
 * 更可能正在聊这个币。按持仓占比排序。
 */
export function handlesFromHolders(holders) {
  const rows = [];
  for (const h of holders || []) {
    const handle = resolveHandle(h.twitter_username || '');
    if (!handle) continue;
    rows.push({ handle, percent: +(h.amount_percentage || 0),
      name: h.twitter_name || handle });
  }
  rows.sort((a, b) => b.percent - a.percent);
  const out = [], seen = new Set();
  for (const r of rows) {
    if (seen.has(r.handle.toLowerCase())) continue;
    seen.add(r.handle.toLowerCase());
    out.push(r);
  }
  return out;
}

/** 扫 KOL 池缓存里的提及。窗口内的算热点，窗口外的只归档不计分。 */
export async function scanMentions(ca, symbol, name = null,
  { handles = null, extraTimelines = null, window = MENTION_WINDOW } = {}) {
  handles = handles || await activeKols();
  const match = buildMatcher(ca, symbol, name);
  const t0 = now();
  const fresh = [], old = [], seen = new Set();
  let covered = 0;

  const take = (t, source, meta) => {
    const got = match(t.text);
    if (!got || seen.has(t.id)) return;
    seen.add(t.id);
    const row = decorate(t, got[0], got[1], source, meta);
    const ts = t.ts || 0;
    (ts && t0 - ts <= window ? fresh : old).push(row);
  };

  for (const h of handles) {
    const doc = await cacheRead(h);
    if (!doc || !(doc.tweets || []).length) continue;
    covered++;
    const meta = await poolMeta(h);
    for (const t of doc.tweets) take(t, 'kol', meta);
  }
  for (const tl of extraTimelines || [])
    for (const t of tl || []) take(t, 'project');

  const key = (t) => -(t.weight * (t.likes + t.retweets * 2 + t.replies + 1));
  fresh.sort((a, b) => key(a) - key(b));
  old.sort((a, b) => key(a) - key(b));
  return { hits: fresh, historical: old.slice(0, 10), covered, total: handles.length,
    pool_size: (await kolPool()).length, window };
}

/* ══════════ 自动发现：从实际讨论里沉淀新账号，让名单自己长 ══════════ */
async function discRead() {
  if (discCache) return discCache;
  discCache = (await store.get(DISC_KEY)) || {};
  return discCache;
}

/**
 * 某个账号用硬证据（CA 或 $符号）聊了某个盘 → 记一笔，够格就进监控名单。
 * 上游钱包榜只是种子；真正在聊盘的人得从实际讨论里捞。
 */
export async function noteDiscovery(tweet, ca, tier) {
  const h = tweet.handle;
  if (!h || !HARD_TIERS.includes(tier)) return;
  const doc = await discRead();
  const k = h.toLowerCase();
  const e = doc[k] || (doc[k] = { handle: h, name: tweet.author || h,
    avatar: tweet.avatar || '', followers: 0, tokens: [], hits: 0, first_seen: now() });
  e.name = tweet.author || e.name;
  e.avatar = tweet.avatar || e.avatar;
  e.followers = Math.max(e.followers || 0, +(tweet.followers || 0));
  if (ca && !e.tokens.includes(ca.toLowerCase())) e.tokens.push(ca.toLowerCase());
  e.hits = (e.hits || 0) + 1;
  e.last_seen = now();
  await store.set(DISC_KEY, doc);
}

/** 按「聊过几个不同的盘」排序 —— 聊得多的更像真·打狗号，而不是一次性喊单。 */
export async function discoveredKols(limit = 40) {
  const rows = Object.values(await discRead());
  rows.sort((a, b) => ((b.tokens || []).length - (a.tokens || []).length)
    || ((b.hits || 0) - (a.hits || 0)) || ((b.followers || 0) - (a.followers || 0)));
  return rows.slice(0, limit);
}

/* ══════════ 后台预热 ══════════ */
let warming = false;
export function startWarmer() {
  if (warming) return;
  warming = true;
  (async function loop() {
    const drain = async () => {
      for (const h of takePriority()) await refreshTimeline(h, { priority: -1 });
    };
    for (;;) {
      try {
        await refreshKolPool();
        await drain();
        for (const h of await activeKols()) {
          await drain();                          // 前台插队的永远先抓
          const doc = await cacheRead(h);
          const age = doc && doc.fetched_at ? now() - doc.fetched_at : null;
          if (age === null || age > TIMELINE_TTL)
            await refreshTimeline(h, { priority: -1 });   // 后台，随时给前台让路
          await sleep(400);
        }
      } catch { /* 预热失败不影响前台，下一轮再来 */ }
      for (let i = 0; i < 15; i++) { await drain(); await sleep(2000); }
    }
  })();
}
export const warmerRunning = () => warming;

/* ══════════ 叙事识别 ══════════ */
// 分类靠关键词命中，所以**币名本身**也要进词表 —— 「金融便利店」是 CZ 的梗，
// 但推文正文里经常一个「币安」都不出现，只靠正文关键词会漏掉整个类别。
const NARRATIVE_MAP = [
  ['币安概念', ['币安概念', 'bnb概念', '金融便利店', '便利店', 'cz_binance', '赵长鹏',
    '长铁', 'cz的', 'cz 说', 'cz发', 'heyibinance', '何一', 'bnbchain',
    'bnb 生态', 'bnb生态', 'binance alpha', '币安alpha', '币安 alpha',
    '上币安', '打新', '余额宝', '四哥', '四姐']],
  ['交易所 / CEX', ['binance', '币安', 'cz_', ' cz ', 'heyi', 'upbit', 'coinbase',
    'okx', '上所', 'listing', 'alpha']],
  ['政治 / 时事', ['trump', '特朗普', 'election', 'president', '政策', '关税', 'tariff',
    'war', 'musk', '马斯克', '政府', 'fed', '降息', '两会']],
  ['动物 / 经典 meme', ['dog', '狗', 'cat', '猫', 'pepe', 'frog', '蛙', 'inu', 'shib',
    'bonk', 'monkey', '猴', 'capybara', '熊猫', '鸭']],
  ['AI / 科技', ['ai', 'agent', 'gpt', 'robot', '机器人', 'deepseek', '算力', 'llm',
    'claude', 'openai', '英伟达']],
  ['明星 / 网红', ['kol', '网红', '明星', '主播', 'celeb', 'idol', 'singer', '顶流',
    '小红书', '抖音', '快手', 'b站']],
  ['节日 / 赛事', ['春节', 'christmas', 'halloween', '世界杯', 'olympic', '奥运',
    '节日', '赛事', '中秋', '国庆', '双十一']],
  ['链上文化 / 打土狗', ['degen', 'ape', 'wagmi', ' gm ', '打狗', '土狗', '冲', 'meta',
    'pvp', '内盘', '外盘', '叙事', '分红', '貔貅', '金狗']]
];

export function classifyNarrative(texts) {
  const blob = (texts || []).filter(Boolean).join(' ').toLowerCase();
  return NARRATIVE_MAP
    .map(([label, keys]) => {
      const hit = keys.filter((k) => blob.includes(k)).map((k) => k.trim());
      return hit.length ? { label, weight: hit.length, keywords: hit.slice(0, 6) } : null;
    })
    .filter(Boolean).sort((a, b) => b.weight - a.weight).slice(0, 3);
}
