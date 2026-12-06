// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/* 演示页的运行模式判定。必须排在 bundle 之后、app.js 之前。
 *
 * 只有两种模式，而且**与 hostname 无关** —— 这一点实测纠正过一次：
 *
 * 公开端点 gmgn.ai **不返回 CORS 头**，所以它在任何网页源上都打不通，
 * localhost 也一样（实测 127.0.0.1 的页面 fetch 公开端点 → Failed to fetch）。
 * 扩展里能通是因为 host_permissions 让扩展绕过同源策略，普通网页没有这个特权。
 * 而 openapi.gmgn.ai 返回 `Access-Control-Allow-Origin: *` 且允许 X-APIKEY，
 * 所以纯浏览器只能走官方 OpenAPI 这一条路。
 *
 *   ① 填了 Key  → 只走官方，实时数据。官方没有对应端点的几项会标注数据缺失，
 *                  而不是拿形状不明的数据算出一个错分。
 *   ② 没填 Key  → 什么都打不通。明说，别让用户对着转圈的界面猜是不是坏了。
 *
 * 想要完整六项技能（含风险统计 / 成交流水 / 前排地址 / X 叙事），
 * 得用 Chrome 扩展或本机跑 server.py —— 那两种形态是服务端/特权取数，不受 CORS 限制。
 */
(function () {
  var M = window.__MEMEX_MODULES__;
  if (!M) return;                       // bundle 没加载，让 app.js 自己报错

  function hasKey() {
    try {
      var s = JSON.parse(localStorage.getItem('mx:settings') || '{}');
      return !!(s && s.gmgn_api_key);
    } catch (e) { return false; }
  }

  // 浏览器直连只有官方这一路，所以恒开
  M.source.setOfficialOnly(true);

  function mode() { return hasKey() ? 'official' : 'nokey'; }
  window.__MEMEX_DEMO_MODE__ = mode();

  var TXT = {
    official: {
      zh: '<b>浏览器直连模式</b>　正在用你自己的 GMGN API Key 直接调官方 OpenAPI，'
        + '数据是实时的、没有后端参与。官方没有对应端点的几项'
        + '（风险统计 / 成交流水 / 前排地址 / X 叙事）会标注数据缺失 —— '
        + '公开端点不返回 CORS 头，浏览器里打不通。想要完整六项，'
        + '用 Chrome 扩展或把仓库跑在本机。',
      en: '<b>Browser-direct mode.</b> Calling the official GMGN OpenAPI with your own key — '
        + 'live data, no backend involved. Fields with no official endpoint '
        + '(risk stats / trade feed / early buyers / X narrative) are reported as missing: '
        + 'the public endpoint sends no CORS headers, so a browser cannot reach it. '
        + 'For all six skills, use the Chrome extension or run the repo locally.'
    },
    nokey: {
      zh: '<b>先填一个 GMGN API Key</b>　这个页面是纯前端的，没有后端。'
        + '公开端点不返回 CORS 头、浏览器直连不了，所以线上演示只能走官方 OpenAPI。'
        + '到 <a href="https://gmgn.ai/ai?chain=bsc&tab=api_management" target="_blank" '
        + 'rel="noopener">API 管理页</a>申请一个，填进设置 → 数据源。'
        + 'Key 只存在你自己浏览器的 localStorage 里，除了 openapi.gmgn.ai 不会发给任何地方 —— '
        + '这个页面也没有任何后端可以发。',
      en: '<b>Enter a GMGN API key first.</b> This page is front-end only, with no backend. '
        + 'The public endpoint sends no CORS headers so a browser cannot reach it, which '
        + 'means the hosted demo has to go through the official OpenAPI. Get a key from the '
        + '<a href="https://gmgn.ai/ai?chain=bsc&tab=api_management" target="_blank" '
        + 'rel="noopener">API management page</a> and enter it under Settings → Data sources. '
        + "The key stays in your own browser's localStorage and is never sent anywhere "
        + 'except openapi.gmgn.ai — this page has no backend to send it to.'
    }
  };

  function render() {
    window.__MEMEX_DEMO_MODE__ = mode();
    var lang = 'zh';
    try { lang = localStorage.getItem('memex-lang') === 'en' ? 'en' : 'zh'; } catch (e) {}
    var bar = document.getElementById('demo-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'demo-bar';
      bar.style.cssText = 'margin:0 auto 14px;max-width:52rem;padding:11px 15px;'
        + 'border:1px solid var(--line-2);border-radius:10px;background:var(--card-2);'
        + 'color:var(--t2);font-size:12.5px;line-height:1.65;';
      var host = document.querySelector('.wrap') || document.querySelector('main')
        || document.body;
      host.insertBefore(bar, host.firstChild);
    }
    bar.innerHTML = TXT[window.__MEMEX_DEMO_MODE__][lang];
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    render();
  }
  // 语言切换后重绘 —— 这是拼装出来的整段，DOM 级词典翻不动
  document.addEventListener('memex:lang', render);
  // 存了 Key 之后横幅要跟着变
  window.addEventListener('storage', render);
})();
