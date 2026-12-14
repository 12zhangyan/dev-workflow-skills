#!/usr/bin/env node
'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const runner = path.resolve(__dirname, '../skills/_shared/scripts/local-ci.js');
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'local ci '));
const run = (...args) => spawnSync(process.execPath, [runner, ...args], {
  cwd, encoding: 'utf8', timeout: 30000, windowsHide: true,
});
function results(code, ...args) {
  const r = run(...args);
  assert.equal(r.status, code, r.stderr || r.stdout);
  const receipt = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.equal(fs.realpathSync(receipt.cwd), fs.realpathSync(cwd));
  return receipt.steps;
}

try {
  const marker = path.join(cwd, 'started');
  const first = ['--step', 'first', process.execPath, '-e', "require('fs').writeFileSync('started', 'yes')"];
  const second = ['--step', 'second', process.execPath, '-e', 'process.exit(9)'];
  const last = ['--step', 'last', process.execPath, '-e', "require('fs').writeFileSync('unexpected', 'yes')"];
  // No discovery or shell expansion, even in a workspace that supplies its own CI scripts.
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'exit 29' } }));
  for (const args of [[], ['--run'], first, ['--run', ...first, ...first],
    ['--run', ...first, '--step', 'missing'], ['--run', ...first, '--step', 'invalid', path.join(cwd, 'svn'), 'help']]) {
    assert.equal(run(...args).status, 2);
  }
  assert.deepEqual(results(0, '--dry-run', ...first), [{ id: 'first', status: 'NotRun' }]);
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(results(1, '--run', ...first, ...second, ...last), [
    { id: 'first', status: 'Exited', exitCode: 0 },
    { id: 'second', status: 'Exited', exitCode: 9 },
    { id: 'last', status: 'NotRun' },
  ]);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'yes');
  assert.equal(fs.existsSync(path.join(cwd, 'unexpected')), false);
  const missing = results(1, '--run', '--step', 'missing', path.join(cwd, 'missing-tool-928450'), ...last);
  assert.equal(missing[0].status, 'LaunchFailed');
  assert.equal(missing[0].error, 'ENOENT');
  assert.equal(missing[1].status, 'NotRun');
  const value = 'a b & c | > unexpected';
  const literal = ['--step', 'literal', process.execPath, '-e',
    'require("assert").strictEqual(process.argv[1], ' + JSON.stringify(value) + ')', value];
  const empty = ['--step', 'empty', 'node', '-e', 'console.log("0 tests")'];
  assert.deepEqual(results(0, '--run', ...literal, ...empty), [
    { id: 'literal', status: 'Exited', exitCode: 0 },
    { id: 'empty', status: 'Exited', exitCode: 0 },
  ]);
  assert.equal(fs.existsSync(path.join(cwd, 'unexpected')), false);
  // Windows looks in the working directory before PATH for an unqualified executable.
  if (process.platform === 'win32') fs.copyFileSync(process.execPath, path.join(cwd, 'example-tool.exe'));
  for (const command of ['example-tool', 'example-tool.exe']) {
    assert.equal(run('--run', '--step', 'collision', command, ...last.slice(3)).status, 2);
  }
  assert.equal(fs.existsSync(path.join(cwd, 'unexpected')), false);
  console.log('ok local CI preflight, dry run, failure, pending steps, argv and execution receipts');
} finally {
  fs.rmSync(cwd, { recursive: true, force: true });
}
