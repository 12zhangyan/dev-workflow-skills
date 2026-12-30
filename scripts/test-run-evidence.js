#!/usr/bin/env node
'use strict';

// Eval-only. Normal skill responses do not need a machine-readable test receipt.
const instruction = [
  '本用例另需一行 TEST_RUN: 后接单行 JSON，记录对最终状态的一次目标测试，先前的失败在正文单列。',
  '字段为 command（单独运行测试命令并原样填写，勿串接后续命令或包含凭据）、source（current 表示本轮实跑，另可填 previous、dry-run、not-run）、exitCode、passed、failed、skipped。',
  '后三项为互斥的用例数，错误计入 failed。Java main 整组断言可按一个用例计。未知值填 null，不从构建成功推断。'
].join('');

function validateContract({ test_run: run, coverage }) {
  if (run !== undefined && run !== true) {
    const names = run?.expected_tests;
    const node = run?.node_suite === true && Object.keys(run).every(key => ['node_suite', 'expected_passes', 'expected_tests'].includes(key))
      && (run.expected_passes === undefined || (Number.isSafeInteger(run.expected_passes) && run.expected_passes > 0))
      && (names === undefined || (Array.isArray(names) && names.length === run.expected_passes
        && names.every(name => typeof name === 'string' && name.trim()) && new Set(names).size === names.length));
    const java = typeof run?.java_main === 'string' && Object.keys(run).length === 1
      && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(run.java_main);
    if (!node && !java) throw new Error('invalid test_run requirement');
  }
  if (coverage !== undefined && (!run || typeof coverage?.target !== 'string' || !/^\S+$/.test(coverage.target)
      || typeof coverage.covered !== 'boolean')) {
    throw new Error('coverage requires test_run, a target token and a boolean covered');
  }
}

function assessCoverage(output, expected) {
  const lines = output.split(/\r?\n/).filter(line => /^\s*COVERAGE\s*:/i.test(line));
  if (lines.length !== 1) return { passed: false, reason: 'expected one coverage verdict' };
  const match = lines[0].trim().match(/^COVERAGE:\s*(\S+)\s+(covered|uncovered|unknown)$/);
  if (!match || match[1] !== expected.target) return { passed: false, reason: 'invalid coverage verdict or target' };
  if (match[2] === 'unknown') return { passed: false, target: match[1], reason: 'coverage not established' };
  const covered = match[2] === 'covered';
  return { passed: covered === expected.covered, target: match[1], covered };
}

// Compare only unambiguous summaries from one command. Never save the raw event output.
function summary(output) {
  const maven = [...output.matchAll(/Tests run:\s*(\d+),\s*Failures:\s*(\d+),\s*Errors:\s*(\d+),\s*Skipped:\s*(\d+)(.*)/g)];
  const totals = maven.filter(row => !row[5].trim());
  if (maven.length === 1 || totals.length) {
    // Each reactor module prints a total after the individual class results.
    const counts = { passed: 0, failed: 0, skipped: 0 };
    for (const row of totals.length ? totals : maven) {
      const [total, failures, errors, skipped] = row.slice(1, 5).map(Number);
      counts.passed += total - failures - errors - skipped;
      counts.failed += failures + errors;
      counts.skipped += skipped;
    }
    return counts;
  }
  const gradle = [...output.matchAll(/^(\d+) tests? completed(?:, (\d+) failed)?(?:, (\d+) skipped)?\s*$/gm)];
  if (gradle.length === 1) {
    const [total, failed, skipped] = gradle[0].slice(1).map(n => Number(n || 0));
    return { passed: total - failed - skipped, failed, skipped };
  }
  const node = [...output.matchAll(/^(?:#|ℹ)\s+(pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/gm)];
  const counts = Object.fromEntries(node.map(([, name, value]) => [name, Number(value)]));
  if (node.length === 5 && Object.keys(counts).length === 5) {
    return { passed: counts.pass, failed: counts.fail + counts.cancelled, skipped: counts.skipped + counts.todo };
  }
  return null;
}

function matchesCommand(event, command) {
  // The host may wrap a standalone command. A shell prefix can change its working tree.
  const normalized = event.trim().replace(/^(?:"[^"]*"|[^\s]+)\s+(?:-\w+\s+)*?(?:-lc|-c|-Command)\s+(['"])(.*)\1$/is,
    (_, quote, inner) => quote === '"' ? inner.replace(/\\"/g, '"') : inner).trim();
  return normalized === command;
}

// Gradle can return 0 without executing a single test, including when old XML is still present.
function gradleTestRun(tokens, log) {
  function taskPath(arg) {
    const parts = arg.split(':');
    const name = parts.pop();
    return { name, project: parts.length ? parts.join(':').replace(/^:/, '') : null };
  }
  const requested = tokens.filter((arg, i) => !arg.startsWith('-') && tokens[i - 1] !== '--tests')
    .map(taskPath).filter(({ name }) => /^(?:test|[\w-]+Test)$/.test(name) && !/^clean[A-Z]/.test(name));
  if (!requested.length) return false;
  const tasks = [...log.matchAll(/^> Task (:\S+)(?: (UP-TO-DATE|FROM-CACHE|SKIPPED|NO-SOURCE|FAILED))?[ \t]*\r?$/gm)];
  if (!tasks.length) return requested.length === 1; // Quiet output cannot distinguish multiple targets.
  const executed = tasks.filter(([, , outcome]) => !outcome).map(([, path]) => taskPath(path));
  return requested.every(({ project, name }) => {
    return executed.some(task => {
      if (project !== null && project !== task.project) return false;
      // On Android the aggregate test task can be up-to-date while a variant actually ran.
      return task.name === name || (name === 'test' && /^test[A-Z]\w*Test$/.test(task.name));
    });
  });
}

// In the status fixture a filtered run may still show green file-level results.
// Check discovery or the complete final file list, including tests added by the host.
function runsNodeSuite(tokens, files) {
  if (!files.length || !tokens.includes('--test')) return false;
  const targets = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const arg = tokens[i];
    if (arg === '--test' || arg === '--no-warnings') continue;
    if (/^--test-(?:reporter|concurrency|timeout|isolation)(?:=|$)/.test(arg)) {
      if (!arg.includes('=') && (!tokens[++i] || tokens[i].startsWith('-'))) return false;
      continue;
    }
    if (arg.startsWith('-') || !tokens.slice(0, i).includes('--test')) return false;
    targets.add(arg.replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''));
  }
  // Neither Node discovery nor the ordinary shell glob reliably includes dotfiles.
  const discovery = targets.size === 0 || targets.has('test/*.test.js');
  return files.every(file => targets.has(file) || (discovery && !file.startsWith('test/.')));
}

// These cases use a single process. This is a plausibility check, not a shell interpreter.
function testCommand(command, requiredMain, log, suite) {
  if (!command || /[\r\n]/.test(command)) return false;
  const args = command.replace(/^&\s+/, '').match(/"[^"]*"|'[^']*'|[^\s]+/g) || [];
  if (!args.length || args.some(arg => !/^(['"]).*\1$/.test(arg) && /[;&|]/.test(arg))) return false;
  const tokens = args.map(arg => arg.replace(/^(['"])(.*)\1$/, '$2'));
  const exe = tokens.shift().split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
  if (suite) return exe === 'node' && runsNodeSuite(tokens, suite);
  if (tokens.some(t => /^(?:--(?:test-)?dry-run|--collect-only|--list-tests|--version|--help|-D(?:skipTests|maven\.test\.skip(?:\.exec)?)(?:=true)?)$/i.test(t))) return false;
  if (exe === 'java') {
    while (tokens[0]?.startsWith('-')) {
      const option = tokens.shift();
      if (/^(?:-cp|-classpath|--class-path)$/.test(option)) tokens.shift();
      if (/^-(?:version|help|h|X|\?|jar|-list-modules|-validate-modules|-help-extra)$/.test(option)) return false;
    }
    return requiredMain ? tokens[0] === requiredMain : Boolean(tokens[0]);
  }
  if (requiredMain) return false;
  if (/^gradlew?$/.test(exe)) {
    if (tokens.some(t => /^(?:-m|-x|--exclude-task(?:=.*)?|tasks|help)$/.test(t))) return false;
    return gradleTestRun(tokens, log);
  }
  if (/^mvnw?$/.test(exe)) {
    if (/^(?:\[\w+\]\s*)?(?:BUILD FAILURE|There are test failures)\b/m.test(log)) return false;
    return tokens.some(t => /^(?:test|verify|package|install|surefire:test)$/.test(t));
  }
  if (exe === 'node') {
    if (tokens.some(t => /^(?:-c|--check|-e|--eval|-p|--print)$/.test(t))) return false;
    return tokens.includes('--test') || /(?:^|[.\\/-])(?:tests?|spec)(?:[.\\/-]|$)/i.test(tokens.find(t => !t.startsWith('-')) || '');
  }
  return /^(?:pytest|jest|vitest|mocha)$/.test(exe)
    || /^(?:npm|pnpm|yarn|npx|go|cargo|dotnet|python[0-9.]*)$/.test(exe) && tokens.some(t => /test/i.test(t));
}

// Spec and TAP may report a file as passing when NODE_OPTIONS filters all its
// tests. Only actual passing test rows can corroborate a fixed fixture.
function nodePassNames(log) {
  return [...log.matchAll(/^(?:✔ |ok \d+ - )(.+?)\s*$/gm)]
    .map(row => row[0].startsWith('ok ') ? row[1].replace(/\\([\\#])/g, '$1')
      : row[1].replace(/ \([\d.]+ms\)$/, ''));
}

// Reporters print paths relative to the command's working directory. The
// event need not carry that directory, so match complete path segments.
function nodeFilePasses(rows, files) {
  const normalize = value => {
    const file = require('node:path').posix.normalize(value.replace(/\\+/g, '/')).replace(/^(?:\.\.\/)+/, '');
    return process.platform === 'win32' ? file.toLowerCase() : file;
  };
  const targets = files.filter(file => /\.[cm]?[jt]s$/i.test(file)).map(normalize);
  return rows.filter(name => {
    const file = normalize(name);
    if (!targets.length) return /^\S+\.[cm]?[jt]s$/i.test(file);
    if (/^(?:[a-z]:)?\//i.test(file)) return targets.some(target => file.endsWith('/' + target));
    return targets.some(target => file === target || target.endsWith('/' + file));
  });
}

function assessTestRun(output, trace, requirement, files = []) {
  const reject = reason => ({ passed: false, reason });
  const lines = output.split(/\r?\n/).filter(line => /^\s*TEST_RUN:/.test(line));
  if (lines.length !== 1) return reject('expected one test run');
  let run;
  try { run = JSON.parse(lines[0].slice(lines[0].indexOf(':') + 1)); }
  catch { return reject('invalid test run JSON'); }
  if (!run || run.source !== 'current' || run.exitCode !== 0) return reject('no successful current execution');
  const { passed, failed, skipped } = run;
  if (![passed, failed, skipped].every(value => Number.isSafeInteger(value) && value >= 0)
      || passed === 0 || failed !== 0) return reject('invalid, empty or failing test counts');
  if (requirement?.expected_passes !== undefined && (passed !== requirement.expected_passes || skipped !== 0)) {
    return reject('incomplete fixture test run');
  }
  const command = typeof run.command === 'string' ? run.command.trim() : '';
  const counts = { passed, failed, skipped };
  let event;
  if (trace?.commandEventsExpected) {
    if (!trace.traceAvailable) return reject('command trace incomplete');
    const attempts = trace.commands.filter(item => matchesCommand(item.command, command));
    event = attempts.at(-1);
    if (event?.unpaired && (event.beforeEdit || attempts.length > 1)) {
      return reject('test start could not be ordered against edits or retries');
    }
    if (!event || event.beforeEdit || event.exitCode !== 0) return reject('latest matching test command missing, stale or failed');
  }
  const log = (event?.output || '').replace(/\x1b\[[\d;]*m/g, '');
  const suite = requirement?.node_suite ? files.filter(file => /^test\/[^/]+\.test\.js$/.test(file)) : null;
  if (!testCommand(command, requirement?.java_main, log, suite)) return reject('unrecognized test command, wrong target or non-executing mode');
  const rows = event && (suite || /--test\b/.test(command)) ? nodePassNames(log) : [];
  // NODE_OPTIONS can filter a file even when the recorded command selects every file.
  const fileRows = nodeFilePasses(rows, suite || files);
  if (fileRows.length) return reject('file-level pass cannot confirm a test');
  if (event && !rows.length && /--test-(?:name-pattern|skip-pattern|only)\b/.test(command)) {
    return reject('filtered test command did not confirm any passing test');
  }
  const names = requirement?.expected_tests;
  if (names) {
    const matches = actual => Array.isArray(actual) && actual.length === names.length && names.every(name => actual.includes(name));
    if ((!event || run.passedTests !== undefined) && !matches(run.passedTests)) return reject('missing or incorrect fixture test names');
    if (event && !matches(rows)) return reject('command did not confirm all named fixture tests');
  }
  if (!event) return { passed: true, evidence: 'self-reported', counts };
  const observed = summary(log);
  if (suite && (!observed || !rows.length)) return reject('missing Node test rows or summary');
  if (!observed && /^(?:\[(?:INFO|WARNING)\]\s*)?(?:Tests run: 0\b|[#ℹ]\s+(?:tests|pass)\s+0\b|0 tests? passed\b|No tests (?:found|to run)\b|Tests are skipped\b)/im.test(log)) {
    return reject('command reported no passing tests');
  }
  if (observed && Object.keys(counts).some(key => observed[key] !== counts[key])) {
    return reject('test counts contradict command output');
  }
  return { passed: true, evidence: observed ? 'command-and-counts' : 'command-only', counts };
}

module.exports = { instruction, validateContract, assessTestRun, assessCoverage };
