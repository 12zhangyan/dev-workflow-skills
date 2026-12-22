#!/usr/bin/env node
/* 看板写入助手 — 各 skill 提供独立撰写的人类方案 entry，本脚本确定性拆成：
 *   data/changes.js              轻量目录（首页 / 搜索 / 筛选）
 *   data/details/<detailId>.js  人类方案详情（点击后加载）
 *
 * 用法：
 *   node project-html/board-add.js <entry.json>
 *   node project-html/board-add.js --migrate   # 将现有富 entry 确定性拆分
 *   node project-html/board-add.js --unlock-stale   # 只移除持有进程已退出或超时的写入锁
 *
 * md 是 Agent 执行文档，entry 是人类方案；本脚本不读取或摘录 md，只共享 docPath 等结构元数据。
 * 与 skills/yan-dev-doc/assets/board/board-add.js 保持一致，修改时两处同步。 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const vm = require('vm');

const BOARD_DIR = __dirname;
const DATA = path.join(BOARD_DIR, 'data', 'changes.js');
const DETAILS_DIR = path.join(BOARD_DIR, 'data', 'details');
const BAK = DATA + '.bak';
const LOCK = DATA + '.lock';
const CATALOG_KEYS = [
  'kind', 'service', 'module', 'title', 'date', 'updatedAt', 'createdAt',
  'type', 'complexity', 'status', 'severity', 'branch', 'docPath',
  'apiSpecPath', 'apiIndexPath', 'apis', 'lifecycle', 'pinned',
  'deliveryId', 'currentGate', 'gateStatus', 'reviewState', 'reviewCounts'
];
const NON_DELIVERY_KINDS = ['bug', 'reading', 'biz'];
const EXECUTION_ONLY = new Set(['changeList', 'todos', 'stackTrace', 'codeLocation']);
// 正常写入只持锁毫秒级；超过该时长的锁即使 pid 被复用也视为失效。
const STALE_LOCK_MS = 10 * 60 * 1000;
const GENERATED = new Set(['detailId', 'detailPath', 'summary', 'searchText', 'priorStatusKeys']);
const INPUT_ONLY = new Set(['sourceDocPath']);
const CATALOG_HEADER = `

// ─── 轻量目录数据 ────────────────────────────────────────────────────────────
// 首页、搜索和筛选只读取这里；人类方案正文位于 data/details/<detailId>.js，点击后加载。
// md 是 Agent 执行文档；看板详情是独立撰写的人类方案，不是 md 摘录。
// Agent 专属字段 changeList / todos / stackTrace / codeLocation 禁止进入目录和详情。
// 目录字段由 board-add.js 白名单控制；禁止手工整体重写本文件。
`;

function die(msg) { throw new Error(msg); }
// 数据文件只应含对象字面量：放进空上下文并限时执行，被改动过的数据文件不再直接以 Node 权限运行。
// vm 不是安全边界，这里只缩小暴露面。
function runData(source, expression, sandbox) {
  return vm.runInNewContext(source + '\n;(' + expression + ')', sandbox || {}, { timeout: 5000 });
}
const KINDS = ['bug', 'reading', 'biz'];
const KNOWN_STATUS = ['未修复', '修复中', '已修复', '已验证', '草稿', '进行中', '已完成', '待确认'];
// 入库前拒绝会让看板分类、排序或链接失真的输入；新建记录才要求 title，Review 更新只靠身份匹配。
function validateEntry(entry, creating) {
  if (creating && (typeof entry.title !== 'string' || !entry.title.trim())) die('BOARD_ENTRY_INVALID: 新建记录必须有非空 title');
  if (entry.kind !== undefined && !KINDS.includes(entry.kind)) die('BOARD_ENTRY_INVALID: kind 只能是 ' + KINDS.join(' / ') + '（研发档案省略 kind），收到 ' + JSON.stringify(entry.kind));
  for (const key of ['date', 'updatedAt', 'createdAt']) {
    if (entry[key] === undefined) continue;
    const text = String(entry[key]).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}/.test(String(entry[key])) || Number.isNaN(Date.parse(text))) die('BOARD_ENTRY_INVALID: ' + key + ' 必须是 YYYY-MM-DD，收到 ' + JSON.stringify(entry[key]));
  }
  if (entry.status !== undefined && !KNOWN_STATUS.includes(entry.status)) {
    console.warn('⚠ status ' + JSON.stringify(entry.status) + ' 不在看板状态枚举内（' + KNOWN_STATUS.join(' / ') + '），将以默认颜色显示');
  }
}
// 与 workflow-fs.js prepare-date-dir 一致使用本地日期，避免 UTC 偏移让记录日期与文档目录相差一天。
function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
}
function exists(file) { try { fs.accessSync(file); return true; } catch (e) { return false; } }
function emit(obj) { return JSON.stringify(obj, null, 2).split('\n').map(l => '  ' + l).join('\n'); }
function stableHash(value) {
  return crypto.createHash('sha1').update(String(value || '')).digest('hex');
}
function deliveryIdOf(entry) {
  const stable = entry.docPath || entry.sourceDocPath ||
    [entry.service, entry.module, entry.date, entry.title].filter(Boolean).join('::') ||
    JSON.stringify(entry);
  return 'DLV-' + stableHash(stable).slice(0, 10).toUpperCase();
}
// Keep mutable board files inside the board, including through junctions/links.
function localFile(file) {
  const relative = path.relative(BOARD_DIR, file);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) die('BOARD_PATH_INVALID: ' + file);
  let current = BOARD_DIR;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) die('BOARD_PATH_INVALID: linked path ' + current);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return file;
}
function detailPathOf(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)) die('BOARD_PATH_INVALID: invalid detailId');
  return 'data/details/' + id + '.js';
}
function detailFile(catalog) {
  const relative = detailPathOf(catalog.detailId);
  if (catalog.detailPath && catalog.detailPath !== relative) die('BOARD_PATH_INVALID: detailPath does not match detailId');
  return localFile(path.join(BOARD_DIR, relative));
}
function readIfPresent(file) {
  try { return fs.readFileSync(localFile(file)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
function atomicWrite(file, content, expected) {
  localFile(file);
  const temporary = file + '.' + process.pid + '-' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(temporary, content, { flag: 'wx' });
    // Windows can transiently deny replacement even with the board writer lock held.
    // Retry only the atomic rename. Never remove the destination or replay the publish.
    const delays = [20, 50, 100];
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(temporary, file);
        break;
      } catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code)
            || attempt >= delays.length) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt]);
        const current = readIfPresent(file);
        if (expected ? !current?.equals(expected) : current !== undefined) {
          die('BOARD_WRITE_CONFLICT: ' + file);
        }
        if (!fs.readFileSync(localFile(temporary)).equals(Buffer.from(content))) {
          die('BOARD_WRITE_CONFLICT: ' + temporary);
        }
      }
    }
  } finally {
    if (exists(temporary)) fs.unlinkSync(temporary);
  }
}
function processAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}
// 持有进程已退出，或锁存在超过 STALE_LOCK_MS 时返回原因；无法确认失效时返回 null。
// pid 只在同一主机内有意义：共享目录上其他主机或未记录主机的锁只按存在时长判断。
function staleLockReason() {
  let raw;
  let stat;
  try { raw = fs.readFileSync(LOCK, 'utf8'); stat = fs.statSync(LOCK); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let holder = {};
  try { holder = JSON.parse(raw) || {}; } catch (e) { /* 写入中断的锁没有可解析内容，按文件时间判断 */ }
  const pid = Number.isInteger(holder.pid) && holder.pid > 0 ? holder.pid : null;
  if (pid && holder.host === os.hostname() && !processAlive(pid)) return `pid ${pid} 已退出`;
  const created = Date.parse(holder.createdAt);
  const age = Date.now() - (Number.isNaN(created) ? stat.mtimeMs : created);
  return age > STALE_LOCK_MS ? `锁已存在 ${Math.round(age / 60000)} 分钟` : null;
}
function unlockStale() {
  localFile(LOCK);
  if (!exists(LOCK)) return console.log('BOARD_WRITE_UNLOCKED: 没有写入锁');
  const reason = staleLockReason();
  if (!reason) die('BOARD_WRITE_LOCKED: ' + LOCK + ' 的持有者仍可能在写入；等待其结束，不移除');
  fs.unlinkSync(LOCK);
  console.log('BOARD_WRITE_UNLOCKED: 已移除失效写入锁（' + reason + '）');
}
function withWriteLock(operation) {
  localFile(DATA);
  localFile(BAK);
  let fd;
  try { fd = fs.openSync(LOCK, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const reason = staleLockReason();
    if (reason) die('BOARD_WRITE_LOCK_STALE: ' + LOCK + '（' + reason + '）；确认没有其他写入后运行 node project-html/board-add.js --unlock-stale，再用原输入重试');
    die('BOARD_WRITE_LOCKED: another publisher holds ' + LOCK + '; retry after it finishes');
  }
  const token = JSON.stringify({ pid: process.pid, host: os.hostname(), createdAt: new Date().toISOString() }) + '\n';
  try {
    fs.writeFileSync(fd, token);
    return operation();
  } finally {
    // 清理故障既不能触发重复发布，也不能覆盖原来的写入错误。
    for (const cleanup of [() => fs.closeSync(fd), () => releaseWriteLock(token)]) {
      try { cleanup(); }
      catch (error) {
        console.warn('BOARD_WRITE_LOCK_CLEANUP_FAILED: ' + error.message + '。请核对锁状态，勿重复已成功的写入。');
      }
    }
  }
}
// 只删除自己持有的锁：超时被 --unlock-stale 移除并由其他写入者重新获取的锁不能被原持有者顺手删掉。
function releaseWriteLock(token) {
  try { if (fs.readFileSync(LOCK, 'utf8') === token) fs.unlinkSync(LOCK); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
function detailIdOf(entry) {
  const stable = entry.deliveryId || entry.docPath || entry.sourceDocPath ||
    [entry.service, entry.module, entry.date, entry.title].filter(Boolean).join('::');
  return 'd-' + stableHash(stable || JSON.stringify(entry)).slice(0, 16);
}
function firstSentence(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  const match = text.match(/^[^。！？!?]+[。！？!?]?/);
  return (match ? match[0] : text).slice(0, 180);
}
function collectStrings(value, out, limit) {
  if (typeof value === 'string') out.push(value.slice(0, limit));
  else if (Array.isArray(value)) value.slice(0, 6).forEach(v => collectStrings(v, out, limit));
  else if (value && typeof value === 'object') Object.values(value).slice(0, 6).forEach(v => collectStrings(v, out, limit));
}
function hasExecutionFields(value) {
  return value && typeof value === 'object' && Object.entries(value)
    .some(([key, child]) => EXECUTION_ONLY.has(key) || hasExecutionFields(child));
}
function humanFields(value) {
  if (Array.isArray(value)) return value.map(humanFields);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !EXECUTION_ONLY.has(key))
    .map(([key, child]) => [key, humanFields(child)]));
}
function humanDetailOf(entry, explicitDetail) {
  let detail = {};
  for (const source of [entry, explicitDetail]) {
    if (!isPlainObject(source)) continue;
    const narrative = {};
    for (const [key, value] of Object.entries(source)) {
      if (CATALOG_KEYS.includes(key) || GENERATED.has(key) || INPUT_ONLY.has(key)) continue;
      narrative[key] = value;
    }
    detail = mergeHumanDetail(detail, narrative);
  }
  return detail;
}
function splitEntry(entry, explicitDetail, fallbackSummary) {
  // Filter before deriving summaries and search text, including catalog arrays such as apis.
  entry = humanFields(entry);
  explicitDetail = humanFields(explicitDetail);
  const detail = humanDetailOf(entry, explicitDetail);
  const catalog = {};
  for (const key of CATALOG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(entry, key)) catalog[key] = entry[key];
  }
  const isDelivery = !NON_DELIVERY_KINDS.includes(entry.kind);
  if (isDelivery && !catalog.deliveryId) catalog.deliveryId = deliveryIdOf(entry);
  if (isDelivery && !catalog.currentGate) catalog.currentGate = 'plan';
  const detailId = entry.detailId || detailIdOf(entry);
  const deliveryLead = detail.delivery && (
    detail.delivery.plan && (detail.delivery.plan.summary || detail.delivery.plan.background) ||
    detail.delivery.review && Array.isArray(detail.delivery.review.events) &&
      detail.delivery.review.events.slice(-1)[0] && detail.delivery.review.events.slice(-1)[0].summary
  );
  const lead = entry.summary || detail.summary || deliveryLead || detail.background || detail.symptom || detail.entry || detail.solution || fallbackSummary || entry.title;
  const words = [entry.title, entry.service, entry.module, entry.type, firstSentence(lead)].filter(Boolean);
  for (const key of ['goals', 'symptom', 'rootCause', 'solution', 'dataFlowSummary', 'coreDesign', 'keyImpl', 'acceptance', 'roles', 'validations', 'delivery']) {
    collectStrings(detail[key], words, 120);
  }
  catalog.detailId = detailId;
  catalog.detailPath = detailPathOf(detailId);
  catalog.summary = firstSentence(lead);
  catalog.searchText = words.join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  return { catalog, detail };
}
function detailSource(detailId, detail) {
  return 'window.BOARD_DETAILS = window.BOARD_DETAILS || {};\n' +
    `window.BOARD_DETAILS[${JSON.stringify(detailId)}] = ${JSON.stringify(detail, null, 2)};\n`;
}
function validateDetail(source, detailId) {
  const holder = {};
  runData(source, 'null', { window: holder });
  const details = holder.BOARD_DETAILS;
  if (!details || !Object.prototype.hasOwnProperty.call(details, detailId) || !isPlainObject(details[detailId])) {
    die(`BOARD_DETAIL_INVALID: 详情脚本未声明有效的 ${detailId}`);
  }
  validateReviewPatch(details[detailId], 'BOARD_DETAIL_INVALID');
  return details[detailId];
}
// An older catalog may omit surviving history. After a move and a later ID
// assignment neither current selector necessarily identifies the old filename.
// Check the original registrations once before creating any new details.
function checkUnregisteredDetails(registered) {
  let files;
  try { files = fs.readdirSync(localFile(DETAILS_DIR), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const file of files) {
    const match = /^([a-z0-9][a-z0-9_-]*)\.js$/i.exec(file.name);
    if (!match || registered.has(match[1].toLowerCase())) continue;
    // Recognize custom names from the data declaration without executing the file.
    if (!/^d-[a-f0-9]{16}$/i.test(match[1])) {
      if (!file.isFile()) continue;
      const source = fs.readFileSync(localFile(path.join(DETAILS_DIR, file.name)), 'utf8');
      if (!/\bwindow\.BOARD_DETAILS\s*(?:\[|=)/.test(source)) continue;
    }
    die('BOARD_DETAIL_CONFLICT: 发现未登记的详情，请先核对原目录和详情文件 ' + file.name);
  }
}
function prepareDetail(detailId, detail, registered) {
  const file = detailFile({ detailId });
  if (!registered && fs.lstatSync(file, { throwIfNoEntry: false })) {
    die('BOARD_DETAIL_CONFLICT: 未登记的详情文件已存在 ' + detailId);
  }
  const source = detailSource(detailId, detail);
  validateDetail(source, detailId);
  return { file, content: Buffer.from(source) };
}
function loadDetail(catalog) {
  if (catalog.detailPath === undefined && catalog.detailId === undefined) return null; // unsplit legacy entry
  if (!catalog.detailPath || !catalog.detailId) die('BOARD_DETAIL_INVALID: 目录记录缺少详情定位字段');
  const file = detailFile(catalog);
  if (!exists(file)) die('BOARD_DETAIL_INVALID: 找不到详情文件 ' + catalog.detailPath);
  return validateDetail(fs.readFileSync(file, 'utf8'), catalog.detailId);
}
function loadCurrent() {
  localFile(DATA);
  if (!exists(DATA)) die(`找不到 ${DATA}（看板尚未创建？先复制外壳与 data 模板）`);
  const raw = fs.readFileSync(DATA, 'utf8');
  let cur;
  try {
    cur = runData(raw, '{ changes: typeof changes!=="undefined"?changes:[], htmlChangelog: typeof htmlChangelog!=="undefined"?htmlChangelog:[] }');
  } catch (e) { die('现有 data/changes.js 解析失败，请先修复：' + e.message); }
  const ids = new Set();
  for (const catalog of cur.changes) {
    if (!catalog.detailId && !catalog.detailPath) {
      if (catalog.searchText !== undefined) die('BOARD_DETAIL_CONFLICT: 已拆分的目录记录缺少详情定位字段，请恢复原登记');
      continue;
    }
    detailFile(catalog);
    const identity = catalog.detailId.toLowerCase();
    if (ids.has(identity)) die('BOARD_DETAIL_CONFLICT: duplicate detailId');
    ids.add(identity);
  }
  return { raw, changes: cur.changes, changelog: cur.htmlChangelog, registered: ids };
}
function isPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}
// A malformed patch must not turn an event merge into a replacement of the audit trail.
function validateReviewPatch(source, code = 'BOARD_ENTRY_INVALID') {
  if (!isPlainObject(source) || source.delivery === undefined) return;
  const delivery = source.delivery;
  if (!isPlainObject(delivery)) die(code + ': delivery 必须是对象');
  if (delivery.review === undefined) return;
  if (!isPlainObject(delivery.review)) die(code + ': delivery.review 必须是对象');
  const events = delivery.review.events;
  if (events === undefined) return;
  if (!Array.isArray(events)) die(code + ': delivery.review.events 必须为数组');
  const ids = new Set();
  for (const event of events) {
    if (!isPlainObject(event) || typeof event.eventId !== 'string' || !event.eventId.trim() || ids.has(event.eventId)) {
      die(code + ': 每条审查事件必须有非空且唯一的 eventId');
    }
    ids.add(event.eventId);
  }
}
function mergeHumanDetail(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch;
  const out = Object.assign({}, base);
  for (const [key, value] of Object.entries(patch)) {
    if (Array.isArray(value)) {
      const old = Array.isArray(out[key]) ? out[key] : [];
      const eventArray = (key === 'events' || value.length > 0)
        && value.every(item => isPlainObject(item) && item.eventId);
      if (eventArray) {
        const byId = new Map(old.filter(item => isPlainObject(item) && item.eventId).map(item => [item.eventId, item]));
        for (const item of value) {
          byId.set(item.eventId, byId.has(item.eventId) ? mergeHumanDetail(byId.get(item.eventId), item) : item);
        }
        out[key] = [...old.filter(item => !isPlainObject(item) || !item.eventId), ...byId.values()];
      } else {
        out[key] = value;
      }
    } else if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = mergeHumanDetail(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
// Review 只能使用调用方明确给出的身份。路径改名后，从旧路径推导的 ID 仍可能有效。
// 只读查询和持锁写入共用此函数，各自根据当时的目录重新判断。
function reviewTarget(changes, entry) {
  const selectors = [
    ['deliveryId', entry.deliveryId], ['docPath', entry.sourceDocPath], ['docPath', entry.docPath],
  ].filter(([, value]) => value !== undefined);
  if (!selectors.length) return -1;
  const indices = selectors.map(([key, value]) => {
    if (typeof value !== 'string' || !value.trim()) die('BOARD_USAGE_ERROR: 交付身份必须是非空字符串');
    let match = -1;
    changes.forEach((row, index) => {
      if (row.kind || row[key] !== value) return;
      if (match >= 0) die('BOARD_TARGET_CONFLICT: 交付身份命中多个档案');
      match = index;
    });
    return match;
  });
  if (new Set(indices).size !== 1) die('BOARD_TARGET_CONFLICT: 编号和路径未指向同一交付档案');
  const index = indices[0];
  const target = changes[index];
  if (!target) return -1;
  // 查询返回的身份要能原样回填，不能等到升级外壳后才发现另一个字段存在歧义。
  for (const key of ['deliveryId', 'docPath']) {
    if (target[key] === undefined) continue;
    if (typeof target[key] !== 'string' || !target[key].trim()) die('BOARD_CATALOG_INVALID: 交付身份无效');
    if (changes.some((row, i) => i !== index && !row.kind && row[key] === target[key])) {
      die('BOARD_TARGET_CONFLICT: 目标档案的编号或路径有重复');
    }
  }
  if (!target.deliveryId && changes.some(row => row.deliveryId === deliveryIdOf(target))) {
    die('BOARD_TARGET_CONFLICT: 为旧档案生成的交付编号已被占用');
  }
  return index;
}
function findExistingIndex(changes, entry, catalog) {
  const conflict = () => die('BOARD_TARGET_CONFLICT: 交付编号或文档路径已被其他档案占用');
  const match = (key, value) => {
    if (value === undefined) return -1;
    if (typeof value !== 'string' || !value.trim()) die('BOARD_ENTRY_INVALID: ' + key + ' 必须是非空字符串');
    const index = changes.findIndex(row => row[key] === value);
    if (index >= 0 && (changes[index].kind !== entry.kind || changes.some((row, i) => i !== index && row[key] === value))) conflict();
    return index;
  };
  const id = match('deliveryId', entry.deliveryId);
  const source = match('docPath', entry.sourceDocPath);
  if (entry.sourceDocPath && source < 0) conflict();
  const path = match('docPath', entry.docPath);
  const targets = new Set([id, source, path].filter(index => index >= 0));
  if (targets.size > 1) conflict();
  if (targets.size) {
    const [index] = targets;
    if (entry.deliveryId && changes[index].deliveryId && id < 0) conflict();
    if (!changes[index].deliveryId && match('deliveryId', catalog.deliveryId) >= 0) conflict();
    return index;
  }
  // Generated IDs may outlive their original path. They never authorize a move.
  if (!catalog.deliveryId || entry.deliveryId) return -1;
  const generated = match('deliveryId', catalog.deliveryId);
  if (generated >= 0 && (entry.docPath || entry.sourceDocPath || changes[generated].docPath)) conflict();
  return generated;
}
function compose(raw, changes, changelog) {
  const hcStart = raw.indexOf('const htmlChangelog');
  const chStart = raw.indexOf('const changes');
  if (hcStart < 0 || chStart < 0) throw new Error('data/changes.js 结构异常：缺少 htmlChangelog 或 changes 声明');
  const head = raw.slice(0, hcStart);
  return head +
    'const htmlChangelog = [\n' + changelog.map(emit).join(',\n') + (changelog.length ? ',\n' : '') +
    '  // ─── 在此行上方追加变更日志 ───\n];\n' + CATALOG_HEADER +
    'const changes = [\n' + changes.map(emit).join(',\n') + (changes.length ? ',\n' : '') +
    '  // ─── 在此行上方追加新记录 ───\n];\n';
}
// 先在内存中合成并校验，不写任何文件；返回待提交内容。详情文件与目录的落盘顺序由调用方决定。
function prepareData(raw, changes, changelog, oldLen) {
  const out = compose(raw, changes, changelog);
  let parsed;
  try { parsed = runData(out, 'changes'); }
  catch (e) { throw new Error('生成结果语法错误（已放弃写入，原文件未动）：' + e.message); }
  if (parsed.length < oldLen) throw new Error(`记录数从 ${oldLen} 降到 ${parsed.length}，已放弃写入`);
  const deliveryIds = new Set();
  for (const c of parsed) {
    if (c.deliveryId) {
      if (deliveryIds.has(c.deliveryId)) die('BOARD_TARGET_CONFLICT: 交付编号已被另一条记录占用 ' + c.deliveryId);
      deliveryIds.add(c.deliveryId);
    }
    const allowed = new Set([...CATALOG_KEYS, ...GENERATED]);
    const unexpected = Object.keys(c).filter(k => !allowed.has(k));
    if (unexpected.length) throw new Error(`目录仍含详情/执行字段：${c.title || '(无标题)'} -> ${unexpected.join(', ')}；旧数据请先运行 node project-html/board-add.js --migrate`);
  }
  return out;
}
// 持锁期间最后替换目录。捕获到写入错误时只还原本次已成功替换的文件。
function commitData(out, details) {
  const written = [];
  const ids = new Set();
  for (const { file } of details) {
    const key = file.toLowerCase();
    if (ids.has(key)) die('BOARD_DETAIL_CONFLICT: duplicate detailId');
    ids.add(key);
  }
  const replace = ({ file, content }) => {
    const before = readIfPresent(file);
    if (before && before.equals(content)) return;
    atomicWrite(file, content, before);
    written.push({ file, before, content });
  };
  try {
    const original = fs.readFileSync(localFile(DATA));
    replace({ file: BAK, content: original });
    if (details.length) fs.mkdirSync(DETAILS_DIR, { recursive: true });
    for (const detail of details) replace(detail);
    atomicWrite(DATA, out, original);
  } catch (cause) {
    const failures = [];
    for (const { file, before, content } of written.reverse()) {
      try {
        if (!fs.readFileSync(localFile(file)).equals(content)) throw new Error('文件已被其他操作修改');
        if (before) atomicWrite(file, before, content);
        else fs.unlinkSync(file);
      } catch (error) { failures.push(file + ' ' + error.message); }
    }
    if (failures.length) die('BOARD_ROLLBACK_FAILED: ' + cause.message + '\n' + failures.join('\n'));
    throw cause;
  }
}
function legacyStatusKey(d) {
  return d.priorStatusKeys?.legacy || `${d.service || '通用'}::${d.module || '通用'}::${d.date}::${d.title}`;
}
// Preserve the original browser keys through migration and later renames. A reused
// v44 key then remains ambiguous even if the user has not opened the board yet.
function retainStatusKeys(previous, catalog) {
  // Once serialized into a browser key, nested fields can no longer be filtered.
  const old = humanFields(previous);
  const prior = { ...old.priorStatusKeys };
  if (!old.deliveryId && !old.detailId) {
    prior.unassigned = JSON.stringify([old.kind, old.docPath, old.service, old.module, old.date, old.title]);
  }
  if (legacyStatusKey(old) !== legacyStatusKey(catalog)) prior.legacy = legacyStatusKey(old);
  if (Object.keys(prior).length) catalog.priorStatusKeys = prior;
}
function migrate() {
  const { raw, changes, changelog, registered } = loadCurrent();
  if (changes.some(row => !row.detailId)) checkUnregisteredDetails(registered);
  const catalogs = [];
  const details = [];
  for (const current of changes) {
    validateReviewPatch(current, 'BOARD_DETAIL_INVALID');
    const existingDetail = loadDetail(current);
    const { catalog, detail } = splitEntry(current, existingDetail);
    retainStatusKeys(current, catalog);
    details.push(prepareDetail(catalog.detailId, detail, existingDetail !== null));
    catalogs.push(catalog);
  }
  const migrationDesc = `外壳数据迁移：${catalogs.length} 条记录拆分为轻量目录 + 人类方案详情`;
  const nextLog = humanFields(changelog).filter(item => !String(item && item.desc || '').startsWith('外壳数据迁移：'))
    .concat({ date: today(), desc: migrationDesc });
  commitData(prepareData(raw, catalogs, nextLog, changes.length), details);
  console.log(`✓ 看板数据迁移完成：${catalogs.length} 条目录 + ${catalogs.length} 份人类方案详情（备份 data/changes.js.bak）`);
}
function checkMigration() {
  const { changes, changelog } = loadCurrent();
  const allowed = new Set([...CATALOG_KEYS, ...GENERATED]);
  let legacy = hasExecutionFields(changelog);
  for (const entry of changes) {
    const detail = loadDetail(entry);
    if (!detail || (!entry.kind && !entry.deliveryId) || hasExecutionFields(entry) || hasExecutionFields(detail)
        || Object.keys(entry).some(key => !allowed.has(key))) legacy = true;
  }
  console.log(legacy ? 'BOARD_DATA_MIGRATION_REQUIRED' : 'BOARD_DATA_CURRENT');
}
function add(arg) {
  let input;
  try { input = humanFields(JSON.parse(fs.readFileSync(arg, 'utf8'))); }
  catch (e) { die('无法解析输入 JSON：' + e.message); }
  const entry = input.entry || input.catalog;
  if (!entry || typeof entry !== 'object') die('输入缺少 entry/catalog 对象');
  if (input.requireExisting !== undefined && typeof input.requireExisting !== 'boolean') die('BOARD_USAGE_ERROR: requireExisting 必须是布尔值');
  const requireExisting = input.requireExisting === true;
  if (requireExisting && NON_DELIVERY_KINDS.includes(entry.kind)) die('BOARD_TARGET_NOT_FOUND: requireExisting 只更新交付档案，不接受 kind=' + entry.kind);
  const { raw, changes, changelog, registered } = loadCurrent();
  const oldLen = changes.length;
  const allowedKeys = new Set([...CATALOG_KEYS, ...GENERATED]);
  const legacy = changes.find(item => !item.detailId || !item.detailPath ||
    hasExecutionFields(item) || Object.keys(item).some(key => !allowedKeys.has(key)));
  if (legacy) die('BOARD_DATA_MIGRATION_REQUIRED: 目录仍有未迁移的旧记录（' + (legacy.title || '无标题') + '），未写入任何文件；先运行 node project-html/board-add.js --migrate');
  validateReviewPatch(entry);
  validateReviewPatch(input.detail);
  let { catalog, detail } = splitEntry(entry, input.detail);
  let action = 'append';
  const idx = requireExisting ? reviewTarget(changes, entry) : findExistingIndex(changes, entry, catalog);
  if (changes.some(item => !item.kind && !item.deliveryId)) {
    die('BOARD_DATA_MIGRATION_REQUIRED: 旧交付档案缺少编号，先运行 node project-html/board-add.js --migrate');
  }
  if (requireExisting && idx < 0) die('BOARD_TARGET_NOT_FOUND: 没有与 deliveryId / sourceDocPath / docPath 匹配的交付档案；requireExisting 不新建记录');
  validateEntry(entry, idx < 0);
  if (idx >= 0) {
    const old = changes[idx];
    const oldDetail = loadDetail(old) || {};
    const mergedDetail = mergeHumanDetail(oldDetail, detail);
    const mergedEntry = Object.assign({}, old, catalog, {
      detailId: old.detailId || catalog.detailId,
      deliveryId: old.deliveryId || catalog.deliveryId,
      // 同一档案的方案文档改名或移动后，以本次提供的 docPath 为准；未提供时保留原值。
      docPath: catalog.docPath || old.docPath,
      currentGate: entry.currentGate || old.currentGate || catalog.currentGate
    });
    // 本次未显式给 summary 时，从合并后的详情重新推导，不让只含 Review 事件的写入把摘要退化成标题。
    if (!Object.prototype.hasOwnProperty.call(entry, 'summary')) delete mergedEntry.summary;
    const split = splitEntry(mergedEntry, mergedDetail, old.summary);
    catalog = split.catalog;
    detail = split.detail;
    catalog.detailId = old.detailId || catalog.detailId;
    retainStatusKeys(old, catalog);
    catalog.detailPath = old.detailPath || `data/details/${catalog.detailId}.js`;
    changes[idx] = { ...catalog, updatedAt: entry.updatedAt || today() };
    action = 'update';
  }
  if (action === 'append') {
    checkUnregisteredDetails(registered);
    if (registered.has(catalog.detailId.toLowerCase())) die('BOARD_DETAIL_CONFLICT: detailId belongs to another record');
    changes.push(Object.assign({ updatedAt: entry.date || today() }, catalog));
  }
  if (input.changelog) changelog.push({ date: entry.date || today(), desc: input.changelog });
  // 先在内存中合成并校验目录，通过后再写详情、最后写目录：校验失败不会留下孤儿详情，目录也不会指向缺失的详情。
  const prepared = prepareData(raw, changes, changelog, oldLen);
  commitData(prepared, [prepareDetail(catalog.detailId, detail, action === 'update')]);
  const cleaned = removeAllocatedInput(arg);
  console.log(`✓ 看板已${action === 'update' ? '更新' : '追加'}：${entry.title || '(无标题)'}（目录 ${oldLen} → ${changes.length}，详情 ${catalog.detailPath}，备份 data/changes.js.bak${cleaned ? '，已清理本次临时输入' : ''}）`);
}
// 只清理 workflow-fs.js prepare-board-entry 为本次发布分配的 data/.entry-*/entry.json；其他输入路径一律保留。
function removeAllocatedInput(arg) {
  const file = path.resolve(arg);
  const dir = path.dirname(file);
  if (path.basename(file) !== 'entry.json' || !path.basename(dir).startsWith('.entry-') ||
      path.dirname(dir) !== path.dirname(DATA) || fs.lstatSync(dir).isSymbolicLink()) return false;
  try {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
    return true;
  } catch (e) { return false; }
}
const USAGE = [
  '用法：node project-html/board-add.js <entry.json>',
  '      node project-html/board-add.js --check-migration | --migrate | --unlock-stale',
  '      node project-html/board-add.js --help | -h | help',
  'entry.json 使用 {"entry": {...}, "detail": {...}} 包装；填写已创建的临时 JSON。',
  '包装顶层 "requireExisting": true 时只更新已有交付档案，找不到则 BOARD_TARGET_NOT_FOUND 且不写入。',
  '--check-migration 只读检查；--migrate 迁移并备份现有目录；--unlock-stale 只移除持有进程已退出或超时的锁；帮助不读写看板数据。',
].join('\n');
function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !args[0]) die('BOARD_USAGE_ERROR: 需要且仅接受一个参数\n' + USAGE);
  const arg = args[0];
  if (['--help', '-h', 'help'].includes(arg)) {
    console.log(USAGE);
    return;
  }
  if (arg === '--check-migration') return checkMigration();
  if (arg === '--unlock-stale') return unlockStale();
  if (arg.startsWith('-') && arg !== '--migrate') die('BOARD_USAGE_ERROR: 未知参数 ' + arg + '\n' + USAGE);
  return withWriteLock(() => arg === '--migrate' ? migrate() : add(arg));
}
if (require.main === module) {
  try { main(); }
  catch (error) { console.error('✗ ' + error.message); process.exitCode = 1; }
}
module.exports = { reviewTarget, deliveryIdOf, loadDetail, hasExecutionFields, legacyStatusKey };
