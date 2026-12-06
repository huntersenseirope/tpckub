/* 本地服务地址（serverOrigin）的校验。
 *
 * 为什么需要：这个值会变成
 *   · service worker 里 fetch(origin + '/api/health') 的目标
 *   · 悬浮窗 iframe 的 src（content.js）
 *   · window.open() 的目标
 * 三个都是「把字符串当 URL 用」的位置。不校验的话，一个 javascript: 或指向外部
 * 域名的值就能把面板指到别处去。
 *
 * 它目前只能从扩展上下文写入 —— manifest 没有声明 externally_connectable，
 * 网页发不了消息给扩展 —— 所以这不是远程可达的攻击面。补这一层是纵深防御，
 * 顺带也挡住用户手输时的笔误（比如漏了 http://、或者把整个 URL 连路径粘进来）。
 *
 * 判据：**只允许回环地址上的 http**。这不是保守，而是和权限对齐 ——
 * manifest 的 host_permissions 只给了 http://127.0.0.1/* 和 http://localhost/*，
 * 填别的域名连 fetch 权限都没有，只会得到一个更难懂的失败。
 *
 * 这是个普通脚本（不是 ES module），因为要同时被两个环境用：
 *   · service worker  → importScripts('origin-guard.js')
 *   · content script   → manifest 的 js 数组里排在 content.js 前面
 * MV3 的 content script 用不了 import，所以只能走挂到全局这条路。
 */
(function (root) {
  var LOOPBACK = { '127.0.0.1': 1, 'localhost': 1, '[::1]': 1 };

  /** 合法就返回规范化后的 origin（去掉末尾斜杠），不合法返回 null。 */
  function safeServerOrigin(value) {
    var raw = String(value == null ? '' : value).trim();
    if (!raw || raw.length > 200) return null;
    var u;
    try {
      u = new URL(raw);
    } catch (e) {
      return null;                       // 缺协议、纯垃圾字符串都走这里
    }
    // 只认 http。https 到回环地址需要证书，本服务不提供；
    // 其余协议（javascript:、data:、file:、chrome-extension:）一律拒绝。
    if (u.protocol !== 'http:') return null;
    if (!LOOPBACK[u.hostname] && !LOOPBACK['[' + u.hostname + ']']) return null;
    // 只要 origin，不要路径/查询/片段 —— 后面代码是 origin + '/api/health'
        // 这样拼的，带路径会拼出 http://127.0.0.1:8899/foo/api/health
    if ((u.pathname && u.pathname !== '/') || u.search || u.hash) return null;
    if (u.port && !/^\d{1,5}$/.test(u.port)) return null;
    if (u.port && (+u.port < 1 || +u.port > 65535)) return null;
    return u.origin;                     // 例：http://127.0.0.1:8899
  }

  root.MEMEX_ORIGIN_HINT = '只支持本机地址，形如 http://127.0.0.1:8899';
  root.safeServerOrigin = safeServerOrigin;
})(typeof self !== 'undefined' ? self : this);
