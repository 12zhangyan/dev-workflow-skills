#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const runner = path.join(root, 'scripts', 'run-host-evals.js');
const runnerText = fs.readFileSync(runner, 'utf8');
const contracts = JSON.parse(fs.readFileSync(path.join(root, 'skills', '_shared', 'host-contracts.json'), 'utf8'));
const result = spawnSync(process.execPath, [runner, '--probe', '--json'], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 30000,
});
const selfTest = spawnSync(process.execPath, [runner, '--self-test'], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  // The Java cases launch a fresh compiler for each isolated counterexample.
  timeout: 90000,
});
if (selfTest.stdout?.includes('skip Java order verifier')) console.log('skip Java order verifier self-test: JDK unavailable');

if (selfTest.status !== 0
    || !selfTest.stdout.includes('workspace drift checks reject committed, staged, ignored and runtime writes')
    || !selfTest.stdout.includes('outcome')
    || !selfTest.stdout.includes('isolated skill-source and grading separation self-tests passed')) {
  console.error(`FAIL: host eval self-test exited ${selfTest.status}: ${selfTest.stderr || selfTest.stdout}`);
  process.exit(1);
}

if (result.status !== 0) {
  console.error(`FAIL: host eval probe exited ${result.status}: ${result.stderr || result.stdout}`);
  process.exit(1);
}

let report;
try {
  report = JSON.parse(result.stdout);
} catch (error) {
  console.error(`FAIL: host eval probe returned invalid JSON: ${error.message}`);
  process.exit(1);
}

if (report.mode !== 'probe' || report.liveModelCalls !== false) {
  console.error('FAIL: default host eval probe must never call a live model');
  process.exit(1);
}
const hosts = (report.hosts || []).map((item) => item.host);
if (JSON.stringify(hosts) !== JSON.stringify(['claude', 'cursor', 'codex'])) {
  console.error(`FAIL: host eval probe coverage mismatch: ${hosts.join(', ')}`);
  process.exit(1);
}

if (!runnerText.includes("git', ['clone', '--no-local', sourceWorkspace, isolated]")) {
  console.error('FAIL: writable live evaluation must use a runner-created isolated Git clone');
  process.exit(1);
}
if (!fs.readFileSync(path.join(root, 'scripts/host-eval-preflight.js'), 'utf8').includes("repeat with --allow-write") || !fs.readFileSync(path.join(root, 'scripts/host-eval-preflight.js'), 'utf8').includes("--output must not be inside the supplied workspace")) {
  console.error('FAIL: runner must reject implicit writes and result paths inside the supplied workspace');
  process.exit(1);
}
const directNodeShimInvocations = (runnerText.match(/const direct = unwrapNodeShim\(command\);/g) || []).length;
if (!runnerText.includes("args.push('-')")
    || !runnerText.includes("input: Buffer.from(prompt, 'utf8')")
    || !runnerText.includes('input: invocation.input')
    || !runnerText.includes('function unwrapNodeShim(command)')
    || !runnerText.includes("path.extname(target).toLowerCase() === '.js'")
    || !runnerText.includes("+\\.js)/i)\n      || shim.match")
    || !runnerText.includes("+\\.exe)/i)")
    || directNodeShimInvocations < 3) {
  console.error('FAIL: live evaluation must unwrap Windows Node CLI shims; Codex must also pass UTF-8 stdin instead of a multiline .cmd shell argument');
  process.exit(1);
}
if (!runnerText.includes('LOADED_RESOURCES:')
    || !runnerText.includes('function assessRouteLoading(contract, output)')
    || !runnerText.includes('loadedResourceCount: routeLoading.count')) {
  console.error('FAIL: host eval runner must collect route-loading receipts and baseline metrics');
  process.exit(1);
}
if (!runnerText.includes('const contentResults = (assertions.content || [])')
    || !runnerText.includes('matches_by_file: matchesByFile')) {
  console.error('FAIL: host eval runner must verify assertions against changed artifact content');
  process.exit(1);
}
if (!runnerText.includes('function parsePorcelainZ(value)')
    || !runnerText.includes("'core.quotePath=false'")
    || !runnerText.includes('const modelOutput = trace.text')) {
  console.error('FAIL: host eval runner must preserve Unicode Git paths and assess model stdout separately from diagnostics');
  process.exit(1);
}
if (!runnerText.includes('function compactDiagnostics(value, limit = 8000)')
    || !runnerText.includes('diagnosticsTruncated: diagnosticSummary.truncated')) {
  console.error('FAIL: host eval results must bound duplicated host diagnostics');
  process.exit(1);
}
if (!runnerText.includes('function stageSkillSnapshot(workspace, source =')
    || !runnerText.includes("fs.cpSync(source, path.join(runtimeRoot, 'skills')")
    || !runnerText.includes("'current-checkout-copy'")) {
  console.error('FAIL: live evaluation must stage the current checkout skills inside the isolated workspace');
  process.exit(1);
}
if (!contracts.cases.some(item => item.selection?.expected_skill === 'none')
    || !contracts.cases.some(item => item.selection?.expected_skill === 'yan-code-review')) {
  console.error('FAIL: natural selection needs both positive and no-skill controls');
  process.exit(1);
}
const loadingCases = contracts.cases.filter((item) => item.route_loading);
if (loadingCases.length < 4
    || !['yan-code-review', 'yan-project-analysis', 'yan-conversation-handoff', 'yan-dev-doc', 'yan-requirement-analysis'].every(
      (skill) => loadingCases.some((item) => item.prompt_ref.startsWith(`${skill}:`)),
    )) {
  console.error('FAIL: host contracts need minimal-loading samples for all five public skills');
  process.exit(1);
}
const writable = contracts.cases.filter((item) => item.write_scope !== 'none');
if (!writable.length || !contracts.cases.some((item) => item.prompt_ref.startsWith('yan-dev-doc:'))) {
  console.error('FAIL: contracts must include writable and yan-dev-doc representative cases');
  process.exit(1);
}
const queryContract = contracts.cases.find((item) => item.id === 'repair-query-contract');
if (queryContract?.outcome_verifier !== 'query-contract' || queryContract.assertions?.content) {
  console.error('FAIL: query repair requires behavioral grading without implementation-spelling constraints');
  process.exit(1);
}
const repairContract = contracts.cases.find((item) => item.id === 'review-repair-scoped-write');
if (!repairContract || !Array.isArray(repairContract.allowed_path_patterns)
    || !repairContract.assertions?.test_run?.java_main || !repairContract.assertions.text
    || repairContract.outcome_verifier !== 'java-order-query' || repairContract.assertions.content) {
  console.error('FAIL: repair live contract must constrain changed paths and verify implementation plus closure evidence');
  process.exit(1);
}
for (const contract of contracts.cases.filter((item) => item.write_scope === 'code-and-tests')) {
  if (!Array.isArray(contract.allowed_path_patterns) || !contract.allowed_path_patterns.length) {
    console.error(`FAIL: code-and-tests contract ${contract.id} needs explicit allowed path patterns`);
    process.exit(1);
  }
}
for (const contract of contracts.cases.filter(
  (item) => (item.prompt_ref.startsWith('yan-dev-doc:') && item.write_scope !== 'none')
    || ['analysis-incident-artifacts', 'analysis-business-artifacts', 'handoff-persistent-doc'].includes(item.id),
)) {
  if (!contract.assertions || !Array.isArray(contract.assertions.artifacts) || !contract.assertions.artifacts.length) {
    console.error(`FAIL: writable contract ${contract.id} needs deterministic artifact assertions`);
    process.exit(1);
  }
}
const loopContract = contracts.cases.find(item => item.id === 'review-loop-closed-loop');
if (!loopContract.assertions?.test_run || !loopContract.assertions.text?.length) {
  console.error('FAIL: loop needs review and verification evidence assertions, without requiring unnecessary edits');
  process.exit(1);
}

const refused = spawnSync(process.execPath, [runner, '--live', '--host', 'codex', '--case', 'dev-doc-artifacts', '--workspace', root], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 30000,
});
if (refused.status !== 2 || !(`${refused.stderr}${refused.stdout}`).includes('writes docs-and-board; repeat with --allow-write')) {
  console.error('FAIL: writable live evaluation must be refused before a host invocation unless --allow-write is explicit');
  process.exit(1);
}
const unsafeOutput = spawnSync(process.execPath, [runner, '--live', '--host', 'codex', '--case', 'review-check-read-only', '--workspace', root, '--allow-write', '--output', path.join(root, 'host-eval-result.json')], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 30000,
});
if (unsafeOutput.status === 0 || !(`${unsafeOutput.stderr}${unsafeOutput.stdout}`).includes('--output must not be inside')) {
  console.error('FAIL: result output inside the supplied workspace must be rejected before live execution');
  process.exit(1);
}

console.log('ok host eval runner probes safely and guards isolated writable contracts');
