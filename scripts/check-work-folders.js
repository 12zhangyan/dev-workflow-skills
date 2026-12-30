#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run } = require('../skills/_shared/scripts/work-folders');

const helper = path.resolve(__dirname, '../skills/_shared/scripts/workflow-fs.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-folders-'));
const workspace = path.join(root, 'workspace');
const request = path.join(root, 'request.json');
fs.mkdirSync(workspace);

function cli(command, input, expected = 0) {
  const result = spawnSync(process.execPath, [helper, command, workspace, '-'], {
    input: JSON.stringify(input), encoding: 'utf8', windowsHide: true,
  });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return result.stdout ? JSON.parse(result.stdout) : result.stderr;
}

function file(relative) {
  return path.join(workspace, relative);
}

try {
  const identity = { title: '工单 # 筛选', issue: 'T-184', newWork: true };
  assert.equal(cli('resolve-work', identity).status, 'new');
  assert.equal(cli('prepare-work', { title: 'unknown', target: 'review/file.md' }, 2).status, 'blocked');
  assert.deepEqual(fs.readdirSync(workspace), [], 'resolution must be a read-only operation');
  const first = cli('prepare-work', { ...identity, target: 'analysis/code-map.md' });
  assert.equal(first.fileState, 'MISSING');
  assert.equal(first.target, first.workDir + '/analysis/code-map.md');
  assert.deepEqual(fs.readdirSync(file(first.workDir + '/analysis')), []);
  const second = cli('prepare-work', { ...identity, issue: 'T-1840' });
  assert.notEqual(first.workDir, second.workDir, 'same title must not join different issue keys');
  assert.equal(cli('resolve-work', { title: identity.title }, 2).status, 'ambiguous');
  const firstPlan = first.workDir + '/plan.md';
  const secondPlan = second.workDir + '/plan.md';
  fs.writeFileSync(file(firstPlan), 'first plan');
  fs.writeFileSync(file(secondPlan), 'second plan');
  assert.equal(cli('resolve-work', { sources: [firstPlan, secondPlan] }, 2).status, 'ambiguous');
  assert.equal(cli('resolve-work', { issue: 'T-1840', sources: [firstPlan] }, 2).status, 'ambiguous');

  // Probe the workspace itself. A case-sensitive directory may exist even on Windows.
  const alternatePlan = firstPlan.replace('T-184', 't-184').replace('plan.md', 'PLAN.md');
  const insensitive = fs.existsSync(file(alternatePlan));
  if (insensitive) {
    const conflict = cli('prepare-work', { issue: 'T-1840', sources: [alternatePlan], target: 'wrong/file.md' }, 2);
    assert.equal(conflict.status, 'ambiguous');
    assert.equal(fs.existsSync(file(second.workDir + '/wrong')), false);
    assert.equal(cli('resolve-work', { workDir: first.workDir.toLowerCase() }).workDir, first.workDir);
    assert.equal(cli('prepare-work', { issue: identity.issue, target: 'PLAN.md' }).target, firstPlan);
    assert.match(cli('update-work-index', { ...first, artifacts: [{ path: first.workDir + '/readme.md' }] }, 1),
      /WORK_ARTIFACT_INVALID/);
  } else {
    assert.match(cli('resolve-work', { sources: [alternatePlan] }, 1), /WORK_SOURCE_MISSING/);
  }
  const otherPlan = second.workDir + '/PLAN.md';
  if (!insensitive) fs.writeFileSync(file(otherPlan), 'different plan');
  const indexed = cli('update-work-index', { ...second, artifacts: [{ path: secondPlan }, { path: otherPlan }] });
  assert.deepEqual(indexed.artifacts, insensitive ? [secondPlan] : [otherPlan, secondPlan]);
  const removed = cli('update-work-index', { workDir: second.workDir, revision: indexed.revision, remove: [otherPlan] });
  assert.deepEqual(removed.artifacts, insensitive ? [] : [secondPlan]);
  if (insensitive) {
    // Greek final sigma: OS case equivalence differs from JS toLowerCase().
    const saved = 'docs/ΟΣ-1.md';
    const currentName = 'docs/οσ-1.md';
    fs.writeFileSync(file(saved), 'legacy reference');
    cli('update-work-index', { workDir: second.workDir, revision: removed.revision, artifacts: [{ path: saved }] });
    fs.renameSync(file(saved), file('docs/temporary.md'));
    fs.renameSync(file('docs/temporary.md'), file(currentName));
    if (fs.existsSync(file(saved))) {
      assert.equal(cli('resolve-work', { sources: [currentName] }).workDir, second.workDir);
      assert.equal(cli('resolve-work', { sources: [saved], issue: identity.issue }, 2).status, 'ambiguous');
    }
  }

  fs.writeFileSync(request, JSON.stringify({ title: '跨天工作', newWork: true }));
  const dayOne = run('prepare-work', [workspace, request], '2026-12-06');
  const requirements = dayOne.workDir + '/requirements.md';
  fs.writeFileSync(file(requirements), 'REQ-1');
  fs.writeFileSync(request, JSON.stringify({ title: '重命名', issue: 'NEW-7', sources: [requirements], newWork: true }));
  const dayTwo = run('prepare-work', [workspace, request], '2026-12-07');
  assert.equal(dayOne.workDir, dayTwo.workDir, 'a later day and newly assigned key must reuse source folder');
  const rename = { workDir: dayTwo.workDir, revision: dayTwo.revision, title: '重命名', issue: 'NEW-7',
    artifacts: [{ path: requirements, label: '需求' }] };
  const renamed = cli('update-work-index', rename);
  const visible = fs.readFileSync(file(dayOne.index), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.match(visible, /^# 重命名$/m);
  assert.match(visible, /NEW\\?-7/);
  assert.doesNotMatch(visible, /跨天工作/);
  assert.equal(cli('update-work-index', { ...rename, revision: renamed.revision }).revision, renamed.revision);
  assert.equal(cli('resolve-work', { issue: 'new-7' }).workDir, dayOne.workDir);
  assert.deepEqual(cli('resolve-work', { title: '跨天工作' }, 2).candidates, [dayOne.workDir]);

  // Existing indexes may have a heading and personal notes outside the managed area.
  const oldPrefix = '# 自定义首页\r\n\r\n人工说明。\r\n';
  const oldIndex = fs.readFileSync(file(dayOne.index), 'utf8');
  fs.writeFileSync(file(dayOne.index), oldPrefix + oldIndex.slice(oldIndex.indexOf('<!-- workflow-index:start -->'))
    .replace(/^# 重命名$/m, ''));
  const prior = cli('resolve-work', { issue: 'NEW-7' });
  cli('update-work-index', { ...prior, title: '再次改名' });
  const migrated = fs.readFileSync(file(dayOne.index), 'utf8');
  assert.ok(migrated.startsWith(oldPrefix));
  assert.match(migrated.replace(/<!--[\s\S]*?-->/g, ''), /再次改名/);

  const legacy = 'docs/2026-11-09/历史 #1 (旧版).md';
  fs.mkdirSync(path.dirname(file(legacy)), { recursive: true });
  fs.writeFileSync(file(legacy), '旧原文');
  fs.appendFileSync(file(first.index), '\n人工备注。\n');
  const current = cli('resolve-work', { issue: identity.issue });
  assert.equal(cli('update-work-index', { workDir: first.workDir, revision: first.revision, status: '旧结果' }, 2).status, 'conflict');
  const patch = { workDir: first.workDir, status: '计划完成', next: '验收',
    artifacts: [{ path: legacy, label: '旧版方案' }, { path: firstPlan, label: '当前方案' }] };
  const updated = cli('update-work-index', { ...patch, revision: current.revision });
  const index = fs.readFileSync(file(first.index), 'utf8');
  assert.equal(cli('update-work-index', { ...patch, revision: updated.revision }).revision, updated.revision);
  assert.equal(fs.readFileSync(file(first.index), 'utf8'), index, 'retry must be byte stable');
  assert.match(index, /人工备注/);
  assert.match(index, /\]\(plan\.md\)/);
  assert.match(index, /%23.*%28.*%29/);
  const refs = spawnSync(process.execPath, [path.join(path.dirname(helper), 'doc-check.js'), 'refs', file(first.index)],
    { encoding: 'utf8', windowsHide: true });
  assert.equal(refs.status, 0, refs.stderr || refs.stdout);
  assert.match(refs.stdout, /refs ok=2 problems=0 unparsed=0/, 'verify both sibling and encoded legacy document links');
  assert.equal(cli('resolve-work', { sources: [legacy] }).workDir, first.workDir);
  assert.equal(fs.readFileSync(file(legacy), 'utf8'), '旧原文');
  // A stale link in a different work item must not block a valid source.
  fs.renameSync(file('docs/2026-11-09'), file('docs/moved'));
  fs.writeFileSync(file('docs/2026-11-09'), 'now a file');
  assert.equal(cli('resolve-work', { sources: [secondPlan] }).workDir, second.workDir);
  assert.match(cli('resolve-work', { sources: [legacy] }, 1), /WORK_UNSAFE_PATH/);
  const stale = { workDir: first.workDir, revision: updated.revision };
  assert.match(cli('update-work-index', { ...stale, remove: [firstPlan] }, 1), /WORK_UNSAFE_PATH/);
  assert.match(cli('update-work-index', { ...stale, remove: [legacy], artifacts: [{ path: legacy }] }, 1), /WORK_UNSAFE_PATH/);
  assert.equal(fs.readFileSync(file(first.index), 'utf8'), index);
  const pruned = cli('update-work-index', { ...stale, remove: [legacy] });
  assert.deepEqual(pruned.artifacts, [firstPlan]);
  assert.deepEqual(pruned.missing, []);
  assert.match(cli('update-work-index', { ...stale, revision: pruned.revision, remove: ['../request.json'] }, 1),
    /WORK_INVALID_PATH/);
  assert.equal(fs.readFileSync(file('docs/2026-11-09'), 'utf8'), 'now a file');
  fs.unlinkSync(file('docs/2026-11-09'));
  fs.renameSync(file('docs/moved'), file('docs/2026-11-09'));
  assert.equal(cli('update-work-index', { ...patch, revision: pruned.revision }).revision, updated.revision);

  fs.mkdirSync(file('docs/work/manual'));
  fs.writeFileSync(file('docs/work/manual/README.md'), '# 人工索引\n');
  assert.match(cli('resolve-work', { workDir: 'docs/work/manual' }, 1), /WORK_INDEX_NOT_MANAGED/);
  assert.match(cli('resolve-work', { sources: ['../request.json'] }, 1), /WORK_INVALID_PATH/);
  fs.mkdirSync(path.join(root, 'outside'));
  fs.writeFileSync(path.join(root, 'outside', 'secret.md'), 'outside');
  fs.symlinkSync(path.join(root, 'outside'), file(first.workDir + '/linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.match(cli('prepare-work', { issue: identity.issue, target: 'linked/secret.md' }, 1), /WORK_UNSAFE_PATH/);
  assert.match(cli('update-work-index', { ...patch, revision: updated.revision,
    artifacts: [{ path: first.workDir + '/linked/secret.md' }] }, 1), /WORK_UNSAFE_PATH/);
  assert.equal(fs.readFileSync(file(first.index), 'utf8'), index);
  assert.equal(fs.readFileSync(file('docs/work/manual/README.md'), 'utf8'), '# 人工索引\n');

  // A link in another work index does not transfer ownership of a plan.
  const shared = 'docs/shared.md';
  fs.writeFileSync(file(shared), 'shared');
  const link = (workDir, artifacts) => cli('update-work-index', { ...cli('resolve-work', { workDir }), artifacts });
  link(second.workDir, [{ path: firstPlan }, { path: shared }]);
  assert.equal(cli('resolve-work', { sources: [firstPlan] }).workDir, first.workDir);
  for (const input of [{ issue: 'T-1840', sources: [firstPlan] }, { sources: [firstPlan, secondPlan] }]) {
    assert.equal(cli('prepare-work', { ...input, target: 'wrong/place.md' }, 2).status, 'ambiguous');
    assert.equal(fs.existsSync(file(second.workDir + '/wrong')), false);
  }
  const linked = link(first.workDir, [{ path: secondPlan }, { path: shared, label: '共用', note: '待复核' }]);
  assert.equal(cli('resolve-work', { sources: [secondPlan] }).workDir, second.workDir);
  assert.equal(cli('resolve-work', { sources: [shared] }, 2).status, 'ambiguous');
  assert.equal(cli('resolve-work', { sources: [shared], issue: 'T-1840' }).workDir, second.workDir);
  const secondHome = fs.readFileSync(file(second.index));
  fs.unlinkSync(file(second.index));
  const lost = { sources: [firstPlan, secondPlan], target: 'wrong/place.md' };
  assert.match(cli('prepare-work', lost, 1), /WORK_INDEX_NOT_MANAGED/);
  fs.writeFileSync(file(second.index), '# manual\n');
  assert.match(cli('prepare-work', { ...lost, sources: [secondPlan] }, 1), /WORK_INDEX_NOT_MANAGED/);
  assert.equal(fs.existsSync(file(first.workDir + '/wrong')), false);
  assert.equal(fs.readFileSync(file(second.index), 'utf8'), '# manual\n');
  fs.writeFileSync(file(second.index), secondHome);
  assert.equal(cli('resolve-work', { sources: [secondPlan] }).workDir, second.workDir);
  assert.equal(link(first.workDir, [{ path: shared }]).revision, linked.revision);
  link(first.workDir, [{ path: shared, label: '共用资料' }]);
  assert.match(fs.readFileSync(file(first.index), 'utf8'), /共用资料.*待复核/);
  link(first.workDir, [{ path: shared, note: '' }]);
  assert.doesNotMatch(fs.readFileSync(file(first.index), 'utf8'), /待复核/);

  fs.writeFileSync(file('docs/work/.workflow.lock'), 'active-writer');
  assert.equal(cli('resolve-work', { issue: identity.issue }).workDir, first.workDir);
  assert.match(cli('prepare-work', { issue: identity.issue, target: 'busy/file.md' }, 1), /WORK_LOCKED/);
  assert.equal(fs.existsSync(file(first.workDir + '/busy')), false);
  assert.match(cli('prepare-work', { title: '并发任务', newWork: true }, 1), /WORK_LOCKED/);
  assert.equal(fs.readFileSync(file('docs/work/.workflow.lock'), 'utf8'), 'active-writer');
  fs.unlinkSync(file('docs/work/.workflow.lock'));
  assert.equal(cli('prepare-work', { title: '并发任务', newWork: true }).status, 'found');
  assert.equal(fs.existsSync(file('docs/work/.workflow.lock')), false);
  console.log('ok work folders preserve identity, manual notes, legacy references and write boundaries');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
