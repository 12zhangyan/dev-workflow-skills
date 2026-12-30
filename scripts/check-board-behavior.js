#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'project-html/js/board.js'), 'utf8');
assert(!source.includes('function audienceBrief') && !source.includes('function solutionBrief'), 'obsolete duplicate-summary renderers should be removed from the board shell');
assert(source.includes('function activateKey') && source.includes('aria-expanded="${modOpen}"'), 'board navigation should expose keyboard activation and expanded state');
assert(source.includes('<button type="button" class="doc-item'), 'document navigation entries should use semantic buttons');
const elements = new Map();

function element(id) {
  if (!elements.has(id)) {
    elements.set(id, {
      id,
      innerHTML: '',
      textContent: '',
      className: '',
      classList: { toggle() {} }
    });
  }
  return elements.get(id);
}

const localDate = (date = new Date()) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
const today = localDate();
const recent = Array.from({ length: 40 }, (_, i) => ({
  service: 'svc', module: 'mod', title: `recent-${i}`, date: today,
  type: '新功能', status: '进行中', background: `recent item ${i}`
}));
const oldOpen = { service: 'svc', module: 'old', title: 'old-open', date: '2000-01-01', status: '进行中' };
const oldDone = { service: 'svc', module: 'old', title: 'old-done', date: '2000-01-01', status: '已完成' };
const forced = { service: 'svc', module: 'old', title: 'forced', date: '2000-01-01', status: '已完成', lifecycle: 'active' };
const pinned = { service: 'svc', module: 'old', title: 'pinned', date: '2000-01-01', status: '已完成', pinned: true };
const invalidDate = { service: 'svc', module: 'old', title: 'invalid', date: 'not-a-date', status: '已完成' };

const context = {
  changes: [...recent, oldOpen, oldDone, forced, pinned, invalidDate],
  htmlChangelog: [],
  console,
  localStorage: { getItem() { return null; }, setItem() {} },
  document: {
    getElementById: element,
    querySelectorAll() { return []; }
  }
};
vm.createContext(context);
vm.runInContext(source, context, { filename: 'board.js' });

let prevented = 0;
assert(context.activateKey({ key: 'Enter', preventDefault() { prevented++; } }) === true, 'Enter should activate custom keyboard targets');
assert(context.activateKey({ key: ' ', preventDefault() { prevented++; } }) === true, 'Space should activate custom keyboard targets');
assert(context.activateKey({ key: 'Escape', preventDefault() { prevented++; } }) === false, 'unrelated keys should not activate custom keyboard targets');
assert(prevented === 2, 'keyboard activation should prevent default only for Enter and Space');

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

assert(context.methodClass('GET" onclick="alert(1)') === 'm-GETONCLICKALERT', 'API method class must keep only letters');
assert(!context.apiTable([{ method: 'POST" onmouseover="x', url: '/orders' }]).includes('onmouseover="'), 'API method must not inject attributes into the table markup');
assert(context.apiTable([{ method: 'post', url: '/orders' }]).includes('class="method m-POST"'), 'ordinary API methods must keep their style class');
assert(context.scopeOf(oldOpen) === 'backlog', 'old unfinished entry should enter backlog');
assert(context.scopeOf(oldDone) === 'archive', 'old completed entry should enter archive');
assert(context.scopeOf(forced) === 'workspace', 'lifecycle=active should override automatic archive');
assert(context.scopeOf(pinned) === 'workspace', 'pinned entry should stay in workspace');
assert(context.scopeOf(invalidDate) === 'workspace', 'invalid date should fail safe into workspace');

const main = element('main');
const sidebar = element('sb');
assert((main.innerHTML.match(/class="idx-title"/g) || []).length === 30, 'home should render at most 30 index rows initially');
assert((sidebar.innerHTML.match(/class="doc-item/g) || []).length === 23, 'sidebar should cap each module at 20 rows while retaining smaller modules');
assert(sidebar.innerHTML.includes('tree-more'), 'sidebar should expose a load-more control for capped modules');

context.showMoreHome();
assert((main.innerHTML.match(/class="idx-title"/g) || []).length === 43, 'home load-more should reveal the remaining workspace rows');


// The workspace keeps search/scope state while recovering from empty results and sorting updates.
const uiElements = new Map();
const uiElement = id => {
  if (!uiElements.has(id)) uiElements.set(id, { innerHTML: '', textContent: '', value: '', classList: { toggle() {} } });
  return uiElements.get(id);
};
const uiContext = {
  changes: [
    { title: 'Alpha', date: '2026-01-01', updatedAt: '2026-09-30', status: '进行中', lifecycle: 'active' },
    { title: 'Beta', date: '2026-08-01', updatedAt: '2026-08-02', status: '已完成', lifecycle: 'active' },
    { title: 'Backlog', date: '2020-01-01', status: '草稿', lifecycle: 'backlog' }
  ],
  htmlChangelog: [], console,
  localStorage: { getItem() { return null; }, setItem() {} },
  document: { getElementById: uiElement, querySelectorAll() { return []; } }
};
vm.createContext(uiContext);
vm.runInContext(source, uiContext, { filename: 'board-workspace.js' });
const rowTitles = () => Array.from(uiElement('main').innerHTML.matchAll(/class="idx-title"[^>]*>([^<]+)</g), match => match[1]);
assert(rowTitles().join(',') === 'Alpha,Beta', 'default sorting should honor updatedAt over creation date');
uiContext.setSort('oldest');
assert(rowTitles().join(',') === 'Beta,Alpha', 'oldest sorting should reverse update order');
uiContext.toggleOpen();
assert(rowTitles().join(',') === 'Alpha', 'unfinished filter should exclude completed entries');
uiContext.setScope('backlog');
uiContext.onSearch('missing-workspace-record');
assert(uiElement('main').innerHTML.includes('清除筛选'), 'empty search should expose a recovery action');
uiContext.resetFilters();
assert(rowTitles().join(',') === 'Backlog', 'clearing search should retain the selected scope');
assert(uiElement('q').value === '', 'clearing filters should also clear the visible search input');
uiContext.setScope('all');
uiContext.setSort('title');
assert(rowTitles().join(',') === 'Alpha,Backlog,Beta', 'title sorting should order all scoped results');
assert(!uiElement('main').innerHTML.includes('role-grid'), 'home should present one primary record list without duplicate overview lists');

const indexHtml = fs.readFileSync(path.join(ROOT, 'project-html/index.html'), 'utf8');
for (const scope of ['workspace', 'backlog', 'archive', 'all']) {
  assert(indexHtml.includes(`data-scope="${scope}"`), `index should expose ${scope} scope filter`);
}
assert(indexHtml.includes('<button type="button" class="fpill"'), 'scope and kind filters should use semantic buttons');
assert(indexHtml.includes('<button type="button" class="log-btn"'), 'footer navigation should use semantic buttons');

const boardCss = fs.readFileSync(path.join(ROOT, 'project-html/css/board.css'), 'utf8');
for (const marker of ['@media (max-width: 840px)', 'body { display: block; min-height: 100vh; overflow: auto; }', '.sidebar-footer { display: grid;', '[role="button"]:focus-visible', '.nav-open .sidebar', '@media (prefers-reduced-motion: reduce)', '.delivery-overview {', '.review-timeline {']) {
  assert(boardCss.includes(marker), `board CSS should include responsive/accessibility marker: ${marker}`);
}
assert(indexHtml.includes('研发变更档案馆') && indexHtml.includes('ONE CHANGE · ONE STORY'), 'formal board shell should retain the dossier identity');

assert(indexHtml.includes('aria-label="搜索当前范围的记录"'), 'search should have an explicit accessible name');
assert(indexHtml.includes('aria-controls="sidebar"') && indexHtml.includes('id="menu-toggle"'), 'mobile navigation should expose its controlled region');
assert(!indexHtml.includes('fonts.googleapis.com'), 'board typography should work without an external font request');

const buildJs = fs.readFileSync(path.join(ROOT, 'project-html/build.js'), 'utf8');
assert(buildJs.includes('window.DETAIL_PAGE = true'), 'regular detail pages should use shared-resource mode');
assert(buildJs.includes("process.argv[2] === '--standalone'"), 'build should support explicit standalone export');
assert(buildJs.includes('hydratedEntry(catalog)'), 'build should merge catalog and human detail before generating a page');
assert(!/for \(const f of oldPages\) \{\s*fs\.unlinkSync/.test(buildJs), 'build should not unconditionally delete all detail pages');
const boardVersion = source.match(/const BOARD_VERSION = (\d+)/)[1];
for (const shell of [indexHtml, buildJs]) {
  assert(shell.includes('board.css?v=' + boardVersion) && shell.includes('board.js?v=' + boardVersion), 'index and generated pages should invalidate stale shell resources together');
}
assert(source.includes('detailLoads') && source.includes('loadDetail'), 'board should lazily load human detail after selection');

// 首页只用 catalog；pick 后才执行对应 detail sidecar。
const liveDataSource = fs.readFileSync(path.join(ROOT, 'project-html/data/changes.js'), 'utf8');
const liveChanges = new Function(liveDataSource + ';return changes')();
const lazyElements = new Map();
const lazyElement = id => {
  if (!lazyElements.has(id)) lazyElements.set(id, { id, innerHTML: '', textContent: '', className: '', classList: { toggle() {} }, appendChild() {} });
  return lazyElements.get(id);
};
let detailScriptsLoaded = 0;
const lazyContext = {
  changes: liveChanges,
  htmlChangelog: [],
  console,
  localStorage: { getItem() { return null; }, setItem() {} },
  document: {
    getElementById: lazyElement,
    querySelectorAll() { return []; },
    querySelector() { return null; },
    createElement() { return { className: '', textContent: '', innerHTML: '' }; },
    head: { appendChild(script) {
      detailScriptsLoaded++;
      const detailSource = fs.readFileSync(path.join(ROOT, 'project-html', script.src), 'utf8');
      vm.runInContext(detailSource, lazyContext, { filename: script.src });
      script.onload();
    } }
  }
};
lazyContext.window = lazyContext;
vm.createContext(lazyContext);
vm.runInContext(source, lazyContext, { filename: 'board-lazy.js' });
assert(detailScriptsLoaded === 0, 'home should not load any human detail sidecar');
lazyContext.pick(0);
assert(detailScriptsLoaded === 1, 'selecting one entry should load exactly one detail sidecar');
assert(!lazyElement('main').innerHTML.includes('详情加载中'), 'selected detail should replace the loading state');
for (const marker of ['研发变更档案', 'delivery-progress', '01 · 开发方案', '02 · Review 摘要', '03 · 验证证据', '04 · 下一步']) {
  assert(lazyElement('main').innerHTML.includes(marker), `human detail should expose lifecycle marker: ${marker}`);
}
assert(!lazyElement('main').innerHTML.includes('audience-grid'), 'human detail should not duplicate the plan in role-based summary cards');
assert(!lazyElement('main').innerHTML.includes('exec-brief'), 'human detail should not duplicate the plan in execution summary cards');

const devElements = new Map();
const devElement = id => {
  if (!devElements.has(id)) devElements.set(id, { id, innerHTML: '', textContent: '', className: '', classList: { toggle() {} } });
  return devElements.get(id);
};
const devContext = {
  changes: [{
    service: 'order', module: 'callback', title: 'callback repair', date: today, status: '草稿',
    goals: ['阻止关闭订单被过期回调覆盖'],
    dataFlowSummary: '回调入口 → 签名校验 → 订单状态判断 → 条件更新 → 返回处理结果',
    solution: '在状态转换前增加关闭态保护，并保留合法重试的幂等处理。',
    coreDesign: '只收紧关闭态更新边界，不改变回调契约。',
    acceptance: ['关闭订单保持关闭', '合法重试仍可幂等成功']
  }],
  htmlChangelog: [], console,
  localStorage: { getItem() { return null; }, setItem() {} },
  document: {
    getElementById: devElement,
    querySelector() { return null; },
    querySelectorAll() { return []; }
  }
};
vm.createContext(devContext);
vm.runInContext(source, devContext, { filename: 'board-developer-brief.js' });
devContext.pick(0);
const devHtml = devElement('main').innerHTML;
for (const label of ['开发方案', '完整开发方案', '实现方式', '数据流转', '关键边界与取舍', '验收与回归']) {
  assert(devHtml.includes(label), `developer detail should expose ${label}`);
}
for (const label of ['class="sub-label">实现方式', 'class="sub-label">数据流转', 'class="sub-label">关键边界与取舍']) {
  assert(devHtml.includes(label), `technical solution should separate ${label}`);
}

devContext.renderDelivery({
  deliveryId: 'DLV-REVIEW',
  service: 'order',
  module: 'callback',
  title: 'callback review lifecycle',
  date: today,
  status: '进行中',
  currentGate: 'review',
  gateStatus: 'blocked',
  reviewState: 'findings',
  delivery: {
    plan: { status: 'passed', summary: 'protect callback state', background: 'callback state needs a boundary' },
    implementation: { status: 'passed' },
    verification: { status: 'passed', summary: 'targeted tests passed' },
    review: {
      status: 'findings',
      events: [{
        eventId: 'check:callback:1',
        mode: 'check',
        date: today,
        title: 'read-only review',
        summary: 'one important issue remains',
        gateStatus: 'blocked',
        findings: [{ id: 'IM-1', status: 'open', problem: 'cleanup is missing' }]
      }]
    }
  }
});
const lifecycleHtml = devElement('main').innerHTML;
assert((lifecycleHtml.match(/class="delivery-step /g) || []).length === 5, 'delivery detail should render all five lifecycle gates');
for (const marker of ['DLV-REVIEW', '1 次审查记录', 'IM-1', 'cleanup is missing', 'targeted tests passed']) {
  assert(lifecycleHtml.includes(marker), `review lifecycle should expose ${marker}`);
}
assert(!lifecycleHtml.includes('confirm-banner'), 'a passed plan should not show the pending-confirmation banner');

devContext.renderDelivery({
  deliveryId: 'DLV-CONFIRM', service: 'order', module: 'query', title: 'status filter', date: today, status: '待确认', currentGate: 'plan',
  delivery: { plan: {
    status: 'NeedsConfirmation', summary: 'filter orders by status', solution: 'add optional statuses',
    scope: ['only the query endpoint'], acceptance: ['unknown status returns 400'],
    openQuestions: ['which status dictionary is authoritative'],
    decisions: ['exact casing is required'], nextAction: 'review the casing rule'
  } }
});
const confirmHtml = devElement('main').innerHTML;
for (const marker of ['confirm-banner', '一页读懂', 'only the query endpoint', 'which status dictionary is authoritative', '1 项需要裁决', 'scope-note', 'exact casing is required', '下一步：review the casing rule']) {
  assert(confirmHtml.includes(marker), `pending plan should expose ${marker}`);
}
assert(!confirmHtml.includes('LEGACY DELIVERY') && !confirmHtml.includes(' GATE'), 'delivery kicker should use reader-facing wording');
assert(buildJs.includes("process.argv.includes('--archive-legacy') ? archiveLegacy() : null"), 'legacy archiving must be explicit');
assert(buildJs.includes('!read(indexFile).includes(INDEX_MARKER)) return false'), 'build must not overwrite a user-owned docs/INDEX.md');

// board-add 更新同一 docPath 时保留省略的治理字段，显式 status 更新生效。
const temp = fs.mkdtempSync(path.join(ROOT, '.tmp-board-behavior-'));
try {
  fs.copyFileSync(path.join(ROOT, 'project-html/board-add.js'), path.join(temp, 'board-add.js'));
  // CLI diagnostics must work before a data directory exists, without a write lock or filesystem mutation.
  const cli = args => spawnSync(process.execPath, [path.join(temp, 'board-add.js'), ...args], { encoding: 'utf8', windowsHide: true });
  for (const arg of ['--help', '-h', 'help']) {
    const result = cli([arg]);
    assert(result.status === 0 && result.stdout.includes('--check-migration') && !result.stderr, 'help aliases must print usage successfully without loading board data');
  }
  for (const args of [[], [''], ['--unknown'], ['-x'], ['--help', 'extra'], ['--migrate', 'extra'], ['--check-migration', 'extra'], ['entry.json', 'extra']]) {
    const result = cli(args);
    assert(result.status !== 0 && result.stderr.includes('BOARD_USAGE_ERROR'), 'invalid arguments must produce a usage error before any file read/write: ' + args.join(' '));
    if (args.length === 1 && args[0]) assert(result.stderr.includes('未知参数'), 'unknown option must be identified as such, not treated as a JSON path');
  }
  assert(fs.readdirSync(temp).join(',') === 'board-add.js', 'help and invalid arguments must not create a data directory, lock or backup');
  fs.mkdirSync(path.join(temp, 'data'));
  fs.copyFileSync(path.join(ROOT, 'skills/yan-dev-doc/assets/board/data/changes.js'), path.join(temp, 'data/changes.js'));
  const input = path.join(temp, 'entry.json');
  const runAdd = (entry, detail) => {
    fs.writeFileSync(input, JSON.stringify(detail ? { entry, detail } : { entry }));
    const result = spawnSync(process.execPath, [path.join(temp, 'board-add.js'), input], { encoding: 'utf8' });
    assert(result.status === 0, `board-add fixture should succeed: ${result.stderr || result.stdout}`);
  };
  runAdd({ title: 'stateful', date: '2020-01-01', docPath: 'docs/stateful.md', status: '草稿', lifecycle: 'archived', pinned: true,
    background: 'human background', solution: 'human solution',
    delivery: { plan: { status: 'passed', summary: 'plan summary', coreDesign: 'bounded plan design' } },
    changeList: [{ file: 'AgentOnly.java' }], todos: ['agent only'] });
  runAdd({ title: 'stateful updated', date: today, docPath: 'docs/stateful.md', status: '进行中',
    background: 'updated human background', solution: 'updated human solution',
    dataFlowSummary: 'request to service to storage to response',
    coreDesign: 'unique state boundary', keyImpl: [{ title: 'idempotent guard', desc: 'protect closed state' }],
    acceptance: ['observable result'],
    stackTrace: 'agent only', codeLocation: 'AgentOnly.java:1' });
  runAdd({
    title: 'stateful updated',
    date: today,
    sourceDocPath: 'docs/stateful.md',
    currentGate: 'review',
    gateStatus: 'blocked',
    reviewState: 'findings',
    reviewCounts: { critical: 0, important: 1, minor: 0, open: 1 }
  }, {
    delivery: {
      review: {
        events: [{
          eventId: 'check:stateful:1',
          mode: 'check',
          conclusion: 'Findings',
          summary: 'one important finding',
          findings: [{ id: 'IM-1', severity: 'Important', status: 'open', problem: 'cleanup is missing' }]
        }]
      }
    }
  });
  runAdd({
    title: 'stateful updated',
    date: today,
    sourceDocPath: 'docs/stateful.md',
    currentGate: 'review',
    gateStatus: 'passed',
    reviewState: 'fixed',
    reviewCounts: { critical: 0, important: 1, minor: 0, open: 0 }
  }, {
    delivery: {
      review: {
        events: [{
          eventId: 'check:stateful:1',
          conclusion: 'NoEvidenceIssue',
          summary: 'important finding closed after recheck',
          findings: [{ id: 'IM-1', severity: 'Important', status: 'fixed', problem: 'cleanup is now guaranteed' }]
        }]
      }
    }
  });
  const dataSource = fs.readFileSync(path.join(temp, 'data/changes.js'), 'utf8');
  const entry = new Function(dataSource + ';return changes[0]')();
  for (const identity of [
    { deliveryId: entry.deliveryId },
    { sourceDocPath: entry.docPath },
    { docPath: entry.docPath }
  ]) {
    runAdd(identity, { delivery: { review: { status: 'verified' } } });
    const updated = new Function(fs.readFileSync(path.join(temp, 'data/changes.js'), 'utf8') + ';return changes[0]')();
    assert(updated.currentGate === 'review', 'identity-only updates must preserve the current gate');
  }
  runAdd({ deliveryId: entry.deliveryId, currentGate: 'verification' });
  const moved = new Function(fs.readFileSync(path.join(temp, 'data/changes.js'), 'utf8') + ';return changes[0]')();
  assert(moved.currentGate === 'verification', 'an explicit gate change must still take effect');
  assert(entry.status === '进行中', 'board-add should apply explicit status and preserve it when later updates omit status');
  assert(entry.lifecycle === 'archived' && entry.pinned === true, 'board-add should preserve omitted lifecycle governance fields');
  assert(entry.updatedAt === today, 'board-add should refresh updatedAt on update');
  assert(entry.deliveryId && entry.currentGate === 'review' && entry.gateStatus === 'passed', 'catalog should expose stable delivery and current gate state');
  assert(entry.reviewCounts.open === 0 && entry.reviewState === 'fixed', 'catalog should expose compact review health');
  assert(entry.detailId && entry.detailPath && entry.summary && entry.searchText, 'catalog should contain detail pointers and a compact search summary');
  assert(entry.summary === 'plan summary', 'updates without an explicit summary must keep the plan summary, not the newest partial narrative: ' + entry.summary);
  assert(entry.searchText.includes('unique state boundary') && entry.searchText.includes('idempotent guard'), 'catalog search text should include developer design decisions');
  for (const key of ['background', 'solution', 'changeList', 'todos', 'stackTrace', 'codeLocation']) {
    assert(!Object.prototype.hasOwnProperty.call(entry, key), `catalog should not contain ${key}`);
  }
  const detailSource = fs.readFileSync(path.join(temp, entry.detailPath), 'utf8');
  const holder = {};
  new Function('window', detailSource)(holder);
  const detail = holder.BOARD_DETAILS[entry.detailId];
  assert(detail.background === 'updated human background' && detail.solution === 'updated human solution', 'detail sidecar should contain independent human narrative');
  assert(detail.dataFlowSummary.includes('service') && detail.acceptance[0] === 'observable result', 'detail sidecar should preserve developer data-flow and acceptance fields');
  assert(detail.delivery.plan.summary === 'plan summary', 'review updates should preserve the original plan lifecycle section');
  assert(detail.delivery.review.events.length === 1, 'same lifecycle eventId should update idempotently instead of appending duplicates');
  assert(detail.delivery.review.events[0].findings[0].status === 'fixed', 'later lifecycle event payload should replace finding state');
  for (const key of ['changeList', 'todos', 'stackTrace', 'codeLocation']) {
    assert(!Object.prototype.hasOwnProperty.call(detail, key), `human detail should not contain Agent-only field ${key}`);
  }

  const legacy = path.join(temp, 'legacy');
  fs.mkdirSync(path.join(legacy, 'data'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'project-html/board-add.js'), path.join(legacy, 'board-add.js'));
  const legacyData = path.join(legacy, 'data/changes.js');
  const legacyEntries = [
    { title: 'legacy', docPath: 'docs/legacy.md', background: 'preserved background', pinned: true, lifecycle: 'archived' },
    { title: 'other', docPath: 'docs/other.md', solution: 'preserved solution',
      module: { name: 'old', todos: ['private-key-source'] }, priorStatusKeys: { extra: { stackTrace: 'private-key-history' } } }
  ];
  fs.writeFileSync(legacyData, 'const htmlChangelog=[];\nconst changes=' + JSON.stringify(legacyEntries) + ';\n');
  const legacyCommand = arg => {
    const result = spawnSync(process.execPath, [path.join(legacy, 'board-add.js'), arg], { encoding: 'utf8' });
    assert(result.status === 0, `legacy migration command failed: ${result.stderr}`);
    return result.stdout;
  };
  const beforeMigration = fs.readFileSync(legacyData, 'utf8');
  assert(legacyCommand('--check-migration').includes('BOARD_DATA_MIGRATION_REQUIRED'), 'rich legacy entries must require migration');
  assert(fs.readFileSync(legacyData, 'utf8') === beforeMigration, 'migration detection must be read-only');
  legacyCommand('--migrate');
  assert(!fs.readFileSync(legacyData, 'utf8').includes('private-key-'),
    'legacy status keys must not serialize or retain nested execution fields');
  assert(legacyCommand('--check-migration').includes('BOARD_DATA_CURRENT'), 'migrated catalogs must not require migration again');
  assert(fs.readFileSync(legacyData + '.bak', 'utf8') === beforeMigration, 'migration must retain the original catalog backup');
  const migrated = new Function(fs.readFileSync(legacyData, 'utf8') + ';return changes')();
  assert(migrated.length === 2 && migrated[0].pinned && migrated[0].lifecycle === 'archived', 'migration must preserve records and governance');
  const legacyHolder = {};
  new Function('window', fs.readFileSync(path.join(legacy, migrated[0].detailPath), 'utf8'))(legacyHolder);
  assert(legacyHolder.BOARD_DETAILS[migrated[0].detailId].background === 'preserved background', 'migration must retain human detail');
  const staleFile = path.join(legacy, migrated[0].detailPath);
  const staleCatalog = fs.readFileSync(legacyData, 'utf8').replace('"pinned": true', '"pinned": true, "reviewCounts": {"todos": ["private-old"]}');
  fs.writeFileSync(legacyData, staleCatalog);
  assert(legacyCommand('--check-migration').includes('BOARD_DATA_MIGRATION_REQUIRED'), 'old catalog contains nested private fields');
  legacyCommand('--migrate');
  const staleDetail = legacyHolder.BOARD_DETAILS[migrated[0].detailId];
  staleDetail.delivery = { plan: { changeList: ['private-old'] },
    review: { events: [{ eventId: 'old', findings: [{ id: 'IM-1', stackTrace: 'private-old' }] }] } };
  fs.writeFileSync(staleFile, 'window.BOARD_DETAILS = ' + JSON.stringify(legacyHolder.BOARD_DETAILS) + ';');
  assert(legacyCommand('--check-migration').includes('BOARD_DATA_MIGRATION_REQUIRED'), 'old details contain nested private fields');
  fs.copyFileSync(path.join(ROOT, 'project-html/build.js'), path.join(legacy, 'build.js'));
  for (const args of [[], ['--standalone', migrated[0].docPath]]) {
    const result = spawnSync(process.execPath, [path.join(legacy, 'build.js'), ...args], { encoding: 'utf8' });
    assert(result.status === 1 && result.stderr.includes('BOARD_DATA_MIGRATION_REQUIRED'), 'build must refuse stale private fields');
  }
  legacyCommand('--migrate');
  const cleanedDetail = fs.readFileSync(staleFile, 'utf8');
  assert(legacyCommand('--check-migration').includes('BOARD_DATA_CURRENT') && cleanedDetail.includes('preserved background')
    && cleanedDetail.includes('IM-1') && !cleanedDetail.includes('private-old') && !fs.readFileSync(legacyData, 'utf8').includes('private-old'),
    'migrating split data must retain human fields and clean derived search text');
  fs.writeFileSync(input, JSON.stringify({ entry: { title: 'new', docPath: 'docs/new.md' }, detail: { solution: 'new solution' } }));
  legacyCommand(input);
  assert(new Function(fs.readFileSync(legacyData, 'utf8') + ';return changes.length')() === 3, 'publishing after migration must retain old entries and append the new one');

  // Auto-initialized boards must not scan legacy files or replace a user-owned docs index.
  const buildProject = path.join(temp, 'build-project');
  fs.mkdirSync(path.join(buildProject, 'project-html/data'), { recursive: true });
  fs.mkdirSync(path.join(buildProject, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(buildProject, 'design'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'project-html/build.js'), path.join(buildProject, 'project-html/build.js'));
  fs.copyFileSync(path.join(ROOT, 'project-html/board-add.js'), path.join(buildProject, 'project-html/board-add.js'));
  fs.copyFileSync(path.join(ROOT, 'skills/yan-dev-doc/assets/board/data/changes.js'), path.join(buildProject, 'project-html/data/changes.js'));
  fs.writeFileSync(path.join(buildProject, 'docs/INDEX.md'), '# team index\n');
  fs.writeFileSync(path.join(buildProject, 'design/old-plan.md'), '# legacy plan\n');
  const runBuild = (...args) => spawnSync(process.execPath, [path.join(buildProject, 'project-html/build.js'), ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  const plainBuild = runBuild();
  assert(plainBuild.status === 0, plainBuild.stderr);
  assert(fs.readFileSync(path.join(buildProject, 'docs/INDEX.md'), 'utf8') === '# team index\n', 'build must preserve a user-owned docs/INDEX.md');
  assert(!fs.existsSync(path.join(buildProject, 'docs/archive')), 'default build must not scan or copy legacy files');
  assert(runBuild('--archive-legacy').status === 0 && fs.existsSync(path.join(buildProject, 'docs/archive/docs/old-plan.md')), 'explicit archive flag must copy legacy docs');
  fs.unlinkSync(path.join(buildProject, 'docs/INDEX.md'));
  assert(runBuild().status === 0 && fs.readFileSync(path.join(buildProject, 'docs/INDEX.md'), 'utf8').includes('自动生成'), 'build should create its own docs/INDEX.md when absent');
  assert(runBuild().status === 0 && fs.readFileSync(path.join(buildProject, 'docs/INDEX.md'), 'utf8').includes('自动生成'), 'build should refresh its own generated index');

  // Validate filesystem boundaries before any persistent write.
  const createBoard = name => {
    const directory = path.join(temp, name);
    fs.mkdirSync(path.join(directory, 'data'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'project-html/board-add.js'), path.join(directory, 'board-add.js'));
    fs.writeFileSync(path.join(directory, 'data/changes.js'), 'const htmlChangelog=[];\nconst changes=[];\n');
    return directory;
  };
  const invokeBoard = (directory, arg, extra = []) => spawnSync(process.execPath,
    [...extra, path.join(directory, 'board-add.js'), arg], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  // An older catalog or a lost pair of pointers cannot authorize replacing a surviving detail.
  for (const identity of ['explicit', 'auto', 'derived', 'legacy-custom']) {
    const board = createBoard('orphan-history-' + identity);
    const data = path.join(board, 'data/changes.js');
    const input = path.join(board, 'entry.json');
    const entry = { title: 'recovered', docPath: 'docs/a.md' };
    if (identity === 'explicit') entry.deliveryId = 'DLV-A';
    if (identity === 'derived') entry.deliveryId = require(path.join(board, 'board-add.js')).deliveryIdOf(entry);
    fs.writeFileSync(input, JSON.stringify({ entry, detail: { delivery: { review: { events: [{ eventId: 'kept' }] } } } }));
    assert(invokeBoard(board, input).status === 0, 'publish history before catalog loss');
    // Early split boards used a path-based filename before deliveries had IDs.
    // Assigning a custom ID later preserved that file and its review history.
    const published = fs.readFileSync(data, 'utf8');
    const catalog = identity === 'legacy-custom'
      ? published.replace(/"deliveryId":\s*"DLV-[A-F0-9]+"/, '"deliveryId": "DLV-OLD"')
      : published;
    const backup = fs.readFileSync(data + '.bak', 'utf8');
    const { detailId, detailPath, ...damaged } = new Function(catalog + ';return changes[0]')();
    if (identity === 'legacy-custom') assert(damaged.deliveryId === 'DLV-OLD', 'fixture must retain the original path-based detail');
    const detail = path.join(board, detailPath);
    const history = fs.readFileSync(detail, 'utf8');
    const retry = { ...entry, deliveryId: damaged.deliveryId };
    if (identity === 'derived') delete retry.deliveryId;
    const republish = path.join(board, 'retry.json');
    fs.writeFileSync(republish, JSON.stringify({ entry: retry }));
    const migration = row => ['const htmlChangelog=[];\nconst changes=' + JSON.stringify([row]) + ';', '--migrate'];
    const commands = [[backup, republish], migration(damaged)];
    if (identity === 'legacy-custom') {
      commands.push(migration({ ...damaged, searchText: undefined }), migration({ ...damaged, docPath: 'docs/moved.md' }));
    }
    if (identity === 'auto' || identity === 'legacy-custom') {
      const moved = path.join(board, 'moved.json');
      fs.writeFileSync(moved, JSON.stringify({ entry: { ...retry, docPath: 'docs/moved.md' } }));
      commands.push([backup, moved]);
    }
    for (const [source, command] of commands) {
      fs.writeFileSync(data, source);
      const result = invokeBoard(board, command);
      assert(result.status === 1 && result.stderr.includes('BOARD_DETAIL_CONFLICT'), identity + ' history detached by ' + command);
      assert(fs.readFileSync(data, 'utf8') === source && fs.readFileSync(data + '.bak', 'utf8') === backup &&
        fs.readFileSync(detail, 'utf8') === history && fs.readdirSync(path.dirname(detail)).join() === detailId + '.js',
        'a detail conflict must preserve catalog, backup and history without creating a replacement');
    }
    fs.writeFileSync(data, catalog);
    assert(invokeBoard(board, republish).status === 0 && fs.readFileSync(detail, 'utf8') === history,
      'restoring the original registration should allow updates without losing history');
  }
  // A completely different filename cannot identify an old delivery after a move.
  // Leave unrelated scripts alone and keep registered records independently writable.
  {
    const board = createBoard('unregistered-custom');
    const data = path.join(board, 'data/changes.js');
    const dir = path.join(board, 'data/details');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'notes.js'), 'throw Error("not a detail");');
    const publish = (id, extra = {}) => {
      const file = path.join(board, id + '.json');
      fs.writeFileSync(file, JSON.stringify({ entry: { title: id, docPath: id + '.md', ...extra } }));
      return invokeBoard(board, file);
    };
    assert(publish('registered').status === 0 && publish('old', { detailId: 'archived', solution: 'keep' }).status === 0,
      'unrelated scripts must not block board publications');
    const original = fs.readFileSync(data, 'utf8');
    const kept = fs.readFileSync(path.join(dir, 'archived.js'), 'utf8');
    fs.copyFileSync(data + '.bak', data);
    assert(publish('registered', { status: '进行中' }).status === 0, 'registered updates remain possible');
    const snapshot = fs.readFileSync(data, 'utf8');
    const conflict = publish('moved', { deliveryId: 'DLV-LATER' });
    assert(conflict.status === 1 && conflict.stderr.includes('BOARD_DETAIL_CONFLICT') &&
      fs.readFileSync(data, 'utf8') === snapshot && fs.readFileSync(path.join(dir, 'archived.js'), 'utf8') === kept,
      'a custom detail left behind by a catalog restore must be reconciled before creating a new detail');
    fs.writeFileSync(data, original);
    assert(publish('moved', { deliveryId: 'DLV-LATER' }).status === 0, 'restoring registration must unblock new details');
  }
  // Reproduce a non-writable backup, then interrupt only the final catalog replacement.
  const rollback = createBoard('rollback');
  const rollbackInput = path.join(rollback, 'review.json');
  const rollbackData = path.join(rollback, 'data/changes.js');
  const rollbackDetails = path.join(rollback, 'data/details');
  const rejectCatalog = path.join(temp, 'reject-catalog.cjs');
  fs.writeFileSync(rejectCatalog, [
    "const fs = require('node:fs'), path = require('node:path'), rename = fs.renameSync;",
    "fs.renameSync = (from, to) => {",
    "  if (path.basename(to) === 'changes.js') throw Error('simulated catalog failure');",
    "  return rename(from, to);",
    "};",
  ].join('\n'));
  const rollbackSnapshot = () => [rollbackData, rollbackData + '.bak', ...fs.readdirSync(rollbackDetails).sort()
    .map(name => path.join(rollbackDetails, name))].map(file => file + ':' + fs.readFileSync(file, 'base64')).join('\n');
  fs.writeFileSync(rollbackInput, JSON.stringify({ entry: { title: 'plan', docPath: 'docs/base.md', background: 'original' } }));
  assert(invokeBoard(rollback, rollbackInput).status === 0, 'rollback seed should publish');
  const snapshot = rollbackSnapshot();
  if (process.platform === 'win32') {
    const busy = path.join(temp, 'busy-catalog.cjs');
    const busySeed = path.join(temp, 'busy-input.json');
    const busyBoard = createBoard('busy');
    const input = JSON.stringify({ entry: { title: 'retry', docPath: 'docs/retry.md' } });
    for (const scenario of ['persistent', 'concurrent', 'transient']) {
      fs.writeFileSync(busySeed, input);
      fs.writeFileSync(busy, [
        "const fs = require('node:fs'), path = require('node:path'), rename = fs.renameSync;",
        "let attempts = 0;",
        "fs.renameSync = (from, to) => {",
        "  if (path.basename(to) === 'changes.js' && ++attempts <= " + (scenario === 'persistent' ? 99 : 1) + ") {",
        scenario === 'concurrent' ? "    fs.appendFileSync(to, '// external edit');" : "",
        "    throw Object.assign(new Error('catalog busy'), { code: 'EPERM' });",
        "  }",
        "  return rename(from, to);",
        "};",
      ].join('\n'));
      const data = path.join(busyBoard, 'data/changes.js');
      const before = fs.readFileSync(data);
      const attempt = invokeBoard(busyBoard, busySeed, ['--require', busy]);
      if (scenario === 'transient') {
        assert(attempt.status === 0 && fs.readFileSync(data, 'utf8').includes('docs/retry.md'),
          'a single transient Windows rename error should recover: ' + attempt.stderr);
      } else if (scenario === 'concurrent') {
        assert(attempt.status !== 0 && attempt.stderr.includes('BOARD_WRITE_CONFLICT') && fs.existsSync(busySeed)
          && fs.readFileSync(data, 'utf8') === before.toString() + '// external edit',
          'a retry must preserve concurrent changes');
      } else {
        assert(attempt.status !== 0 && attempt.stderr.includes('catalog busy') && fs.readFileSync(data).equals(before)
          && fs.existsSync(busySeed), 'persistent Windows rename failure must preserve the catalog and input');
      }
      assert(!fs.existsSync(data + '.lock') && !fs.readdirSync(path.dirname(data)).some(f => f.endsWith('.tmp')),
        'catalog retry must release the lock and remove temporary files');
    }
  }
  fs.renameSync(rollbackData + '.bak', rollbackData + '.saved');
  fs.mkdirSync(rollbackData + '.bak');
  fs.writeFileSync(rollbackInput, JSON.stringify({
    requireExisting: true, entry: { sourceDocPath: 'docs/base.md' }, detail: { background: 'new narrative' },
  }));
  assert(invokeBoard(rollback, rollbackInput).status !== 0, 'unwritable backup must block publication');
  fs.rmdirSync(rollbackData + '.bak');
  fs.renameSync(rollbackData + '.saved', rollbackData + '.bak');
  assert(rollbackSnapshot() === snapshot, 'backup failure must not change detail');
  for (const action of ['update', 'append']) {
    if (action === 'append') fs.writeFileSync(rollbackInput, JSON.stringify({ entry: { title: 'second', docPath: 'docs/second.md' } }));
    const run = invokeBoard(rollback, rollbackInput, ['--require', rejectCatalog]);
    assert(run.status !== 0 && run.stderr.includes('simulated catalog failure'), 'catalog failure must reach the caller');
    assert(rollbackSnapshot() === snapshot && fs.existsSync(rollbackInput) && !fs.existsSync(rollbackData + '.lock'),
      action + ' failure must restore prior data, release lock and retain input');
  }
  const migrationBoard = createBoard('rollback-migration');
  const migrationData = path.join(migrationBoard, 'data/changes.js');
  fs.writeFileSync(migrationData, beforeMigration);
  const migrationFailure = invokeBoard(migrationBoard, '--migrate', ['--require', rejectCatalog]);
  assert(migrationFailure.stderr.includes('simulated catalog failure') && fs.readFileSync(migrationData, 'utf8') === beforeMigration
    && !fs.existsSync(migrationData + '.bak') && !fs.readdirSync(path.join(migrationBoard, 'data/details')).length,
    'failed migration should leave neither a partial backup nor orphan details');
  assert(invokeBoard(migrationBoard, '--migrate').status === 0, 'failed migration can be retried');
  // A Windows file handle can prevent unlink after the catalog is already committed.
  const rejectUnlock = path.join(temp, 'reject-unlock.cjs');
  fs.writeFileSync(rejectUnlock, [
    "const fs = require('node:fs'), unlink = fs.unlinkSync;",
    "fs.unlinkSync = file => {",
    "  if (file.endsWith('changes.js.lock')) throw Error('simulated busy lock');",
    "  return unlink(file);",
    "};",
  ].join('\n'));
  const busyLock = ['--require', rejectUnlock];
  const failedWrite = invokeBoard(rollback, rollbackInput, [...busyLock, '--require', rejectCatalog]);
  assert(failedWrite.status !== 0 && failedWrite.stderr.includes('simulated catalog failure')
    && failedWrite.stderr.includes('BOARD_WRITE_LOCK_CLEANUP_FAILED') && rollbackSnapshot() === snapshot,
    'lock cleanup failure must preserve the original write error and rollback');
  assert(invokeBoard(rollback, '--unlock-stale').status === 0, 'failed writer lock can be recovered');
  const committed = invokeBoard(rollback, rollbackInput, busyLock);
  assert(committed.status === 0 && committed.stderr.includes('BOARD_WRITE_LOCK_CLEANUP_FAILED')
    && fs.existsSync(rollbackData + '.lock') && fs.readFileSync(rollbackData, 'utf8').includes('docs/second.md')
    && fs.readdirSync(rollbackDetails).length === 2, 'a committed write with a busy lock must not signal a failed publish');
  assert(invokeBoard(rollback, '--unlock-stale').status === 0 && !fs.existsSync(rollbackData + '.lock'),
    'successful writer lock can be recovered without republishing');
  // Publishing accepts entry narratives alongside an explicit (possibly empty) detail.
  const publishBoard = createBoard('publish-contract');
  const publishInput = path.join(publishBoard, 'entry.json');
  const publishPayload = payload => {
    fs.writeFileSync(publishInput, JSON.stringify(payload));
    const result = invokeBoard(publishBoard, publishInput);
    assert(result.status === 0, 'publish-contract fixture should succeed: ' + result.stderr);
    const catalog = new Function(fs.readFileSync(path.join(publishBoard, 'data/changes.js'), 'utf8') + ';return changes[0]')();
    const window = {};
    new Function('window', fs.readFileSync(path.join(publishBoard, catalog.detailPath), 'utf8'))(window);
    return { catalog, detail: window.BOARD_DETAILS[catalog.detailId] };
  };
  let published = publishPayload({ entry: {
    title: 'awaiting decision', date: today, docPath: 'docs/confirmation.md', status: '待确认',
    lifecycle: 'backlog', pinned: true, background: 'entry background', solution: 'entry solution',
    changeList: ['must not publish'],
    delivery: { plan: { status: 'NeedsConfirmation', summary: 'human plan', openQuestions: ['decide scope'] } }
  }, detail: {} });
  assert(published.detail.background === 'entry background' && published.detail.solution === 'entry solution', 'empty detail must not discard entry narratives');
  assert(published.detail.delivery.plan.summary === 'human plan', 'empty detail must retain nested entry narratives');
  published = publishPayload({ entry: {
    docPath: 'docs/confirmation.md', solution: 'entry fallback',
    delivery: { plan: { goals: ['keep a complete path'] } }
  }, detail: {
    solution: 'explicit human solution', todos: ['must not publish'],
    delivery: { plan: { acceptance: ['observable outcome'] }, review: { events: [
      { eventId: 'check:confirmation:1', summary: 'reviewed draft', findings: ['previous concern'] }
    ] } }
  } });
  assert(published.catalog.status === '待确认', 'omitting status must retain the current state');
  assert(published.detail.solution === 'explicit human solution' && published.detail.background === 'entry background', 'explicit detail should override matching narrative fields and preserve the rest');
  assert(published.detail.delivery.plan.goals[0] === 'keep a complete path' && published.detail.delivery.plan.acceptance[0] === 'observable outcome', 'entry and detail should merge complementary nested plan fields');
  assert(!('changeList' in published.detail) && !('todos' in published.detail), 'both narrative sources must filter Agent-only fields');
  const confirmationIdentity = published.catalog.detailId;
  published = publishPayload({ entry: { docPath: 'docs/confirmation.md', status: '进行中' }, detail: {
    delivery: { plan: { status: 'Passed', openQuestions: [], goals: [] }, review: { events: [
      { eventId: 'check:confirmation:1', summary: 'reviewed resolved plan', findings: [] }
    ] } }
  } });
  assert(published.catalog.status === '进行中' && published.detail.delivery.plan.status === 'Passed', 'explicit resolution must advance both catalog and plan status');
  assert(published.detail.delivery.plan.openQuestions.length === 0 && published.detail.delivery.plan.goals.length === 0, 'empty ordinary arrays must clear prior values');
  assert(published.detail.delivery.review.events.length === 1 && published.detail.delivery.review.events[0].findings.length === 0, 'an idempotent event update must clear resolved findings without duplicating the event');
  published = publishPayload({ entry: { docPath: 'docs/confirmation.md' }, detail: { delivery: { review: { events: [] } } } });
  assert(published.catalog.status === '进行中' && published.catalog.detailId === confirmationIdentity, 'later metadata-only updates must retain explicit state and identity');
  assert(published.catalog.lifecycle === 'backlog' && published.catalog.pinned, 'resolution must preserve omitted human governance');
  assert(published.detail.delivery.review.events.length === 1, 'an empty audit event patch must preserve review history');
  devContext.renderDelivery(Object.assign({}, published.catalog, published.detail));
  assert(!devElement('main').innerHTML.includes('confirm-banner') && !devElement('main').innerHTML.includes('decide scope'), 'resolved persisted data must remove the confirmation banner and stale question');

  const bounded = createBoard('bounded');
  const boundedData = path.join(bounded, 'data/changes.js');
  const untouched = fs.readFileSync(boundedData, 'utf8');
  const sentinel = path.join(temp, 'outside.js');
  fs.writeFileSync(sentinel, 'user-owned content');
  for (const id of ['../../../outside', '..\\..\\..\\outside', 'C:\\outside', 'record:stream', 'CON', { nested: 'id' }]) {
    fs.writeFileSync(input, JSON.stringify({ entry: { title: 'invalid', docPath: 'docs/invalid.md', detailId: id } }));
    const rejected = invokeBoard(bounded, input);
    assert(rejected.status !== 0 && rejected.stderr.includes('BOARD_PATH_INVALID'), 'invalid detail identity must fail explicitly');
    assert(fs.readFileSync(sentinel, 'utf8') === 'user-owned content', 'invalid identity must preserve unrelated files');
    assert(fs.readFileSync(boundedData, 'utf8') === untouched && !fs.existsSync(boundedData + '.bak'), 'invalid identity must not change catalog or backup');
    assert(!fs.existsSync(boundedData + '.lock'), 'failure must release its own board lock');
  }
  fs.writeFileSync(boundedData, 'const htmlChangelog=[];\nconst changes=' + JSON.stringify([
    { title: 'invalid stored path', docPath: 'docs/invalid.md', detailId: 'valid-id', detailPath: '../outside.js' }
  ]) + ';\n');
  const invalidStoredData = fs.readFileSync(boundedData, 'utf8');
  for (const command of ['--migrate', '--check-migration', input]) {
    const rejected = invokeBoard(bounded, command);
    assert(rejected.status !== 0 && rejected.stderr.includes('BOARD_PATH_INVALID'), 'stored detail paths must be validated before loading scripts');
    assert(fs.readFileSync(boundedData, 'utf8') === invalidStoredData, 'invalid stored path must not mutate catalog');
  }
  fs.writeFileSync(boundedData, untouched);
  const externalDetails = path.join(temp, 'external-details');
  fs.mkdirSync(externalDetails);
  fs.writeFileSync(path.join(externalDetails, 'safe-id.js'), 'user-owned detail');
  fs.symlinkSync(externalDetails, path.join(bounded, 'data/details'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.writeFileSync(input, JSON.stringify({ entry: { title: 'linked detail', docPath: 'docs/link.md', detailId: 'safe-id' } }));
  const linked = invokeBoard(bounded, input);
  assert(linked.status !== 0 && linked.stderr.includes('BOARD_PATH_INVALID'), 'directory links must not redirect a detail write outside the board');
  assert(fs.readFileSync(path.join(externalDetails, 'safe-id.js'), 'utf8') === 'user-owned detail', 'linked external detail must remain unchanged');
  fs.unlinkSync(path.join(bounded, 'data/details'));
  assert(invokeBoard(bounded, input).status === 0, 'safe custom detail identifiers must remain supported');
  const collisionBefore = fs.readFileSync(boundedData, 'utf8');
  const detailBefore = fs.readFileSync(path.join(bounded, 'data/details/safe-id.js'), 'utf8');
  fs.writeFileSync(input, JSON.stringify({ entry: { title: 'different record', docPath: 'docs/other.md', detailId: 'safe-id', solution: 'replace another detail' } }));
  const collision = invokeBoard(bounded, input);
  assert(collision.status !== 0 && collision.stderr.includes('BOARD_DETAIL_CONFLICT'), 'different records must not share a detail file');
  assert(fs.readFileSync(boundedData, 'utf8') === collisionBefore && fs.readFileSync(path.join(bounded, 'data/details/safe-id.js'), 'utf8') === detailBefore, 'detail conflicts must preserve existing content');

  // Two publishers finish preparing input before either writes the catalog.
  // Each operation-owned input survives a failed attempt for retry and is removed only after its own success.
  const inputsBoard = createBoard('independent-inputs');
  const inputPaths = ['a', 'b'].map(id => {
    const allocated = spawnSync(process.execPath, [path.join(ROOT, 'skills/_shared/scripts/workflow-fs.js'), 'prepare-board-entry', path.join(inputsBoard, 'data')], {
      encoding: 'utf8', windowsHide: true,
    });
    assert(allocated.status === 0, 'input allocation failed: ' + allocated.stderr);
    const file = allocated.stdout.trim();
    assert(path.isAbsolute(file) && path.relative(path.join(inputsBoard, 'data'), file).split(path.sep)[0] !== '..', 'input must stay within the board write scope');
    assert(fs.readFileSync(file, 'utf8').trim() === '{}', 'allocation must create its own JSON file');
    fs.writeFileSync(file, JSON.stringify({ entry: { title: id, docPath: 'docs/' + id + '.md' }, detail: { solution: id } }));
    return file;
  });
  assert(new Set(inputPaths).size === 2, 'publishers must never share a payload path');
  const inputsLock = path.join(inputsBoard, 'data/changes.js.lock');
  fs.writeFileSync(inputsLock, 'another writer');
  assert(invokeBoard(inputsBoard, inputPaths[0]).stderr.includes('BOARD_WRITE_LOCKED'), 'held lock must block publication');
  assert(fs.existsSync(inputPaths[0]), 'a blocked publication must preserve its input for retry');
  fs.unlinkSync(inputsLock);
  for (const file of inputPaths) assert(invokeBoard(inputsBoard, file).status === 0, 'independent input should publish');
  const preparedRecords = new Function(fs.readFileSync(path.join(inputsBoard, 'data/changes.js'), 'utf8') + ';return changes')();
  assert(preparedRecords.map(item => item.docPath).sort().join(',') === 'docs/a.md,docs/b.md', 'preparing B must not replace A');
  assert(inputPaths.every(file => !fs.existsSync(path.dirname(file))), 'successful publication must remove only its own allocated input directory');
  const outsideInput = path.join(inputsBoard, 'manual-entry.json');
  fs.writeFileSync(outsideInput, JSON.stringify({ entry: { title: 'manual', docPath: 'docs/manual.md' } }));
  assert(invokeBoard(inputsBoard, outsideInput).status === 0 && fs.existsSync(outsideInput), 'inputs outside allocated entry directories must never be deleted');

  // Hold writer A immediately after reading its catalog. B must fail visibly,
  // then succeed on retry; two successful stale reads must never lose a record.
  const concurrent = createBoard('concurrent');
  const harness = path.join(temp, 'concurrent-test.cjs');
  fs.writeFileSync(harness, [
    "const fs = require('fs'), path = require('path'), assert = require('assert/strict');",
    "const {spawn,spawnSync} = require('child_process'); const dir = process.argv[2];",
    "const script = path.join(dir,'board-add.js'), data = path.join(dir,'data/changes.js');",
    "const ready = path.join(dir,'ready'), release = path.join(dir,'release'), hook = path.join(dir,'pause.cjs');",
    "const payloads = ['a','b'].map(id => { const file=path.join(dir,id+'.json'); fs.writeFileSync(file,JSON.stringify({entry:{title:id,docPath:'docs/'+id+'.md'},detail:{solution:id}})); return file; });",
    "fs.writeFileSync(hook, \"const fs=require('fs'),path=require('path');const read=fs.readFileSync;fs.readFileSync=function(file,...args){const value=read.call(fs,file,...args);if(path.resolve(String(file))===\"+JSON.stringify(data)+\"){fs.writeFileSync(\"+JSON.stringify(ready)+\",'ready');const deadline=Date.now()+10000;while(!fs.existsSync(\"+JSON.stringify(release)+\")){if(Date.now()>deadline)throw new Error('test barrier timeout');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);}}return value;};\");",
    "(async()=>{const first=spawn(process.execPath,['--require',hook,script,payloads[0]],{windowsHide:true,stdio:['ignore','pipe','pipe']});let stderr='';first.stderr.on('data',c=>stderr+=c);const done=new Promise((resolve,reject)=>{first.on('error',reject);first.on('exit',resolve);});",
    "try{const deadline=Date.now()+10000;while(!fs.existsSync(ready)){if(Date.now()>deadline)throw new Error('first writer did not read catalog: '+stderr);await new Promise(r=>setTimeout(r,20));}",
    "const second=spawnSync(process.execPath,[script,payloads[1]],{encoding:'utf8',windowsHide:true,timeout:5000});fs.writeFileSync(release,'go');assert.equal(await done,0,stderr);assert.equal(second.status,1,second.stderr);assert.match(second.stderr,/BOARD_WRITE_LOCKED/);",
    "const retry=spawnSync(process.execPath,[script,payloads[1]],{encoding:'utf8',windowsHide:true,timeout:5000});assert.equal(retry.status,0,retry.stderr);const records=new Function(fs.readFileSync(data,'utf8')+';return changes')();assert.deepEqual(records.map(e=>e.docPath).sort(),['docs/a.md','docs/b.md']);for(const entry of records)assert.ok(fs.existsSync(path.join(dir,entry.detailPath)));assert.ok(!fs.existsSync(data+'.lock'));",
    "}finally{fs.writeFileSync(release,'go');await done;}})().catch(e=>{console.error(e);process.exitCode=1;});"
  ].join('\n'));
  const race = spawnSync(process.execPath, [harness, concurrent], { encoding: 'utf8', windowsHide: true, timeout: 25000 });
  assert(race.status === 0, 'concurrent board writers must be isolated: ' + (race.stderr || race.stdout));
  fs.writeFileSync(path.join(concurrent, 'data/changes.js.lock'), 'another writer');
  const concurrentBefore = fs.readFileSync(path.join(concurrent, 'data/changes.js'), 'utf8');
  assert(invokeBoard(concurrent, '--migrate').stderr.includes('BOARD_WRITE_LOCKED'), 'migration must share the publishing lock');
  assert(invokeBoard(concurrent, '--check-migration').status === 0, 'migration detection must remain read-only');
  assert(fs.readFileSync(path.join(concurrent, 'data/changes.js'), 'utf8') === concurrentBefore, 'blocked migration must not mutate data');
  assert(fs.readFileSync(path.join(concurrent, 'data/changes.js.lock'), 'utf8') === 'another writer', 'failed contender must not release another writer lock');
  assert(invokeBoard(concurrent, '--unlock-stale').stderr.includes('BOARD_WRITE_LOCKED'), 'unlock-stale must refuse a fresh lock without a verifiable dead holder');
  assert(fs.readFileSync(path.join(concurrent, 'data/changes.js.lock'), 'utf8') === 'another writer', 'refused unlock must keep the lock');

  // A crashed writer leaves a lock behind: report it as stale, and remove it only through --unlock-stale.
  const staleBoard = createBoard('stale-lock');
  const staleLock = path.join(staleBoard, 'data/changes.js.lock');
  const staleInput = path.join(staleBoard, 'entry.json');
  fs.writeFileSync(staleInput, JSON.stringify({ entry: { title: 'after crash', docPath: 'docs/crash.md' } }));
  // A just-exited child's PID can be reused between publication and unlock on Windows.
  // Probe an absent PID outside the normal allocation range before using it in both commands.
  const absentPid = 0x7fffffff;
  require('node:assert/strict').throws(() => process.kill(absentPid, 0), { code: 'ESRCH' });
  const lockCases = [
    { holder: { pid: absentPid, host: os.hostname(), createdAt: new Date().toISOString() }, stale: true, why: 'exited holder process on this host' },
    { holder: { pid: absentPid, host: 'another-host-sharing-the-board', createdAt: new Date().toISOString() }, stale: false, why: 'fresh lock from another host (its pid is not checkable here)' },
    { holder: { pid: absentPid, createdAt: new Date().toISOString() }, stale: false, why: 'fresh lock without a recorded host' },
    { holder: { pid: process.pid, host: 'another-host-sharing-the-board', createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() }, stale: true, why: 'lock older than the stale window' },
    { holder: { pid: process.pid, host: os.hostname(), createdAt: new Date().toISOString() }, stale: false, why: 'live holder with a fresh lock' }
  ];
  for (const { holder, stale, why } of lockCases) {
    fs.writeFileSync(staleLock, JSON.stringify(holder));
    const blocked = invokeBoard(staleBoard, staleInput);
    assert(blocked.status !== 0 && blocked.stderr.includes(stale ? 'BOARD_WRITE_LOCK_STALE' : 'BOARD_WRITE_LOCKED'), `publish must report ${stale ? 'a stale' : 'an active'} lock for ${why}: ${blocked.stderr}`);
    assert(fs.existsSync(staleLock) && fs.existsSync(staleInput), `a blocked publish must keep the lock and its input (${why})`);
    const unlock = invokeBoard(staleBoard, '--unlock-stale');
    assert(stale ? unlock.status === 0 && !fs.existsSync(staleLock) : unlock.status !== 0 && fs.existsSync(staleLock), `--unlock-stale must ${stale ? 'remove' : 'keep'} the lock for ${why}: ${unlock.stderr}`);
  }
  fs.unlinkSync(staleLock);
  assert(invokeBoard(staleBoard, staleInput).status === 0, 'publishing must succeed after a stale lock is removed');

  // Review writes update an existing delivery dossier or fail; they never append an orphan or touch other entry kinds.
  const reviewBoard = createBoard('require-existing');
  const reviewData = path.join(reviewBoard, 'data/changes.js');
  const reviewInput = path.join(reviewBoard, 'entry.json');
  const reviewPublish = payload => {
    fs.writeFileSync(reviewInput, JSON.stringify(payload));
    return invokeBoard(reviewBoard, reviewInput);
  };
  const reviewRecords = () => new Function(fs.readFileSync(reviewData, 'utf8') + ';return changes')();
  assert(reviewPublish({ entry: { title: 'plan only', date: today, docPath: 'docs/plan.md', status: '草稿' },
    detail: { delivery: { plan: { summary: 'exports stay tenant scoped.' } } } }).status === 0, 'plan fixture should publish');
  assert(reviewPublish({ entry: { title: 'incident', date: today, docPath: 'docs/bugs/incident.md', kind: 'bug', status: '未修复' },
    detail: { symptom: 'incident symptom' } }).status === 0, 'bug fixture should publish');
  const beforeOrphan = fs.readFileSync(reviewData, 'utf8');
  const bugDetailPath = path.join(reviewBoard, reviewRecords()[1].detailPath);
  const bugDetailBefore = fs.readFileSync(bugDetailPath, 'utf8');
  const reviewEvent = { delivery: { review: { events: [{ eventId: 'loop:1', findings: [{ id: 'IM-1' }] }] } } };
  const boardLookup = (file, ...args) => spawnSync(process.execPath,
    [path.join(ROOT, 'skills/_shared/scripts/workflow-fs.js'), 'lookup-delivery', file, ...args],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  const lookupResult = (file, ...args) => {
    const result = boardLookup(file, ...args);
    assert(result.status === 0, 'lookup failed: ' + result.stderr);
    return JSON.parse(result.stdout);
  };
  const planId = reviewRecords()[0].deliveryId;
  for (const [args, expected] of [
    [['--id', planId], 'matched'],
    [['--path', 'docs/plan.md'], 'matched'],
    [['--path', 'docs/plan.md', '--id', planId], 'matched'],
    [['--id', planId.slice(0, -1)], 'missing'],
    [['--path', 'plan.md'], 'missing'],
    [['--path', 'docs/bugs/incident.md'], 'missing'],
  ]) {
    const result = lookupResult(reviewData, ...args);
    assert(result.status === expected && (expected !== 'matched' || result.deliveryId === planId && result.docPath === 'docs/plan.md'),
      'review lookup must use only exact delivery fields: ' + args);
  }
  const blankDir = path.join(temp, 'no-board');
  assert(lookupResult(path.join(blankDir, 'changes.js'), '--id', planId).status === 'missing'
    && !fs.existsSync(blankDir), 'lookup must not initialize a missing board');
  const sampleCatalog = path.join(temp, 'lookup-only.js');
  const sample = rows => fs.writeFileSync(sampleCatalog, 'const htmlChangelog=[{"desc":"docs/log.md"}];\nconst changes = ' + JSON.stringify(rows) + ';');
  sample([{ docPath: 'docs/旧 版.md', title: 'DLV-DESCRIPTION' }, ...['reading', 'biz', 'bug'].map(kind =>
    ({ kind, deliveryId: 'DLV-OTHER', docPath: 'docs/other.md' }))]);
  assert(lookupResult(sampleCatalog, '--path', 'docs/旧 版.md').status === 'matched', 'legacy plan paths must remain usable without a deliveryId');
  // Lookup precedes migration. A concurrent rename and reuse must not redirect that review.
  const upgrade = createBoard('review-during-migration');
  const upgradeData = path.join(upgrade, 'data/changes.js');
  const upgradeWrite = payload => {
    const file = path.join(upgrade, 'review.json');
    fs.writeFileSync(file, JSON.stringify(payload));
    return invokeBoard(upgrade, file);
  };
  fs.writeFileSync(upgradeData, 'const htmlChangelog=[];\nconst changes=[{"title":"A","docPath":"a.md","background":"original"}];');
  const initial = lookupResult(upgradeData, '--path', 'a.md');
  const pending = { requireExisting: true, entry: { deliveryId: initial.deliveryId, sourceDocPath: initial.docPath }, detail: reviewEvent };
  assert(invokeBoard(upgrade, '--migrate').status === 0, 'old plan should migrate');
  const owner = lookupResult(upgradeData, '--path', 'a.md');
  assert(upgradeWrite(pending).status === 0, 'pre-migration selectors must still match the original plan');
  assert(upgradeWrite({ entry: { deliveryId: owner.deliveryId, docPath: 'moved.md' } }).status === 0 &&
    upgradeWrite({ entry: { title: 'B', deliveryId: 'DLV-B', docPath: 'a.md' } }).status === 0, 'concurrent move and reuse');
  const beforeRetry = fs.readFileSync(upgradeData, 'utf8');
  const rejectedRetry = upgradeWrite(pending);
  assert(rejectedRetry.status === 1 && rejectedRetry.stderr.includes('BOARD_TARGET_CONFLICT') &&
    fs.readFileSync(upgradeData, 'utf8') === beforeRetry, 'a review from before migration followed a reused path');
  assert(initial.deliveryId === owner.deliveryId && initial.deliveryId, 'lookup must carry the ID assigned by migration');
  fs.writeFileSync(upgradeData, beforeRetry.replace(/"deliveryId":\s*"DLV-B",?/, ''));
  assert(invokeBoard(upgrade, '--check-migration').stdout.includes('BOARD_DATA_MIGRATION_REQUIRED'),
    'a split delivery without a stable ID still needs migration');
  // Skipping migration on a split catalog used to give A the ID of its destination
  // and let a new record at the old path accept a pending review of A.
  const unnumbered = beforeRetry.replace(/"deliveryId":\s*"DLV-[A-Z0-9]+",?/, '');
  fs.writeFileSync(upgradeData, unnumbered);
  const oldSelector = lookupResult(upgradeData, '--path', 'moved.md');
  const moveEntry = { entry: { sourceDocPath: 'moved.md', docPath: 'next.md' } };
  const unguarded = upgradeWrite(moveEntry);
  assert(unguarded.status === 1 && unguarded.stderr.includes('BOARD_DATA_MIGRATION_REQUIRED') &&
    fs.readFileSync(upgradeData, 'utf8') === unnumbered, 'an unnumbered plan must be migrated before it can move');
  assert(invokeBoard(upgrade, '--migrate').status === 0 && upgradeWrite(moveEntry).status === 0 &&
    lookupResult(upgradeData, '--path', 'next.md').deliveryId === oldSelector.deliveryId, 'moving a migrated plan preserves its original ID');
  for (const args of [['--path', 'docs/log.md'], ['--id', 'DLV-DESCRIPTION'], ['--id', 'DLV-OTHER']]) {
    assert(lookupResult(sampleCatalog, ...args).status === 'missing', 'unrelated text or kind should not match');
  }
  sample([{ deliveryId: 'DLV-X' }, { deliveryId: 'DLV-X' }]);
  assert(boardLookup(sampleCatalog, '--id', 'DLV-X').stderr.includes('BOARD_TARGET_CONFLICT'), 'duplicate ID must be ambiguous');
  sample([{ deliveryId: 'DLV-X', docPath: 'docs/shared.md' }, { deliveryId: 'DLV-Y', docPath: 'docs/shared.md' }]);
  assert(boardLookup(sampleCatalog, '--id', 'DLV-X').stderr.includes('BOARD_TARGET_CONFLICT'),
    'a unique id must not return a path which is ambiguous at publication time');
  sample([{ deliveryId: 42, docPath: 'docs/invalid.md' }]);
  assert(boardLookup(sampleCatalog, '--path', 'docs/invalid.md').stderr.includes('BOARD_CATALOG_INVALID'),
    'lookup cannot return an invalid id to its caller');
  fs.writeFileSync(sampleCatalog, 'const changes = [{ deliveryId: "DLV-X" }]; throw Error("fixture");');
  assert(boardLookup(sampleCatalog, '--id', 'DLV-X').stderr.includes('BOARD_CATALOG_INVALID'), 'non-data catalogs cannot establish a match');
  fs.writeFileSync(sampleCatalog, 'throw Error("fixture"); const htmlChangelog=[]; const changes=[{"deliveryId":"DLV-X"}];');
  assert(boardLookup(sampleCatalog, '--id', 'DLV-X').stderr.includes('BOARD_CATALOG_INVALID'), 'unexpected executable prefix cannot establish a match');
  const codeSnippet = '关于 "]; const changes = [" 的修订';
  fs.writeFileSync(sampleCatalog, 'const htmlChangelog=' + JSON.stringify([{ desc: codeSnippet }]) +
    ';\nconst changes=' + JSON.stringify([{ deliveryId: 'DLV-X', summary: codeSnippet }]) + ';');
  assert(lookupResult(sampleCatalog, '--id', 'DLV-X').status === 'matched', 'embedded code in a quoted string cannot split a catalog');
  for (const args of [[], ['--id', ''], ['--id', 'A', '--id', 'B'], ['--title', 'A']]) {
    assert(boardLookup(reviewData, ...args).status !== 0, 'invalid lookup arguments should fail: ' + args);
  }
  assert(!fs.existsSync(reviewData + '.lock') && fs.readFileSync(reviewData, 'utf8') === beforeOrphan,
    'lookups must not modify the catalog or take a write lock');
  for (const [target, why] of [
    [{ title: 'typo', sourceDocPath: 'docs/plna.md', currentGate: 'review' }, 'unmatched source plan'],
    [{ title: 'bug target', sourceDocPath: 'docs/bugs/incident.md', currentGate: 'review' }, 'bug entry is not a delivery dossier'],
    [{ title: 'bug kind', docPath: 'docs/bugs/incident.md', kind: 'bug' }, 'explicit non-delivery kind']
  ]) {
    const rejected = reviewPublish({ requireExisting: true, entry: target, detail: reviewEvent });
    assert(rejected.status !== 0 && rejected.stderr.includes('BOARD_TARGET_NOT_FOUND'), `requireExisting must reject ${why}: ${rejected.stderr}`);
    assert(fs.readFileSync(reviewData, 'utf8') === beforeOrphan && fs.readFileSync(bugDetailPath, 'utf8') === bugDetailBefore, `rejected review write must not change the board (${why})`);
    assert(!fs.existsSync(reviewData + '.lock'), 'rejected review write must release its lock');
  }
  const badFlag = reviewPublish({ requireExisting: 'yes', entry: { sourceDocPath: 'docs/plan.md' }, detail: reviewEvent });
  assert(badFlag.status !== 0 && badFlag.stderr.includes('BOARD_USAGE_ERROR'), 'requireExisting must be a boolean');
  assert(reviewPublish({ requireExisting: true, entry: { title: 'plan only', sourceDocPath: 'docs/plan.md', currentGate: 'review' }, detail: reviewEvent }).status === 0,
    'requireExisting must update a matching delivery dossier');
  let records = reviewRecords();
  assert(records.length === 2 && records[0].currentGate === 'review', 'matched review write must update in place');
  assert(records[0].summary === 'exports stay tenant scoped.', 'a review event without summary must not replace the plan summary with the title: ' + records[0].summary);
  assert(reviewPublish({ requireExisting: true, entry: { sourceDocPath: 'docs/plan.md', summary: 'review closed the export finding.' } }).status === 0, 'explicit summary update should publish');
  records = reviewRecords();
  assert(records[0].summary === 'review closed the export finding.', 'an explicit summary must still take effect');
  // A plan can move while a reviewer holds its old path. Re-resolve only the
  // explicit identifiers under the write lock, never a hash of a stale path.
  assert(reviewPublish({ entry: { deliveryId: planId, docPath: 'docs/moved.md' } }).status === 0, 'plan rename should still work');
  assert(reviewPublish({ entry: { title: 'second', docPath: 'docs/b.md' } }).status === 0, 'second plan fixture should publish');
  const readReviewFiles = () => [reviewData, reviewData + '.bak', ...reviewRecords().map(row => path.join(reviewBoard, row.detailPath))]
    .map(file => fs.readFileSync(file, 'utf8')).join('\0');
  const movedSnapshot = readReviewFiles();
  for (const entry of [
    { title: 'unrelated new plan', docPath: 'docs/plan.md' },
    { deliveryId: planId, docPath: 'docs/b.md' },
    { deliveryId: 'DLV-NEW', docPath: 'docs/moved.md' },
    { title: 'stale move', sourceDocPath: 'docs/plan.md', docPath: 'docs/new.md' },
    { sourceDocPath: 'docs/b.md', docPath: 'docs/moved.md' }
  ]) {
    const result = reviewPublish({ entry });
    assert(result.status === 1 && result.stderr.includes('BOARD_TARGET_CONFLICT'), 'a plan write must reject colliding identifiers: ' + JSON.stringify(entry));
    assert(readReviewFiles() === movedSnapshot, 'a rejected plan update changed a dossier');
  }
  for (const [entry, code] of [
    [{ sourceDocPath: 'docs/plan.md' }, 'BOARD_TARGET_NOT_FOUND'],
    [{ deliveryId: planId, sourceDocPath: 'docs/b.md' }, 'BOARD_TARGET_CONFLICT'],
    [{ deliveryId: 'DLV-INVALID', docPath: 'docs/b.md' }, 'BOARD_TARGET_CONFLICT'],
    [{ sourceDocPath: 'docs/moved.md', docPath: 'docs/b.md' }, 'BOARD_TARGET_CONFLICT'],
    [{ deliveryId: planId, sourceDocPath: 'docs/plan.md' }, 'BOARD_TARGET_CONFLICT'],
    [{ deliveryId: '', docPath: 'docs/b.md' }, 'BOARD_USAGE_ERROR'],
  ]) {
    const result = reviewPublish({ requireExisting: true, entry, detail: reviewEvent });
    assert(result.status !== 0 && result.stderr.includes(code), 'unsafe review target accepted: ' + JSON.stringify(entry));
    assert(readReviewFiles() === movedSnapshot && !fs.existsSync(reviewData + '.lock'), 'rejected write changed catalog, backup, details or lock');
  }
  assert(lookupResult(reviewData, '--path', 'docs/plan.md').status === 'missing', 'stale plan path generated a false match');
  assert(boardLookup(reviewData, '--id', planId, '--path', 'docs/b.md').stderr.includes('BOARD_TARGET_CONFLICT'),
    'lookup must catch conflicting references before publication');
  const matched = lookupResult(reviewData, '--id', planId, '--path', 'docs/moved.md');
  assert(matched.status === 'matched' && reviewPublish({ requireExisting: true, entry: {
    deliveryId: matched.deliveryId, sourceDocPath: matched.docPath, reviewState: 'verified',
  } }).status === 0 && reviewRecords()[0].reviewState === 'verified', 'consistent identity must update only the intended plan');

  const originalFile = path.join(reviewBoard, reviewRecords()[0].detailPath);
  const originalDetail = fs.readFileSync(originalFile, 'utf8');
  const reviewedSnapshot = readReviewFiles();
  const duplicateEvents = [{ eventId: 'one', summary: 'keep' }, { eventId: 'one', conclusion: 'ok' }];
  for (const events of [[{ summary: 'missing ID' }], [{ eventId: 'loop:2' }, { eventId: '  ' }], [{ eventId: 42 }], duplicateEvents, null, {}]) {
    const result = reviewPublish({ requireExisting: true, entry: { deliveryId: planId }, detail: { delivery: { review: { events } } } });
    assert(result.status === 1 && result.stderr.includes('BOARD_ENTRY_INVALID'), 'malformed review events must be rejected');
    assert(readReviewFiles() === reviewedSnapshot, 'malformed event patch replaced review history');
  }
  const freshEvent = { requireExisting: true, entry: { deliveryId: planId }, detail: { delivery: { review: { events: [{ eventId: 'loop:2' }] } } } };
  const brokenHistory = events => 'window.BOARD_DETAILS = ' + JSON.stringify({
    [reviewRecords()[0].detailId]: { delivery: { review: { events } } }
  }) + ';';
  for (const broken of [originalDetail.replace(reviewRecords()[0].detailId, 'other-detail'),
    brokenHistory(duplicateEvents[0]), brokenHistory(duplicateEvents), null]) {
    if (broken) fs.writeFileSync(originalFile, broken);
    else fs.unlinkSync(originalFile);
    const before = [reviewData, reviewData + '.bak'].map(file => fs.readFileSync(file, 'utf8'));
    for (const result of [invokeBoard(reviewBoard, '--check-migration'), reviewPublish(freshEvent), invokeBoard(reviewBoard, '--migrate')]) {
      assert(result.status === 1 && result.stderr.includes('BOARD_DETAIL_INVALID'), 'an unreadable split detail must block migration and publication');
    }
    assert(before[0] === fs.readFileSync(reviewData, 'utf8') && before[1] === fs.readFileSync(reviewData + '.bak', 'utf8'),
      'broken detail must leave catalog and backup untouched');
    assert(broken ? fs.readFileSync(originalFile, 'utf8') === broken : !fs.existsSync(originalFile), 'missing or mismatched detail was overwritten');
    fs.writeFileSync(originalFile, originalDetail);
  }
  assert(reviewPublish(freshEvent).status === 0 && fs.readFileSync(originalFile, 'utf8').includes('loop:1'), 'recovered dossier must retain earlier events');
  assert(reviewPublish({ entry: { deliveryId: 'DLV-NEW', docPath: 'docs/plan.md', title: 'separate plan' } }).status === 0,
    'a fresh explicit identity may reuse a vacated path');
  assert(reviewPublish({ entry: { docPath: 'docs/plan.md', title: 'separate plan updated' } }).status === 0 &&
    reviewRecords()[3].title === 'separate plan updated' && reviewRecords()[0].docPath === 'docs/moved.md',
    'a path-only update must prefer its current owner over a stale generated ID');
  const legacyOwner = fs.readFileSync(reviewData, 'utf8').replace(/"deliveryId":\s*"DLV-NEW",?/, '');
  fs.writeFileSync(reviewData, legacyOwner);
  const conflict = reviewPublish({ entry: { docPath: 'docs/plan.md', title: 'legacy owner' } });
  assert(conflict.status === 1 && conflict.stderr.includes('BOARD_TARGET_CONFLICT') && fs.readFileSync(reviewData, 'utf8') === legacyOwner,
    'a path-only update cannot assign a legacy record a generated ID that already belongs to another record');
  const beforeConflict = readReviewFiles();
  const migrationConflict = invokeBoard(reviewBoard, '--migrate');
  assert(migrationConflict.status === 1 && migrationConflict.stderr.includes('BOARD_TARGET_CONFLICT') && readReviewFiles() === beforeConflict,
    'migration must not give a legacy record the ID of a moved delivery');

  // Outside an installed skill tree, the maintained shared root must win over stale legacy host copies.
  const bootstrapHome = path.join(temp, 'bootstrap-home');
  for (const [root, version] of [['.claude', 1], ['.cursor', 2], ['.codex', 3], ['.agents', 99]]) {
    const js = path.join(bootstrapHome, root, 'skills/yan-dev-doc/assets/board/js');
    fs.mkdirSync(js, { recursive: true });
    fs.writeFileSync(path.join(js, 'board.js'), `const BOARD_VERSION = ${version};\n`);
  }
  const looseBootstrap = path.join(temp, 'loose/scripts/board-bootstrap.js');
  fs.mkdirSync(path.dirname(looseBootstrap), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'skills/_shared/scripts/board-bootstrap.js'), looseBootstrap);
  const bootstrapEnv = Object.assign({}, process.env, { HOME: bootstrapHome, USERPROFILE: bootstrapHome });
  delete bootstrapEnv.DEV_WORKFLOW_SKILLS_BOARD_TEMPLATE;
  const lookup = spawnSync(process.execPath, [looseBootstrap, 'status', path.join(temp, 'bootstrap-project')], { encoding: 'utf8', windowsHide: true, env: bootstrapEnv });
  assert(lookup.status === 0 && lookup.stdout.includes('TEMPLATE_BOARD_VERSION=99'), 'board template lookup must prefer ~/.agents over legacy host roots: ' + (lookup.stdout + lookup.stderr));

  // Narrative text is data: "</script>" and line/paragraph separators must not end or break inlined page scripts.
  const escapeProject = path.join(temp, 'escape-project');
  for (const dir of ['data', 'css', 'js']) fs.mkdirSync(path.join(escapeProject, 'project-html', dir), { recursive: true });
  for (const file of ['build.js', 'board-add.js', 'css/board.css', 'js/board.js']) fs.copyFileSync(path.join(ROOT, 'project-html', file), path.join(escapeProject, 'project-html', file));
  fs.copyFileSync(path.join(ROOT, 'skills/yan-dev-doc/assets/board/data/changes.js'), path.join(escapeProject, 'project-html/data/changes.js'));
  const hostileSymptom = '评论输入 </script><script>window.PWNED=1</script><!-- 后页面执行脚本' + String.fromCharCode(0x2028) + '第二行' + String.fromCharCode(0x2029);
  const escapeInput = path.join(escapeProject, 'entry.json');
  fs.writeFileSync(escapeInput, JSON.stringify({ entry: { title: 'XSS 事故', date: today, docPath: 'docs/bugs/xss.md', kind: 'bug', status: '未修复' }, detail: { symptom: hostileSymptom } }));
  const escapeRun = (...args) => spawnSync(process.execPath, [path.join(escapeProject, 'project-html', args[0]), ...args.slice(1)], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert(escapeRun('board-add.js', escapeInput).status === 0, 'hostile narrative fixture should publish');
  assert(escapeRun('build.js').status === 0 && escapeRun('build.js', '--standalone', 'docs/bugs/xss.md').status === 0, 'build and standalone export should succeed');
  const unsafeInline = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']');
  for (const dir of ['pages', 'exports']) {
    const generated = fs.readdirSync(path.join(escapeProject, 'project-html', dir)).filter(name => name.endsWith('.html'));
    assert(generated.length === 1, `expected one generated ${dir} page`);
    const html = fs.readFileSync(path.join(escapeProject, 'project-html', dir, generated[0]), 'utf8');
    assert(!html.includes('window.PWNED=1</script>'), `${dir} page must not let narrative text close the data script`);
    const dataScript = html.match(/<script>(const changes = \[[\s\S]*?)<\/script>/);
    assert(dataScript && !unsafeInline.test(dataScript[1]) && !dataScript[1].includes('<'), `${dir} inline data must escape < and line separators`);
    const roundTrip = new Function(dataScript[1] + ';return changes')();
    assert(roundTrip[0].symptom === hostileSymptom, `${dir} inline data must preserve the original narrative`);
  }

  // The JSON examples agents copy from the publishing docs must actually render and must not roll a dossier's gate back.
  const docExample = (rel, anchor) => {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const block = text.slice(text.indexOf(anchor)).match(/```json\r?\n([\s\S]*?)```/);
    assert(text.includes(anchor) && block, `${rel} must keep a JSON example after "${anchor}"`);
    return JSON.parse(block[1]);
  };
  const planExample = docExample('skills/yan-dev-doc/publishing-board.md', '示意结构');
  const reviewExample = docExample('skills/_shared/board-publish-flow.md', '看板只显示下列 Review 字段');
  Object.assign(planExample.entry, { date: today, docPath: 'docs/contract.md' });
  reviewExample.entry.sourceDocPath = 'docs/contract.md';
  const contractBoard = createBoard('doc-contract');
  const contractInput = path.join(contractBoard, 'entry.json');
  const publishExample = payload => {
    fs.writeFileSync(contractInput, JSON.stringify(payload));
    const result = invokeBoard(contractBoard, contractInput);
    assert(result.status === 0, 'documented example should publish: ' + result.stderr);
    const catalog = new Function(fs.readFileSync(path.join(contractBoard, 'data/changes.js'), 'utf8') + ';return changes[0]')();
    const window = {};
    new Function('window', fs.readFileSync(path.join(contractBoard, catalog.detailPath), 'utf8'))(window);
    return { catalog, detail: window.BOARD_DETAILS[catalog.detailId] };
  };
  let documented = publishExample(planExample);
  assert(documented.catalog.currentGate === 'plan', 'a new dossier from the plan example should start at the plan gate');
  documented = publishExample(reviewExample);
  assert(documented.catalog.currentGate === 'review' && documented.catalog.reviewState === reviewExample.entry.reviewState, 'the review example should advance the documented gate and state');
  devContext.renderDelivery(Object.assign({}, documented.catalog, documented.detail));
  const documentedHtml = devElement('main').innerHTML;
  const exampleEvent = reviewExample.detail.delivery.review.events[0];
  for (const [label, value] of [['event summary', exampleEvent.summary], ['finding id', exampleEvent.findings[0].id], ['finding problem', exampleEvent.findings[0].problem], ['next step', exampleEvent.next], ['review state', reviewExample.entry.reviewState]]) {
    assert(documentedHtml.includes(devContext.esc(value)), `the documented review ${label} must be rendered by the board`);
  }
  documented = publishExample(planExample);
  assert(documented.catalog.currentGate === 'review', 'revising the plan with the documented example must keep the dossier at its real gate');

  // Detail-page file names: case-insensitive collisions, URL-special characters, over-long titles,
  // and the board.js/build.js slug rules must agree; entry validation rejects inputs that skew the board.
  {
    const slugRoot = path.join(temp, 'slug-project');
    const slugBoard = path.join(slugRoot, 'project-html');
    fs.mkdirSync(path.join(slugBoard, 'data'), { recursive: true });
    for (const file of ['board-add.js', 'build.js', 'css/board.css', 'js/board.js']) {
      fs.mkdirSync(path.dirname(path.join(slugBoard, file)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, 'project-html', file), path.join(slugBoard, file));
    }
    fs.writeFileSync(path.join(slugBoard, 'data/changes.js'), 'const htmlChangelog=[];\nconst changes=[];\n');
    let publication = 0;
    const publishSlug = (entry, detail = {}) => {
      const input = path.join(slugRoot, `entry-${++publication}.json`);
      fs.writeFileSync(input, JSON.stringify({ entry, detail }), { flag: 'wx' });
      return spawnSync(process.execPath, [path.join(slugBoard, 'board-add.js'), input], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    };
    const titles = ['Abc', 'abc', '修复 #123 导出 100% 失败', '长'.repeat(260), 'Same', 'Same', 'Old', 'Old'];
    const nestedPlan = 'docs/work/Book #123 (draft)/plan.md';
    const nestedApi = 'docs/work/Book #123 (draft)/api/contract.openapi.yaml';
    titles.forEach((title, index) => {
      if (index >= 6) {
        const result = publishSlug({ kind: 'reading', service: 's', module: 'm', title, date: '2026-11-0' + index, status: '进行中' });
        assert(result.status === 0, 'reading without a document path should publish: ' + result.stderr);
        return;
      }
      const docPath = index === 2 ? nestedPlan : `docs/slug-${index}.md`;
      const api = index === 2 ? { apiSpecPath: nestedApi, apiIndexPath: 'docs/apifox/INDEX.md' } : {};
      const result = publishSlug({ service: 's', module: 'm', title, date: '2026-11-01', docPath, ...api, status: '进行中',
        reviewCounts: { open: 1, todos: ['agent-private'] }, keyImpl: [{ title: 'section', codeLocation: 'agent-private' }] },
        { delivery: { plan: { summary: 'human-' + index, changeList: ['agent-private'] },
          review: { events: [{ eventId: 'loop:1', findings: [{ id: 'IM-1', stackTrace: 'agent-private' }] }] } } });
      assert(result.status === 0, 'slug fixture should publish: ' + result.stderr);
    });
    const built = spawnSync(process.execPath, [path.join(slugBoard, 'build.js')], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert(built.status === 0, 'build must survive case-colliding, special-character and over-long titles: ' + built.stderr);
    const pageFiles = fs.readdirSync(path.join(slugBoard, 'pages'));
    assert(pageFiles.length === titles.length && new Set(pageFiles.map(name => name.toLowerCase())).size === titles.length,
      'case-only title differences must not share a detail page file: ' + pageFiles.join(','));
    assert(pageFiles.every(name => name.length <= 100), 'detail page file names must stay bounded');
    const slugData = new Function(fs.readFileSync(path.join(slugBoard, 'data/changes.js'), 'utf8') + ';return changes')();
    const both = slugData.slice(4, 6);
    const secondPage = fs.readFileSync(path.join(slugBoard, 'pages/s-m-Same-1.html'), 'utf8');
    const secondDetail = fs.readFileSync(path.join(slugBoard, both[1].detailPath), 'utf8');
    assert(![secondPage, secondDetail, JSON.stringify(both[1])].some(value => value.includes('agent-private')),
      'nested Agent-only fields must stay out of the catalog, search text, detail and built page');
    assert(secondPage.includes('human-5') && secondDetail.includes('IM-1') && both[1].reviewCounts.open === 1,
      'filters must preserve adjacent human-readable fields');
    let stored = JSON.stringify({ 's::m::2026-11-01::Same': '已完成' });
    const page = { console, document: lazyContext.document, DETAIL_PAGE: true, localStorage: { getItem() { return stored; } } };
    page.window = page;
    vm.createContext(page);
    vm.runInContext(secondPage.match(/<script>(const changes = \[[\s\S]*?)<\/script>/)[1], page);
    vm.runInContext(source, page);
    assert(vm.runInContext('effStatus(changes[0])', page) === '进行中',
      'a generated detail page must not resurrect ambiguous legacy overrides from localStorage');
    const openBoard = changes => {
      const ctx = { changes, htmlChangelog: [], console, document: lazyContext.document,
        localStorage: { getItem() { return stored; }, setItem(key, value) { stored = value; } } };
      ctx.window = ctx;
      vm.createContext(ctx);
      for (const row of changes) if (row.detailPath) vm.runInContext(fs.readFileSync(path.join(slugBoard, row.detailPath), 'utf8'), ctx);
      vm.runInContext(source, ctx);
      return ctx;
    };
    const same = openBoard(both);
    same.pick(1);
    assert(lazyElement('main').innerHTML.includes('human-5') && lazyElement('main').innerHTML.includes('href="pages/s-m-Same-1.html"'),
      'opening a duplicate title must link to the exact page produced for the second record');
    same.cycleStatus();
    const refreshed = openBoard([...both].reverse());
    assert(refreshed.effStatus(both[0]) === '进行中' && refreshed.effStatus(both[1]) === '已完成',
      'only the selected record may change status, even after reload and reordering');
    refreshed.setScope('all');
    refreshed.toggleOpen();
    assert((lazyElement('main').innerHTML.match(/class="idx-title"/g) || []).length === 1,
      'the unfinished filter must retain the other record');
    const renamed = [{ ...both[0], title: 'New' }, both[1]];
    stored = JSON.stringify({ 's::m::2026-11-01::Same': '已完成' });
    assert(openBoard([both[0]]).effStatus(both[0]) === '已完成', 'a unique legacy status should migrate');
    openBoard(both);
    const movedBoard = openBoard(renamed);
    assert(movedBoard.effStatus(renamed[0]) === '已完成' && movedBoard.effStatus(renamed[1]) === '进行中',
      'renaming a previously unique entry must not transfer its status to another entry');
    stored = JSON.stringify({ 's::m::2026-11-01::Same': '已完成' });
    openBoard(both);
    assert(openBoard(renamed).effStatus(renamed[1]) === '进行中', 'an ambiguous old status cannot become valid after a rename');
    const openPage = (slug, dir = 'pages') => {
      const html = fs.readFileSync(path.join(slugBoard, dir, slug + '.html'), 'utf8');
      const ctx = { console, document: lazyContext.document, DETAIL_PAGE: true, localStorage: same.localStorage };
      ctx.window = ctx;
      vm.createContext(ctx);
      vm.runInContext(html.match(/<script>(const changes = \[[\s\S]*?)<\/script>/)[1], ctx);
      vm.runInContext(source, ctx);
      ctx.pick(0);
      return ctx;
    };
    openPage('s-m-Old-1').cycleStatus();
    const readings = openBoard(slugData.slice(6));
    assert(vm.runInContext('effStatus(changes[0])', openPage('s-m-Old')) === '进行中'
      && vm.runInContext('effStatus(changes[0])', openPage('s-m-Old-1')) === '已完成'
      && readings.effStatus(slugData[6]) === '进行中' && readings.effStatus(slugData[7]) === '已完成',
      'reading pages without docPath must use the same distinct identities as the index');
    const boardSlugs = slugData.map(entry => context.slugOf(entry));
    assert(boardSlugs.every(slug => pageFiles.includes(slug + '.html') || pageFiles.includes(slug + '-1.html')),
      'board.js slug rules must match the file names build.js generates: ' + boardSlugs.join(','));
    const indexText = fs.readFileSync(path.join(slugRoot, 'docs/INDEX.md'), 'utf8');
    assert(indexText.includes('Book%20%23123%20%28draft%29/plan.md') &&
      indexText.includes('Book%20%23123%20%28draft%29/api/contract.openapi.yaml'), 'nested artifact links must encode URL syntax');
    assert(context.mdLink(slugData[2]).includes('Book%20%23123%20%28draft%29/plan.md') &&
      context.apiSpecLink(slugData[2]).includes('Book%20%23123%20%28draft%29/api/contract.openapi.yaml'), 'board must link to nested artifacts');
    assert(indexText.includes('%23123'), 'INDEX.md page links must be URL-encoded');
    assert(/href="pages\/' \+ |encodeURIComponent\(pageSlug\(d\)\)/.test(source), 'board.js page links must be URL-encoded');
    const indexBefore = fs.readFileSync(path.join(slugRoot, 'docs/INDEX.md'));
    spawnSync(process.execPath, [path.join(slugBoard, 'build.js')], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert(indexBefore.equals(fs.readFileSync(path.join(slugRoot, 'docs/INDEX.md'))), 'INDEX.md must not change when the data did not');
    const unknownArg = spawnSync(process.execPath, [path.join(slugBoard, 'build.js'), '--standalon'], { encoding: 'utf8', windowsHide: true });
    assert(unknownArg.status === 1 && unknownArg.stderr.includes('未知参数'), 'build.js must reject unknown arguments instead of running a full build');

    for (const [label, entry] of [['empty entry', {}], ['wrong-case kind', { title: 'k', kind: 'Bug' }], ['bad date', { title: 'k', date: 'not-a-date' }]]) {
      const rejected = publishSlug(entry);
      assert(rejected.status === 1 && rejected.stderr.includes('BOARD_ENTRY_INVALID'), `${label} must be rejected: ${rejected.stderr}`);
    }
    assert(slugData.length === titles.length, 'rejected entries must not change the catalog');

    // A renamed plan document replaces docPath on the same dossier instead of reporting a silent no-op.
    const deliveryId = slugData[2].deliveryId;
    const moved = publishSlug({ deliveryId, title: titles[2], service: 's', module: 'm', docPath: 'docs/renamed.md' });
    assert(moved.status === 0, 'renaming docPath on an existing dossier should publish: ' + moved.stderr);
    const movedData = new Function(fs.readFileSync(path.join(slugBoard, 'data/changes.js'), 'utf8') + ';return changes')();
    assert(movedData[2].docPath === 'docs/renamed.md', 'docPath supplied for an existing dossier must replace the old path');

    const catalogFile = path.join(slugBoard, 'data/changes.js');
    const rows = () => new Function(fs.readFileSync(catalogFile, 'utf8') + ';return changes')();
    const reading = { kind: 'reading', title: 'reader', status: '进行中' };
    assert(publishSlug({ ...reading, docPath: 'a.md' }).status === 0 &&
      publishSlug({ ...reading, sourceDocPath: 'a.md', docPath: 'b.md' }).status === 0, 'reading rename');
    const beforeReuse = openBoard(rows().slice(-1));
    beforeReuse.pick(0);
    beforeReuse.cycleStatus();
    assert(publishSlug({ ...reading, sourceDocPath: 'b.md', docPath: 'c.md' }).status === 0 &&
      publishSlug({ ...reading, docPath: 'b.md' }).status === 0, 'reuse a moved reading path');
    const reused = rows().slice(-2);
    const afterReuse = openBoard(reused);
    assert(afterReuse.effStatus(reused[0]) === '已完成' && afterReuse.effStatus(reused[1]) === '进行中',
      'a reading status must follow the stable detail identity after path reuse');

    // A legacy rich record must stop the write before any detail file is created.
    const detailsBefore = fs.readdirSync(path.join(slugBoard, 'data/details')).length;
    fs.writeFileSync(catalogFile, fs.readFileSync(catalogFile, 'utf8').replace('const changes = [', 'const changes = [\n  {"title":"legacy","date":"2026-01-01","background":"rich legacy body"},'));
    const blocked = publishSlug({ service: 's', module: 'm', title: 'after legacy', date: '2026-11-02', docPath: 'docs/after.md' });
    assert(blocked.status === 1 && blocked.stderr.includes('--migrate'), 'legacy records must point at --migrate: ' + blocked.stderr);
    assert(fs.readdirSync(path.join(slugBoard, 'data/details')).length === detailsBefore, 'a refused write must not leave an orphan detail file');
    const legacyRows = rows().slice(1);
    const oldHistory = path.join(slugBoard, legacyRows.at(-2).detailPath);
    const historyBytes = fs.readFileSync(oldHistory);
    legacyRows.push({ ...reading, docPath: 'a.md' });
    const writeRows = () => fs.writeFileSync(catalogFile, 'const htmlChangelog=[];\nconst changes=' + JSON.stringify(legacyRows) + ';');
    writeRows();
    const unsafeUpdate = publishSlug({ ...reading, docPath: 'a.md' }, { background: 'overwrite' });
    assert(unsafeUpdate.status === 1 && historyBytes.equals(fs.readFileSync(oldHistory)),
      'updating an unsplit record must not overwrite another record with the same derived detailId');
    for (const row of legacyRows.slice(6, 8)) {
      delete row.detailId;
      delete row.detailPath;
    }
    writeRows();
    for (const dir of ['pages', 'exports']) {
      stored = '{}';
      const args = dir === 'pages' ? [] : ['--standalone', 's-m-Old-1'];
      const generated = spawnSync(process.execPath, [path.join(slugBoard, 'build.js'), ...args], { encoding: 'utf8', windowsHide: true });
      assert(generated.status === 0, 'legacy reading build: ' + generated.stderr);
      openPage('s-m-Old-1', dir).cycleStatus();
      const legacyIndex = openBoard(legacyRows);
      assert(legacyIndex.effStatus(legacyRows[6]) === '进行中' && legacyIndex.effStatus(legacyRows[7]) === '已完成',
        'unsplit single pages and the index must agree on the owner of a status');
    }
    // Open v45 on older data. Do not reopen the browser between migration,
    // a move and reuse of the entire original path and display metadata.
    const oldRows = [
      { title: 'Shared', docPath: 'docs/a #1.md' },
      { title: 'NoPath' },
      { title: 'NoPathReading', kind: 'reading' },
      { title: 'WithPath', kind: 'reading', docPath: 'prior.md' },
      { ...slugData[0], deliveryId: undefined }
    ].map(row => ({ service: 's', module: 'm', date: '2026-11-01', status: '进行中', ...row }));
    fs.writeFileSync(catalogFile, 'const htmlChangelog=[];\nconst changes=' + JSON.stringify(oldRows) + ';');
    const incomplete = invokeBoard(slugBoard, '--migrate');
    assert(incomplete.status === 1 && incomplete.stderr.includes('BOARD_DETAIL_CONFLICT') && historyBytes.equals(fs.readFileSync(oldHistory)),
      'migrating a partial catalog must not detach earlier histories');
    // Reconcile every surviving file before exercising the mixed-format migration.
    oldRows.push(...movedData.slice(1), ...reused);
    fs.writeFileSync(catalogFile, 'const htmlChangelog=[];\nconst changes=' + JSON.stringify(oldRows) + ';');
    stored = '{}';
    const prior = openBoard(oldRows);
    oldRows.forEach((row, index) => { prior.pick(index); prior.cycleStatus(); });
    assert(invokeBoard(slugBoard, '--migrate').status === 0, 'mixed old status fixture must migrate');
    assert(publishSlug({ deliveryId: rows()[0].deliveryId, docPath: 'docs/new.md', title: 'Moved' }).status === 0 &&
      publishSlug({ ...oldRows[0], deliveryId: 'DLV-NEXT' }).status === 0, 'move and reuse before first reload');
    assert(invokeBoard(slugBoard, '--migrate').status === 0, 'migration should be repeatable');
    const upgraded = rows().reverse();
    const reopened = openBoard(upgraded);
    assert(reopened.effStatus(upgraded[0]) === '进行中', 'a replacement must not claim an old local status');
    for (const row of upgraded.slice(1)) {
      assert(reopened.effStatus(row) === '已完成', 'assigning IDs must preserve the local status of ' + row.title);
    }
    assert(Object.keys(JSON.parse(stored)).length === oldRows.length, 'each prior status must be consumed once');
    const oldStatus = JSON.stringify({ 's::m::2026-11-01::Shared': '已完成' });
    stored = oldStatus;
    const v44 = openBoard(upgraded);
    assert(v44.effStatus(upgraded[0]) === '进行中' && stored === '{}',
      'a v44 status from before a rename must not transfer to the replacement');
    stored = oldStatus;
    const rebuilt = spawnSync(process.execPath, [path.join(slugBoard, 'build.js'), '--standalone', 's-m-Shared'],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert(rebuilt.status === 0, 'export migrated replacement: ' + rebuilt.stderr);
    assert(vm.runInContext('effStatus(changes[0])', openPage('s-m-Shared', 'exports')) === '进行中',
      'a replacement page must also reject a reused v44 key');
  }

  // Record dates follow the local calendar day used for docs/<date>/, not the UTC day.
  for (const [zone, offsetHours] of [['Etc/GMT-14', 14], ['Etc/GMT+12', -12]]) {
    const zoneBoard = createBoard('zone-' + offsetHours);
    const zoneInput = path.join(zoneBoard, 'entry.json');
    fs.writeFileSync(zoneInput, JSON.stringify({ changelog: 'zone check', entry: { title: 'zone', docPath: 'docs/zone.md' } }));
    const expected = new Date(Date.now() + offsetHours * 3600 * 1000).toISOString().slice(0, 10);
    const zoned = spawnSync(process.execPath, [path.join(zoneBoard, 'board-add.js'), zoneInput],
      { encoding: 'utf8', windowsHide: true, timeout: 15000, env: Object.assign({}, process.env, { TZ: zone }) });
    assert(zoned.status === 0, 'zone fixture should publish: ' + zoned.stderr);
    const zoneData = new Function(fs.readFileSync(path.join(zoneBoard, 'data/changes.js'), 'utf8') + ';return { changes, htmlChangelog }')();
    assert(zoneData.changes[0].updatedAt === expected && zoneData.htmlChangelog[0].date === expected,
      `board dates must use the local day in ${zone}: expected ${expected}, got ${zoneData.changes[0].updatedAt}/${zoneData.htmlChangelog[0].date}`);
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

console.log('ok board lifecycle, bounded rendering, catalog/detail split, and build-mode checks passed');
