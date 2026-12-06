// free signals: https://194-242-56-10.sslip.io/m/gh
/* MemeX Agent — MV3 service worker
 *
 * 职责很薄：
 *   · 点击图标 / 快捷键 → 让当前页的悬浮窗开合
 *   · 不在 行情站页面时 → 用 Side Panel 兜底（内容脚本没注入的页面也能用）
 *   · 右键选中的 CA → 直接丢进面板分析
 *   · 探活本地服务（service worker 有 host_permissions，不受页面 CORS 限制）
 *
 * 注意：SSE 不在这里做。面板本体是个指向本地服务的 iframe，
 * iframe 自己就在 127.0.0.1 源上，EventSource 同源直连，最省事也最不容易坏。
 */

// 普通脚本，挂 self.safeServerOrigin。service worker 没声明 type: module，
// 所以 importScripts 可用。
importScripts('origin-guard.js');

const DEFAULT_ORIGIN = 'http://127.0.0.1:8899';
const CA_RE = /0x[a-fA-F0-9]{40}/;

async function getOrigin() {
  const { serverOrigin } = await chrome.storage.local.get('serverOrigin');
  // **读的时候也要校验**，不能只在写入时挡。存储里可能已经躺着一个旧版本
  // 写进去的、或者手工改过的坏值 —— 只校验写入路径的话它照样会被用上。
  return safeServerOrigin(serverOrigin) || DEFAULT_ORIGIN;
}

async function probe(origin) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(origin + '/api/health', { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return { up: false, status: r.status };
    return { up: true, health: await r.json() };
  } catch (e) {
    return { up: false, error: String(e && e.message || e) };
  }
}

/* 图标上的小角标：服务没起时显示灰点，起来了显示绿点 */
async function refreshBadge() {
  const origin = await getOrigin();
  const res = await probe(origin);
  await chrome.action.setBadgeText({ text: res.up ? '' : '!' });
  await chrome.action.setBadgeBackgroundColor({ color: res.up ? '#46b87d' : '#de5759' });
  await chrome.action.setTitle({
    title: res.up
      ? 'MemeX Agent · 服务已连接（点击唤出悬浮窗）'
      : 'MemeX Agent · 本地服务未启动 —— 先运行 python3 server.py'
  });
  return res;
}

async function toggleOnTab(tab, query) {
  if (!tab || !tab.id) return;
  const origin = await getOrigin();
  const canInject = /^https:\/\/([a-z0-9-]+\.)?gmgn\.ai\//.test(tab.url || '');
  if (canInject) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'toggle', origin, query });
      return;
    } catch (e) {
      /* 内容脚本还没注入（扩展刚装上/刚重载、页面没刷新）→ 现场注入一次。
         **文件清单必须与 manifest 的 content_scripts.js 完全一致，顺序也一样。**
         漏了 origin-guard.js 的后果不是「少个校验」而是**悬浮窗根本打不开**：
         content.js 处理 'toggle' 消息时会调 safeServerOrigin(msg.origin)，
         而 toggleOnTab 每次都带 origin —— 缺了那个文件就抛 ReferenceError，
         点击图标毫无反应。这条路径恰好是「重载扩展后没刷新页面」的常见情形，
         所以最容易在自己机器上撞到。CI 有 check_origin_guard 盯着两处一致。 */
      try {
        await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['overlay.css'] });
        await chrome.scripting.executeScript({ target: { tabId: tab.id },
          files: ['origin-guard.js', 'content.js'] });
        await chrome.tabs.sendMessage(tab.id, { type: 'toggle', origin, query });
        return;
      } catch (e2) { /* 落到 Side Panel */ }
    }
  }
  // 非 行情站页面：用 Side Panel
  try {
    await chrome.sidePanel.setOptions({ tabId: tab.id, path: 'sidepanel.html', enabled: true });
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch (e) { /* 老版本 Chrome 没有 sidePanel */ }
}

chrome.action.onClicked.addListener(async (tab) => {
  await refreshBadge();
  toggleOnTab(tab);
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'toggle-panel') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  toggleOnTab(tab);
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'analyze-selection',
    title: '用 MemeX Agent 分析「%s」',
    contexts: ['selection']
  });
  refreshBadge();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'analyze-selection') return;
  const text = (info.selectionText || '').trim();
  const m = text.match(CA_RE);
  toggleOnTab(tab, m ? m[0] : text.slice(0, 60));
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg && msg.type === 'probe') {
    getOrigin().then(probe).then(reply);
    return true;
  }
  if (msg && msg.type === 'getOrigin') {
    getOrigin().then((o) => reply({ origin: o }));
    return true;
  }
  if (msg && msg.type === 'setOrigin') {
    const clean = safeServerOrigin(msg && msg.origin);
    if (!clean) {
      reply({ ok: false, error: self.MEMEX_ORIGIN_HINT });
      return true;
    }
    chrome.storage.local.set({ serverOrigin: clean }).then(() => {
      refreshBadge().then((r) => reply(Object.assign({ ok: true, origin: clean }, r)));
    });
    return true;
  }
  return false;
});

chrome.tabs.onActivated.addListener(refreshBadge);
