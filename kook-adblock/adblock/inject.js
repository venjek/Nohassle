/* KOOK 广告屏蔽 —— 渲染进程主世界注入脚本（由 install.js 拼上 __KA_CFG__ 后执行） */
(function () {
  'use strict';
  var CFG = window.__KA_CFG__;
  if (!CFG || window.__KA_DONE__) return;
  window.__KA_DONE__ = 1;

  /* ---------- 1. 广告接口返回伪造 ---------- */
  var rules = [];
  (CFG.fakeApiResponses || []).forEach(function (r) {
    try { rules.push({ re: new RegExp(r.pattern, 'i'), body: JSON.stringify(r.body) }); } catch (e) {}
  });

  function pathOf(url) {
    try {
      var u = new URL(String(url), location.href);
      return u.pathname + (u.search || '');
    } catch (e) {
      return String(url);
    }
  }

  function matchFake(url) {
    if (!rules.length) return null;
    var p = pathOf(url);
    for (var i = 0; i < rules.length; i++) {
      if (rules[i].re.test(p)) { window.__KA_HITS = (window.__KA_HITS || 0) + 1; return rules[i].body; }
    }
    return null;
  }

  /* fetch */
  if (typeof window.fetch === 'function') {
    var nativeFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var body = matchFake(url);
      if (body !== null) {
        try {
          return Promise.resolve(new Response(body, {
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': 'application/json;charset=utf-8' }
          }));
        } catch (e) {}
      }
      return nativeFetch.apply(this, arguments);
    };
  }

  /* XMLHttpRequest（axios 默认走这里） */
  var XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    var origOpen = XHR.prototype.open;
    var origSend = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
      try {
        this.__kaBody = matchFake(url);
        this.__kaUrl = url;
      } catch (e) {}
      return origOpen.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      var body = this.__kaBody;
      if (body === null || body === undefined) return origSend.apply(this, arguments);
      var xhr = this;
      setTimeout(function () {
        try {
          Object.defineProperty(xhr, 'readyState', { configurable: true, get: function () { return 4; } });
          Object.defineProperty(xhr, 'status', { configurable: true, get: function () { return 200; } });
          Object.defineProperty(xhr, 'statusText', { configurable: true, get: function () { return 'OK'; } });
          Object.defineProperty(xhr, 'responseText', { configurable: true, get: function () { return body; } });
          Object.defineProperty(xhr, 'response', {
            configurable: true,
            get: function () {
              try {
                if (xhr.responseType === 'json') return JSON.parse(body);
                if (xhr.responseType === '' || xhr.responseType === 'text') return body;
                return body;
              } catch (e) { return body; }
            }
          });
          Object.defineProperty(xhr, 'responseURL', { configurable: true, get: function () { return xhr.__kaUrl || ''; } });
          xhr.getAllResponseHeaders = function () { return 'content-type: application/json\r\n'; };
          xhr.getResponseHeader = function (n) { return /content-type/i.test(n) ? 'application/json' : null; };
          xhr.dispatchEvent(new Event('readystatechange'));
          xhr.dispatchEvent(new Event('progress'));
          xhr.dispatchEvent(new Event('load'));
          xhr.dispatchEvent(new Event('loadend'));
        } catch (e) {}
      }, 0);
    };
  }

  /* ---------- 2. 广告位样式隐藏 ---------- */
  var selectors = CFG.hideSelectors || [];
  var css = '';
  if (selectors.length) {
    css += selectors.join(',\n') + '\n{ display: none !important; }\n';
  }
  if (CFG.extraCss) css += CFG.extraCss;

  function applyStyle() {
    try {
      if (!css) return;
      if (document.getElementById('__kook_adblock_style')) return;
      var head = document.head || document.documentElement;
      if (!head) return;
      var st = document.createElement('style');
      st.id = '__kook_adblock_style';
      st.textContent = css;
      head.appendChild(st);
    } catch (e) {}
  }

  applyStyle();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyStyle, { once: true });
  }
  if (typeof MutationObserver === 'function') {
    try {
      var mo = new MutationObserver(function () { applyStyle(); });
      mo.observe(document.documentElement || document, { childList: true, subtree: true });
    } catch (e) {}
  }

  /* ---------- 3. 启动自动进入上次的服务器频道 ---------- */
  var AJ = CFG.autoJump || {};
  if (AJ.enabled && location.pathname.indexOf('/app') === 0) {
    var LAST_KEY = 'ka_last_route';
    var ONCE_KEY = 'ka_autojump_once';
    var bootAt = Date.now();
    var ENTRY = { '/app': 1, '/app/': 1, '/app/discover': 1, '/app/home': 1 };

    var recordRoute = function () {
      try {
        if (/^\/app\/channels\/\d+\/\d+/.test(location.pathname)) {
          localStorage.setItem(LAST_KEY, location.pathname);
        }
      } catch (e) {}
    };

    var lastRoute = function () {
      try {
        var v = localStorage.getItem(LAST_KEY);
        if (v && /^\/app\/channels\/\d+\/\d+$/.test(v)) return v;
      } catch (e) {}
      if (AJ.useChannelCache !== false) {
        try {
          var cache = JSON.parse(localStorage.getItem('CHANNEL_CACHE') || '{}');
          for (var g in cache) {
            var c = cache[g];
            if (c && c.id) return '/app/channels/' + g + '/' + c.id;
          }
        } catch (e) {}
      }
      return null;
    };

    var tryJump = function () {
      if (Date.now() - bootAt > (AJ.windowMs || 8000)) return;
      if (!ENTRY[location.pathname]) return;
      try { if (sessionStorage.getItem(ONCE_KEY)) return; } catch (e) {}
      var target = lastRoute();
      if (!target) return;
      try { sessionStorage.setItem(ONCE_KEY, '1'); } catch (e) {}
      var moved = false;
      try {
        history.pushState({}, '', target);
        window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
        moved = location.pathname === target;
      } catch (e) {}
      if (!moved) { try { location.replace(target); } catch (e) {} }
    };

    recordRoute();
    // 等应用外壳渲染出来再跳，避免路由切到一半被初始化覆盖
    var waited = 0;
    var timer = setInterval(function () {
      waited += 200;
      var shell = document.querySelector('.app-left, .guild-chat, .crm-channel-content, #app');
      if (shell || waited > 6000) {
        clearInterval(timer);
        tryJump();
      }
    }, 200);
    setTimeout(recordRoute, 4000);
    window.addEventListener('popstate', recordRoute);
    window.addEventListener('hashchange', recordRoute);
    try {
      ['pushState', 'replaceState'].forEach(function (k) {
        var orig = history[k];
        history[k] = function () {
          var r = orig.apply(this, arguments);
          try { recordRoute(); } catch (e) {}
          return r;
        };
      });
    } catch (e) {}
  }
})();
