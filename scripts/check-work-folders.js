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

  fs.writeFileSync(request, JSON.stringify({ title: '跨天工作', newWork: true }));
  const dayOne = run('prepare-work', [workspace, request], '2026-12-06');
  const requirements = dayOne.workDir + '/requirements.md';
  fs.writeFileSync(file(requirements), 'REQ-1');
  fs.writeFileSync(request, JSON.stringify({ title: '重命名', issue: 'NEW-7', sources: [requirements], newWork: true }));
  const dayTwo = run('prepare-work', [workspace, request], '2026-12-07');
  assert.equal(dayOne.workDir, dayTwo.workDir, 'a later day and newly assigned key must reuse source folder');
  cli('update-work-index', { workDir: dayTwo.workDir, revision: dayTwo.revision, title: '重命名', issue: 'NEW-7',
    artifacts: [{ path: requirements, label: '需求' }] });
  assert.equal(cli('resolve-work', { issue: 'new-7' }).workDir, dayOne.workDir);
  assert.deepEqual(cli('resolve-work', { title: '跨天工作' }, 2).candidates, [dayOne.workDir]);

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
  assert.equal(cli('resolve-work', { sources: [legacy] }).workDir, first.workDir);
  assert.equal(fs.readFileSync(file(legacy), 'utf8'), '旧原文');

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

  fs.writeFileSync(file('docs/work/.workflow.lock'), 'active-writer');
  assert.match(cli('prepare-work', { title: '并发任务', newWork: true }, 1), /WORK_LOCKED/);
  assert.equal(fs.readFileSync(file('docs/work/.workflow.lock'), 'utf8'), 'active-writer');
  fs.unlinkSync(file('docs/work/.workflow.lock'));
  assert.equal(cli('prepare-work', { title: '并发任务', newWork: true }).status, 'found');
  assert.equal(fs.existsSync(file('docs/work/.workflow.lock')), false);
  console.log('ok work folders preserve identity, manual notes, legacy references and write boundaries');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
