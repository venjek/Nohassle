/**
 * KOOK 广告屏蔽 —— app.asar 就地补丁工具
 * 只改写 asar 内 src/bootstrap.js 的数据区，长度与原来完全一致，
 * 因此不需要重新打包 asar（unpacked 原生模块、文件偏移全部保持原样）。
 *
 * 用法：
 *   node patch-asar.js status  <appDir>           查看是否已打补丁
 *   node patch-asar.js patch   <appDir> [--dry]   打补丁（自动备份 app.asar）
 *   node patch-asar.js patch   <appDir> --diag    打诊断版补丁（写 boot.log / error.log）
 *   node patch-asar.js restore <appDir>           从备份还原
 */
'use strict';

// 当前环境里的 node 可能带 Electron 的 asar fs 包装层（会把 *.asar 当压缩包打开），
// 这里要按普通文件读写，必须关掉。
process.noAsar = true;

const fs = require('fs');
const path = require('path');

const ENTRY = ['src', 'bootstrap.js'];

// 正式版注入行：把 KOOK/adblock/install.js 拉起来
const INJECT_LINE =
  "try{require(require('path').resolve(path.dirname(process.execPath),'..','adblock','install.js'))()}" +
  "catch(e){console.error('[adblock]',e)}";

// 诊断版注入行：先写 boot.log，再把异常写进 error.log
const DIAG_LINE =
  "try{var _p=require('path'),_fs=require('fs'),_d=_p.resolve(_p.dirname(process.execPath),'..','adblock');" +
  "_fs.appendFileSync(_p.join(_d,'boot.log'),'boot '+Date.now()+'\\n');" +
  "require(_p.join(_d,'install.js'))()}catch(e){try{var _p2=require('path'),_fs2=require('fs');" +
  "_fs2.appendFileSync(_p2.resolve(_p2.dirname(process.execPath),'..','adblock','error.log'),String(e&&e.stack||e)+'\\n')}catch(_){}console.error('[adblock]',e)}";

function readArchiveHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const magic = head.readUInt32LE(0);
    const pickleSize = head.readUInt32LE(4);
    const jsonLen = head.readUInt32LE(12);
    if (magic !== 4) throw new Error('不是合法的 asar（magic 不匹配）: ' + magic);
    if (!(jsonLen > 0 && jsonLen < 64 * 1024 * 1024)) {
      throw new Error('asar 头部长度异常: ' + jsonLen);
    }
    const jsonBuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, jsonBuf, 0, jsonLen, 16);
    const header = JSON.parse(jsonBuf.toString('utf8'));
    const dataOffset = 8 + pickleSize;
    if (dataOffset % 4 !== 0) throw new Error('asar 数据区偏移未对齐: ' + dataOffset);
    return { header, dataOffset };
  } finally {
    fs.closeSync(fd);
  }
}

function locate(asarPath) {
  const { header, dataOffset } = readArchiveHeader(asarPath);
  let node = header;
  for (let i = 0; i < ENTRY.length; i++) {
    if (!node.files || !node.files[ENTRY[i]]) {
      throw new Error('asar 内找不到 ' + ENTRY.join('/'));
    }
    node = node.files[ENTRY[i]];
  }
  if (node.unpacked) throw new Error('bootstrap.js 是 unpacked 文件，脚本不适用');
  return { header, dataOffset, entry: node, absOffset: dataOffset + Number(node.offset) };
}

function readEntry(asarPath) {
  const info = locate(asarPath);
  const fd = fs.openSync(asarPath, 'r');
  try {
    const buf = Buffer.alloc(info.entry.size);
    fs.readSync(fd, buf, 0, info.entry.size, info.absOffset);
    info.text = buf.toString('utf8');
    return info;
  } finally {
    fs.closeSync(fd);
  }
}

function isPatched(text) {
  return text.indexOf('adblock') >= 0;
}

function buildPatched(original, maxBytes, injectLine) {
  const eol = original.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
  const lines = original.split(eol);
  // 插到 const fs / const path 两行之后
  lines.splice(2, 0, injectLine);
  let text = lines.join(eol);

  // 超长就删注释行 / 空行（从尾部开始，最安全）
  let guard = 0;
  while (Buffer.byteLength(text, 'utf8') > maxBytes) {
    if (++guard > 10000) throw new Error('压缩失败');
    let idx = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      const t = lines[i].trim();
      if (t === '' || t.startsWith('//')) { idx = i; break; }
    }
    if (idx < 0) throw new Error('原文件没有足够注释可删，无法等长改写');
    lines.splice(idx, 1);
    text = lines.join(eol);
  }
  const pad = maxBytes - Buffer.byteLength(text, 'utf8');
  return text + ' '.repeat(pad);
}

function backupPath(asarPath) {
  const dir = path.dirname(asarPath);          // ...\app-x\resources
  const appDir = path.basename(path.dirname(dir)); // app-x
  const backupDir = path.join(path.dirname(path.dirname(dir)), 'adblock', 'backup');
  return { backupDir, file: path.join(backupDir, 'app.asar.' + appDir + '.orig') };
}

function cmdStatus(appDir) {
  const asarPath = path.join(appDir, 'resources', 'app.asar');
  const info = readEntry(asarPath);
  const patched = isPatched(info.text);
  const firstLines = info.text.split(/\r?\n/).slice(0, 5).join(' | ');
  console.log('[status] ' + asarPath);
  console.log('[status] bootstrap.js size=' + info.entry.size + ' offset=' + info.entry.offset);
  console.log('[status] patched=' + patched);
  console.log('[status] head: ' + firstLines);
  return patched;
}

function cmdPatch(appDir, opts) {
  const asarPath = path.join(appDir, 'resources', 'app.asar');
  if (!fs.existsSync(asarPath)) throw new Error('找不到 ' + asarPath);
  const info = readEntry(asarPath);
  const injectLine = opts.diag ? DIAG_LINE : INJECT_LINE;

  if (isPatched(info.text)) {
    if (info.text.indexOf('boot.log') >= 0 && !opts.diag) {
      console.log('[patch] 当前是诊断版补丁，执行还原后重装');
    }
    if (!opts.force) {
      console.log('[patch] 已经打过补丁，跳过（--force 可强制执行）');
      return;
    }
    // 用备份还原成原版再打
    const bp0 = backupPath(asarPath);
    if (!fs.existsSync(bp0.file)) throw new Error('没有备份，无法 --force 重打: ' + bp0.file);
    fs.copyFileSync(bp0.file, asarPath);
    console.log('[patch] 已用备份还原，准备重新打补丁');
  }

  const base = readEntry(asarPath);
  const next = buildPatched(base.text, base.entry.size, injectLine);
  if (Buffer.byteLength(next, 'utf8') !== base.entry.size) {
    throw new Error('等长校验失败');
  }

  const bp = backupPath(asarPath);
  fs.mkdirSync(bp.backupDir, { recursive: true });
  if (!fs.existsSync(bp.file)) {
    fs.copyFileSync(asarPath, bp.file);
    console.log('[patch] 备份 -> ' + bp.file);
  } else {
    console.log('[patch] 备份已存在 -> ' + bp.file);
  }

  if (opts.dry) {
    console.log('[patch] dry-run，未写入');
    console.log('---- 新 bootstrap.js 开头 ----');
    console.log(next.slice(0, 500));
    return;
  }

  const fd = fs.openSync(asarPath, 'r+');
  try {
    const buf = Buffer.from(next, 'utf8');
    fs.writeSync(fd, buf, 0, buf.length, base.absOffset);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  const check = readEntry(asarPath);
  if (!isPatched(check.text) || Buffer.byteLength(check.text, 'utf8') !== base.entry.size) {
    throw new Error('写入后校验失败');
  }
  console.log('[patch] 完成，bootstrap.js 已注入（等长 ' + base.entry.size + ' 字节，' + (opts.diag ? '诊断版' : '正式版') + '）');
}

function cmdRestore(appDir) {
  const asarPath = path.join(appDir, 'resources', 'app.asar');
  const bp = backupPath(asarPath);
  if (!fs.existsSync(bp.file)) throw new Error('没有备份: ' + bp.file);
  fs.copyFileSync(bp.file, asarPath);
  console.log('[restore] 已还原 ' + asarPath + ' <- ' + bp.file);
}

const [cmd, appDir, ...rest] = process.argv.slice(2);
const opts = {
  dry: rest.includes('--dry'),
  diag: rest.includes('--diag'),
  force: rest.includes('--force')
};

if (!cmd || !appDir) {
  console.error('用法: node patch-asar.js <status|patch|restore> <appDir> [--dry|--diag|--force]');
  process.exit(2);
}
try {
  if (cmd === 'status') cmdStatus(appDir);
  else if (cmd === 'patch') cmdPatch(appDir, opts);
  else if (cmd === 'restore') cmdRestore(appDir);
  else throw new Error('未知命令 ' + cmd);
} catch (e) {
  console.error('[error] ' + e.message);
  process.exit(1);
}
