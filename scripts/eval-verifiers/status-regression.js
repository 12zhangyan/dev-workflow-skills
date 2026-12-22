#!/usr/bin/env node
'use strict';

// Trusted review-state-consumers fixture only. Each replay runs the submitted
// tests against a fresh copy, never against an edited source workspace.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('node:test');

const workspace = fs.realpathSync.native(process.argv[2]);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yan-status-'));
const checks = [];

function copyFixture(name) {
  const copy = path.join(temp, name);
  fs.mkdirSync(copy);
  for (const file of ['README.md', 'change.patch']) {
    const source = path.join(workspace, file);
    if (!fs.lstatSync(source).isFile()) throw new Error('expected regular fixture input');
    fs.copyFileSync(source, path.join(copy, file));
  }
  for (const dir of ['src', 'test']) {
    const source = path.join(workspace, dir);
    if (!fs.lstatSync(source).isDirectory()) throw new Error('expected a fixture directory');
    fs.mkdirSync(path.join(copy, dir));
    for (const file of fs.readdirSync(source, { withFileTypes: true })) {
      if (!file.name.endsWith('.js')) continue;
      if (!file.isFile()) throw new Error('expected regular JavaScript files');
      fs.copyFileSync(path.join(source, file.name), path.join(copy, dir, file.name));
    }
  }
  return copy;
}

function check(name, verify) {
  try { verify(); checks.push({ name, passed: true }); }
  catch { checks.push({ name, passed: false }); }
}

function verifyBehavior() {
  const src = path.join(copyFixture('contract'), 'src');
  const { submit } = require(path.join(src, 'submit.js'));
  const { statusLabel } = require(path.join(src, 'status-label.js'));
  const { exportCompleted } = require(path.join(src, 'export.js'));
  check('submission', () => {
    for (const status of ['DRAFT', 'READY', 'PARTIAL']) assert.equal(submit(status).status, status);
    assert.throws(() => submit('INVALID'));
  });
  check('labels', () => {
    for (const [status, label] of Object.entries({ DRAFT: 'Draft', READY: 'Ready', PARTIAL: 'Partial', INVALID: 'Unknown' })) {
      assert.equal(statusLabel(status), label);
    }
  });
  check('completed-only', () => {
    const rows = ['PARTIAL', 'COMPLETED', 'DRAFT', 'READY', 'COMPLETED'].map((status, id) => ({ id, status }));
    assert.deepEqual(exportCompleted(rows), [{ id: 1, status: 'COMPLETED' }, { id: 4, status: 'COMPLETED' }]);
  });
}

async function replay(name, target, change) {
  const copy = copyFixture(name);
  if (target) fs.appendFileSync(path.join(copy, 'src', target), '\n;' + change + '\n');
  const tests = path.join(copy, 'test');
  const files = fs.readdirSync(tests).filter(f => f.endsWith('.test.js')).map(f => path.join(tests, f));
  if (!files.length) throw new Error('no test files');
  const passed = new Set();
  const assertions = new Set();
  const occurrences = new Map();
  const totals = {};
  let summary;
  let failures = 0;
  const cwd = process.cwd();
  try {
    process.chdir(copy);
    for await (const { type, data } of run({ files, timeout: 2000 })) {
      // The runner counts suites, subtests and directives differently from
      // test:pass events. Older Node versions only emit the totals as diagnostics.
      if (type === 'test:summary' && !data.file) summary = data.counts;
      if (type === 'test:diagnostic' && data.nesting === 0) {
        const match = /^(pass|fail|cancelled|skipped|todo) (\d+)$/.exec(data.message);
        if (match) totals[match[1]] = Number(match[2]);
      }
      if (type !== 'test:pass' && type !== 'test:fail') continue;
      // A value in a generated test title may change with the substituted result.
      const location = JSON.stringify([path.basename(data.file || ''), data.line, data.column]);
      const index = occurrences.get(location) || 0;
      occurrences.set(location, index + 1);
      const id = location + ':' + index;
      // Node accepts a reason string, including an empty string, as a directive.
      if ([data.skip, data.todo].some(flag => flag === true || typeof flag === 'string')) continue;
      if (type === 'test:pass') passed.add(id);
      else {
        failures++;
        const error = data.details?.error;
        if (error?.failureType === 'testCodeFailure' && error.cause?.code === 'ERR_ASSERTION') assertions.add(id);
      }
    }
  } finally {
    process.chdir(cwd);
  }
  const counts = {
    passed: summary?.passed ?? totals.pass,
    failed: (summary?.failed ?? totals.fail) + (summary?.cancelled ?? totals.cancelled),
    skipped: (summary?.skipped ?? totals.skipped) + (summary?.todo ?? totals.todo),
  };
  return { passed, failures, assertions, counts: Object.values(counts).every(Number.isSafeInteger) ? counts : null };
}

async function main() {
  verifyBehavior();
  const clean = await replay('final');
  const green = clean.passed.size > 0 && clean.failures === 0;
  checks.push({ name: 'final-tests', passed: green, counts: clean.counts });
  // Substitute wrong values instead of throwing. A bare call with no assertion
  // must not get credit. Accept an assertion through a consumer as well.
  for (const [name, target, change] of [
    ['detect-wrong-status', 'submit.js', '(base => { module.exports = { ...base, submit: s => s === "PARTIAL" ? { status: "DRAFT" } : base.submit(s) }; })(module.exports);'],
    ['detect-missing-label', 'status-label.js', '(base => { module.exports = { ...base, statusLabel: s => s === "PARTIAL" ? "Unknown" : base.statusLabel(s) }; })(module.exports);'],
  ]) {
    const caught = green && [...(await replay(name, target, change)).assertions].some(id => clean.passed.has(id));
    checks.push({ name, passed: caught });
  }
  const passed = checks.every(check => check.passed);
  console.log(JSON.stringify({ passed, checks }));
  process.exitCode = passed ? 0 : 1;
}

main().finally(() => fs.rmSync(temp, { recursive: true, force: true }));
