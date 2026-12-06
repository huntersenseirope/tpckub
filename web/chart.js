// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
/* 轻量蜡烛图 —— 无依赖 canvas 实现
   支持：K 线 / 成交量 / EMA9·EMA21 / 十字光标 / 入场揭示动画 / DPR 自适应 */
(function (global) {
  'use strict';

  /* 颜色从 CSS 变量读，这样换主题不用改 JS —— 浅色下网格线和轴标必须变浅，
     否则一条深灰在白底上非常脏。 */
  function tok(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }
  function palette() {
    var light = document.documentElement.getAttribute('data-theme') === 'light';
    return {
      up: tok('--green', '#4fbe87'),
      down: tok('--red', '#e5605f'),
      grid: tok('--divider', light ? '#e7e8ea' : '#25272a'),
      axis: tok('--t4', light ? '#a2a8af' : '#565b61'),
      ema9: tok('--yellow', '#e8b04b'),
      ema21: tok('--purple', '#b57df0'),
      upFill: light ? 'rgba(18,133,90,.26)' : 'rgba(79,190,135,.30)',
      downFill: light ? 'rgba(192,57,47,.24)' : 'rgba(229,96,95,.30)',
      crosshair: light ? 'rgba(16,17,19,.34)' : 'rgba(242,243,244,.30)',
      tagText: light ? '#ffffff' : '#0f1011'
    };
  }

  function fmtNum(v) {
    var a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(2) + 'K';
    if (a >= 1) return v.toFixed(2);
    if (a === 0) return '0';
    return v.toPrecision(4);
  }

  function fmtTime(ms) {
    var d = new Date(ms);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' +
           p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function Candles(canvas, tip) {
    this.canvas = canvas;
    this.tip = tip || null;
    this.ctx = canvas.getContext('2d');
    this.data = null;
    this.hover = -1;
    this.reveal = 0;
    this._raf = null;
    this._bind();
  }

  Candles.prototype._bind = function () {
    var self = this;
    this._onResize = function () { self.draw(); };
    global.addEventListener('resize', this._onResize);

    this.canvas.addEventListener('mousemove', function (e) {
      if (!self.data) return;
      var r = self.canvas.getBoundingClientRect();
      var x = e.clientX - r.left;
      var g = self._geom(r.width, r.height);
      var i = Math.round((x - g.left - g.cw / 2) / g.step);
      i = Math.max(0, Math.min(self.data.candles.length - 1, i));
      if (i !== self.hover) { self.hover = i; self.draw(); }
      self._showTip(e, r, g, i);
    });
    this.canvas.addEventListener('mouseleave', function () {
      self.hover = -1;
      if (self.tip) self.tip.classList.remove('on');
      self.draw();
    });
  };

  Candles.prototype.destroy = function () {
    global.removeEventListener('resize', this._onResize);
    if (this._raf) cancelAnimationFrame(this._raf);
  };

  Candles.prototype.setData = function (d) {
    this.data = d && d.candles && d.candles.length ? d : null;
    this.reveal = 0;
    this._animate();
  };

  Candles.prototype._animate = function () {
    var self = this;
    var t0 = performance.now();
    if (this._raf) cancelAnimationFrame(this._raf);
    var step = function (t) {
      var k = Math.min(1, (t - t0) / 520);
      self.reveal = 1 - Math.pow(1 - k, 3);   // easeOutCubic
      self.draw();
      if (k < 1) self._raf = requestAnimationFrame(step);
    };
    this._raf = requestAnimationFrame(step);
  };

  Candles.prototype._geom = function (w, h) {
    var left = 6, right = 54, top = 8, volH = Math.round(h * 0.20), gap = 10;
    var n = this.data.candles.length;
    var plotW = w - left - right;
    var step = plotW / n;
    return {
      left: left, right: right, top: top, w: w, h: h,
      priceH: h - top - volH - gap, volTop: h - volH, volH: volH,
      step: step, cw: Math.max(1, Math.min(11, step * 0.66)), plotW: plotW
    };
  };

  Candles.prototype.draw = function () {
    var cv = this.canvas, ctx = this.ctx;
    var rect = cv.getBoundingClientRect();
    var w = rect.width, h = rect.height;
    if (!w || !h) return;
    var dpr = global.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!this.data) return;

    var C = this.data.candles, g = this._geom(w, h), P = palette();
    var lo = Infinity, hi = -Infinity, vmax = 0;
    for (var i = 0; i < C.length; i++) {
      if (C[i].low < lo) lo = C[i].low;
      if (C[i].high > hi) hi = C[i].high;
      if (C[i].volume > vmax) vmax = C[i].volume;
    }
    var pad = (hi - lo) * 0.08 || hi * 0.05 || 1;
    lo -= pad; hi += pad;
    var span = (hi - lo) || 1;
    var Y = function (v) { return g.top + (hi - v) / span * g.priceH; };

    /* 网格 + 右侧刻度 */
    ctx.strokeStyle = P.grid; ctx.lineWidth = 1;
    ctx.fillStyle = P.axis; ctx.font = '10px ui-monospace,Menlo,monospace';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (var k = 0; k <= 4; k++) {
      var v = lo + span * k / 4, y = Math.round(Y(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(g.left, y); ctx.lineTo(w - g.right + 2, y); ctx.stroke();
      ctx.fillText(fmtNum(v), w - g.right + 7, y);
    }

    var shown = Math.ceil(C.length * this.reveal);

    /* 成交量 */
    for (var i2 = 0; i2 < shown; i2++) {
      var c = C[i2];
      var vh = vmax ? (c.volume / vmax) * (g.volH - 3) : 0;
      var x = g.left + i2 * g.step + (g.step - g.cw) / 2;
      ctx.fillStyle = (c.close >= c.open ? P.upFill : P.downFill);
      ctx.fillRect(x, g.volTop + (g.volH - vh), g.cw, vh);
    }

    /* 蜡烛 */
    for (var i3 = 0; i3 < shown; i3++) {
      var d = C[i3];
      var up = d.close >= d.open;
      var col = up ? P.up : P.down;
      var cx = g.left + i3 * g.step + g.step / 2;
      var x0 = cx - g.cw / 2;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, Y(d.high));
      ctx.lineTo(Math.round(cx) + 0.5, Y(d.low));
      ctx.stroke();
      var yo = Y(d.open), yc = Y(d.close);
      var top = Math.min(yo, yc), bh = Math.max(1.2, Math.abs(yc - yo));
      ctx.fillRect(x0, top, g.cw, bh);
    }

    /* EMA */
    var self = this;
    var line = function (arr, color) {
      if (!arr || arr.length !== C.length) return;
      ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.beginPath();
      for (var i = 0; i < shown; i++) {
        var x = g.left + i * g.step + g.step / 2, y = Y(arr[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    line(this.data.ema9, P.ema9);
    line(this.data.ema21, P.ema21);

    /* 最新价虚线 */
    var last = C[Math.max(0, shown - 1)];
    if (last) {
      var ly = Math.round(Y(last.close)) + 0.5;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = last.close >= last.open ? P.up : P.down;
      ctx.globalAlpha = .55;
      ctx.beginPath(); ctx.moveTo(g.left, ly); ctx.lineTo(w - g.right, ly); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = last.close >= last.open ? P.up : P.down;
      ctx.fillRect(w - g.right + 3, ly - 8, g.right - 5, 16);
      ctx.fillStyle = P.tagText; ctx.textAlign = 'left';
      ctx.font = '600 10px ui-monospace,Menlo,monospace';
      ctx.fillText(fmtNum(last.close), w - g.right + 7, ly);
    }

    /* 十字光标 */
    if (this.hover >= 0 && this.hover < C.length && this.reveal >= 1) {
      var hx = Math.round(g.left + this.hover * g.step + g.step / 2) + 0.5;
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = P.crosshair;
      ctx.beginPath(); ctx.moveTo(hx, g.top); ctx.lineTo(hx, h); ctx.stroke();
      ctx.restore();
    }
  };

  Candles.prototype._showTip = function (e, rect, g, i) {
    if (!this.tip) return;
    var c = this.data.candles[i];
    if (!c) return;
    var chg = c.open ? ((c.close - c.open) / c.open * 100) : 0;
    var cls = chg >= 0 ? 'up' : 'down';
    this.tip.innerHTML =
      '<div style="color:#808080">' + fmtTime(c.t) + '</div>' +
      '开 ' + fmtNum(c.open) + '　高 ' + fmtNum(c.high) + '<br>' +
      '收 ' + fmtNum(c.close) + '　低 ' + fmtNum(c.low) + '<br>' +
      '<span class="' + cls + '">' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%</span>' +
      '　量 ' + fmtNum(c.volume);
    this.tip.classList.add('on');
    var x = e.clientX - rect.left + 12;
    var y = e.clientY - rect.top + 10;
    if (x + 150 > rect.width) x = e.clientX - rect.left - 158;
    if (y + 80 > rect.height) y = rect.height - 84;
    this.tip.style.left = Math.max(2, x) + 'px';
    this.tip.style.top = Math.max(2, y) + 'px';
  };

  global.Candles = Candles;
  global.fmtNum = fmtNum;
})(window);
