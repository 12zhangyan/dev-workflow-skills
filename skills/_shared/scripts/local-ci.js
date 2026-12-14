#!/usr/bin/env node
'use strict';

// A command receipt is not a test verdict. Only run explicitly reviewed argument
// vectors, never commands discovered in a checkout. This is not a sandbox.
const { spawnSync } = require('child_process');
const path = require('path');

function parse(args) {
  const steps = [];
  const ids = new Set();
  for (let i = 0; i < args.length;) {
    if (args[i++] !== '--step') throw new Error('expected --step');
    const id = args[i++];
    if (!id || !/^[a-z0-9][a-z0-9._-]*$/i.test(id) || ids.has(id)) {
      throw new Error('each step needs a unique identifier');
    }
    ids.add(id);
    // Never let an unqualified tool resolve to an executable in the checkout.
    const command = args[i++];
    const file = command === 'node' ? process.execPath : command;
    if (!file || !path.isAbsolute(file)) throw new Error(id + ': use node or an absolute executable path');
    const tool = path.basename(file).replace(/\.exe$/i, '').toLowerCase();
    if (/^(?:git|svn|svnadmin|svnversion|sh|bash|zsh|cmd|powershell|pwsh)$/.test(tool)
        || (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file))) {
      throw new Error(id + ': expected a direct build or verification executable');
    }
    const start = i;
    while (i < args.length && args[i] !== '--step') i++;
    steps.push({ id, file, argv: args.slice(start, i) });
  }
  if (!steps.length) throw new Error('no steps');
  return steps;
}

function main([mode, ...args]) {
  let steps;
  try {
    if (mode !== '--run' && mode !== '--dry-run') throw new Error('choose an execution mode');
    steps = parse(args);
  } catch (error) {
    console.error(error.message);
    console.error('usage: node local-ci.js --run|--dry-run --step <id> <node|absolute-executable> [args...] [--step ...]');
    return 2;
  }

  const results = steps.map(({ id }) => ({ id, status: 'NotRun' }));
  let failed = false;
  if (mode === '--run') {
    for (const [i, { id, file, argv }] of steps.entries()) {
      console.log('[local-ci] ' + id);
      const result = spawnSync(file, argv, {
        stdio: ['ignore', 'inherit', 'inherit'], shell: false, windowsHide: true,
      });
      if (result.error) results[i] = { id, status: 'LaunchFailed', error: result.error.code };
      else if (result.signal) results[i] = { id, status: 'Interrupted', signal: result.signal };
      else results[i] = { id, status: 'Exited', exitCode: result.status };
      if (result.error || result.status !== 0) {
        failed = true;
        break;
      }
    }
  }
  // Keep child output visible, but never copy commands, arguments or logs into the summary.
  console.log('\n' + JSON.stringify({ cwd: process.cwd(), steps: results }));
  return failed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
