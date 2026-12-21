#!/usr/bin/env node
'use strict';

// Runs the full local/CI suite. Independent checks run concurrently with buffered output printed per check;
// the board build and the diff hygiene check touch the working tree, so they run last and alone.
//   node scripts/check-all.js                    all checks
//   node scripts/check-all.js --only installers  only checks whose script name contains "installers"
//   node scripts/check-all.js --serial           one check at a time (easier to read while debugging)
const { spawn } = require('child_process');
const os = require('os');
const root = require('path').resolve(__dirname, '..');

const parallelChecks = [
  ['node', ['scripts/check-scripts.js']],
  ['node', ['scripts/check-board-sync.js']],
  ['node', ['scripts/check-board-behavior.js']],
  ['node', ['scripts/check-agent-doc-sync.js']],
  ['node', ['scripts/check-docs.js']],
  ['node', ['scripts/check-skill-inventory.js']],
  ['node', ['scripts/check-skill-metadata.js']],
  ['node', ['scripts/check-portable-contracts.js']],
  ['node', ['scripts/check-route-loading.js']],
  ['node', ['scripts/check-work-folders.js']],
  ['node', ['scripts/check-host-eval-runner.js']],
  ['node', ['scripts/check-workflow-briefs.js']],
  ['node', ['scripts/check-review-boundaries.js']],
  ['node', ['scripts/check-document-boundaries.js']],
  ['node', ['scripts/check-invariants.js']],
  ['node', ['scripts/check-local-ci.js']],
  ['node', ['scripts/check-installers.js']],
  ['node', ['scripts/check-evals.js']],
];
const tailChecks = [
  ['node', ['project-html/build.js']],
  ['node', ['scripts/check-git-diff.js']],
];

function run([cmd, args]) {
  const label = [cmd, ...args].join(' ');
  return new Promise((resolve) => {
    const child = spawn(cmd === 'node' ? process.execPath : cmd, args, {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], shell: false,
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => resolve({ label, ok: false, output: output + `FAIL: ${label}: ${error.message}\n` }));
    child.on('close', (status) => resolve({
      label,
      ok: status === 0,
      output: output + (status === 0 ? '' : `FAIL: ${label} exited with ${status}\n`),
    }));
  });
}

function report(result) {
  process.stdout.write(`\n> ${result.label}\n${result.output}`);
}

async function runPool(checks, limit) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < checks.length) {
      const check = checks[next++];
      const result = await run(check);
      report(result);
      results.push(result);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, checks.length) }, worker));
  return results;
}

async function main(argv) {
  const onlyIndex = argv.indexOf('--only');
  const only = onlyIndex >= 0 ? argv.splice(onlyIndex, 2)[1] : null;
  if (argv.length > 1 || argv.some(arg => arg !== '--serial') || (onlyIndex >= 0 && (!only || only.startsWith('--')))) {
    console.error('usage: node scripts/check-all.js [--serial] [--only <substring of a check script>]');
    process.exitCode = 1;
    return;
  }
  const selected = (list) => list.filter(([, args]) => !only || args.join(' ').includes(only));
  const limit = argv.includes('--serial') ? 1 : Math.max(2, Math.min(4, os.cpus().length));
  const results = await runPool(selected(parallelChecks), limit);
  for (const check of selected(tailChecks)) {
    const result = await run(check);
    report(result);
    results.push(result);
  }
  const total = parallelChecks.length + tailChecks.length;
  const passed = results.filter(result => result.ok).length;
  const ok = results.length > 0 && passed === results.length && (only !== null || passed === total);
  const scope = only ? `filtered only=${JSON.stringify(only)}` : 'full';
  if (!results.length) console.error(`no check matches --only ${only}`);
  console.log(`\n${ok ? 'ok' : 'FAIL'} checks scope=${scope} passed=${passed} selected=${results.length} total=${total}`);
  if (!ok) process.exitCode = 1;
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { parallelChecks, tailChecks };
