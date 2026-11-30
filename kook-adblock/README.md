# KOOK 广告屏蔽（本地补丁）

对 `%LOCALAPPDATA%\KOOK` 下的 KOOK 客户端做**等长就地补丁**：不重打包 asar、不动原生模块，官方 `app.asar` 里只有 `src/bootstrap.js` 的第 3 行被塞入一句 require。

## 已生效的位置

| 层级 | 做了什么 | 位置 |
| --- | --- | --- |
| 主进程网络层 | 拦截第三方广告/统计域名（doubleclick、gdt.qq.com、hm.baidu.com、umeng…），直接 cancel；拦截广告落地页（mainFrame） | `adblock/install.js` → `session.webRequest.onBeforeRequest` |
| 渲染进程接口层 | 把 KOOK 自己的广告接口原地伪造成空数据，请求根本不出网：`/api/v3/ad-placement/list?position=2`（**服务器左上角广告位轮播**）、`/api/v3/ad/list`（广告位弹窗/开屏位）、`/api/v3/promotion/*`（推广任务、首登弹窗、邀请返利） | `adblock/inject.js` 改写 `fetch` + `XMLHttpRequest` |
| 界面层 | 注入 CSS 隐藏 `.mixed-ad-carousel-wrapper`（左上角广告位）、`.kook-ad-image`、`.banner-list`、`.promotion-dialog`、`[class*="advert"]` 等广告容器 | `adblock/inject.js` 注入 `<style>` |
| 会话/窗口 | `web-contents-created` 全覆盖（主窗口、广告位窗口、内嵌浏览器都注入），`dom-ready` / `did-finish-load` 双保险 | `adblock/install.js` |
| 启动行为 | 隐藏左侧“发现”入口 `#icon-server-search`；冷启动若落在 `/app/discover`（或 `/app`），自动切到上次服务器频道（`pushState` + `popstate`，无整页刷新） | `adblock/inject.js` → `autoJump` |

实测证据（日志 `verify` 行）：注入后 `hits` 递增、`.mixed-ad-carousel-wrapper` / `img.kook-ad-image` 在 DOM 中查到的节点数为 **0**，即数据层已被掐断，广告图连下载都不会发起。

## 文件位置

- 运行时模块（**真正生效的规则**）：`%LOCALAPPDATA%\KOOK\adblock\`
  - `rules.json` 规则（可自己改：加接口、加域名、加隐藏选择器）
  - `inject.js` 渲染层注入脚本
  - `install.js` 主进程安装器
  - `adblock.log` 运行日志（`"log": false` 可关）
  - `backup\app.asar.app-<版本>.orig` 官方原版备份
- 安装/还原工具：本目录
  - `apply.ps1` 安装或重装（KOOK 自动更新后重跑一次）
  - `restore.ps1` 还原成官方原版
  - `tools/patch-asar.js` 底层补丁器（`status` / `patch` / `restore`）

## 常用操作

```powershell
# 重装 / KOOK 升级后重新打补丁（保留自定义 rules.json）
powershell -ExecutionPolicy Bypass -File .\apply.ps1

# 看当前是否已打补丁
node .\tools\patch-asar.js status "$env:LOCALAPPDATA\KOOK\app-0.113.0"

# 完全还原
powershell -ExecutionPolicy Bypass -File .\restore.ps1
```

改完 `rules.json` 后重启 KOOK 即可生效，不用重新打补丁。

## 启动行为：隐藏“发现”图标 + 自动进服务器

`rules.json` 里对应两块配置：

```json
"hideSelectors": ["#icon-server-search", ...],
"autoJump": { "enabled": true, "windowMs": 8000, "useChannelCache": true }
```

- `#icon-server-search` 就是左侧竖栏第二个“发现”（服务器搜索/发现页入口）图标。隐藏后无法再点进发现页。
- `autoJump` 生效逻辑：
  1. 每次进入 `/app/channels/<服务器>/<频道>` 就把该路径记到 `localStorage.ka_last_route`。
  2. 冷启动时若当前是 `/app/discover`、`/app`、`/app/home`，等应用外壳渲染完成后用 `history.pushState` + `popstate` 切过去（不需要整页刷新）；万一 SPA 路由没跟上则回退 `location.replace`。
  3. 首次使用还没有 `ka_last_route` 时，回退读 KOOK 自己的 `CHANNEL_CACHE`（每个服务器上次频道），取第一条。
- 防误伤：只在前 `windowMs`（默认 8 秒）内动作，且每次窗口存活只跳一次（`sessionStorage.ka_autojump_once`），所以你之后手动回到发现页不会再被踢走。
- 想关掉自动跳转：`"autoJump": { "enabled": false }`；想恢复“发现”入口：把 `#icon-server-search` 从 `hideSelectors` 删掉。

## 继续加料（改 rules.json）

- 想顺手干掉“发现”页推荐流：在 `fakeApiResponses` 里加
  `{ "pattern": "api/v3/discover/(match-guild|thread-posts)", "body": { "code": 0, "data": { "items": [], "total": 0 } } }`
- 顶部那条粉色的「聊天中请谨防网络诈骗…不再提示」是官方安全提示，不是广告，默认保留。
  想去掉的话把 `.kook-header-alert-item.danger-alert` 加进 `hideSelectors` 即可（`div.kook-message-header-alert` 是它的外壳）。
- 新广告位接口：抓到 URL 后往 `fakeApiResponses` 加一条 `pattern` 正则即可。
- 新的广告容器 class：加到 `hideSelectors`。
- 只想要“干净界面、不拦网络”：把 `blockedHosts` 置空即可。

## 抓新广告位的方法（已验证可用）

KOOK 是 Electron 36，可以直接开 CDP 查 DOM 和接口：

```powershell
# 关掉 KOOK，带调试端口启动（注意先清掉 ELECTRON_RUN_AS_NODE，否则会变成 node 静默退出）
Remove-Item Env:\ELECTRON_RUN_AS_NODE
& "$env:LOCALAPPDATA\KOOK\app-0.113.0\KOOK.exe" --remote-debugging-port=9222
```

然后 `http://127.0.0.1:9222/json/list` 拿页面 `webSocketDebuggerUrl`，
用 `Runtime.evaluate` 查 DOM、`Network.enable` + `Page.reload` 抓响应体。
本次就是靠它定位到 `/api/v3/ad-placement/list?position=2` 与 `.mixed-ad-carousel-wrapper` 的。

## 工作原理与风险

- 只改 asar 数据区里 `src/bootstrap.js` 的内容，**写入长度与原文件完全一致（2339 字节）**，所以 asar 头部、所有文件偏移、`app.asar.unpacked` 原生模块全部原样不动。
- KOOK 自动更新会新建 `app-<新版本>` 目录，补丁随之“失效但不损坏”，重跑 `apply.ps1` 即可。
- 还原永远可用：`restore.ps1` 从 `backup\` 覆盖回去。
- 若某次 KOOK 大改 `bootstrap.js` 导致没有足够注释可删（等长放不下注入行），`patch` 会直接报错退出，不会写坏文件。
