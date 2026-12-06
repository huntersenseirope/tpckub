// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/* MemeX Agent — 注入到 gmgn.ai 页面的悬浮窗
 *
 * 设计要点：
 *  1. 面板本体是个指向本地服务的 <iframe>，所以主程序的全部逻辑与渲染器 0 改动复用，
 *     且 iframe 自己就在 127.0.0.1 源上，EventSource 同源直连，不碰 CORS。
 *  2. 外壳挂在 Shadow DOM 里 —— 行情站自己的 CSS 相当激进，不隔离会被冲掉。
 *  3. 拖动/缩放时给 iframe 加 pointer-events:none，否则指针被 iframe 吃掉，
 *     鼠标一进面板内容区就"脱手"。
 *  4. 位置和尺寸记在 chrome.storage，下次打开还在原处。
 */
(function () {
  'use strict';
  if (window.__memexAgentInjected) return;
  window.__memexAgentInjected = true;

  var HOST_ID = 'memex-agent-host';
  var MIN_W = 380, MIN_H = 320;
  var state = {
    // 默认独立运行：面板是扩展自带的 panel.html，分析逻辑跑在 core/*.js 里，
    // 不需要本地 Python 服务。想接本地服务的话在设置里把 origin 填成
    // http://127.0.0.1:8899 —— 那条老路径原样保留。
    standalone: true,
    origin: 'http://127.0.0.1:8899',
    open: false, maximized: false, collapsed: false,
    mode: 'float',            // float 悬浮窗 ／ page 全屏页面
    box: null, lastQuery: null
  };
  var host, root, shell, iframe, bubble;

  /* ---------------- 从 行情站页面 URL 抠出正在看的 CA ---------------- */
  function detectCA(url) {
    var u = url || location.href;
    var m = u.match(/\/token\/(0x[a-fA-F0-9]{40})/) ||
            u.match(/[?&]address=(0x[a-fA-F0-9]{40})/) ||
            u.match(/\/(0x[a-fA-F0-9]{40})(?:[/?#]|$)/);
    return m ? m[1] : null;
  }
  function detectWallet(url) {
    var m = (url || location.href).match(/\/address\/(0x[a-fA-F0-9]{40})/);
    return m ? m[1] : null;
  }

  /* ---------------- 样式（全部放进 shadow root）---------------- */
  var CSS = `
/* 配色与主程序同一套 token 口径；.light 由 iframe 通过 postMessage 通知后加上，
   没收到消息时退回系统偏好，保证外壳不会和内容一深一浅。 */
:host{all:initial;}
*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",
  "PingFang SC","Microsoft YaHei",sans-serif;}
.shell{
  --bg:#0F1011; --card:#17181A; --card-2:#1D1F21; --card-3:#232528;
  --divider:#25272A; --line-2:#2F3236; --line-3:#3A3E43;
  --t1:#F2F3F4; --t2:#B9BDC2; --t3:#7C8288; --t4:#565B61;
  --green:#4FBE87; --green-bright:#6FD79A; --red:#E5605F;
  --lift:0 1px 2px rgba(0,0,0,.34),0 18px 56px rgba(0,0,0,.55);
}
.shell.light{
  --bg:#FAFAFA; --card:#FFFFFF; --card-2:#FAFAFB; --card-3:#F4F5F6;
  --divider:#E7E8EA; --line-2:#DDDFE2; --line-3:#C9CCD1;
  --t1:#101113; --t2:#4A4F55; --t3:#787E85; --t4:#A2A8AF;
  --green:#12855A; --green-bright:#0E9F63; --red:#C0392F;
  --lift:0 1px 3px rgba(16,17,19,.08),0 18px 48px rgba(16,17,19,.14);
}
@media (prefers-color-scheme:light){
  .shell:not(.dark){
    --bg:#FAFAFA; --card:#FFFFFF; --card-2:#FAFAFB; --card-3:#F4F5F6;
    --divider:#E7E8EA; --line-2:#DDDFE2; --line-3:#C9CCD1;
    --t1:#101113; --t2:#4A4F55; --t3:#787E85; --t4:#A2A8AF;
    --green:#12855A; --green-bright:#0E9F63; --red:#C0392F;
    --lift:0 1px 3px rgba(16,17,19,.08),0 18px 48px rgba(16,17,19,.14);
  }
}
.shell{
  position:fixed;z-index:2147483000;display:flex;flex-direction:column;
  background:var(--bg);border:1px solid var(--line-2);border-radius:16px;overflow:hidden;
  box-shadow:var(--lift);
  opacity:0;transform:translateY(8px) scale(.985);
  transition:opacity .2s cubic-bezier(.22,.61,.36,1),
             transform .2s cubic-bezier(.22,.61,.36,1);
}
.shell.on{opacity:1;transform:none;}
.shell.max{border-radius:0;}
.shell.dragging,.shell.sizing{transition:none;}
.shell.dragging iframe,.shell.sizing iframe{pointer-events:none;}

.bar{
  display:flex;align-items:center;gap:8px;height:40px;padding:0 8px 0 12px;flex:none;
  background:var(--bg);border-bottom:1px solid var(--divider);
  cursor:grab;user-select:none;
}
.bar.grabbing{cursor:grabbing;}
.mark{
  width:22px;height:22px;border-radius:6px;flex:none;display:grid;place-items:center;
  background:var(--bg);color:var(--green-bright);
}
.mark svg{width:19px;height:19px;}
.title{font-size:14px;font-weight:900;color:var(--t1);white-space:nowrap;
  letter-spacing:-.055em;line-height:1;display:flex;align-items:baseline;gap:6px;}
.title em{font-style:normal;color:var(--green-bright);font-weight:900;
  font-size:1.28em;letter-spacing:-.06em;margin-left:-.04em;position:relative;z-index:1;}
.lock{position:relative;display:inline-flex;align-items:baseline;}
.bline{
  position:absolute;left:-8%;top:50%;width:116%;height:158%;
  transform:translateY(-44%);            /* 偏下穿过字腰，压中间会把小字号搞糊 */
  stroke:#F0B90E;opacity:.92;pointer-events:none;z-index:0;
}
.shell.light .bline{stroke:#B07C06;}
/* 只抬 .wm —— 写成 .lock > * 会连 .bline 一起改成 relative（同权重后写的赢），
   绝对定位一失效，116%×158% 的 SVG 就会把标题栏撑爆。踩过一次。 */
.lock .wm{position:relative;z-index:1;font-style:normal;}
.title i{font-style:normal;font-size:10.5px;font-weight:560;color:var(--t3);
  letter-spacing:.01em;}
.ca{
  font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:var(--t3);
  background:var(--card-2);border:1px solid var(--divider);border-radius:999px;
  padding:2px 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px;
}
.dot{width:6px;height:6px;border-radius:50%;background:var(--t4);flex:none;}
.dot.up{background:var(--green);box-shadow:0 0 0 3px rgba(79,190,135,.16);}
.dot.down{background:var(--red);box-shadow:0 0 0 3px rgba(229,96,95,.16);}
.spacer{flex:1;}
.btn{
  width:26px;height:26px;border:0;border-radius:8px;background:none;color:var(--t3);
  display:grid;place-items:center;cursor:pointer;flex:none;
  transition:background .14s,color .14s;
}
.btn:hover{background:var(--card-2);color:var(--t1);}
.btn.x:hover{background:rgba(229,96,95,.14);color:var(--red);}
.btn svg{width:13px;height:13px;}

/* 模式切换段控件 —— 和主程序里 dock-tabs 是同一套语言：
   药丸轨道、选中态用底色而不是描边 */
.seg{display:flex;gap:2px;padding:2px;border-radius:999px;background:var(--card-2);
  margin-right:4px;flex:none;}
.seg-b{
  width:26px;height:22px;border:0;border-radius:999px;background:none;color:var(--t3);
  display:grid;place-items:center;cursor:pointer;transition:background .14s,color .14s;
}
.seg-b:hover{color:var(--t1);}
.seg-b.on{background:var(--card);color:var(--green-bright);
  box-shadow:0 1px 2px rgba(0,0,0,.18);}
.seg-b svg{width:14px;height:14px;}

/* 全屏页面模式：铺满视口，标题栏留着（可以切回悬浮窗），
   拖动与缩放热区全部禁用 */
.shell.page{
  left:0!important;top:0!important;width:100vw!important;height:100vh!important;
  border-radius:0;border:0;box-shadow:none;
}
.shell.page .bar{cursor:default;height:44px;}
.shell.page .rz{display:none;}
.shell.page #b-max,.shell.page #b-min{display:none;}

iframe{flex:1;width:100%;border:0;background:var(--bg);display:block;}

.rz{position:absolute;z-index:5;}
.rz.l{left:0;top:40px;bottom:0;width:6px;cursor:ew-resize;}
.rz.b{left:0;right:0;bottom:0;height:6px;cursor:ns-resize;}
.rz.bl{left:0;bottom:0;width:16px;height:16px;cursor:nesw-resize;}
.rz.bl::after{
  content:"";position:absolute;left:5px;bottom:5px;width:7px;height:7px;
  border-left:1.5px solid var(--line-3);border-bottom:1.5px solid var(--line-3);
  border-radius:0 0 0 2px;
}
.shell.max .rz{display:none;}

.down{
  flex:1;display:flex;flex-direction:column;gap:12px;align-items:flex-start;
  padding:24px;color:var(--t2);font-size:12.5px;line-height:1.75;overflow:auto;
}
.down h3{margin:0;font-size:14.5px;color:var(--t1);font-weight:620;letter-spacing:-.01em;}
.down p{margin:0;color:var(--t3);}
.down code{
  display:block;width:100%;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;
  background:var(--card);border:1px solid var(--divider);border-radius:10px;
  padding:11px 13px;color:var(--green-bright);white-space:pre-wrap;word-break:break-all;
}
.row{display:flex;gap:8px;align-items:center;width:100%;}
.row input{
  flex:1;height:32px;background:var(--card);border:1px solid var(--divider);
  border-radius:10px;color:var(--t1);padding:0 11px;font-size:12px;outline:none;
}
.row input:focus{border-color:var(--line-3);}
.act{
  height:32px;padding:0 15px;border:0;border-radius:10px;
  background:var(--green-bright);color:#fff;
  font-size:12px;font-weight:620;cursor:pointer;transition:filter .14s;flex:none;
}
.act:hover{filter:brightness(1.08);}
.act.ghost{background:var(--card);color:var(--t2);border:1px solid var(--divider);}
.act.ghost:hover{background:var(--card-2);filter:none;}

.bubble{
  --bg:#0F1011; --card:#17181A; --divider:#25272A;
  --green:#4FBE87; --green-bright:#6FD79A;
  --lift:0 1px 2px rgba(0,0,0,.34),0 14px 40px rgba(0,0,0,.5);
  position:fixed;z-index:2147483000;width:48px;height:48px;border-radius:50%;
  border:1px solid var(--divider);cursor:pointer;background:var(--card);
  display:grid;place-items:center;color:var(--green-bright);
  box-shadow:var(--lift);
  transition:transform .18s cubic-bezier(.22,.61,.36,1);
}
.bubble.light{
  --card:#FFFFFF; --divider:#E7E8EA; --green:#12855A; --green-bright:#0E9F63;
  --lift:0 1px 3px rgba(16,17,19,.08),0 14px 36px rgba(16,17,19,.16);
}
@media (prefers-color-scheme:light){
  .bubble:not(.dark){
    --card:#FFFFFF; --divider:#E7E8EA; --green:#12855A; --green-bright:#0E9F63;
    --lift:0 1px 3px rgba(16,17,19,.08),0 14px 36px rgba(16,17,19,.16);
  }
}
.bubble:hover{transform:scale(1.07);}
.bubble svg{width:21px;height:21px;}
.bubble .pip{
  position:absolute;right:0;top:0;width:9px;height:9px;border-radius:50%;
  background:var(--green);border:2px solid var(--card);
}
@media (prefers-reduced-motion:reduce){*{transition:none!important;}}
`;

  /* 方案 01 的 X 单独抠出来当图标：两条平切端斜笔，还原 Inter 900 的字形 */
  var BLINE = '<svg class="bline" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true" focusable="false"><polyline points="1,27 17,22 29,25 46,16 61,22 75,13 89,18 99,8" fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var LOGO = '<svg viewBox="0 0 32 32"><polygon points="5,4 12.4,4 27,28 19.6,28"' +
    ' fill="currentColor"/><polygon points="27,4 19.6,4 5,28 12.4,28"' +
    ' fill="currentColor"/></svg>';
  var I = {
    min: '<svg viewBox="0 0 24 24" fill="none"><path d="M5 12h14" stroke="currentColor"' +
         ' stroke-width="2" stroke-linecap="round"/></svg>',
    max: '<svg viewBox="0 0 24 24" fill="none"><rect x="4" y="4" width="16" height="16"' +
         ' rx="2" stroke="currentColor" stroke-width="1.8"/></svg>',
    restore: '<svg viewBox="0 0 24 24" fill="none"><rect x="4" y="8" width="12"' +
         ' height="12" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 4h12v12"' +
         ' stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    open: '<svg viewBox="0 0 24 24" fill="none"><path d="M14 4h6v6M20 4l-8 8"' +
         ' stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>' +
         '<path d="M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4"' +
         ' stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18"' +
       ' stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    float: '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="5" width="13" height="10"' +
       ' rx="2" stroke="currentColor" stroke-width="1.8"/><rect x="9" y="11" width="12"' +
       ' height="9" rx="2" fill="currentColor" fill-opacity=".14"' +
       ' stroke="currentColor" stroke-width="1.8"/></svg>',
    page: '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="16"' +
       ' rx="2.5" stroke="currentColor" stroke-width="1.8"/><path d="M3 8.5h18"' +
       ' stroke="currentColor" stroke-width="1.8"/></svg>'
  };

  /* ---------------- 构建 ---------------- */
  function defaultBox() {
    var w = Math.min(560, Math.max(MIN_W, Math.round(window.innerWidth * 0.34)));
    var h = Math.min(Math.round(window.innerHeight * 0.82), Math.max(MIN_H, 720));
    return { left: window.innerWidth - w - 22, top: 74, width: w, height: h };
  }

  function build() {
    host = document.createElement('div');
    host.id = HOST_ID;
    root = host.attachShadow({ mode: 'open' });
    var st = document.createElement('style');
    st.textContent = CSS;
    root.appendChild(st);

    shell = document.createElement('div');
    shell.className = 'shell';
    shell.innerHTML =
      '<div class="bar" part="bar">' +
        // 这里原来在 wordmark 前面又放了一个 LOGO（就是个 X 字形），
        // 而 wordmark 的识别点本来就是 Meme**X** 那个 X ——
        // 两个 X 挨着渲染出来是「X Meme X Agent」，读起来像卡带。
        // 字标自己就是 logo，不需要再前置一个图标。
        // 折线与主程序 hero / 顶栏同一套几何，纯 SVG 不吃字体，
        // 所以挂在别人页面上也不会走形。
        '<span class="title"><span class="lock">' + BLINE +
          '<b class="wm">Meme<em>X</em></b></span><i>Agent</i></span>' +
        '<span class="dot" id="dot"></span>' +
        '<span class="ca" id="ca" hidden></span>' +
        '<span class="spacer"></span>' +
        '<span class="seg" role="group" aria-label="显示模式">' +
          '<button class="seg-b on" id="b-float" title="悬浮窗模式">' + I.float + '</button>' +
          '<button class="seg-b" id="b-page" title="全屏页面模式">' + I.page + '</button>' +
        '</span>' +
        '<button class="btn" id="b-open" title="在新标签页打开">' + I.open + '</button>' +
        '<button class="btn" id="b-min" title="收起为悬浮球">' + I.min + '</button>' +
        '<button class="btn" id="b-max" title="最大化">' + I.max + '</button>' +
        '<button class="btn x" id="b-x" title="关闭">' + I.x + '</button>' +
      '</div>' +
      '<div id="body" style="flex:1;display:flex;min-height:0"></div>' +
      '<div class="rz l"></div><div class="rz b"></div><div class="rz bl"></div>';
    root.appendChild(shell);

    bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.hidden = true;
    bubble.innerHTML = LOGO + '<span class="pip"></span>';
    bubble.title = 'MemeX Agent（点击展开）';
    root.appendChild(bubble);

    document.documentElement.appendChild(host);

    root.getElementById('b-x').onclick = function () { setOpen(false); };
    root.getElementById('b-min').onclick = collapse;
    root.getElementById('b-max').onclick = toggleMax;
    root.getElementById('b-float').onclick = function () { setMode('float'); };
    root.getElementById('b-page').onclick = function () { setMode('page'); };
    root.getElementById('b-open').onclick = function () {
      window.open((state.standalone ? chrome.runtime.getURL('panel.html') : state.origin) + (state.lastQuery
        ? '?q=' + encodeURIComponent(state.lastQuery) : ''), '_blank');
    };
    bubble.onclick = expand;

    dragify(root.querySelector('.bar'));
    sizify(root.querySelector('.rz.l'), 'l');
    sizify(root.querySelector('.rz.b'), 'b');
    sizify(root.querySelector('.rz.bl'), 'bl');
    applyBox();
  }

  function applyBox() {
    var b = state.box || defaultBox();
    state.box = b;
    if (state.mode === 'page') return;      // 全屏由 CSS 接管
    if (state.maximized) {
      Object.assign(shell.style, { left: '0px', top: '0px',
        width: window.innerWidth + 'px', height: window.innerHeight + 'px' });
    } else {
      Object.assign(shell.style, { left: b.left + 'px', top: b.top + 'px',
        width: b.width + 'px', height: b.height + 'px' });
    }
  }

  function clampBox() {
    var b = state.box;
    b.width = Math.max(MIN_W, Math.min(b.width, window.innerWidth));
    b.height = Math.max(MIN_H, Math.min(b.height, window.innerHeight));
    b.left = Math.max(6 - b.width + 90, Math.min(b.left, window.innerWidth - 90));
    b.top = Math.max(0, Math.min(b.top, window.innerHeight - 40));
  }

  function persist() {
    try {
      chrome.storage.local.set({ panelBox: state.box, panelMax: state.maximized,
                                 panelMode: state.mode });
    } catch (e) { /* 扩展上下文可能已失效 */ }
  }

  /* ---------------- 拖动 ---------------- */
  function dragify(bar) {
    bar.addEventListener('pointerdown', function (e) {
      if (e.target.closest('.btn') || state.maximized) return;
      var sx = e.clientX, sy = e.clientY;
      var ox = state.box.left, oy = state.box.top;
      bar.classList.add('grabbing');
      shell.classList.add('dragging');
      bar.setPointerCapture(e.pointerId);
      function mv(ev) {
        state.box.left = ox + (ev.clientX - sx);
        state.box.top = oy + (ev.clientY - sy);
        clampBox();
        applyBox();
      }
      function up() {
        bar.removeEventListener('pointermove', mv);
        bar.removeEventListener('pointerup', up);
        bar.classList.remove('grabbing');
        shell.classList.remove('dragging');
        persist();
      }
      bar.addEventListener('pointermove', mv);
      bar.addEventListener('pointerup', up);
    });
    bar.addEventListener('dblclick', function (e) {
      if (!e.target.closest('.btn')) toggleMax();
    });
  }

  /* ---------------- 缩放 ---------------- */
  function sizify(handle, mode) {
    handle.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      var sx = e.clientX, sy = e.clientY;
      var b0 = Object.assign({}, state.box);
      shell.classList.add('sizing');
      handle.setPointerCapture(e.pointerId);
      function mv(ev) {
        var dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (mode === 'l' || mode === 'bl') {
          var w = b0.width - dx;
          if (w >= MIN_W) { state.box.width = w; state.box.left = b0.left + dx; }
        }
        if (mode === 'b' || mode === 'bl') {
          state.box.height = Math.max(MIN_H, b0.height + dy);
        }
        clampBox();
        applyBox();
      }
      function up() {
        handle.removeEventListener('pointermove', mv);
        handle.removeEventListener('pointerup', up);
        shell.classList.remove('sizing');
        persist();
      }
      handle.addEventListener('pointermove', mv);
      handle.addEventListener('pointerup', up);
    });
  }

  function setMode(mode) {
    if (mode === state.mode) return;
    state.mode = mode;
    var page = mode === 'page';
    shell.classList.toggle('page', page);
    if (page) {
      // 进全屏时把宿主页面滚动锁住，否则背景会在面板下面跟着滚
      document.documentElement.style.overflow = 'hidden';
    } else {
      document.documentElement.style.overflow = '';
      state.maximized = false;
      shell.classList.remove('max');
      applyBox();
    }
    root.getElementById('b-float').classList.toggle('on', !page);
    root.getElementById('b-page').classList.toggle('on', page);
    persist();
  }

  function toggleMax() {
    state.maximized = !state.maximized;
    shell.classList.toggle('max', state.maximized);
    root.getElementById('b-max').innerHTML = state.maximized ? I.restore : I.max;
    root.getElementById('b-max').title = state.maximized ? '还原' : '最大化';
    applyBox();
    persist();
  }

  function collapse() {
    state.collapsed = true;
    shell.classList.remove('on');
    setTimeout(function () {
      shell.style.display = 'none';
      bubble.hidden = false;
      var b = state.box;
      bubble.style.left = Math.min(window.innerWidth - 58,
        Math.max(12, b.left + b.width - 52)) + 'px';
      bubble.style.top = Math.max(12, b.top) + 'px';
    }, 180);
  }

  function expand() {
    state.collapsed = false;
    bubble.hidden = true;
    shell.style.display = '';
    requestAnimationFrame(function () { shell.classList.add('on'); });
  }

  /* ---------------- 面板内容 ---------------- */
  function mountIframe(query) {
    var body = root.getElementById('body');
    // 跟随宿主页面的语言 —— 用户把行情站设成英文，面板也应该是英文
    var hostLang = (document.documentElement.getAttribute('lang') || '')
      .toLowerCase().indexOf('zh') === 0 ? 'zh'
      : (document.documentElement.getAttribute('lang') ? 'en' : '');
    var base = state.standalone
      ? chrome.runtime.getURL('panel.html') + '?embed=1'
      : state.origin + '/?embed=1';
    var tag = state.standalone ? 'standalone' : state.origin;
    var url = base +
      (hostLang ? '&lang=' + hostLang : '') +
      (query ? '&q=' + encodeURIComponent(query) : '');
    if (iframe && iframe.dataset.origin === tag) {
      // 已挂载：用 postMessage 推新查询，不重载
      if (query) {
        state.lastQuery = query;
        try { iframe.contentWindow.postMessage(
          { type: 'memex-agent:ask', query: query }, '*'); } catch (e) {}
      }
      return;
    }
    body.innerHTML = '';
    iframe = document.createElement('iframe');
    iframe.dataset.origin = tag;
    iframe.src = url;
    iframe.setAttribute('title', 'MemeX Agent 分析面板');
    body.appendChild(iframe);
    state.lastQuery = query || null;
  }

  function mountDown(info) {
    iframe = null;
    var body = root.getElementById('body');
    body.innerHTML =
      '<div class="down">' +
        '<h3>本地服务没连上</h3>' +
        '<p>悬浮窗只是界面，分析逻辑跑在本地的 Python 服务里。先启动它：</p>' +
        '<code>cd "MemeX Agent" &amp;&amp; python3 server.py</code>' +
        '<p>启动后点下面的重试。默认端口 8899，改过端口就在这里改：</p>' +
        '<div class="row"><input id="orig" value="' + state.origin + '">' +
          '<button class="act ghost" id="save-orig">保存</button></div>' +
        '<div class="row"><button class="act" id="retry">重新连接</button>' +
          '<button class="act ghost" id="copy">复制启动命令</button></div>' +
        (info && info.error ? '<p style="color:#de5759">' + info.error + '</p>' : '') +
        '<div class="row"><button class="act" id="go-standalone">'
          + '改用扩展内置引擎（不需要本地服务）</button></div>' +
      '</div>';
    root.getElementById('go-standalone').onclick = function () {
      state.standalone = true;
      try { chrome.storage.local.set({ standalone: true }); } catch (e) {}
      connect(state.lastQuery);
    };
    root.getElementById('retry').onclick = function () { connect(state.lastQuery); };
    root.getElementById('copy').onclick = function () {
      navigator.clipboard.writeText('cd "MemeX Agent" && python3 server.py');
      this.textContent = '已复制 ✓';
    };
    root.getElementById('save-orig').onclick = function () {
      var inp = root.getElementById('orig');
      var v = safeServerOrigin(inp.value);
      if (!v) {
        // 静默忽略最难排查 —— 用户会以为保存成功了，然后一直连不上
        inp.style.borderColor = '#de5759';
        inp.title = self.MEMEX_ORIGIN_HINT;
        var tip = root.getElementById('orig-err');
        if (!tip) {
          tip = document.createElement('p');
          tip.id = 'orig-err';
          tip.style.color = '#de5759';
          inp.parentNode.parentNode.insertBefore(tip, inp.parentNode.nextSibling);
        }
        tip.textContent = self.MEMEX_ORIGIN_HINT;
        return;
      }
      inp.style.borderColor = '';
      state.origin = v;
      state.standalone = false;      // 填了地址就是要走本地服务
      try {
        chrome.storage.local.set({ standalone: false });
        chrome.runtime.sendMessage({ type: 'setOrigin', origin: v }, function () {
          connect(state.lastQuery);
        });
      } catch (e) { connect(state.lastQuery); }
    };
  }

  function setDot(up) {
    var d = root.getElementById('dot');
    d.className = 'dot ' + (up === null ? '' : up ? 'up' : 'down');
    d.title = up ? '本地服务已连接' : '本地服务未连接';
  }

  function setCA(ca) {
    var el = root.getElementById('ca');
    if (!ca) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = ca.slice(0, 8) + '…' + ca.slice(-6);
    el.title = ca;
  }

  function connect(query) {
    setDot(null);
    if (state.standalone) {          // 没有外部依赖，没什么可探测的
      setDot(true);
      mountIframe(query);
      return;
    }
    var done = false;
    function fallback(info) { if (!done) { done = true; setDot(false); mountDown(info); } }
    try {
      chrome.runtime.sendMessage({ type: 'probe' }, function (res) {
        if (done) return;
        done = true;
        if (res && res.up) { setDot(true); mountIframe(query); }
        else { setDot(false); mountDown(res); }
      });
      setTimeout(function () { fallback({ error: '探测超时' }); }, 3500);
    } catch (e) { fallback({ error: '扩展上下文失效，刷新页面重试' }); }
  }

  /* ---------------- 开合 ---------------- */
  function setOpen(on, query) {
    if (!host) build();
    state.open = on;
    if (!on) {
      document.documentElement.style.overflow = '';
      shell.classList.remove('on');
      bubble.hidden = true;
      setTimeout(function () { if (!state.open) host.style.display = 'none'; }, 200);
      return;
    }
    host.style.display = '';
    if (state.pendingMode) { var m = state.pendingMode; state.pendingMode = null; setMode(m); }
    if (state.collapsed) expand();
    shell.style.display = '';
    requestAnimationFrame(function () { shell.classList.add('on'); });
    var q = query || detectCA() || detectWallet();
    setCA(detectCA());
    connect(q);
  }

  /* ---------------- 恢复上次的位置尺寸 ---------------- */
  try {
    chrome.storage.local.get(['panelBox', 'panelMax', 'panelMode', 'serverOrigin'],
      function (r) {
        if (r.panelBox) state.box = r.panelBox;
        if (r.panelMax) state.maximized = true;
        if (r.panelMode === 'page') state.pendingMode = 'page';
        // 同样在读侧校验 —— 存储里的坏值不能直接变成 iframe 的 src
        if (r.serverOrigin && safeServerOrigin(r.serverOrigin))
          state.origin = safeServerOrigin(r.serverOrigin);
        if (r.standalone === false) state.standalone = false;
      });
  } catch (e) {}

  /* ---------------- 消息 & SPA 路由变化 ---------------- */
  chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
    if (!msg || msg.type !== 'toggle') return;
    if (msg.origin && safeServerOrigin(msg.origin))
      state.origin = safeServerOrigin(msg.origin);
    if (msg.query) { if (!state.open) setOpen(true, msg.query); else mountIframe(msg.query); }
    else setOpen(!state.open || state.collapsed ? true : false);
    reply && reply({ ok: true, open: state.open });
  });

  /* iframe 里的主程序切主题时会 postMessage 过来，外壳跟着换，
     避免标题栏和内容一深一浅。 */
  window.addEventListener('message', function (e) {
    // 只认自己挂的那个 iframe 发来的消息，页面上其它 iframe 一律忽略
    if (!iframe || e.source !== iframe.contentWindow) return;
    var d = e.data || {};
    if (d.type !== 'memex-agent:theme' || !shell) return;
    shell.classList.toggle('light', d.theme === 'light');
    shell.classList.toggle('dark', d.theme !== 'light');
    if (bubble) {
      bubble.classList.toggle('light', d.theme === 'light');
      bubble.classList.toggle('dark', d.theme !== 'light');
    }
  });

  var lastHref = location.href;
  setInterval(function () {
    if (location.href === lastHref) return;
    lastHref = location.href;
    if (!state.open || !host || host.style.display === 'none') return;
    var ca = detectCA();
    setCA(ca);
    if (ca && ca !== state.lastQuery) mountIframe(ca);   // 跟着页面切币
  }, 900);

  window.addEventListener('resize', function () {
    if (!host || !state.box) return;
    clampBox(); applyBox();
  });
})();
