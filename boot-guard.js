/* Pure ES5 startup guard for old mobile WebViews & script load failures. */
(function () {
  var done = false;
  function showFallback(msg) {
    if (done || window.__WOWS_BOOTED__) return;
    done = true;
    try {
      if (document.body && document.body.className) {
        document.body.className = document.body.className.replace(/\bis-loading\b/g, '').replace(/\s+/g, ' ').trim();
      }
      var banner = document.getElementById('loadingBanner');
      if (banner) banner.hidden = true;
      var box = document.getElementById('loadError');
      if (box && !box.textContent) {
        box.textContent = msg;
        box.hidden = false;
      }
    } catch (e) {}
  }

  window.addEventListener('error', function (ev) {
    if (window.__WOWS_BOOTED__) return;
    var target = ev && ev.target;
    if (target && target !== window) {
      if (target.tagName === 'SCRIPT') {
        showFallback('核心脚本未能加载（可能因网络中断或内置浏览器拦截）。请刷新页面，或点宿主 App 右上角菜单选择「在浏览器打开」。');
      }
      return;
    }
    var detail = ev && ev.message ? '（' + ev.message + '）' : '';
    showFallback('页面脚本运行失败' + detail + '，可能是浏览器内核过旧。请点宿主 App 右上角菜单选择「在浏览器打开」或更换系统浏览器。');
  }, true);

  window.setTimeout(function () {
    if (window.__WOWS_BOOTED__) return;
    var banner = document.getElementById('loadingBanner');
    if (banner && !banner.hidden) {
      var small = banner.getElementsByTagName('small')[0];
      if (small) {
        small.textContent = '加载时间较长，可能受当前网络或内置浏览器限制。可继续等待，或点宿主 App 右上角菜单选择「在浏览器打开」重试。';
      }
    }
  }, 10000);
})();
