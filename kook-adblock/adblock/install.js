/**
 * KOOK 广告屏蔽 —— 主进程安装器
 * 由 KOOK 自身的 src/bootstrap.js 在启动第一时间 require 并调用。
 * 依赖：仅 electron 内置模块 + node 内置模块。
 */
'use strict';

// 模块加载探针（诊断启动用，正常情况也保留，便于排查）
try {
  require('fs').appendFileSync(require('path').join(__dirname, 'install.log'), 'load ' + Date.now() + '\n');
} catch (e) {}

const path = require('path');
const fs = require('fs');

module.exports = function installAdBlock() {
  const DIR = __dirname;
  const CFG_FILE = path.join(DIR, 'rules.json');
  const INJECT_FILE = path.join(DIR, 'inject.js');
  const LOG_FILE = path.join(DIR, 'adblock.log');

  function loadCfg() {
    try {
      return JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    } catch (e) {
      return null;
    }
  }

  const cfg = loadCfg();
  const logEnabled = !!(cfg && cfg.log);
  let logFd = null;
  function log() {
    if (!logEnabled) return;
    try {
      const line = '[' + new Date().toISOString() + '] ' +
        Array.prototype.map.call(arguments, function (v) {
          return typeof v === 'string' ? v : JSON.stringify(v);
        }).join(' ') + '\n';
      if (logFd === null) logFd = fs.openSync(LOG_FILE, 'a');
      fs.writeSync(logFd, line);
    } catch (e) {}
  }

  if (!cfg) {
    log('rules.json 读取失败，跳过');
    return;
  }
  if (cfg.enabled === false) {
    log('rules.json enabled=false，跳过');
    return;
  }

  let electron;
  try {
    electron = require('electron');
  } catch (e) {
    return;
  }
  if (!electron || !electron.app) return;

  const app = electron.app;
  const session = electron.session;
  const webContents = electron.webContents;

  /* ---------- 编译规则 ---------- */
  const blockedHosts = (cfg.blockedHosts || []).map(function (h) {
    return String(h).toLowerCase().replace(/^\.+/, '');
  });

  function isBlockedHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return false;
    for (let i = 0; i < blockedHosts.length; i++) {
      const s = blockedHosts[i];
      if (h === s || h.endsWith('.' + s)) return true;
    }
    return false;
  }

  const mainFrameRules = (cfg.blockMainFramePatterns || []).map(function (p) {
    try { return new RegExp(p, 'i'); } catch (e) { return null; }
  }).filter(Boolean);

  function isBlockedMainFrame(url) {
    for (let i = 0; i < mainFrameRules.length; i++) {
      if (mainFrameRules[i].test(url)) return true;
    }
    return false;
  }

  /* ---------- 渲染进程注入载荷 ---------- */
  let rendererPayload = '';
  try {
    const injectSource = fs.readFileSync(INJECT_FILE, 'utf8');
    rendererPayload =
      ';(function(){try{window.__KA_CFG__=' +
      JSON.stringify({
        fakeApiResponses: cfg.fakeApiResponses || [],
        hideSelectors: cfg.hideSelectors || [],
        extraCss: cfg.extraCss || '',
        autoJump: cfg.autoJump || {}
      }) +
      ';}catch(e){}})();\n' + injectSource;
  } catch (e) {
    log('inject.js 读取失败', String(e));
  }

  /* ---------- 会话级网络拦截 ---------- */
  const hookedSessions = new WeakSet();

  function hookSession(ses) {
    if (!ses) return;
    if (hookedSessions.has(ses)) return;
    hookedSessions.add(ses);
    try {
      ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, function (details, callback) {
        let result = {};
        try {
          const u = new URL(details.url);
          if (u.protocol === 'http:' || u.protocol === 'https:') {
            if (isBlockedHost(u.hostname)) {
              log('block host', u.hostname);
              result = { cancel: true };
            } else if (details.resourceType === 'mainFrame' && isBlockedMainFrame(details.url)) {
              log('block mainFrame', details.url);
              result = { cancel: true };
            }
          }
        } catch (e) {}
        callback(result);
      });
      log('session hooked', ses === session.defaultSession ? 'default' : 'custom');
    } catch (e) {
      log('hookSession 失败', String(e));
    }
  }

  /* ---------- webContents 注入 ---------- */
  const attached = new WeakSet();

  function runInjection(wc) {
    if (!wc || wc.isDestroyed() || !rendererPayload) return;
    try {
      const p = wc.executeJavaScript(rendererPayload, true);
      if (p && typeof p.catch === 'function') {
        p.catch(function (err) { log('inject fail', wc.getURL ? wc.getURL() : '', String(err)); });
      }
    } catch (e) {
      log('inject throw', String(e));
    }
    verifyInjection(wc);
  }

  /* 自检：注入 4 秒后回读页面状态，确认注入与原位拦截都生效 */
  function verifyInjection(wc) {
    setTimeout(function () {
      if (!wc || wc.isDestroyed()) return;
      try {
        wc.executeJavaScript(
          'JSON.stringify({done:!!window.__KA_DONE__,style:!!document.getElementById("__kook_adblock_style"),hits:window.__KA_HITS||0})',
          true
        ).then(function (r) { log('verify', String(r), (wc.getURL ? wc.getURL() : '').slice(0, 80)); })
         .catch(function (e) { log('verify fail', String(e)); });
      } catch (e) {}
    }, 4000);
  }

  function attach(wc) {
    if (!wc || wc.isDestroyed()) return;
    try { hookSession(wc.session); } catch (e) {}
    if (attached.has(wc)) return;
    attached.add(wc);

    const handler = function () { runInjection(wc); };
    try {
      wc.on('dom-ready', handler);
      wc.on('did-finish-load', handler);
      wc.on('did-navigate-in-page', handler);
    } catch (e) {}
    log('wc attached', (wc.getType ? wc.getType() : '?'), (wc.getURL ? wc.getURL() : ''));
    if (!wc.isLoading()) handler();
  }

  app.on('web-contents-created', function (_event, wc) {
    attach(wc);
  });

  app.on('browser-window-created', function (_event, win) {
    try { attach(win.webContents); } catch (e) {}
  });

  app.whenReady().then(function () {
    try { hookSession(session.defaultSession); } catch (e) {}
    try {
      webContents.getAllWebContents().forEach(function (wc) { attach(wc); });
    } catch (e) {}
    log('adblock ready');
  }).catch(function (e) { log('whenReady 失败', String(e)); });

  log('installer loaded');
};
