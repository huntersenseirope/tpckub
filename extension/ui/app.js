// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/* MemeX Agent — 前端主逻辑（无依赖）
   SSE 流式接收 → 思考链逐条落地 → 卡片错峰入场 → 结论打字机输出 */
(function () {
'use strict';

var $ = function (s, r) { return (r || document).querySelector(s); };
var stream = $('#stream'), input = $('#input'), sendBtn = $('#send');
var statusDot = $('#status-dot'), statusText = $('#status-text');
var chips = $('#chips'), dockToken = $('#dock-token'), dockWatch = $('#dock-watch');
var busy = false, es = null, lastHeader = null, dockChart = null;

/* ─────────── 工具 ─────────── */
/* app.js 里没有语言全局变量 —— i18n.js 是 DOM 级的，语言状态存在 localStorage
   的 memex-lang 里（键名用连字符，不是冒号）。 */
function isEn() {
  try { return localStorage.getItem('memex-lang') === 'en'; } catch (e) { return false; }
}
/** 双语字面量。拼装出来的句子进不了 DOM 级词典（「绑定于 8月17日 · 上次校验…」
 *  这种），所以这一类在源头就按语言生成。
 *  名字**不要**取单字母：renderSettings 里已经有 `var L = cfg.llm`，
 *  同名会把这个函数在整个函数体内遮掉，报 "L is not a function"。 */
function bilingual(zh, en) { return isEn() ? en : zh; }

/** unix 秒 → 「今天 14:32」/「8月18日」。绑定状态条用。 */
function fmtWhen(sec) {
  if (!sec) return '';
  var d = new Date(sec * 1000), now = new Date();
  var hm = String(d.getHours()).padStart(2, '0') + ':'
         + String(d.getMinutes()).padStart(2, '0');
  var sameDay = d.toDateString() === now.toDateString();
  var en = isEn();
  if (sameDay) return (en ? 'today ' : '今天 ') + hm;
  var yd = new Date(now.getTime() - 86400000);
  if (d.toDateString() === yd.toDateString()) return (en ? 'yesterday ' : '昨天 ') + hm;
  return en
    ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

/** 放进 href / src 的 URL 必须走这里，**不能只用 esc()**。
 *
 *  esc() 只做 HTML 转义，`javascript:alert(1)` 原样穿过去 —— 于是就成了一个
 *  可点击的 XSS。而这些 URL 里有一大类是**完全由攻击者控制**的：代币的
 *  socials.website / telegram / twitter 来自链上元数据，发币者想写什么就写什么。
 *  恶意代币把 website 设成 javascript: 伪协议，用户分析完点一下「官网」，
 *  脚本就在扩展面板里执行了 —— 而面板是扩展页面，能碰 chrome.storage。
 *
 *  只放行 http/https 绝对 URL。协议相对（//host）也不放：面板的源是
 *  chrome-extension://，//host 会解析成 chrome-extension://host。
 */
function safeUrl(u) {
  var t = String(u == null ? '' : u).trim();
  return /^https?:\/\//i.test(t) ? esc(t) : '';
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function usd(v) {
  v = Number(v) || 0;
  var a = Math.abs(v), s = v < 0 ? '-' : '';
  if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(2) + 'K';
  if (a >= 1) return s + '$' + a.toFixed(2);
  if (a === 0) return '$0';
  return s + '$' + a.toPrecision(3);
}
function pctS(v, d) { return ((Number(v) || 0) * 100).toFixed(d == null ? 1 : d) + '%'; }
function sgn(v, d) {
  var n = (Number(v) || 0) * 100;
  return (n >= 0 ? '+' : '') + n.toFixed(d == null ? 1 : d) + '%';
}
function cls(v) { return (Number(v) || 0) >= 0 ? 'up' : 'down'; }
function nfmt(v) { return (Number(v) || 0).toLocaleString('en-US'); }
function short(a, h, t) { a = String(a || ''); return a.slice(0, h || 6) + '…' + a.slice(-(t || 4)); }
function age(sec) {
  sec = Number(sec) || 0;
  if (!sec) return '—';
  if (sec < 3600) return Math.floor(sec / 60) + 'm';
  if (sec < 86400) return (sec / 3600).toFixed(1) + 'h';
  return (sec / 86400).toFixed(1) + 'd';
}
function ago(ts) {
  if (!ts) return '';
  var s = Date.now() / 1000 - ts;
  if (s < 60) return Math.floor(s) + '秒前';
  if (s < 3600) return Math.floor(s / 60) + '分钟前';
  if (s < 86400) return Math.floor(s / 3600) + '小时前';
  return Math.floor(s / 86400) + '天前';
}
function toneColor(t) {
  return t === 'good' ? 'var(--green)' : t === 'bad' ? 'var(--red)'
       : t === 'warn' ? 'var(--yellow)' : 'var(--t2)';
}
function scoreColor(s) {
  return s >= 70 ? 'var(--green)' : s >= 45 ? 'var(--yellow)' : 'var(--red)';
}
function node(html) {
  var d = document.createElement('div');
  d.innerHTML = html.trim();
  return d.firstElementChild;
}

/* ─────────── 极简 Markdown ─────────── */
function md(src) {
  var lines = String(src || '').split('\n'), out = [], inList = false;
  var inline = function (t) {
    return esc(t)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  };
  for (var i = 0; i < lines.length; i++) {
    var L = lines[i];
    if (/^\s*-\s+/.test(L)) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push('<li>' + inline(L.replace(/^\s*-\s+/, '')) + '</li>');
      continue;
    }
    if (inList) { out.push('</ul>'); inList = false; }
    if (/^###\s+/.test(L)) out.push('<h3>' + inline(L.slice(4)) + '</h3>');
    else if (/^##\s+/.test(L)) out.push('<h2>' + inline(L.slice(3)) + '</h2>');
    else if (/^>\s?/.test(L)) out.push('<blockquote>' + inline(L.replace(/^>\s?/, '')) + '</blockquote>');
    else if (/^---+$/.test(L.trim())) out.push('<hr>');
    else if (L.trim()) out.push('<p>' + inline(L) + '</p>');
  }
  if (inList) out.push('</ul>');
  return out.join('');
}

/* ─────────── 消息骨架 ─────────── */
/* 只有用户本来就贴在底部时才自动跟随，避免往回翻的时候被拽走 */
function atBottom() {
  return stream.scrollHeight - stream.scrollTop - stream.clientHeight < 140;
}
function scrollDown() {
  if (!atBottom()) return;
  requestAnimationFrame(function () { stream.scrollTop = stream.scrollHeight; });
}
function addUser(text) {
  var m = node('<div class="msg msg-user"><div class="bubble"></div></div>');
  var b = $('.bubble', m);
  b.innerHTML = esc(text).replace(/(0x[a-fA-F0-9]{40})/g, '<span class="mono">$1</span>');
  stream.appendChild(m); scrollDown(); return m;
}
function addAgent() {
  var m = node(
    '<div class="msg msg-agent">' +
      '<div class="avatar"><svg viewBox="0 0 24 24" fill="none">' +
      '<path d="M3 17.5l5.2-9.2L12 14l2.6-4 6.4 7.5" stroke="currentColor" ' +
      'stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg></div>' +
      '<div class="agent-body">' +
        '<div class="trace open"><button class="trace-head" type="button">' +
          '<div class="spin"></div><span class="trace-label">分析中…</span>' +
          '<svg class="chev" viewBox="0 0 24 24" width="12" height="12" fill="none">' +
          '<path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2" ' +
          'stroke-linecap="round"/></svg>' +
        '</button><div class="trace-list"><div class="trace-inner"></div></div></div>' +
        '<div class="cards"></div><div class="md"></div>' +
      '</div>' +
    '</div>');
  $('.trace-head', m).onclick = function () { $('.trace', m).classList.toggle('open'); };
  stream.appendChild(m); scrollDown();
  return {
    root: m, trace: $('.trace', m), traceInner: $('.trace-inner', m),
    traceLabel: $('.trace-label', m), traceSpin: $('.spin', m),
    cards: $('.cards', m), md: $('.md', m), steps: {}
  };
}

var ICON_OK = '<svg class="ico" viewBox="0 0 24 24" fill="none"><path d="M20 6.5L9.5 17 4 11.5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
var ICON_X = '<svg class="ico" viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

function putStep(ui, d) {
  var row = ui.steps[d.id];
  if (!row) {
    row = node('<div class="trace-item"><div class="spin"></div><span></span></div>');
    ui.steps[d.id] = row;
    ui.traceInner.appendChild(row);
  }
  row.className = 'trace-item ' + (d.state === 'ok' ? 'ok' : d.state === 'fail' ? 'fail' : '');
  var ico = d.state === 'ok' ? ICON_OK : d.state === 'fail' ? ICON_X : '<div class="spin"></div>';
  row.innerHTML = ico + '<span>' + esc(d.text) + '</span>';
  ui.traceLabel.textContent = d.text;
  scrollDown();
}

function addCard(ui, html, delay) {
  var c = node(html);
  if (delay) c.style.animationDelay = delay + 'ms';
  ui.cards.appendChild(c);
  scrollDown();
  return c;
}

/* 打字机 */
/* 打字机的代次令牌。切换语言时会整段替换结论，如果这时打字机还在跑，
   它会继续往同一个容器里写旧文本，把替换覆盖掉 —— 现象是切了语言没反应，
   还可能看到残缺的 markdown（`**逐项结论*`）。所以切语言时把代次 +1，
   正在跑的那一轮下一帧就自己停手。 */
var typeGen = 0;

function typeMd(box, text) {
  var i = 0, len = text.length, stepN = Math.max(6, Math.round(len / 120));
  var mine = ++typeGen;
  box.classList.add('caret');
  return new Promise(function (res) {
    var tick = function () {
      if (mine !== typeGen) { box.classList.remove('caret'); return res(); }
      i = Math.min(len, i + stepN);
      var stick = atBottom();
      box.innerHTML = md(text.slice(0, i));
      if (stick) stream.scrollTop = stream.scrollHeight;
      if (i < len) setTimeout(tick, 16);
      else { box.classList.remove('caret'); res(); }
    };
    tick();
  });
}

/* ═══════════════ 卡片渲染 ═══════════════ */
var R = {};

R.token_header = function (d) {
  var links = [];
  /* 这三个 URL 来自代币的链上元数据 —— **发币者填什么就是什么**。
     safeUrl 返回空串说明它不是 http(s) 绝对 URL（伪协议、相对路径、垃圾数据），
     那就干脆不渲染这个链接，而不是留一个 href="" 的死链。 */
  var social = [[d.socials && d.socials.twitter, '𝕏 推特'],
                [d.socials && d.socials.telegram, 'TG'],
                [d.socials && d.socials.website, '官网']];
  social.forEach(function (it) {
    var href = safeUrl(it[0]);
    if (!href) return;
    links.push('<a class="chip-link" target="_blank" rel="noopener" href="' +
      href + '">' + it[1] + '</a>');
  });
  links.push('<a class="chip-link" target="_blank" rel="noopener" href="' +
    safeUrl(d.gmgn_url) + '">行情站 ↗</a>');
  links.push('<button class="chip-link" data-copy="' + esc(d.address) + '">' +
    esc(short(d.address, 8, 6)) + ' ⧉</button>');

  var ch = d.changes || {}, order = [['1m', ch['1m']], ['5m', ch['5m']],
    ['1h', ch['1h']], ['6h', ch['6h']], ['24h', ch['24h']]];

  return '<div class="card tk">' +
    '<div class="tk-top">' +
      '<img class="tk-logo hide-on-error" src="' + safeUrl(d.logo || '') + '" alt="">' +
      '<div class="tk-id"><div class="tk-sym">' + esc(d.symbol || '?') +
        alphaBadge(d.alpha) +
        '<span class="tag">' + esc(d.exchange || 'bsc') + '</span></div>' +
        '<div class="tk-name">' + esc(d.name || '') + ' · 开盘 ' + age(d.age_seconds) +
        '</div></div>' +
      '<div class="tk-price"><b>' + usd(d.price) + '</b>' +
        '<span class="' + cls(ch['24h']) + '">' + sgn(ch['24h']) + ' 24h</span></div>' +
    '</div>' +
    '<div class="tk-stats">' +
      '<div class="tk-stat"><i>市值</i><b>' + usd(d.market_cap) + '</b></div>' +
      '<div class="tk-stat"><i>流动性</i><b>' + usd(d.liquidity) + '</b></div>' +
      '<div class="tk-stat"><i>持有人</i><b>' + nfmt(d.holder_count) + '</b></div>' +
      '<div class="tk-stat"><i>24h 量</i><b>' + usd((d.volume || {})['24h']) + '</b></div>' +
    '</div>' +
    '<div class="tk-changes">' + order.map(function (o) {
      return '<div class="tk-chg"><i>' + o[0] + '</i><b class="' + cls(o[1]) + '">' +
        sgn(o[1]) + '</b></div>';
    }).join('') + '</div>' +
    '<div class="tk-links">' + links.join('') + '</div>' +
  '</div>';
};

function ring(score) {
  var r = 18, c = 2 * Math.PI * r, off = c * (1 - Math.max(0, Math.min(100, score)) / 100);
  return '<div class="score-ring"><svg width="44" height="44">' +
    '<circle class="track" cx="22" cy="22" r="' + r + '" fill="none" stroke-width="3.4"/>' +
    '<circle class="bar" cx="22" cy="22" r="' + r + '" fill="none" stroke-width="3.4" ' +
    'stroke="' + scoreColor(score) + '" stroke-dasharray="' + c.toFixed(1) + '" ' +
    'stroke-dashoffset="' + off.toFixed(1) + '"/></svg>' +
    '<b style="color:' + scoreColor(score) + '">' + score + '</b></div>';
}

function metricsHtml(ms) {
  if (!ms || !ms.length) return '';
  return '<div class="metrics">' + ms.map(function (m) {
    return '<div class="metric ' + esc(m.tone || '') + '"><i>' + esc(m.label) + '</i><b>' +
      esc(m.value) + '</b></div>';
  }).join('') + '</div>';
}
function signalsHtml(ss) {
  if (!ss || !ss.length) return '';
  return '<div class="signals">' + ss.map(function (s, i) {
    return '<div class="sig ' + esc(s.level) + '" style="animation-delay:' + (i * 28) + 'ms">' +
      '<span class="sig-dot"></span><span class="sig-text">' + esc(s.text) +
      (s.detail ? '<span class="sig-detail">' + esc(s.detail) + '</span>' : '') +
      '</span></div>';
  }).join('') + '</div>';
}
function skillHead(d, extra) {
  return '<div class="card-head">' + ring(d.score) +
    '<div style="flex:1;min-width:0"><div class="card-title">' + esc(d.title) + '</div>' +
    '<div class="verdict-line">' + esc(d.verdict) + '</div></div>' + (extra || '') + '</div>';
}

R.catalyst = function (d) {
  var dd = d.data || {};
  var a = dd.alpha;
  if (!dd.on_alpha) {
    return '<div class="card">' + skillHead(d) + '<div class="card-body">' +
      signalsHtml(d.signals) + '</div></div>';
  }
  var adj = dd.composite_adj || 0;
  var rows = [
    ['上线时间', alphaAgo(a.listed_ago), (a.listed_ago || 1e9) < 86400 ? 'good' : ''],
    ['Alpha ID', a.alpha_id || '—', ''],
    ['币安评分', a.score != null ? nfmt(a.score) : '—', ''],
    ['币安 24h 量', usd(a.bn_volume_24h), ''],
    ['币安 24h 笔数', nfmt(a.bn_trades_24h), ''],
    ['币安 24h 涨跌', sgn(a.bn_change_24h), cls(a.bn_change_24h) === 'up' ? 'good' : 'bad']
  ];
  var chips = [];
  if (a.hot_tag) chips.push('<span class="alpha fresh">官方 HOT</span>');
  if (a.listing_cex) chips.push('<span class="alpha">已上主站现货</span>');
  if (a.mul_point > 1) chips.push('<span class="tag warn">积分 ×' + a.mul_point + '</span>');
  if (a.online_tge) chips.push('<span class="tag good">TGE</span>');
  if (a.online_airdrop) chips.push('<span class="tag good">空投</span>');
  if (a.bn_exclusive) chips.push('<span class="tag good">币安独家</span>');
  if (!a.can_transfer) chips.push('<span class="tag">不可转出</span>');
  if (a.offsell || a.offline) chips.push('<span class="alpha dead">已停售</span>');

  return '<div class="card">' + skillHead(d,
      '<span class="card-sub">综合分调整 <b class="' + (adj >= 0 ? 'up' : 'down') +
      '">' + (adj >= 0 ? '+' : '') + adj + '</b></span>') +
    '<div class="card-body">' +
    (chips.length ? '<div class="tk-links" style="margin-bottom:11px">' +
      chips.join('') + '</div>' : '') +
    '<div class="tk-stats" style="grid-template-columns:repeat(3,1fr);margin-bottom:11px">' +
      rows.map(function (r) {
        return '<div class="tk-stat"><i>' + esc(r[0]) + '</i><b class="' +
          (r[2] === 'good' ? 'up' : r[2] === 'bad' ? 'down' : '') + '">' +
          esc(String(r[1])) + '</b></div>';
      }).join('') + '</div>' +
    signalsHtml(d.signals) + '</div></div>';
};

R.skill = function (d) {
  return '<div class="card">' + skillHead(d) +
    '<div class="card-body">' + metricsHtml(d.metrics) + signalsHtml(d.signals) +
    '</div></div>';
};

R.early_buyers = function (d) {
  var rows = (d.data && d.data.rows) || [];
  var grid = rows.map(function (r, i) {
    return '<div class="eb-cell ' + esc(r.status) + (r.smart ? ' smart' : '') +
      (r.risky ? ' risky' : '') + '" style="animation-delay:' + (i * 7) +
      'ms" title="#' + r.rank + ' ' + esc(short(r.address)) + ' · ' + esc(r.status_label) +
      ((r.tag_labels && r.tag_labels.length) ? ' · ' + esc(r.tag_labels.join(' / ')) : '') +
      '"></div>';
  }).join('');
  var COLORS = { hold: 'var(--red)', bought_more: 'var(--green-bright)',
    sold_part: 'var(--yellow)', sold: '#2c2c2c', transfered: '#3d3550' };
  var legend = [['bought_more', '加仓'], ['hold', '原封不动'], ['sold_part', '部分卖出'],
    ['sold', '清仓'], ['transfered', '转出']].map(function (l) {
    return '<span><i class="eb-key" style="background:' + COLORS[l[0]] + '"></i>' +
      l[1] + '</span>';
  }).join('') +
    '<span><i class="eb-key" style="background:#2c2c2c;box-shadow:0 0 0 1.5px ' +
    'var(--green-bright)"></i>聪明钱 / KOL</span>' +
    '<span><i class="eb-key" style="background:#2c2c2c;position:relative">' +
    '<b style="position:absolute;right:-1px;top:-1px;width:4px;height:4px;border-radius:50%;' +
    'background:var(--red)"></b></i>狙击 / 机器人</span>';
  var tc = (d.data && d.data.tag_count) || [];
  var tags = tc.length ? '<div class="tk-links" style="margin-bottom:11px">' +
    tc.map(function (t) {
      var bad = ['sniper', 'bundler', 'rat_trader', 'sandwich_bot', 'dex_bot',
                 'insider'].indexOf(t.tag) >= 0;
      var good = ['smart_degen', 'renowned', 'kol', 'bluechip_owner'].indexOf(t.tag) >= 0;
      return '<span class="tag ' + (bad ? 'bad' : good ? 'good' : '') + '">' +
        esc(t.label) + ' ×' + t.count + '</span>';
    }).join('') + '</div>' : '';
  return '<div class="card">' + skillHead(d) + '<div class="card-body">' +
    (rows.length ? '<div class="eb-grid">' + grid + '</div>' +
      '<div class="eb-legend" style="margin-bottom:12px">' + legend + '</div>' : '') +
    tags + metricsHtml(d.metrics) + signalsHtml(d.signals) + '</div></div>';
};

R.smart_money = function (d) {
  var comp = (d.data && d.data.composition) || [];
  var max = Math.max.apply(null, comp.map(function (c) { return c.count; }).concat([1]));
  var bars = comp.filter(function (c) { return c.count > 0; }).map(function (c, i) {
    return '<div class="comp-row"><span class="comp-label">' + esc(c.label) + '</span>' +
      '<div class="comp-bar"><div class="comp-fill ' + esc(c.tone) + '" style="width:' +
      (c.count / max * 100).toFixed(1) + '%;animation-delay:' + (i * 55) + 'ms"></div></div>' +
      '<span class="comp-num" style="color:' + toneColor(c.tone) + '">' +
      (c.count >= 1000 ? '1000+' : c.count) + '</span></div>';
  }).join('');

  var hs = ((d.data && d.data.holders) || []).slice(0, 10);
  var table = hs.length ? '<div class="tbl-wrap" style="margin-top:11px"><table class="tbl">' +
    '<thead><tr><th>#</th><th>地址</th><th>占比</th><th>持仓额</th><th>未实现</th>' +
    '<th>已实现</th><th>标签</th></tr></thead><tbody>' +
    hs.map(function (h, i) {
      return '<tr><td style="color:var(--t4)">' + (i + 1) + '</td>' +
        '<td class="mono">' + esc(short(h.address)) + '</td>' +
        '<td>' + pctS(h.percent, 2) + '</td><td>' + usd(h.usd) + '</td>' +
        '<td class="' + cls(h.unrealized) + '">' + usd(h.unrealized) + '</td>' +
        '<td class="' + cls(h.realized) + '">' + usd(h.realized) + '</td>' +
        '<td>' + (h.tag ? '<span class="tag">' + esc(h.tag) + '</span>' : '') +
        (h.tags || []).slice(0, 2).map(function (t) {
          return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</td></tr>';
    }).join('') + '</tbody></table></div>' : '';

  return '<div class="card">' + skillHead(d) + '<div class="card-body">' +
    metricsHtml(d.metrics) + bars + table + signalsHtml(d.signals) + '</div></div>';
};

R.kline = function (d) {
  var dd = d.data || {};
  var id = 'kc' + Math.random().toString(36).slice(2, 8);
  var html = '<div class="card">' + skillHead(d,
      '<span class="card-sub">' + esc(dd.resolution || '') + ' · ' +
      (dd.unit === 'mcap' ? '市值' : '价格') + '</span>') +
    '<div class="card-body"><div class="chart-box"><canvas id="' + id + '"></canvas>' +
    '<div class="chart-tip" id="' + id + 't"></div></div>' +
    '<div style="display:flex;gap:14px;font-size:10.5px;color:var(--t4);margin:6px 0 10px">' +
      '<span style="color:#f8b951">— EMA9</span><span style="color:#be73ff">— EMA21</span>' +
      '<span>支撑 ' + usd(dd.support) + '</span><span>阻力 ' + usd(dd.resistance) + '</span>' +
    '</div>' + metricsHtml(d.metrics) + signalsHtml(d.signals) + '</div></div>';
  return { html: html, after: function () {
    var cv = document.getElementById(id);
    if (!cv || !dd.candles) return;
    var ch = new Candles(cv, document.getElementById(id + 't'));
    ch.setData({ candles: dd.candles, ema9: dd.ema9, ema21: dd.ema21 });
  } };
};

R.x_narrative = function (d) {
  var dd = d.data || {};
  var p = dd.project, src = dd.source_tweet;
  var sec = [];

  var narr = (dd.narratives || []).length ? '<div class="narr-chips">' +
    dd.narratives.map(function (n) {
      return '<span class="narr">' + esc(n.label) + ' ×' + n.weight + '</span>';
    }).join('') + '</div>' : '';

  /* ── ① 全网讨论（主路，按讨论度排序）── */
  var sr = dd.search || {};
  /* engine 为空时不能留下悬空的「实时 · 」—— 词典是按整句匹配的，
     `实时 ·` 这个带尾分隔符的串查不到词条，切英文后它会原样留在页面上
     （英文截图里就是这么发现的）。所以有 engine 才拼分隔符。 */
  var stateNote = { fresh: '缓存命中',
    live: sr.engine ? '实时 · ' + sr.engine : '实时',
    stale: '旧缓存', queued: 'Bing 无结果，DDG 慢队列已接单',
    cooling: '搜索引擎冷却中' }[sr.state] || '';
  if ((sr.tweets || []).length) {
    sec.push(secTitle('全网讨论 · 讨论度 Top' + sr.tweets.length,
      (sr.all_count ? sr.all_count + ' 条命中' + (stateNote ? ' · ' : '') : '')
      + stateNote) +
      sr.tweets.map(tweetHtml).join(''));
  } else {
    sec.push(secTitle('全网讨论', (dd.window_hours || 24) + 'h 窗口内 0 条'
      + (stateNote ? ' · ' + stateNote : '')));
  }

  /* ── ② 历史讨论：窗口外，但叙事高峰常在这里 ── */
  if ((dd.historical || []).length) {
    var noWin = !(sr.tweets || []).length;
    sec.push(foldable('his', '历史讨论（' + dd.historical.length + ' 条）',
      '超出 ' + (dd.window_hours || 24) + 'h 窗口 · 按讨论度排序 · 不计分',
      dd.historical.map(tweetHtml).join(''), noWin));
  }

  /* ── ③ 叙事源推 ── */
  if (src) sec.push(secTitle('叙事源推', '行情源的 X 字段直接指向的首发推文') +
    tweetHtml(src));

  /* ── ④ 项目方 ── */
  if (p) {
    sec.push(secTitle('项目方账号', p.partial ? '时间线不可读，仅拿到单条源推' : null) +
      '<div class="tweet" style="background:var(--card-3)">' +
      '<img class="av hide-on-error" src="' + safeUrl(p.avatar || '') + '">' +
      '<div class="tweet-main"><div class="tweet-head"><b>' + esc(p.name || p.handle) +
      '</b><span>@' + esc(p.handle) + '</span></div>' +
      '<div class="tweet-eng"><span>' + nfmt(p.followers) + ' 粉丝</span>' +
      '<span>7d 发推 ' + p.posts_7d + '</span><span>均互动 ' + nfmt(p.avg_engagement) +
      '</span><a href="https://x.com/' + esc(p.handle) + '" target="_blank" ' +
      'rel="noopener">主页 ↗</a></div></div></div>');
  }

  /* ── ⑤ 打狗 KOL（补充）── */
  var kols = dd.kols || [];
  var cov = dd.coverage || {};
  if (kols.length) {
    sec.push(secTitle('打狗 KOL 在聊（' + kols.length + ' 人）',
      'KOL 池共 ' + (cov.pool_size || 0) + ' 人') +
      '<div class="kol-strip">' + kols.map(function (k) {
        var hrs = k.age_sec != null && k.age_sec < 1e11
          ? (k.age_sec / 3600).toFixed(1) + 'h前' : '';
        return '<div class="kol-pill' + (k.hard ? ' hard' : '') + '" title="已实现盈利 ' +
          usd(k.profit) + (k.evidence ? ' · 证据 ' + esc(k.evidence) : '') + '">' +
          '<img src="' + safeUrl(k.avatar || '') + '" class="hide-on-error">' +
          '<div><b>@' + esc(k.handle) + '</b><i>' + usd(k.profit) + ' · ' +
          k.count + ' 条' + (hrs ? ' · ' + hrs : '') + '</i></div></div>';
      }).join('') + '</div>' +
      (dd.kol_mentions || []).slice(0, 4).map(tweetHtml).join(''));
  } else {
    sec.push(secTitle('打狗 KOL 在聊', '池内 ' + (cov.covered || 0) + '/' +
      (cov.total || 0) + ' 个时间线已缓存，无人提及'));
  }

  /* ── Web2 叙事源 ── */
  var w2 = dd.web2 || {};
  if ((w2.items || []).length) {
    sec.push(secTitle('Web2 叙事源（' + w2.total + '）',
      (w2.summary || []).map(function (x) { return x.platform + '×' + x.count; }).join(' · ')) +
      w2.items.slice(0, 6).map(function (i) {
        return '<a class="w2-item" href="' + safeUrl(i.final_url || i.url) +
          '" target="_blank" rel="noopener">' +
          '<span class="w2-ico">' + esc(i.icon) + '</span>' +
          '<div class="w2-main"><b>' + esc(i.platform) + '</b>' +
          '<span>' + esc(i.title || (i.final_url || i.url)) + '</span></div>' +
          (i.from_handle ? '<i>@' + esc(i.from_handle) + '</i>' : '') + '</a>';
      }).join(''));
  }

  /* ── ⑥ 名单内其它提及 ── */
  if ((dd.other_mentions || []).length) {
    sec.push(secTitle('名单内其它提及') +
      dd.other_mentions.slice(0, 3).map(tweetHtml).join(''));
  }

  /* ── ⑦ 疑似相关：扫时间线时撞到的，不计分 ── */
  if ((dd.suspect || []).length) {
    sec.push(foldable('sus', '疑似相关（' + dd.suspect.length + ' 条）',
      '扫时间线撞到名称+语境词，没贴 CA 也没带 $符号 · 不计分',
      dd.suspect.map(tweetHtml).join('')));
  }

  return '<div class="card">' + skillHead(d) + '<div class="card-body">' +
    narr + metricsHtml(d.metrics) + sec.join('') + signalsHtml(d.signals) +
    '</div></div>';
};

/* Binance Alpha 徽章：上所是最强催化剂，24h 内的高亮显示 */
function alphaAgo(sec){
  if (sec == null) return '';
  var h = sec / 3600;
  if (h < 1) return Math.max(1, Math.round(h * 60)) + '分钟前';
  if (h < 48) return h.toFixed(1) + 'h前';
  return (h / 24).toFixed(1) + '天前';
}
function alphaBadge(a, big){
  if (!a || !a.on_alpha) return '';
  if (a.offsell || a.offline || a.fully_delisted)
    return '<span class="alpha dead">Alpha 已下架</span>';
  var h = (a.listed_ago || 0) / 3600;
  var cls = h < 24 ? 'alpha fresh' : 'alpha';
  return '<span class="' + cls + '" title="Binance Alpha' +
    (a.alpha_id ? ' · ' + esc(a.alpha_id) : '') + '">⚡ Alpha' +
    (big || h < 48 ? ' · ' + alphaAgo(a.listed_ago) : '') +
    (a.hot_tag ? ' · HOT' : '') + '</span>';
}

var SRC_LABEL = { kol: '监控名单', search: '全网搜索', project: '项目方' };

function kolBadge(t) {
  if (!t.kol) return '';
  return '<span class="tag good" title="链上盈利榜验证">打狗KOL ' +
    usd(t.kol.profit) + '</span>';
}

function tweetHtml(t) {
  var links = (t.links || []).map(function (u) {
    var w = w2Platform(u);
    if (!w) return '';
    return '<a class="w2-chip" href="' + safeUrl(u) + '" target="_blank" rel="noopener">' +
      w.icon + ' ' + esc(w.platform) + '</a>';
  }).join('');
  return '<div class="tweet"><img class="av hide-on-error" src="' + safeUrl(t.avatar || '') +
    '"><div class="tweet-main">' +
    '<div class="tweet-head"><b>' + esc(t.author || t.handle || '') + '</b>' +
    '<span>@' + esc(t.handle || '') + '</span>' +
    (t.followers ? '<span>· ' + nfmt(t.followers) + ' 粉</span>' : '') +
    (t.ts ? '<span>· ' + ago(t.ts) + '</span>' : '') +
    kolBadge(t) +
    (t.match ? '<span class="tag ' + (t.hard ? 'good' : 'warn') + '" title="' +
      esc(t.evidence || '') + '">' + esc(t.match_label || t.match) +
      (t.evidence ? ' · ' + esc(t.evidence) : '') + '</span>' : '') +
    (t.heat === 'hot' ? '<span class="heat hot">6h 内</span>'
      : t.heat === 'old' ? '<span class="heat old">超窗</span>' : '') +
    (t.source && SRC_LABEL[t.source] ? '<span class="tag">' + SRC_LABEL[t.source] +
      '</span>' : '') +
    '</div><div class="tweet-text">' + esc((t.text || '').slice(0, 280)) + '</div>' +
    (links ? '<div class="w2-row">' + links + '</div>' : '') +
    '<div class="tweet-eng">' +
    (t.engagement ? '<b class="eng">讨论度 ' + nfmt(t.engagement) + '</b>' : '') +
    '<span>♥ ' + nfmt(t.likes) + '</span>' +
    '<span>↻ ' + nfmt(t.retweets) + '</span><span>💬 ' + nfmt(t.replies) + '</span>' +
    (t.url ? '<a href="' + safeUrl(t.url) + '" target="_blank" rel="noopener">查看 ↗</a>' : '') +
    '</div></div></div>';
}

/* 前端也认一份平台表，用于推文里的外链小标签 */
var W2 = [
  ['小红书', '📕', ['xiaohongshu', 'xhslink']], ['微博', '🅦', ['weibo.', 't.cn']],
  ['抖音', '🎵', ['douyin']], ['快手', '⚡', ['kuaishou', 'gifshow']],
  ['B站', '📺', ['bilibili', 'b23.tv']], ['知乎', '🅩', ['zhihu']],
  ['公众号', '💬', ['mp.weixin']], ['YouTube', '▶', ['youtube', 'youtu.be']],
  ['TikTok', '🎶', ['tiktok']], ['Instagram', '📷', ['instagram']],
  ['Reddit', '🅡', ['reddit', 'redd.it']],
  ['新闻', '📰', ['news.', 'sina.com', '163.com', 'sohu', 'thepaper', 'reuters',
                  'bloomberg', 'cnbc', 'coindesk', 'cointelegraph', '36kr', 'ifeng']],
  ['长文', '📝', ['medium.com', 'mirror.xyz', 'substack']]
];
var W2_SKIP = ['dexscreener', 'gmgn.ai', 'dextools', 'birdeye', 'pump.fun', 'four.meme',
  'flap.sh', 'pancakeswap', 'uniswap', 'bscscan', 'etherscan', 'coinmarketcap',
  'coingecko', 'binance.com', 'okx.com', 't.me/', 'linktr.ee', 'github.com'];

function w2Platform(url) {
  var low = String(url || '').toLowerCase();
  for (var i = 0; i < W2_SKIP.length; i++) if (low.indexOf(W2_SKIP[i]) >= 0) return null;
  for (var j = 0; j < W2.length; j++) {
    for (var k = 0; k < W2[j][2].length; k++) {
      if (low.indexOf(W2[j][2][k]) >= 0) return { platform: W2[j][0], icon: W2[j][1] };
    }
  }
  return null;
}

/* 最近一次分析的双语结论。切语言时用它换掉整段，而不是指望 DOM 逐句翻 ——
   「市值 $1.15M，池子 $105.10K，持有人 4,184…」这种整句不可能进词典。 */
var lastNarration = null, lastNarrationBox = null;

document.addEventListener('memex:lang', function (e) {
  var lang = (e.detail || {}).lang === 'en' ? 'en' : 'zh';
  if (!lastNarration || !lastNarrationBox || !lastNarrationBox.isConnected) return;
  var txt = lastNarration[lang];
  if (!txt) return;
  // 先作废可能还在跑的打字机，否则它会把替换覆盖回去
  typeGen++;
  lastNarrationBox.classList.remove('caret');
  // setLang 是先 walk/restore 再广播的，所以这里换进去的是最终版本：
  // 英文分支拿到的是源头生成的英文全文，不再需要 DOM 层介入；
  // 中文分支拿到的是原始中文，也不需要 restore。
  lastNarrationBox.innerHTML = md(txt);
});

/* 设置面板是 openSettings() 动态拼出来的，里面有几句是按语言在源头生成的
   （绑定状态行、输入框 placeholder）。DOM 级词典翻不动这些拼装句，
   所以切语言时如果面板开着，重绘一次。 */
document.addEventListener('memex:lang', function () {
  var bd = document.getElementById('modal-backdrop');
  if (bd && !bd.classList.contains('hidden') && typeof SETTINGS_TAB !== 'undefined') {
    openSettings(SETTINGS_TAB);
  }
});

var _foldSeq = 0;
function foldable(kind, title, note, inner, open) {
  var id = 'fold' + kind + (_foldSeq++);
  return '<div class="fold' + (open ? ' open' : '') + '" id="' + id + '">' +
    // 内联 onclick 会被 MV3 的 script-src 'self' 直接拦掉（折叠就点不动了），
    // 所以只留标记，实际绑定走下面的事件委托
    '<button class="fold-head" type="button"><span>' + esc(title) + '</span>' +
    (note ? '<i>' + esc(note) + '</i>' : '') +
    '<svg class="chev" viewBox="0 0 24 24" width="12" height="12" fill="none">' +
    '<path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round"/></svg></button>' +
    '<div class="fold-body"><div class="fold-inner">' + inner + '</div></div></div>';
}

function secTitle(text, note) {
  return '<div class="sec-head"><span>' + esc(text) + '</span>' +
    (note ? '<i>' + esc(note) + '</i>' : '') + '</div>';
}

R.trades = function (d) {
  var rows = (d.rows || []).map(function (t) {
    var buy = t.event === 'buy';
    return '<tr><td style="color:var(--t4)">' + ago(Number(t.timestamp)) + '</td>' +
      '<td class="' + (buy ? 'up' : 'down') + '">' + (buy ? '买入' : '卖出') + '</td>' +
      '<td>' + usd(t.amount_usd) + '</td>' +
      '<td>' + usd(t.price_usd) + '</td>' +
      '<td class="mono">' + esc(short(t.maker)) + '</td></tr>';
  }).join('');
  return '<div class="card"><div class="card-head"><div class="card-title">实时成交</div>' +
    '<span class="card-sub">' + esc(d.symbol || '') + ' · 最近 ' + (d.rows || []).length +
    ' 笔</span></div><div class="card-body" style="padding:0 4px 4px">' +
    '<div class="tbl-wrap" style="max-height:230px;overflow-y:auto"><table class="tbl">' +
    '<thead><tr><th>时间</th><th>方向</th><th>金额</th><th>价格</th><th>地址</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table></div></div></div>';
};

R.verdict = function (d) {
  var c = d.composite, sk = d.skills || [];
  var tint = c.tone === 'good' ? 'rgba(105,207,141,.13)'
           : c.tone === 'bad' ? 'rgba(240,72,102,.12)' : 'rgba(248,185,81,.11)';
  var SHORT = { ca_audit: 'CA 安全', early_buyers: '前排地址', smart_money: '聪明钱',
                kline: 'K 线形态', x_narrative: 'X 叙事', catalyst: '催化剂' };
  var bars = sk.map(function (s, i) {
    return '<div class="vbar"><span class="vbar-label">' + esc(SHORT[s.id] || s.title) +
      '</span><div class="vbar-track"><div class="vbar-fill" style="width:' + s.score +
      '%;background:' + scoreColor(s.score) + ';animation-delay:' + (i * 80) + 'ms"></div>' +
      '</div><span class="vbar-num" style="color:' + scoreColor(s.score) + '">' +
      s.score + '</span></div>';
  }).join('');
  return '<div class="card verdict" style="--vc:' + tint + '">' +
    '<div class="verdict-top">' +
      '<div><div class="big-score" style="color:' + scoreColor(c.score) + '">' + c.score +
        '</div><div class="big-grade">' + esc(c.grade) + ' / 100</div></div>' +
      '<div style="flex:1"><div class="verdict-action" style="color:' + toneColor(c.tone) +
        '">' + esc(c.action) + '</div><div class="verdict-meta">' +
        '<span style="color:var(--red)">' + c.bad_count + ' 条红色警报</span> · ' +
        '<span style="color:var(--yellow)">' + c.warn_count + ' 条提示</span>' +
        (c.catalyst_adj ? ' · <span class="' + (c.catalyst_adj >= 0 ? 'up' : 'down') +
          '">催化剂 ' + (c.catalyst_adj >= 0 ? '+' : '') + c.catalyst_adj + '</span>' : '') +
        '</div></div>' +
    '</div><div class="vbars">' + bars + '</div></div>';
};

R.trending = function (d) {
  var rows = (d.rows || []).map(function (r) {
    var flags = (r.flags || []).map(function (f) {
      return '<span class="tag ' + f[0] + '">' + esc(f[1]) + '</span>';
    }).join('');
    return '<tr class="clickable" data-ca="' + esc(r.address) + '">' +
      '<td><div class="tk-cell"><img src="' + safeUrl(r.logo || '') +
        '" class="hide-on-error"><div><b>' + esc(r.symbol || '') +
        '</b><i>' + esc((r.launchpad || '').slice(0, 14)) + '</i></div></div></td>' +
      '<td>' + usd(r.market_cap) + '</td>' +
      '<td class="' + cls(r.change) + '">' + sgn(r.change) + '</td>' +
      '<td>' + usd(r.volume) + '</td>' +
      '<td>' + nfmt(r.holder_count) + '</td>' +
      '<td>' + pctS(r.top10, 0) + '</td>' +
      '<td>' + (r.smart ? '<span class="tag good">' + r.smart + '</span>' : '—') + '</td>' +
      '<td>' + (r.alpha ? '<span class="' + (r.alpha_hours != null && r.alpha_hours < 24
        ? 'alpha fresh' : 'alpha') + '">⚡</span>' : '<span style="color:var(--t4)">—</span>') +
        '</td>' +
      '<td>' + (flags || '<span style="color:var(--t4)">—</span>') + '</td></tr>';
  }).join('');
  return '<div class="card"><div class="card-head"><div class="card-title">BSC 热门</div>' +
    '<span class="card-sub">' + esc(d.timeframe) + ' · ' + (d.rows || []).length +
    ' 个 · 点行展开分析</span></div>' +
    '<div class="card-body" style="padding:0 4px 4px"><div class="tbl-wrap" ' +
    'style="max-height:420px;overflow-y:auto"><table class="tbl"><thead><tr>' +
    '<th>代币</th><th>市值</th><th>涨跌</th><th>成交</th><th>持有人</th><th>前十</th>' +
    '<th>聪明钱</th><th>Alpha</th><th>风险标记</th></tr></thead><tbody>' + rows +
    '</tbody></table></div></div></div>';
};

R.alpha_list = function (d) {
  var rows = (d.rows || []).map(function (r) {
    var h = r.listed_ago / 3600;
    return '<tr class="clickable" data-ca="' + esc(r.address) + '">' +
      '<td><div class="tk-cell"><img src="' + safeUrl(r.icon || '') +
        '" class="hide-on-error"><div><b>' + esc(r.symbol || '') +
        '</b><i>' + esc(r.alpha_id || '') + '</i></div></div></td>' +
      '<td><span class="' + (h < 24 ? 'alpha fresh' : 'alpha') + '">' +
        alphaAgo(r.listed_ago) + '</span></td>' +
      '<td>' + usd(r.market_cap) + '</td>' +
      '<td>' + usd(r.volume_24h) + '</td>' +
      '<td class="' + cls(r.change_24h) + '">' + sgn(r.change_24h) + '</td>' +
      '<td>' + nfmt(r.holders) + '</td>' +
      '<td>' + (r.top10 ? pctS(r.top10, 0) : '—') + '</td>' +
      '<td>' + (r.hot_tag ? '<span class="tag good">HOT</span>' : '') +
        (r.listing_cex ? '<span class="tag good">主站</span>' : '') +
        (r.mul_point > 1 ? '<span class="tag warn">×' + r.mul_point + '</span>' : '') +
        (r.offsell ? '<span class="tag bad">停售</span>' : '') + '</td></tr>';
  }).join('');
  var st = d.status || {};
  return '<div class="card"><div class="card-head">' +
    '<div class="card-title">⚡ Binance Alpha 新上</div>' +
    '<span class="card-sub">近 ' + d.hours + 'h · ' + (d.rows || []).length +
    ' 个 · 名单共 ' + (st.bsc || 0) + ' 个 BSC 代币</span></div>' +
    '<div class="card-body" style="padding:0 4px 4px"><div class="tbl-wrap" ' +
    'style="max-height:420px;overflow-y:auto"><table class="tbl"><thead><tr>' +
    '<th>代币</th><th>上线</th><th>市值</th><th>24h 量</th><th>24h</th>' +
    '<th>持有人</th><th>前十</th><th>标记</th></tr></thead><tbody>' + rows +
    '</tbody></table></div></div></div>';
};

R.smart_rank = function (d) {
  var rows = (d.rows || []).map(function (r) {
    return '<tr class="clickable" data-ca="' + esc(r.address) + '">' +
      '<td class="mono">' + esc(short(r.address)) + '</td>' +
      '<td class="' + cls(r.pnl) + '">' + sgn(r.pnl, 0) + '</td>' +
      '<td class="' + cls(r.profit) + '">' + usd(r.profit) + '</td>' +
      '<td>' + pctS(r.winrate, 0) + '</td>' +
      '<td>' + r.buy + ' / ' + r.sell + '</td>' +
      '<td>' + (r.tags || []).slice(0, 2).map(function (t) {
        return '<span class="tag good">' + esc(t) + '</span>'; }).join('') + '</td></tr>';
  }).join('');
  return '<div class="card"><div class="card-head"><div class="card-title">聪明钱钱包榜</div>' +
    '<span class="card-sub">' + esc(d.period) + ' · 点行查画像</span></div>' +
    '<div class="card-body" style="padding:0 4px 4px"><div class="tbl-wrap" ' +
    'style="max-height:400px;overflow-y:auto"><table class="tbl"><thead><tr>' +
    '<th>地址</th><th>PnL</th><th>盈利</th><th>胜率</th><th>买/卖</th><th>标签</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div></div></div>';
};

R.wallet = function (d) {
  var s = d.d7 || {}, s30 = d.d30 || {}, tw = d.twitter || {};
  var stat = function (l, v, t) {
    return '<div class="tk-stat"><i>' + l + '</i><b class="' + (t || '') + '">' + v +
      '</b></div>';
  };
  var tags = (d.tags || []).map(function (t) {
    return '<span class="tag good">' + esc(t) + '</span>'; }).join('');
  var idRow = (tw.handle || d.fund_from) ? '<div class="tk-links" style="margin-bottom:11px">' +
    (tw.handle ? '<a class="chip-link" target="_blank" rel="noopener" href="https://x.com/' +
      esc(tw.handle) + '">𝕏 @' + esc(tw.handle) + (tw.fans ? ' · ' + nfmt(tw.fans) + ' 粉' : '') +
      '</a>' : '') +
    (d.fund_from ? '<span class="chip-link">初始资金：' + esc(d.fund_from) + '</span>' : '') +
    '<a class="chip-link" target="_blank" rel="noopener" ' +
      'href="https://gmgn.ai/bsc/address/' + esc(d.address) + '">行情站 ↗</a>' +
    '</div>' : '';
  var hs = (d.holdings || []).slice(0, 12).map(function (h) {
    var tk = h.token || {};
    return '<tr class="clickable" data-ca="' + esc(tk.address || '') + '">' +
      '<td><div class="tk-cell"><img src="' + safeUrl(tk.logo || '') +
      '" class="hide-on-error"><b>' + esc(tk.symbol || '') +
      '</b></div></td><td>' + usd(h.usd_value) + '</td>' +
      '<td class="' + cls(h.unrealized_profit) + '">' + usd(h.unrealized_profit) + '</td>' +
      '<td class="' + cls(h.realized_profit) + '">' + usd(h.realized_profit) + '</td></tr>';
  }).join('');
  var tweets = ((d.profile || {}).latest || []).slice(0, 3).map(tweetHtml).join('');
  return '<div class="card"><div class="card-head">' +
    (tw.avatar ? '<img class="tk-logo hide-on-error" style="width:30px;height:30px;border-radius:50%" src="' +
      safeUrl(tw.avatar) + '">' : '') +
    '<div style="flex:1;min-width:0"><div class="card-title">钱包画像' +
    (tw.name ? ' · ' + esc(tw.name) : '') + '</div>' +
    '<div class="card-sub mono">' + esc(d.address) + '</div></div></div>' +
    '<div class="card-body">' +
    (tags ? '<div style="margin-bottom:9px">' + tags + '</div>' : '') + idRow +
    '<div class="tk-stats" style="margin-bottom:11px">' +
      stat('7d PnL', sgn(s.pnl_7d || s.pnl), cls(s.pnl_7d || s.pnl)) +
      stat('累计已实现', usd(s.realized_profit), cls(s.realized_profit)) +
      stat('30d PnL', sgn(s30.pnl_30d || s30.pnl), cls(s30.pnl_30d || s30.pnl)) +
      stat('余额', (Number(d.balance) || 0).toFixed(2) + ' BNB') +
    '</div>' +
    (hs ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>代币</th>' +
      '<th>持仓</th><th>未实现</th><th>已实现</th></tr></thead><tbody>' + hs +
      '</tbody></table></div>'
        : '<div class="sig info"><span class="sig-dot"></span><span class="sig-text">' +
          '持仓明细不可用<span class="sig-detail">该接口需要上游登录态，' +
          '未登录时返回空数组</span></span></div>') +
    (tweets ? '<div class="dock-sec-title" style="margin-top:12px">该钱包 X 账号动态</div>' +
      tweets : '') +
    '</div></div>';
};

R.x_profile = function (d) {
  var p = d.profile;
  var narr = (d.narratives || []).map(function (n) {
    return '<span class="narr">' + esc(n.label) + '</span>'; }).join('');
  var mentioned = (d.mentioned || []).map(function (m) {
    return '<tr class="' + (/^0x/.test(m.key) ? 'clickable' : '') + '" data-ca="' +
      esc(/^0x/.test(m.key) ? m.key : '') + '"><td class="mono">' + esc(m.key) +
      '</td><td>' + m.count + ' 次</td><td>' + nfmt(m.engagement) + '</td></tr>';
  }).join('');
  return '<div class="card"><div class="card-head">' +
    '<img class="tk-logo hide-on-error" style="width:32px;height:32px;border-radius:50%" src="' +
    safeUrl(p.avatar || '') + '">' +
    '<div style="flex:1"><div class="card-title">' + esc(p.name || p.handle) + '</div>' +
    '<div class="card-sub">@' + esc(p.handle) + ' · ' + nfmt(p.followers) + ' 粉丝</div>' +
    '</div></div><div class="card-body">' +
    (narr ? '<div class="narr-chips">' + narr + '</div>' : '') +
    (mentioned ? '<div class="dock-sec-title">时间线提到的标的</div><div class="tbl-wrap">' +
      '<table class="tbl"><thead><tr><th>标的</th><th>提及</th><th>互动</th></tr></thead>' +
      '<tbody>' + mentioned + '</tbody></table></div>' : '') +
    '<div class="dock-sec-title" style="margin-top:11px">最近推文</div>' +
    (d.tweets || []).slice(0, 6).map(tweetHtml).join('') + '</div></div>';
};

R.token_picker = function (d) {
  return '<div class="card"><div class="card-head"><div class="card-title">$' +
    esc(d.symbol) + ' 匹配到多个</div></div><div class="card-body" style="padding:0 4px 4px">' +
    '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>代币</th><th>市值</th>' +
    '<th>流动性</th><th>持有人</th></tr></thead><tbody>' +
    (d.rows || []).map(function (r) {
      return '<tr class="clickable" data-ca="' + esc(r.address) + '">' +
        '<td><div class="tk-cell"><img src="' + safeUrl(r.logo || '') +
        '" class="hide-on-error"><b>' + esc(r.symbol) + '</b></div></td>' +
        '<td>' + usd(r.market_cap) + '</td><td>' + usd(r.liquidity) + '</td>' +
        '<td>' + nfmt(r.holder_count) + '</td></tr>';
    }).join('') + '</tbody></table></div></div></div>';
};

R.help = function () {
  var items = [
    ['CA 安全审计', '蜜罐 / 买卖税 / 开源 / 弃权 / LP 锁定 / 前十控盘 / Dev 历史 rug / 推特改名'],
    ['K 线形态', 'EMA 交叉 · 回归斜率 · ATR 波动率 · 量价背离 · 区间回撤 · 形态归类'],
    ['前排地址', 'Top70 首批买入者逐个追踪：清仓 / 加仓 / 转出 / 仍持有 + 聪明钱名次'],
    ['聪明钱结构', '聪明钱·知名钱包·蓝筹 vs 机器人·捆绑·狙击·新钱包，Top100 盈亏与净流'],
    ['X 叙事热度', '项目方时间线 + 叙事源推 + KOL 名单扫 CA/$符号提及与互动量'],
    // 第六项之前漏在这张卡片外面 —— 它不进加权平均，而是作为封顶加减分叠加，
    // 但它确实是一项技能，卡片上不列会让人以为只有五项。
    ['Binance Alpha 催化剂', '有没有上 Alpha、上了多久、还在不在架上 —— 封顶加减分，不进加权平均']
  ];
  return '<div class="card"><div class="card-head"><div class="card-title">六项技能</div>' +
    '</div><div class="card-body">' + items.map(function (it, i) {
      return '<div class="sig info" style="animation-delay:' + (i * 40) + 'ms">' +
        '<span class="sig-dot"></span><span class="sig-text"><b>' + it[0] + '</b>' +
        '<span class="sig-detail">' + it[1] + '</span></span></div>';
    }).join('') + '</div></div>';
};

/* ═══════════════ SSE ═══════════════ */
function setBusy(b) {
  busy = b; sendBtn.disabled = b;
  statusDot.className = 'status-dot' + (b ? ' live' : '');
  statusText.textContent = b ? '分析中' : '就绪';
}

function ask(q) {
  if (!q || busy) return;
  var hero = $('#hero'); if (hero) hero.remove();
  addUser(q);
  var ui = addAgent();
  setBusy(true);
  input.value = ''; autoGrow();
  chips.innerHTML = '';

  var pending = [], cardIdx = 0, buffer = '', doneFlag = false;
  var textEvents = 0, streaming = false;
  es = new EventSource('/api/agent?q=' + encodeURIComponent(q) +
    '&lang=' + ((window.I18N && I18N.lang) || 'zh'));

  es.addEventListener('step', function (e) { putStep(ui, JSON.parse(e.data)); });

  es.addEventListener('card', function (e) {
    var m = JSON.parse(e.data);
    var fn = R[m.type];
    if (!fn) return;
    var out = fn(m.data);
    var html = typeof out === 'string' ? out : out.html;
    var c = addCard(ui, html, Math.min(240, cardIdx++ * 55));
    if (typeof out !== 'string' && out.after) setTimeout(out.after, 60);
    if (m.type === 'token_header') {
      lastHeader = m.data;
      updateDock(m.data, null);
      // 聚焦查询不会产生 K 线卡片，dock 自己补一次
      fetch('/api/kline?ca=' + encodeURIComponent(m.data.address) + '&res=5m&limit=200')
        .then(function (r) { return r.json(); })
        .then(function (k) {
          if (!k || !k.list || !lastHeader || lastHeader.address !== m.data.address) return;
          if ($('#dock-canvas') && !dockChart) drawDock(k.list);
        }).catch(function () {});
    }
    if (m.type === 'kline' && lastHeader) updateDock(lastHeader, m.data.data);
    // 结论那段长文是在源头按语言生成的，DOM 词典翻不动整句话。
    // 后端把两种语言都带下来了，存住 —— 切语言时整段换掉。
    if (m.type === 'verdict' && m.data && m.data.narration) {
      lastNarration = m.data.narration;
      lastNarrationBox = ui.md;
    }
    wireCard(c);
  });

  es.addEventListener('text', function (e) {
    buffer += JSON.parse(e.data).chunk;
    textEvents++;
    // 规则引擎一次给一大块 → 走打字机；AI 流式给很多小块 → 边到边渲染
    if (textEvents > 1) {
      streaming = true;
      var stick = atBottom();
      ui.md.innerHTML = md(buffer);
      if (stick) stream.scrollTop = stream.scrollHeight;
    }
  });

  es.addEventListener('done', function () { finish(); });
  es.onerror = function () { if (!doneFlag) finish(true); };

  function finish(err) {
    if (doneFlag) return;
    doneFlag = true;
    if (es) { es.close(); es = null; }
    ui.trace.classList.remove('open');
    ui.traceLabel.textContent = '思考过程（点击展开）';
    var sp = $('.trace-head .spin', ui.root);
    if (sp) sp.outerHTML = ICON_OK;
    if (err && !buffer) buffer = '连接中断了，重试一次试试。';
    setBusy(false);
    if (streaming) {
      ui.md.innerHTML = md(buffer);
      suggest(); scrollDown();
    } else {
      typeMd(ui.md, buffer).then(function () { suggest(); scrollDown(); });
    }
  }
}

/* MV3 扩展页的 CSP 是 script-src 'self'，**内联事件处理器一律被拦**
   （onclick="..." / onerror="..." 全部不执行）。所以这些行为统一改成委托：

     · 图片加载失败 → 隐藏。error 事件不冒泡，但会**捕获**，所以用 capture=true
     · 折叠头点击 → 开合

   在网页版里这两种写法效果一样；在扩展里只有委托这一种能用。 */
document.addEventListener('error', function (e) {
  var t = e.target;
  if (t && t.tagName === 'IMG' && t.classList.contains('hide-on-error'))
    t.style.visibility = 'hidden';
}, true);

document.addEventListener('click', function (e) {
  var h = e.target.closest && e.target.closest('.fold-head');
  if (h && h.parentNode) h.parentNode.classList.toggle('open');
});

function wireCard(c) {
  c.querySelectorAll('tr.clickable[data-ca]').forEach(function (tr) {
    if (!tr.dataset.ca) return;
    tr.onclick = function () { ask(tr.dataset.ca); };
  });
  c.querySelectorAll('[data-copy]').forEach(function (b) {
    b.onclick = function () {
      navigator.clipboard.writeText(b.dataset.copy);
      var old = b.textContent; b.textContent = '已复制 ✓';
      setTimeout(function () { b.textContent = old; }, 1300);
    };
  });
}

/* ═══════════════ 建议 chips ═══════════════ */
function suggest() {
  var list;
  if (lastHeader) {
    var ca = lastHeader.address;
    list = [['前排跑了没', ca + ' 前排地址'], ['聪明钱在不在', ca + ' 聪明钱'],
            ['K 线形态', ca + ' 看下K线'], ['叙事热度', ca + ' X 叙事讨论度'],
            ['热门榜', '热门']];
  } else {
    list = [['⚡ Alpha 新上', 'Alpha 新上'], ['1h 热门榜', '热门 1h'],
            ['聪明钱榜', '聪明钱榜'], ['能做什么', '帮助']];
  }
  chips.innerHTML = '';
  list.forEach(function (c, i) {
    var b = node('<button class="chip" style="animation-delay:' + (i * 40) + 'ms">' +
      esc(c[0]) + '</button>');
    b.onclick = function () { ask(c[1]); };
    chips.appendChild(b);
  });
}

/* ═══════════════ 右侧 dock ═══════════════ */
function updateDock(h, kl) {
  var ch = h.changes || {};
  var html =
    '<div class="dock-sec"><div class="dock-sec-title">当前代币</div>' +
      '<div class="tk-top" style="margin-bottom:10px">' +
        '<img class="tk-logo hide-on-error" style="width:32px;height:32px" src="' + safeUrl(h.logo || '') +
        '">' +
        '<div class="tk-id"><div class="tk-sym" style="font-size:13px">' +
        esc(h.symbol) + '</div><div class="tk-name">' + usd(h.market_cap) + ' 市值</div></div>' +
        '<div class="tk-price"><b style="font-size:13px">' + usd(h.price) + '</b>' +
        '<span class="' + cls(ch['1h']) + '" style="font-size:11px">' + sgn(ch['1h']) +
        ' 1h</span></div></div>' +
      '<div class="chart-box" style="height:150px"><canvas id="dock-canvas"></canvas>' +
      '<div class="chart-tip" id="dock-tip"></div></div>' +
    '</div>' +
    '<div class="dock-sec"><div class="dock-sec-title">多周期</div>' +
      '<div class="tk-changes">' + ['1m', '5m', '1h', '6h', '24h'].map(function (k) {
        return '<div class="tk-chg"><i>' + k + '</i><b class="' + cls(ch[k]) + '">' +
          sgn(ch[k]) + '</b></div>'; }).join('') + '</div></div>' +
    '<div class="dock-sec"><div class="dock-sec-title">流动性 / 交易</div>' +
      '<div class="tk-stats" style="grid-template-columns:repeat(2,1fr)">' +
        '<div class="tk-stat"><i>池子</i><b>' + usd(h.liquidity) + '</b></div>' +
        '<div class="tk-stat"><i>持有人</i><b>' + nfmt(h.holder_count) + '</b></div>' +
        '<div class="tk-stat"><i>1h 买</i><b class="up">' + nfmt((h.txs || {}).buys_1h) +
          '</b></div>' +
        '<div class="tk-stat"><i>1h 卖</i><b class="down">' + nfmt((h.txs || {}).sells_1h) +
          '</b></div>' +
      '</div></div>';
  dockToken.innerHTML = html;
  if (dockChart) { dockChart.destroy(); dockChart = null; }
  if (kl && kl.candles) {
    dockChart = new Candles($('#dock-canvas'), $('#dock-tip'));
    dockChart.setData({ candles: kl.candles, ema9: kl.ema9, ema21: kl.ema21 });
  }
}

/* dock 单独取 K 线时走原始 list，需要自己归一化 */
function drawDock(list) {
  var C = list.map(function (r) {
    return { t: Number(r.time), open: Number(r.open), high: Number(r.high),
             low: Number(r.low), close: Number(r.close), volume: Number(r.volume) };
  }).filter(function (c) { return c.close > 0; });
  if (!C.length) return;
  var ema = function (n) {
    var k = 2 / (n + 1), out = [C[0].close];
    for (var i = 1; i < C.length; i++) out.push(C[i].close * k + out[i - 1] * (1 - k));
    return out;
  };
  if (dockChart) dockChart.destroy();
  dockChart = new Candles($('#dock-canvas'), $('#dock-tip'));
  dockChart.setData({ candles: C, ema9: ema(9), ema21: ema(21) });
}

function loadWatch() {
  Promise.all([
    fetch('/api/kol-feed?limit=25').then(function (r) { return r.json(); }),
    fetch('/api/kol-status').then(function (r) { return r.json(); })
  ]).then(function (res) {
    var rows = res[0].rows || [], st = res[1];
    var head = '<div class="sec-head"><span>打狗 KOL 动态</span><i>已预热 ' +
      st.ready + '/' + st.total + ' · 池 ' + st.pool_size + '</i></div>';
    if (!rows.length) {
      dockWatch.innerHTML = head + '<div class="dock-empty"><span>时间线预热中…<br>' +
        'X 公开接口有 IP 限流，约 4s 抓一个账号</span></div>';
    } else {
      dockWatch.innerHTML = '<div class="dock-sec">' + head +
        rows.map(tweetHtml).join('') + '</div>';
    }
    var g = st.gate || {};
    if (g.cooling) statusText.textContent = 'X 限流冷却 ' + g.cooldown_left + 's';
    else if (st.ready < st.total) statusText.textContent = 'KOL 预热 ' + st.ready + '/' + st.total;
    else if (!busy) statusText.textContent = '就绪';
  }).catch(function () {});
}

/* ═══════════════ KOL 名单弹层 ═══════════════ */
var SETTINGS_TAB = 'ai';

function openSettings(tab) {
  SETTINGS_TAB = tab || SETTINGS_TAB;
  var bd = $('#modal-backdrop');
  $('#modal').innerHTML = '<div class="modal-head">设置</div>' +
    '<div class="modal-body"><div class="dock-empty" style="height:120px">加载中…</div></div>';
  bd.classList.remove('hidden');
  bd.onclick = function (e) { if (e.target === bd) bd.classList.add('hidden'); };

  Promise.all([
    fetch('/api/settings').then(function (r) { return r.json(); }),
    fetch('/api/kols').then(function (r) { return r.json(); }),
    fetch('/api/kol-status').then(function (r) { return r.json(); }),
    fetch('/api/kol-pool?limit=40').then(function (r) { return r.json(); })
  ]).then(function (res) { renderSettings(res[0], res[1], res[2], res[3]); })
    .catch(function (err) {
      // 一定要把异常打出来。renderSettings 里的任何报错也会落到这个 catch，
      // 光显示「读取设置失败」会让人以为是网络问题，实际可能是渲染代码炸了。
      console.error('[MemeX] 设置面板渲染失败：', err);
      $('#modal').innerHTML = '<div class="modal-head">出错了</div>' +
        '<div class="modal-body">读取设置失败<br><small style="opacity:.6">' +
        esc(String((err && err.message) || err)) + '</small></div>';
    });
}

function renderSettings(cfg, kols, st, pool) {
  var a = cfg.ai || {}, P = cfg.providers || {}, L = cfg.llm || {};
  var tabs = [['ai', 'AI 接口'], ['data', '数据源'], ['kol', 'KOL 名单'],
              ['about', '关于']];
  var head = '<div class="modal-head">设置' +
    '<span style="margin-left:auto;font-size:11px;font-weight:400;color:' +
    (L.available ? 'var(--green)' : 'var(--t4)') + '">' +
    (L.available ? 'AI 已启用 · ' + esc(L.model || '') : '纯规则引擎模式') +
    '</span></div>' +
    '<div class="dock-tabs" style="padding:8px 15px 0;border-bottom:1px solid var(--divider)">' +
    tabs.map(function (t) {
      return '<button class="dock-tab' + (SETTINGS_TAB === t[0] ? ' active' : '') +
        '" data-stab="' + t[0] + '">' + t[1] + '</button>';
    }).join('') + '</div>';

  var body = '';
  if (SETTINGS_TAB === 'data') {
    /* 两个后端的字段形状不同，在这里归一化一次：
         扩展（bridge.js）  扁平：cfg.gmgn_api_key / gmgn_prefer / has_gmgn_key
         本地服务（server） 嵌套：cfg.data_source.{gmgn_api_key_masked,
                                 prefer_official, has_gmgn_key, from_env}
       不归一化的话，本地服务模式下面板读不到任何值 —— 看着像没保存成功。 */
    var ds = cfg.data_source || {};
    var gmKey = ds.gmgn_api_key_masked || cfg.gmgn_api_key || '';
    var gmHas = ds.has_gmgn_key || cfg.has_gmgn_key || false;
    var gmPrefer = (ds.prefer_official !== undefined ? ds.prefer_official
      : cfg.gmgn_prefer) !== false;
    var gmEnv = !!ds.from_env;
    var gmBoundAt = ds.gmgn_bound_at || cfg.gmgn_bound_at || 0;
    var gmVerAt = ds.gmgn_verified_at || cfg.gmgn_verified_at || 0;
    var gmVerOk = ds.gmgn_verify_ok !== undefined ? ds.gmgn_verify_ok : cfg.gmgn_verify_ok;
    var gmVerNote = ds.gmgn_verify_note || cfg.gmgn_verify_note || '';
    var gmVerWal = ds.gmgn_verify_wallets || cfg.gmgn_verify_wallets || 0;
    /* 绑定状态条 —— 这是这一版新增的重点。
       之前掩码 key 只出现在输入框的 placeholder 里，重开面板看到的是一个空输入框，
       跟没绑过完全一样，于是用户每次都重新填一遍、再点一次「测试连接」白耗配额。
       现在把「已绑定 / 绑定时间 / 上次校验结果」明确显示出来，并且**不发任何请求** ——
       全部读的是本地存下来的记忆。 */
    var gmStatus;
    var BOUND = bilingual('已绑定', 'Connected');
    if (gmEnv) {
      gmStatus = '<div class="bind-row on"><b>' + BOUND + '</b>'
        + '<code>' + esc(gmKey || bilingual('来自环境变量', 'from environment')) + '</code>'
        + '<i>' + bilingual('由环境变量 GMGN_API_KEY 提供，面板改不动它',
                    'Supplied by the GMGN_API_KEY environment variable — '
                    + 'this panel cannot change it') + '</i></div>';
    } else if (gmHas) {
      var vtxt = gmVerAt
        ? (gmVerOk
            ? bilingual('上次校验 ', 'last checked ') + fmtWhen(gmVerAt) + ' ✓'
            : bilingual('上次校验 ', 'last checked ') + fmtWhen(gmVerAt) + ' ✗ ' + esc(gmVerNote))
        : bilingual('尚未校验过', 'never checked');
      gmStatus = '<div class="bind-row' + (gmVerOk || !gmVerAt ? ' on' : ' bad') + '">'
        + '<b>' + BOUND + '</b><code>' + esc(gmKey) + '</code>'
        + '<i>' + (gmBoundAt ? bilingual('绑定于 ', 'connected ') + fmtWhen(gmBoundAt) + ' · ' : '')
        + vtxt
        + (gmVerOk && gmVerWal
            ? ' · ' + bilingual('关联钱包 ' + gmVerWal + ' 个',
                                gmVerWal + (gmVerWal === 1 ? ' linked wallet'
                                                           : ' linked wallets'))
            : '')
        + '</i>'
        + '<button class="act ghost sm" id="gm-unbind" type="button">'
        + bilingual('解绑', 'Disconnect') + '</button></div>';
    } else {
      gmStatus = '<div class="bind-row off"><b>' + bilingual('未绑定', 'Not connected') + '</b>'
        + '<i>' + bilingual('不填也能用 —— 走公开只读接口',
                    'Optional — it runs on the public read-only endpoints') + '</i></div>';
    }
    body =
      '<div class="note-box">' +
        '<b>不填也能用。</b>默认走公开只读接口，装上即用。' +
        '填了 <b>GMGN 官方 OpenAPI</b> 的 Key 之后，拿到的数据更稳更全 —— ' +
        '尤其钱包画像的胜率、持仓周期、盈亏分布这些字段，' +
        '公开接口一律返回 0，只有官方 API 才有。' +
      '</div>' +
      '<div class="note-box warn">' +
        '<b>只填 API Key，不要填私钥。</b>官方的 <code>GMGN_PRIVATE_KEY</code> 是' +
        '<b>交易签名凭证</b> —— 有它就能代你下单撤单。这个工具只做分析、' +
        '不做任何写操作，所以这里连输入框都不提供，代码里也没有任何签名逻辑。' +
        '即使这个 Key 泄露，别人最多耗掉你的读取配额，动不了你的钱。' +
      '</div>' +
      (gmEnv ? '<div class="note-box warn">检测到环境变量 <code>GMGN_API_KEY</code>，'
        + '它的优先级高于这里填的值。</div>' : '') +
      gmStatus +
      '<div class="frow"><label>优先用官方 API</label>' +
        '<label class="sw"><input type="checkbox" id="gm-prefer"' +
        (gmPrefer ? ' checked' : '') + '><span></span></label></div>' +
      '<div class="frow"><label>GMGN API Key</label>' +
        '<input type="password" id="gm-key" placeholder="' +
        (gmHas ? bilingual('已保存，留空即保持不变；要换 Key 才需要填',
                   'Saved. Leave blank to keep it; fill in only to replace the key')
          : bilingual(' 在 gmgn.ai/ai 的 API 管理页申请',
              ' Request one on the API management page at gmgn.ai/ai')) +
        '" autocomplete="off"></div>' +
      '<div class="frow"><label></label>' +
        '<button class="act ghost" id="gm-test" type="button">测试连接</button>' +
        '<span id="gm-test-out" class="hint"></span></div>' +
      '<div class="sec-head" style="margin-top:16px"><span>各项数据走哪一路</span>' +
        '<i>上次分析的实际来源</i></div>' +
      '<div id="gm-trace" class="hint">跑一次分析后这里会列出来</div>' +
      '<div class="note-box" style="margin-top:14px">' +
        '有三项官方 API <b>没有对应端点</b>，永远走公开接口：' +
        '<b>风险统计</b>（老鼠仓/捆绑/狙击）、<b>前排地址</b>（官方的 top traders ' +
        '语义不同，是「顶级交易者」而非「最早买入者」）、<b>成交流水</b>。' +
      '</div>';
  } else if (SETTINGS_TAB === 'ai') {
    var pd = P[a.provider] || {};
    body =
      '<div class="note-box">' +
        '<b>这个 demo 默认不调用 AI。</b>六项技能全是确定性规则，不填 Key 也能完整跑。' +
        '接了 AI 之后，<b>分数和信号仍然由规则引擎产出</b>，AI 只负责理解你的问题、' +
        '把结果写成人话、以及回答追问 —— 所以开不开 AI，同一个 CA 的评分完全一致。' +
      '</div>' +
      (a.from_env ? '<div class="note-box warn">检测到环境变量里的 API Key，' +
        '它的优先级高于这里填的值。</div>' : '') +
      '<div class="frow"><label>启用 AI</label>' +
        '<label class="sw"><input type="checkbox" id="ai-on"' +
        (a.enabled ? ' checked' : '') + '><span></span></label></div>' +
      '<div class="frow"><label>接口类型</label>' +
        '<select id="ai-provider">' + Object.keys(P).map(function (k) {
          return '<option value="' + k + '"' + (a.provider === k ? ' selected' : '') +
            '>' + esc(P[k].label) + '</option>';
        }).join('') + '</select></div>' +
      '<div class="frow"><label>API Key</label>' +
        '<input type="password" id="ai-key" placeholder="' +
        (a.has_key ? esc(a.api_key_masked) + '（留空则不改）' : esc(pd.key_hint || '')) +
        '" autocomplete="off"></div>' +
      '<div class="frow"><label>Base URL</label>' +
        '<input id="ai-base" value="' + esc(a.base_url || '') +
        '" placeholder="' + esc(pd.base_url || '') + '"></div>' +
      '<div class="frow"><label>模型</label>' +
        '<input id="ai-model" value="' + esc(a.model || '') +
        '" placeholder="' + esc(pd.model || '') + '"></div>' +
      '<div class="frow"><label>最大 tokens</label>' +
        '<input id="ai-maxtok" type="number" min="200" max="8000" value="' +
        (a.max_tokens || 1200) + '"></div>' +
      '<div class="frow"><label>温度</label>' +
        '<input id="ai-temp" type="number" min="0" max="2" step="0.1" value="' +
        (a.temperature != null ? a.temperature : 0.3) + '"></div>' +
      '<div class="sec-head" style="margin-top:16px"><span>用在哪几处</span>' +
        '<i>可单独关</i></div>' +
      [['ai-intent', 'use_for_intent', '意图理解', '自然语言随便问，AI 判断该跑哪些技能'],
       ['ai-narr', 'use_for_narrative', '结论撰写', 'AI 把各技能结论串起来讲因果，替代模板文案'],
       ['ai-chat', 'use_for_chat', '追问', '分析完可以直接问「为什么这么打分」']]
      .map(function (r) {
        return '<div class="frow"><label>' + r[2] +
          '<i>' + r[3] + '</i></label><label class="sw"><input type="checkbox" id="' +
          r[0] + '"' + (a[r[1]] ? ' checked' : '') + '><span></span></label></div>';
      }).join('') +
      '<div id="ai-test-out" class="hint"></div>' +
      (L.calls ? '<div class="hint">已调用 ' + L.calls + ' 次 · 输入 ' +
        nfmt(L.in_tokens) + ' / 输出 ' + nfmt(L.out_tokens) + ' tokens' +
        (L.last_latency ? ' · 最近 ' + L.last_latency + 's' : '') +
        (L.last_error ? '<br><span style="color:var(--red)">最近错误：' +
          esc(L.last_error) + '</span>' : '') + '</div>' : '');
  } else if (SETTINGS_TAB === 'kol') {
    var poolRows = (pool.kols || []).map(function (k, i) {
      var row = (st.kols || []).filter(function (x) {
        return x.handle.toLowerCase() === k.handle.toLowerCase(); })[0];
      var dot = !row ? 'bad' : row.ok ? 'ok' : row.cached ? 'bad' : 'wait';
      return '<div class="kol-row"><span class="dot-state ' + dot + '"></span>' +
        '<img src="' + safeUrl(k.avatar || '') + '" class="hide-on-error">' +
        '<div class="k-main"><b>' + esc(k.name || k.handle) + '</b>' +
        '<i>@' + esc(k.handle) + ' · 已实现 ' + usd(k.profit) +
        (row && row.ok ? ' · 缓存 ' + row.count + ' 条' : '') + '</i></div>' +
        '<span style="font-size:10px;color:var(--t4)">#' + (i + 1) + '</span></div>';
    }).join('');
    body =
      '<div class="note-box">名单不是拍脑袋列的名人，是 链上盈利钱包榜里 ' +
        '<code>tag=kol/renowned/smart_degen</code> 且绑定了 X 的地址 —— ' +
        '链上实盘验证过赚钱的打狗玩家。绿点=时间线已缓存，黄点=排队中，' +
        '灰点=该号未开放嵌入读不到。</div>' +
      '<div class="sec-head"><span>自动池</span><i>已预热 ' + st.ready + '/' +
        st.total + ' · 池 ' + st.pool_size + ' 人</i></div>' +
      '<div style="max-height:220px;overflow-y:auto;margin-bottom:14px">' + poolRows +
        '</div>' +
      '<div class="sec-head"><span>手工名单</span><i>永远优先预热</i></div>' +
      '<textarea class="ta" style="min-height:120px" id="kol-ta">' +
        esc((kols.handles || []).join('\n')) + '</textarea>' +
      '<div class="hint">一行一个 handle 或 x.com 链接。</div>';
  } else {
    body =
      '<div class="note-box"><b>MemeX Agent</b> · BSC 链上分析 demo<br>' +
        '零依赖：只用 Python 标准库 + 原生前端，不需要 Node、不需要构建。</div>' +
      '<div class="sec-head"><span>数据源</span></div>' +
      '<div class="hint" style="line-height:2">' +
        '公开行情接口 · 10 个端点（榜单/风控/前排/持仓/K线/成交/钱包）<br>' +
        'Binance Alpha 公开名单 · 上所催化剂，不限流<br>' +
        'X 公开时间线 + Brave/Bing/DDG 搜索 · 免 API Key<br>' +
        '推文外链 → Web2 叙事源（小红书/微博/抖音/新闻…）' +
      '</div>' +
      '<div class="sec-head" style="margin-top:14px"><span>六项技能</span>' +
        '<i>权重</i></div>' +
      '<div class="hint" style="line-height:2">' +
        'CA 安全审计 34% · 聪明钱结构 22% · 前排地址 19% · K 线形态 15% · ' +
        'X 叙事热度 10%<br>催化剂 · Binance Alpha —— 不进加权，作为 −30 ~ +16 的调整' +
      '</div>' +
      '<div class="hint" style="margin-top:14px">所有输出仅为信息聚合，不构成投资建议。</div>';
  }

  var foot = '<div class="modal-foot">' +
    (SETTINGS_TAB === 'ai'
      ? '<button class="btn" id="ai-test">测试连接</button>' : '') +
    '<button class="btn" id="set-cancel">关闭</button>' +
    (SETTINGS_TAB === 'about' ? ''
      : '<button class="btn primary" id="set-save">保存</button>') + '</div>';

  $('#modal').innerHTML = head + '<div class="modal-body">' + body + '</div>' + foot;

  $('#modal').querySelectorAll('[data-stab]').forEach(function (b) {
    b.onclick = function () { openSettings(b.dataset.stab); };
  });
  $('#set-cancel').onclick = function () {
    $('#modal-backdrop').classList.add('hidden'); };

  function collectAi() {
    return {
      enabled: $('#ai-on').checked,
      provider: $('#ai-provider').value,
      api_key: $('#ai-key').value,
      base_url: $('#ai-base').value.trim(),
      model: $('#ai-model').value.trim(),
      max_tokens: Number($('#ai-maxtok').value) || 1200,
      temperature: Number($('#ai-temp').value),
      use_for_intent: $('#ai-intent').checked,
      use_for_narrative: $('#ai-narr').checked,
      use_for_chat: $('#ai-chat').checked
    };
  }

  if ($('#ai-test')) {
    $('#ai-test').onclick = function () {
      var out = $('#ai-test-out');
      out.innerHTML = '测试中…';
      fetch('/api/llm-test', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ai: collectAi() }) })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          out.innerHTML = d.ok
            ? '<span style="color:var(--green)">✓ 连通 · ' + esc(d.provider) + ' / ' +
              esc(d.model) + ' · ' + d.latency + 's · 回复「' + esc(d.reply) + '」</span>'
            : '<span style="color:var(--red)">✗ ' + esc(d.error || '失败') + '</span>';
        });
    };
  }
  if ($('#gm-test')) {
    $('#gm-test').onclick = function () {
      var out = $('#gm-test-out');
      out.innerHTML = '测试中…';
      fetch('/api/gmgn-test', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gmgn_api_key: $('#gm-key').value }) })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          out.innerHTML = d.ok
            ? '<span style="color:var(--green)">✓ Key 有效</span>'
            : '<span style="color:var(--red)">✗ ' + esc(d.error || '失败') + '</span>';
          // 校验结果已落盘，重开面板要能看到 —— 立刻重绘状态条
          if (d.ok) setTimeout(function () { openSettings('data'); }, 700);
        });
    };
  }
  if ($('#gm-unbind')) {
    $('#gm-unbind').onclick = function () {
      if (!window.confirm(bilingual('解绑后将回到公开只读接口。确定？',
        'Disconnecting falls back to the public read-only endpoints. Continue?'))) return;
      // 显式传 null 才是清空 —— 空串是「不改」，两个后端一个口径
      fetch('/api/settings', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gmgn_api_key: null,
          data_source: { gmgn_api_key: null } }) })
        .then(function () { openSettings('data'); });
    };
  }
  if ($('#gm-trace')) {
    /* 上一次分析里每个端点实际走了哪一路，回落的把原因也列出来 —— 
       这是唯一能看出「填了 Key 到底有没有生效」的地方。 */
    fetch('/api/source-trace').then(function (r) { return r.json(); })
      .then(function (t) {
        var ks = Object.keys(t || {});
        if (!ks.length) return;
        $('#gm-trace').innerHTML = ks.map(function (k) {
          var v = t[k], off = v.via === 'official';
          return '<div class="trace-row"><b>' + esc(k) + '</b>' +
            '<span style="color:var(--' + (off ? 'green' : 't3') + ')">' +
            (off ? '官方 API' : '公开接口') + '</span>' +
            (v.why ? '<i>' + esc(v.why) + '</i>' : '') + '</div>';
        }).join('');
      }).catch(function () {});
  }
  if ($('#set-save')) {
    $('#set-save').onclick = function () {
      var body = {};
      if (SETTINGS_TAB === 'ai') body.ai = collectAi();
      if (SETTINGS_TAB === 'data') {
        // 两种形状都发一份，两个后端各取自己认的那套
        body.gmgn_api_key = $('#gm-key').value;
        body.gmgn_prefer = $('#gm-prefer').checked;
        body.data_source = { gmgn_api_key: $('#gm-key').value,
          prefer_official: $('#gm-prefer').checked };
      }
      if (SETTINGS_TAB === 'kol') {
        var lines = $('#kol-ta').value.split('\n').map(function (x) { return x.trim(); })
          .filter(Boolean);
        return fetch('/api/kols', { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ handles: lines }) })
          .then(function () {
            $('#modal-backdrop').classList.add('hidden'); loadWatch(); });
      }
      fetch('/api/settings', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) { return r.json(); })
        .then(function () { openSettings('ai'); });
    };
  }
}

/* ═══════════════ 交互绑定 ═══════════════ */
function autoGrow() {
  input.style.height = '0px';                       // flex 容器里 auto 会被拉伸，用 0 强制重算
  input.style.height = Math.min(132, Math.max(31, input.scrollHeight)) + 'px';
}
input.addEventListener('input', autoGrow);
input.addEventListener('keydown', function (e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#composer').addEventListener('submit', function (e) {
  e.preventDefault(); ask(input.value.trim());
});
$('#omnibox').addEventListener('submit', function (e) {
  e.preventDefault();
  var v = $('#omni-input').value.trim();
  if (v) { ask(v); $('#omni-input').value = ''; }
});

document.querySelectorAll('.rail-btn').forEach(function (b) {
  b.onclick = function () {
    var nav = b.dataset.nav;
    if (nav === 'settings') return openSettings();
    document.querySelectorAll('.rail-btn').forEach(function (x) {
      x.classList.toggle('active', x === b); });
    if (nav === 'trending') ask('热门 1h');
    if (nav === 'smart') ask('聪明钱榜');
    if (nav === 'social') {
      document.querySelectorAll('.dock-tab').forEach(function (t) {
        t.classList.toggle('active', t.dataset.dock === 'watch'); });
      dockToken.classList.add('hidden'); dockWatch.classList.remove('hidden');
      loadWatch();
    }
  };
});
document.querySelectorAll('.dock-tab').forEach(function (t) {
  t.onclick = function () {
    document.querySelectorAll('.dock-tab').forEach(function (x) {
      x.classList.toggle('active', x === t); });
    var w = t.dataset.dock === 'watch';
    dockToken.classList.toggle('hidden', w);
    dockWatch.classList.toggle('hidden', !w);
    if (w) loadWatch();
  };
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') $('#modal-backdrop').classList.add('hidden');
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); $('#omni-input').focus(); }
});

/* hero 字标入场：路径长度量一次写进 CSS 变量，然后交给 CSS 动画跑。
   刻意不用 JS 逐帧驱动 —— 声明式动画由浏览器合成器排程，
   比 rAF 手写的更稳，也不会被 SSE 消息或卡片渲染抢主线程。 */
(function playLockup() {
  var svg = document.querySelector('.hero-lockup');
  if (!svg) return;
  var line = svg.querySelector('.wm-line');
  try {
    var len = Math.ceil(line.getTotalLength());
    svg.style.setProperty('--len', len);
  } catch (e) { /* 量不到就用 CSS 里的兜底值 */ }
  requestAnimationFrame(function () {
    requestAnimationFrame(function () { svg.classList.add('play'); });
  });
})();

/* 首屏入口卡 */
var HERO = [
  ['扫一个 CA', '六项技能全跑一遍，出综合分', '0x'],
  ['⚡ Alpha 新上', '近 72h 上 Binance Alpha 的盘', 'Alpha 新上'],
  ['看 1h 热门', '榜单 + 自动风险打标', '热门 1h'],
  ['聪明钱榜', 'BSC 近 7 天盈利钱包排行', '聪明钱榜'],
  ['能做什么', '完整用法与技能说明', '帮助']
];
(function initHero() {
  var g = $('#hero-grid');
  HERO.forEach(function (h, i) {
    var b = node('<button class="hero-card" style="animation-delay:' + (i * 60) +
      'ms"><b>' + esc(h[0]) + '</b><span>' + esc(h[1]) + '</span></button>');
    b.onclick = function () {
      if (h[2] === '0x') { input.focus(); input.placeholder = '把合约地址粘进来…'; }
      else ask(h[2]);
    };
    g.appendChild(b);
  });
})();

/* ═══════════════ 主题 ═══════════════
   深色是默认（交易场景），但补了完整浅色。跟随系统 + 手动覆盖，选择记在 localStorage。 */
(function initTheme() {
  var KEY = 'memex-theme';
  // 优先级与 ?lang= 一致：URL 显式指定 > 用户存过的选择 > 系统偏好。
  // URL 参数是给扩展用的（把宿主页面的主题带进来），顺带也让截图/嵌入能锁定主题。
  var forced = new URLSearchParams(location.search).get('theme');
  if (forced !== 'light' && forced !== 'dark') forced = null;
  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) {}
  var sysLight = window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: light)').matches;
  apply(forced || saved || (sysLight ? 'light' : 'dark'));

  function apply(t) {
    document.documentElement.setAttribute('data-theme', t);
    var b = $('#theme-btn');
    if (b) b.title = t === 'light' ? '切换到深色' : '切换到浅色';
    // 被扩展当 iframe 嵌着时，把主题告诉外壳，否则标题栏和内容会一深一浅
    if (window.parent !== window) {
      try { window.parent.postMessage({ type: 'memex-agent:theme', theme: t }, '*'); }
      catch (e) {}
    }
  }
  var btn = $('#theme-btn');
  if (btn) btn.onclick = function () {
    var next = document.documentElement.getAttribute('data-theme') === 'light'
      ? 'dark' : 'light';
    apply(next);
    try { localStorage.setItem(KEY, next); } catch (e) {}
    // 图表是 canvas，换主题要重绘
    if (dockChart) dockChart.draw();
    document.querySelectorAll('.cards canvas').forEach(function () {});
  };
})();

/* ═══════════════ 嵌入模式 / URL 参数 ═══════════════
   扩展把面板做成 iframe 指向本地服务，所以这里要能从 URL 接活：
     ?q=<查询>   打开即分析（扩展从 行情站页面 URL 里抠到 CA 就带过来）
     ?embed=1    收掉品牌栏，标题栏由扩展的悬浮窗提供
     ?compact=1  强制窄栏布局                                        */
(function initFromUrl() {
  var p = new URLSearchParams(location.search);
  if (p.get('embed') === '1') document.body.classList.add('embed');
  if (p.get('compact') === '1') document.body.classList.add('compact');
  var q = p.get('q');
  if (q) setTimeout(function () { ask(q.trim()); }, 60);
})();

/* 扩展宿主可以用 postMessage 把新的查询推进来，避免重载 iframe。
   只认父窗口发来的消息 —— 页面里任意第三方 iframe 也能 postMessage，
   不校验的话别人能随便触发分析。 */
window.addEventListener('message', function (e) {
  if (e.source !== window.parent || e.source === window) return;
  var d = e.data || {};
  if (d.type === 'memex-agent:ask' && typeof d.query === 'string') ask(d.query.trim());
  if (d.type === 'memex-agent:ping' && e.source) {
    e.source.postMessage({ type: 'memex-agent:pong', busy: busy }, '*');
  }
});

suggest();
loadWatch();
setInterval(function () { if (!dockWatch.classList.contains('hidden')) loadWatch(); }, 60000);
requestAnimationFrame(autoGrow);
input.focus();

/* 双语层最后挂 —— 首屏卡片和建议 chips 都已生成，一次就能全翻到 */
if (global_I18N()) global_I18N().init();
function global_I18N() { return window.I18N; }

})();
