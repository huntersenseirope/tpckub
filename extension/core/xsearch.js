// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
/* 全网 X 讨论搜索 —— 对应 x_search.py，免 API Key。
 *
 * X 的公开嵌入端点没有搜索接口，所以「搜 CA 看大家在说什么」只能绕道公开搜索引擎：
 *     搜索引擎 → 抽 x.com/{handle}/status/{id} → 用 cdn.syndication.twimg.com 水化
 * 水化那一步是官方端点，拿到的是真实原文 + 真实点赞/转发数，不是搜索引擎摘要。
 *
 * 关键词怎么框：CA 是唯一无歧义的凭据，但只搜 CA 会漏掉整条叙事 ——
 * 像「牛来」这种 Web2 叙事盘，大家聊的是名字，根本不会贴合约。
 * 所以问法覆盖 CA / cashtag / 币名 / 币名+链上语境 四类。
 * 结果按讨论度（点赞 + 转发×2 + 回复）排序取最高的几条，而不是按匹配强度排。
 *
 * 引擎分工：
 *   Brave      对中文 X 内容索引最好，是主力；缺点是连发两三条就 429 → 慢闸门 + 只给最值钱的问法
 *   Bing RSS   不加壳、无挑战页、几乎不限流 → 兜底跑全部问法；对中文 X 索引很薄
 *   DuckDuckGo 覆盖不错但对脚本极敏感 → 只在后台慢队列跑，结果攒进缓存供下次用
 */
import { Gate, sleep, now, netFetch } from './util.js';
import { store } from './store.js';
import * as X from './xsocial.js';

const SEARCH_TTL = 20 * 60;      // 某个 CA 的聚合结果多久算新鲜
const QUERY_TTL = 6 * 3600;      // 单条查询「有结果」时的缓存时长
const EMPTY_TTL = 20 * 60;       // 「零结果」只缓存这么久 —— 否则一次落空锁死 6 小时
const MAX_HYDRATE = 40;          // 一次最多水化多少条（用来挑 Top）
const BRAVE_QUERIES = 1;         // 内联只给 Brave 一个问法，其余丢慢队列
const TOP_N = 8;                 // 展示讨论度最高的几条
const ENGAGEMENT_FLOOR = 20;     // 仅靠币名命中时，互动量到这个数才认
const DDG_MAX_QUERIES = 3;
const QUEUE_MAX = 8;

const braveGate = new Gate(6, 300, 'brave');
const bingGate = new Gate(0.6, 120, 'bing');
const ddgGate = new Gate(90, 900, 'ddg');

const STATUS_RE = /(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/g;

/* ── 缓存 ── */
const skey = (ca, symbol) =>
  'xs:' + (ca || symbol || '').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 64);

// 单条查询的缓存 key 用简单字符串哈希，避免引入 crypto 的异步 API
function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
const qkey = (engine, query) => 'xq:' + engine + ':' + hash(query);

async function qRead(engine, query) {
  const doc = await store.get(qkey(engine, query));
  if (!doc) return null;
  const ttl = (doc.ids || []).length ? QUERY_TTL : EMPTY_TTL;
  return now() - (doc.at || 0) < ttl ? doc : null;
}
const qWrite = (engine, query, ids) =>
  store.set(qkey(engine, query), { at: now(), engine, query, ids });

/* ── 引擎 ── */
async function fetchText(url, timeout = 20000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await netFetch(url, { signal: ac.signal, headers: {
      accept: 'text/html,application/xhtml+xml,application/rss+xml,*/*',
      'accept-language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7' } });
    return { status: r.status, body: await r.text() };
  } finally { clearTimeout(timer); }
}

/** 抽 (handle, id) 对，保持出现顺序并去重 */
function extractIds(text) {
  const seen = new Set(), out = [];
  for (const m of text.matchAll(STATUS_RE)) {
    const k = m[1] + '/' + m[2];
    if (!seen.has(k)) { seen.add(k); out.push([m[1], m[2]]); }
  }
  return out;
}

async function brave(query) {
  const { status, body } = await fetchText('https://search.brave.com/search?q=' + encodeURIComponent(query));
  if (status !== 200) throw new Error('brave ' + status);
  return extractIds(body);
}
async function bing(query) {
  const { status, body } = await fetchText(
    'https://www.bing.com/search?format=rss&count=50&q=' + encodeURIComponent(query));
  if (status !== 200 || !body.slice(0, 300).includes('<rss')) throw new Error('bing bad response');
  return extractIds(body);
}
async function ddg(query) {
  const { status, body } = await fetchText('https://duckduckgo.com/html/?q=' + encodeURIComponent(query));
  const ids = extractIds(body);
  if (!ids.length && (status === 202 || body.includes('anomaly') || body.length < 20000))
    throw new Error('challenged');
  return ids;
}

/* ── 问法 ── */
/** 行情源的 twitter 字段有时是 x.com/search?q=xxx —— 等于官方给的搜索词。 */
export function extractSearchHint(twitterField) {
  if (!twitterField) return null;
  const m = /(?:x|twitter)\.com\/search\?(?:[^\s]*&)?q=([^&\s]+)/.exec(String(twitterField));
  if (!m) return null;
  let hint;
  try { hint = decodeURIComponent(m[1]).trim(); } catch { return null; }
  return hint.length > 1 && hint.length <= 40 ? hint : null;
}

/** 返回 [用途, 查询语句][]。CA 排前面（最准），名字紧随（覆盖 Web2 叙事盘）。 */
export function buildQueries(ca, symbol, name = null, hint = null, alpha = false) {
  const qs = [];
  const sym = (symbol || '').replace(/^\$+/, '').trim();
  const nm = (name || '').trim();
  if (ca) { qs.push(['ca', `site:x.com "${ca}"`]); qs.push(['ca', `"${ca}"`]); }
  if (sym) {
    qs.push(['sym', `site:x.com "$${sym}"`]);
    qs.push(['name', `site:x.com "${sym}"`]);
  }
  if (nm && nm.toLowerCase() !== sym.toLowerCase()) qs.push(['name', `site:x.com "${nm}"`]);
  if (sym) qs.push(['name', `site:x.com "${sym}" (BNB OR BSC OR CA)`]);
  if (hint) qs.push(['hint', `site:x.com ${hint}`]);
  // 上了 Binance Alpha 的盘，「上所」本身就是最热的讨论点，单独问一次
  if (alpha && (sym || nm)) qs.push(['listing', `site:x.com "${sym || nm}" (Alpha OR 币安 OR Binance)`]);
  return qs;
}

/* ── 校验：搜索来的结果用什么标准收 ──
 * 比时间线扫描宽松 —— 因为查询语句本身已经把关键词框死了。
 * 时间线扫描里「名称命中」是撞上的（噪声大，只当疑似）；
 * 搜索结果里「名称命中」是我们主动搜的（这条推确实包含这个词），
 * 再叠加「有链上语境词 / 互动量够高 / 作者在 KOL 名单里」任一条即认。
 */
export function makeVerifier(ca, symbol, name) {
  const caLow = (ca || '').toLowerCase();
  const sym = (symbol || '').replace(/^\$+/, '').trim().toLowerCase();
  const nm = (name || '').trim().toLowerCase();

  return async function verify(t) {
    const low = (t.text || '').toLowerCase();
    if (caLow && low.includes(caLow)) return ['ca', caLow.slice(0, 10) + '…' + caLow.slice(-6)];
    if (X.otherAddrs(low, caLow).length) return null;      // 在贴别的合约
    if (sym && low.includes('$' + sym)) return ['cashtag', '$' + sym];

    // 用带词边界的命中，别让「乳牛来说」这种子串混进来
    const hit = [sym, nm].find((c) => c && c.length >= 2 && X.boundedHit(t.text || '', c) !== null);
    if (!hit) return null;
    const eng = (t.likes || 0) + (t.retweets || 0) * 2 + (t.replies || 0);
    const ctx = X.CONTEXT_WORDS.find((w) => low.includes(w));
    if (ctx) return ['name', `${hit} + ${ctx.trim()}`];
    if (eng >= ENGAGEMENT_FLOOR) return ['name', `${hit} · 互动 ${eng}`];
    if (await X.poolMeta(t.handle)) return ['name', `${hit} · 作者在 KOL 名单`];
    return null;
  };
}

/* ── DDG 后台慢队列 ── */
const ddgQueue = [];
const inflight = new Set();
let ddgWorker = false;

function ensureDdgWorker() {
  if (ddgWorker) return;
  ddgWorker = true;
  (async function loop() {
    for (;;) {
      const job = ddgQueue.shift();
      if (!job) { await sleep(2000); continue; }
      const { ca, symbol, name, hint } = job;
      try {
        let got = false;
        const queries = buildQueries(ca, symbol, name, hint);
        // 先用 Brave 把剩下的问法补完（它中文覆盖最好，值得多花时间）
        for (const [, q] of queries) {
          if (await qRead('brave', q) || braveGate.status().cooling) continue;
          if (!await braveGate.acquire(true, -1)) break;
          try { const ids = await brave(q); await qWrite('brave', q, ids); got = got || !!ids.length; }
          catch { braveGate.penalise(); break; }
        }
        // DDG 一条 90s，别把一个币的问法排太满
        for (const [, q] of queries.slice(0, DDG_MAX_QUERIES)) {
          if (await qRead('ddg', q)) continue;
          if (!await ddgGate.acquire(true, -1)) break;
          try { const ids = await ddg(q); await qWrite('ddg', q, ids); got = got || !!ids.length; }
          catch { ddgGate.penalise(); break; }
        }
        if (got) await doSearch(ca, symbol, name, hint, { useCacheOnly: true });
      } catch { /* 慢队列失败不影响前台 */ }
      finally { inflight.delete(skey(ca, symbol)); }
    }
  })();
}

/** 丢进后台慢队列。队列封顶，满了就丢弃 —— 积压几十个只会让每个都更晚拿到。 */
function queueDdg(ca, symbol, name, hint) {
  const k = skey(ca, symbol);
  if (inflight.has(k) || inflight.size >= QUEUE_MAX) return;
  inflight.add(k);
  ddgQueue.push({ ca, symbol, name, hint });
  ensureDdgWorker();
}

/* ── 主流程 ── */
async function collectIds(ca, symbol, name, hint, alpha, { inline = true, useCacheOnly = false } = {}) {
  const queries = buildQueries(ca, symbol, name, hint, alpha);
  const found = [], engines = [], errors = [];

  for (const eng of ['brave', 'bing', 'ddg'])
    for (const [, q] of queries) {
      const hit = await qRead(eng, q);
      if (hit) { found.push(...hit.ids); if (hit.ids.length) engines.push(eng); }
    }
  if (!inline || useCacheOnly) return { found, engines, errors };

  // Brave 只跑最值钱的问法：币名/cashtag 优先（中文叙事全靠它），其次 CA
  const braveOrder = [...queries.filter(([k]) => ['name', 'sym', 'hint'].includes(k)),
    ...queries.filter(([k]) => k === 'ca')].map(([, q]) => q);
  const braveTodo = [];
  for (const q of braveOrder) {
    if (braveTodo.length >= BRAVE_QUERIES) break;
    if (!await qRead('brave', q)) braveTodo.push(q);
  }
  // Brave 是非阻塞取闸门：抢不到就跳过，让后台慢队列去补。
  // 之前这里死等，多开几个分析就全堵在 6s 的 Brave 闸门上 —— 就是「卡进程」的来源。
  for (const q of braveTodo) {
    if (!await braveGate.acquire(false, 1)) break;
    try {
      const ids = await brave(q);
      await qWrite('brave', q, ids);
      braveGate.succeed();
      if (ids.length) engines.push('brave');
      found.push(...ids);
    } catch (e) { errors.push('brave: ' + e.message); braveGate.penalise(); break; }
  }

  // DDG 原来只在后台慢队列跑（90s 一条），首次分析根本用不上。
  // 但实测它是**唯一**对新盘 CA 有命中的引擎（Bing 对 X 已基本无索引，
  // Brave 中文好但一碰就 429）。所以给它一个内联机会：只问 CA 这一条，
  // 非阻塞取闸门 —— 抢不到就跳过，绝不让分析卡在这里。
  const ddgCa = (queries.find(([k]) => k === 'ca') || [])[1];
  if (ddgCa && !await qRead('ddg', ddgCa) && await ddgGate.acquire(false, 1)) {
    try {
      const ids = await ddg(ddgCa);
      await qWrite('ddg', ddgCa, ids);
      ddgGate.succeed();
      if (ids.length) engines.push('ddg');
      found.push(...ids);
    } catch (e) { errors.push('ddg: ' + e.message); ddgGate.penalise(); }
  }

  const bingTodo = [];
  for (const [, q] of queries) if (!await qRead('bing', q)) bingTodo.push(q);
  if (bingTodo.length) {
    const results = await Promise.all(bingTodo.map(async (q) => {
      if (!await bingGate.acquire(true, 1)) return { ids: [], err: null };
      try {
        const ids = await bing(q);
        await qWrite('bing', q, ids);
        bingGate.succeed();
        return { ids, err: null };
      } catch (e) { return { ids: [], err: 'bing: ' + e.message }; }
    }));
    for (const { ids, err } of results) {
      if (err) errors.push(err);
      else if (ids.length) engines.push('bing');
      found.push(...ids);
    }
  }
  return { found, engines, errors };
}

async function doSearch(ca, symbol, name, hint = null,
  { alpha = false, useCacheOnly = false, persist = true } = {}) {
  const { found, engines, errors } = await collectIds(ca, symbol, name, hint, alpha, { useCacheOnly });

  const seen = new Set(), pairs = [];
  for (const [handle, sid] of found)
    if (!seen.has(sid)) { seen.add(sid); pairs.push([handle, sid]); }
  const head = pairs.slice(0, MAX_HYDRATE);

  const verify = makeVerifier(ca, symbol, name);
  const t0 = now();
  const fresh = [], historical = [];
  let rejected = 0;

  const tweets = await Promise.all(head.map(([, sid]) => X.singleTweet(sid).catch(() => null)));
  for (const t of tweets) {
    if (!t || !t.text) continue;
    const got = await verify(t);
    if (!got) { rejected++; continue; }
    const row = X.decorate(t, got[0], got[1], 'search', await X.poolMeta(t.handle));
    row.engagement = t.likes + t.retweets * 2 + t.replies + (t.quotes || 0);
    const ts = t.ts || 0;
    if (ts && t0 - ts <= X.MENTION_WINDOW) { fresh.push(row); await X.noteDiscovery(t, ca, got[0]); }
    else historical.push(row);
  }

  // 按讨论度排序 —— 用户要的是「讨论度最高的几个」，不是匹配最强的几个
  const byEng = (a, b) => b.engagement - a.engagement;
  fresh.sort(byEng); historical.sort(byEng);

  const doc = { fetched_at: now(), tweets: fresh.slice(0, TOP_N), all_count: fresh.length,
    historical: historical.slice(0, TOP_N), historical_count: historical.length,
    engine: [...new Set(engines)].sort().join('+') || null,
    found_ids: head.length, rejected,
    queries: buildQueries(ca, symbol, name, hint).map(([, q]) => q),
    window: X.MENTION_WINDOW, errors: errors.slice(0, 3) };
  if (persist && (fresh.length || historical.length || !errors.length))
    await store.set(skey(ca, symbol), doc);
  return doc;
}

/**
 * 给分析链用的入口。Bing 内联出即时结果，DDG 丢慢队列补深度。
 * state: fresh(缓存新鲜) / live(刚查的) / stale(旧缓存) / queued / cooling
 */
export async function search(ca, { symbol = null, name = null, hint = null,
  alpha = false, allowInline = true } = {}) {
  const doc = await store.get(skey(ca, symbol));
  const age = doc ? now() - doc.fetched_at : null;
  queueDdg(ca, symbol, name, hint);          // 无论如何都让慢队列去补

  if (doc && age !== null && age < SEARCH_TTL)
    return { ...doc, state: 'fresh', age: Math.round(age) };

  if (allowInline && !(bingGate.status().cooling && braveGate.status().cooling))
    return { ...await doSearch(ca, symbol, name, hint, { alpha }), state: 'live', age: 0 };

  if (doc) return { ...doc, state: 'stale', age: Math.round(age || 0) };
  return { tweets: [], historical: [], all_count: 0, historical_count: 0, engine: null,
    found_ids: 0, rejected: 0, errors: [],
    queries: buildQueries(ca, symbol, name, hint, alpha).map(([, q]) => q),
    state: 'cooling', age: null, cooldown_left: bingGate.status().cooldown_left };
}

export const status = () => ({ brave: braveGate.status(), bing: bingGate.status(),
  ddg: ddgGate.status(), ddg_queue: ddgQueue.length });
