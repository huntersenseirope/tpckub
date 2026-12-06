// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/* Side Panel 挂载点：非行情站页面时的兜底入口。
   逻辑比悬浮窗简单得多 —— 不用拖动缩放，Chrome 自己的面板边缘就能拉宽。

   默认挂扩展内置的 panel.html（分析逻辑在 core/*.js 里，无外部依赖）。
   用户在悬浮窗里显式填了本地服务地址时，这里跟着走本地服务。 */
(function () {
  var dot = document.getElementById('dot');
  var mount = document.getElementById('mount');

  function mountFrame(src) {
    mount.innerHTML = '';
    var f = document.createElement('iframe');
    f.src = src;
    f.title = 'MemeX Agent 分析面板';
    mount.appendChild(f);
  }

  function showDown(info) {
    dot.className = 'dot down';
    mount.innerHTML =
      '<div class="down"><h3>本地服务没连上</h3>' +
      '<p>你选的是「接本地 Python 服务」模式，先把它启动起来：</p>' +
      '<code>cd "MemeX Agent" &amp;&amp; python3 server.py</code>' +
      (info && info.error ? '<p style="color:#de5759">' + info.error + '</p>' : '') +
      '<button id="retry">重新连接</button>' +
      '<button id="builtin">改用扩展内置引擎</button></div>';
    document.getElementById('retry').onclick = connect;
    document.getElementById('builtin').onclick = function () {
      chrome.storage.local.set({ standalone: true }, connect);
    };
  }

  function connect() {
    dot.className = 'dot';
    chrome.storage.local.get(['standalone'], function (cfg) {
      var standalone = cfg.standalone !== false;   // 未设置过 = 独立模式
      if (standalone) {
        var url = chrome.runtime.getURL('panel.html') + '?embed=1&compact=1';
        document.getElementById('open').href = chrome.runtime.getURL('panel.html');
        dot.className = 'dot up';
        mountFrame(url);
        return;
      }
      chrome.runtime.sendMessage({ type: 'getOrigin' }, function (r) {
        var origin = (r && r.origin) || 'http://127.0.0.1:8899';
        document.getElementById('open').href = origin;
        chrome.runtime.sendMessage({ type: 'probe' }, function (res) {
          if (res && res.up) { dot.className = 'dot up'; mountFrame(origin + '/?embed=1&compact=1'); }
          else showDown(res);
        });
      });
    });
  }
  connect();
})();
