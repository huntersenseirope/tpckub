// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/* Web2 叙事源 —— 对应 web2.py
 * BSC 上的中文 meme 很多不是链上原生叙事，而是先在 Web2 火起来再被搬到链上发币。
 * 这类痕迹藏在推文外链里：抽外链 → 按域名归类平台 → 跟随跳转拿最终 URL 和标题。
 * 标题抓取是尽力而为：中文平台常对脚本返回风控页，拿不到标题不影响
 * 「这个盘有 Web2 叙事背书」这个结论本身。
 */
import { TTLCache, Gate, netFetch } from './util.js';
import { checkOutbound } from './guard.js';

// (展示名, 图标, 域名关键词, 是否算叙事源)
const PLATFORMS = [
  ['小红书', '📕', ['xiaohongshu.com', 'xhslink.c', 'xhslink.com'], true],
  ['微博', '🅦', ['weibo.com', 'weibo.cn', 't.cn'], true],
  ['抖音', '🎵', ['douyin.com', 'iesdouyin.com', 'v.douyin'], true],
  ['快手', '⚡', ['kuaishou.com', 'gifshow.com'], true],
  ['哔哩哔哩', '📺', ['bilibili.com', 'b23.tv'], true],
  ['知乎', '🅩', ['zhihu.com', 'zhihu.cn'], true],
  ['微信公众号', '💬', ['mp.weixin.qq.com'], true],
  ['YouTube', '▶', ['youtube.com', 'youtu.be'], true],
  ['TikTok', '🎶', ['tiktok.com'], true],
  ['Instagram', '📷', ['instagram.com'], true],
  ['Reddit', '🅡', ['reddit.com', 'redd.it'], true],
  ['Telegram', '✈', ['t.me', 'telegram.me'], false],
  ['新闻媒体', '📰', ['news.', 'sina.com', '163.com', 'qq.com/news', 'sohu.com',
    'thepaper.cn', 'reuters.com', 'bloomberg.com', 'cnbc.com', 'coindesk.com',
    'cointelegraph.com', '36kr.com', 'ifeng.com', 'bbc.co', 'nytimes.com',
    'wsj.com', 'theblock.co'], true],
  ['长文 / 博客', '📝', ['medium.com', 'mirror.xyz', 'substack.com', 'notion.site'], true],
  ['GitHub', '⌨', ['github.com'], false]
];

// 行情/工具/交易链接，不是叙事
const IGNORE = ['dexscreener.com', 'gmgn.ai', 'dextools.io', 'birdeye.so', 'pump.fun',
  'four.meme', 'flap.sh', 'pancakeswap', 'uniswap', 'bscscan.com', 'etherscan.io',
  'solscan.io', 'coinmarketcap.com', 'coingecko.com', 'binance.com', 'okx.com',
  'bybit.com', 'photon-sol', 'axiom.trade', 'bullx', 'jup.ag', 'raydium',
  't.co/', 'pbs.twimg.com', 'linktr.ee'];

export function classify(url) {
  const low = (url || '').toLowerCase();
  if (IGNORE.some((ig) => low.includes(ig))) return null;
  for (const [label, icon, keys, narrative] of PLATFORMS)
    if (keys.some((k) => low.includes(k))) return { platform: label, icon, narrative };
  // 其它站：只有看起来像内容页才算（有路径，不是纯首页）
  try {
    const u = new URL(low.includes('//') ? low : 'http://' + low);
    if (u.pathname.replace(/^\/|\/$/g, '').length > 3)
      return { platform: u.host.replace(/^www\./, ''), icon: '🔗', narrative: true };
  } catch { /* 非法 URL 直接忽略 */ }
  return null;
}

const cache = new TTLCache();
const TITLE_TTL = 6 * 3600;
const gate = new Gate(0.35, 3, 'web2');   // 外链是任何人都能写的，别打太猛

const OG_RE = /<meta[^>]+property=["']og:title["'][^>]+content=["']([\s\S]*?)["']/i;
const TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;

/* 扩展里只有 manifest 声明过的域名能 fetch，其余一律被 CORS 挡下 ——
   而 Web2 叙事源天然是任意站点（小红书 / 微博 / reddit / 新闻…），
   不可能全声明。硬发一遍的结果是：请求必然失败，还在控制台刷一堆
   红色的 CORS 报错，看着像坏了，其实只是拿不到标题而已。
   所以扩展环境直接跳过取标题，降级成「只展示平台和链接」——
   这本来就是文档里写明的可接受降级。网页版不受影响，照常取。 */
const IN_EXTENSION = typeof chrome !== 'undefined'
  && chrome.runtime && chrome.runtime.id
  && location.protocol === 'chrome-extension:';

/** 跟随跳转拿最终 URL + 标题。拿不到就返回 null，不抛。 */
export async function fetchTitle(url, timeout = 5000) {
  if (IN_EXTENSION) return null;
  const hit = cache.get(url);
  if (hit !== null) return hit;

  let out = null;
  await gate.acquire(true, 1);
  try {
    checkOutbound(url);   // 挡内网/回环/云元数据
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeout);
    try {
      // fetch 自己跟随跳转；扩展环境下 host_permissions 只覆盖已声明域名，
      // 跳到未授权域名会直接失败 —— 这正是我们要的默认拒绝
      const resp = await netFetch(url, { signal: ac.signal, redirect: 'follow',
        headers: { accept: 'text/html,application/xhtml+xml' } });
      const html = (await resp.text()).slice(0, 200000);
      const m = OG_RE.exec(html) || TITLE_RE.exec(html);
      const title = m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
      out = { final_url: resp.url || url, title: title.slice(0, 140) || null };
    } finally { clearTimeout(timer); }
  } catch { out = null; }

  // 失败也缓存（存 false 而非 null，免得被当成未命中反复重试）
  cache.put(url, out || false, TITLE_TTL);
  return out;
}

/** 从一堆推文里挖 Web2 叙事源。tweets 需带 links 字段。 */
export async function collect(tweets, { resolve = true, maxResolve = 4 } = {}) {
  const seen = new Set(), items = [];
  for (const t of tweets || []) {
    for (const link of t.links || []) {
      const base = link.split('?')[0];
      if (seen.has(base)) continue;
      seen.add(base);
      const kind = classify(link);
      if (!kind || !kind.narrative) continue;
      items.push({ url: link, platform: kind.platform, icon: kind.icon,
        from_handle: t.handle, from_author: t.author, from_url: t.url, ts: t.ts || 0,
        engagement: (t.likes || 0) + (t.retweets || 0) * 2 + (t.replies || 0),
        title: null, final_url: null });
    }
  }
  items.sort((a, b) => b.engagement - a.engagement);

  const head = items.slice(0, maxResolve);
  if (resolve && head.length) {
    // 全部并发发出去，最坏情况就是一个 timeout 的时间，不会串起来
    const infos = await Promise.all(head.map((i) => fetchTitle(i.url)));
    head.forEach((item, i) => {
      if (infos[i]) { item.title = infos[i].title; item.final_url = infos[i].final_url; }
    });
  }

  const byPlatform = {};
  for (const i of items) byPlatform[i.platform] = (byPlatform[i.platform] || 0) + 1;
  const summary = Object.entries(byPlatform).sort((a, b) => b[1] - a[1])
    .map(([platform, count]) => ({ platform, count }));
  return { items: items.slice(0, 12), summary, total: items.length };
}
