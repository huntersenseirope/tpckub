// free signals: https://194-242-56-10.sslip.io/m/gh
/* 面板启动器。
 * MV3 扩展页的默认 CSP 是 script-src 'self'，内联 <script> 一律被拦，
 * 所以这段必须独立成文件。
 * 顺序不能反：app.js 在顶层就会打 /api/settings，桥接没装好就会真的发网络请求。
 */
import { install } from './bridge.js';

install();

// 带上扩展版本号做缓存破坏：不然升级扩展后浏览器可能仍从缓存拿旧的 app.js，
// 表现就是「明明改了代码却没生效」—— 排查这个白花过时间。
// 本地验证页不是 chrome-extension:// 源，没有 chrome 全局 —— 不守卫会直接 ReferenceError
const ver = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest)
  ? chrome.runtime.getManifest().version : Date.now();
const s = document.createElement('script');
s.src = 'ui/app.js?v=' + ver;
document.body.appendChild(s);
