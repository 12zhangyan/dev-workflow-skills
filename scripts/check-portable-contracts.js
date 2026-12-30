#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const contractsPath = path.join(root, 'skills', '_shared', 'host-contracts.json');
const publicSkills = [
  'yan-code-review',
  'yan-conversation-handoff',
  'yan-dev-doc',
  'yan-project-analysis',
  'yan-requirement-analysis',
];
const runtimeFiles = [
  ...publicSkills.map((name) => `skills/${name}/SKILL.md`),
  'skills/yan-code-review/modes/check/mode.md',
  'skills/yan-code-review/modes/loop/mode.md',
  'skills/yan-code-review/modes/package/mode.md',
  'skills/yan-code-review/modes/repair/mode.md',
  'skills/yan-project-analysis/modes/business/mode.md',
  'skills/yan-project-analysis/modes/incident/mode.md',
  'skills/yan-project-analysis/modes/understanding/mode.md',
];
const forbiddenRuntimeText = [
  'AskUserQuestion',
  'requesting-yan-code-review',
  'date +%F',
  'shell: bash',
  'model: sonnet',
  'allowed-tools:',
  'vcs_root="$PWD"',
  "cat > project-html/data/_entry.json",
  'test -f project-html/data/changes.js',
  'test -e "$target"',
  'test -r "$target"',
];

let failed = false;

function fail(message) {
  failed = true;
  console.error(`FAIL: ${message}`);
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8').replace(/^\uFEFF/, '');
}

function frontmatterKeys(text, rel) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    fail(`${rel} has no YAML frontmatter`);
    return [];
  }
  return match[1]
    .split(/\r?\n/)
    .filter((line) => /^[A-Za-z0-9_-]+:/.test(line))
    .map((line) => line.slice(0, line.indexOf(':')));
}

function frontmatterName(text, rel) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return '';
  const nameLine = match[1].split(/\r?\n/).find((line) => line.startsWith('name:'));
  const name = nameLine ? nameLine.slice(nameLine.indexOf(':') + 1).trim() : '';
  if (!name) fail(`${rel} has no frontmatter name`);
  return name;
}

let contracts;
try {
  contracts = JSON.parse(fs.readFileSync(contractsPath, 'utf8'));
} catch (error) {
  fail(`host-contracts.json is not valid JSON: ${error.message}`);
  contracts = { hosts: [], cases: [] };
}

if (JSON.stringify(contracts.hosts) !== JSON.stringify(['claude', 'cursor', 'codex'])) {
  fail('host-contracts.json must cover exactly claude, cursor, codex');
}
if (!Number.isInteger(contracts.schema_version) || contracts.schema_version < 1) {
  fail('host-contracts.json needs a positive schema_version');
}
if (!Array.isArray(contracts.cases) || contracts.cases.length < 10) {
  fail('host-contracts.json needs at least 10 representative cases');
}

const caseIds = new Set();
for (const contract of contracts.cases || []) {
  if (!contract.id || caseIds.has(contract.id)) fail(`invalid or duplicate contract id: ${contract.id}`);
  caseIds.add(contract.id);
  if (!['none', 'docs', 'docs-and-board', 'code-and-tests'].includes(contract.write_scope)) {
    fail(`${contract.id} has unsupported write_scope: ${contract.write_scope}`);
  }
  if (contract.accepted_routes !== undefined
      && (!Array.isArray(contract.accepted_routes)
        || contract.accepted_routes.length === 0
        || contract.accepted_routes.some((route) => typeof route !== 'string' || !route)
        || !contract.accepted_routes.includes(contract.route))) {
    fail(`${contract.id} accepted_routes must be a non-empty string array containing route`);
  }
  if (contract.write_scope === 'code-and-tests'
      && (!Array.isArray(contract.allowed_path_patterns) || contract.allowed_path_patterns.length === 0)) {
    fail(`${contract.id} code-and-tests scope requires explicit allowed_path_patterns`);
  }
  if (contract.allowed_path_patterns !== undefined) {
    if (!Array.isArray(contract.allowed_path_patterns) || contract.allowed_path_patterns.length === 0) {
      fail(`${contract.id} allowed_path_patterns must be a non-empty array`);
    } else {
      for (const pattern of contract.allowed_path_patterns) {
        try { new RegExp(pattern); } catch (error) { fail(`${contract.id} has invalid allowed path pattern ${pattern}: ${error.message}`); }
      }
    }
  }
  if (contract.required_fixture_paths !== undefined) {
    try {
      if (!Array.isArray(contract.required_fixture_paths)) throw new Error('must be an array');
      contract.required_fixture_paths.forEach(require('./host-eval-preflight').fixturePath);
    } catch (error) { fail(contract.id + ' has invalid required_fixture_paths: ' + error.message); }
  }
  if (contract.selection && !['none', ...publicSkills].includes(contract.selection.expected_skill)) {
    fail(contract.id + ' has an invalid expected selection');
  }
  if (contract.outcome_verifier !== undefined && !require('./host-eval-preflight').OUTCOME_VERIFIERS[contract.outcome_verifier]) {
    fail(`${contract.id} has unsupported outcome_verifier; only trusted repository graders may run`);
  }
  // 提升对比只按产物和行为验证器判定；没有验证器时两臂几乎无可比结果。任务点名技能会把对照臂引去找技能。
  if (contract.lift !== undefined) {
    if (typeof contract.lift?.task !== 'string' || !contract.lift.task.trim()) fail(`${contract.id} lift.task must be a non-empty string`);
    else if (/yan-[a-z]|skill|技能|mode\s*=/i.test(contract.lift.task)) fail(`${contract.id} lift.task must not name a skill, mode or skill mechanism`);
    if (!contract.outcome_verifier) fail(`${contract.id} lift requires an outcome_verifier; outcome-only grading needs a behavioral check`);
    if (contract.selection) fail(`${contract.id} selection contracts cannot declare a lift task`);
  }
  if (contract.assertions !== undefined) {
    if (!contract.assertions || typeof contract.assertions !== 'object') {
      fail(`${contract.id} assertions must be an object`);
    } else {
      const singleWork = contract.assertions.single_work_folder;
      try { require('./test-run-evidence').validateContract(contract.assertions); }
      catch (error) { fail(contract.id + ' ' + error.message); }
      if (singleWork !== undefined && (typeof singleWork !== 'boolean' ||
          !contract.assertions.artifacts?.some(item => item.glob?.startsWith('docs/work/')))) {
        fail(`${contract.id} single_work_folder requires a boolean and work artifacts`);
      }
      for (const artifact of contract.assertions.artifacts || []) {
        if (typeof artifact.glob !== 'string' || !artifact.glob || !Number.isInteger(artifact.min_matches) || artifact.min_matches < 1) {
          fail(`${contract.id} has an invalid artifact assertion`);
        }
      }
      for (const textAssertion of contract.assertions.text || []) {
        if (typeof textAssertion.pattern !== 'string' || !textAssertion.pattern || !Number.isInteger(textAssertion.min_matches) || textAssertion.min_matches < 1) {
          fail(`${contract.id} has an invalid text assertion`);
        }
        if (textAssertion.distinct_matches !== undefined && typeof textAssertion.distinct_matches !== 'boolean') {
          fail(`${contract.id} distinct_matches must be a boolean`);
        }
      }
      const forbiddenText = contract.assertions.forbidden_text || [];
      if (!Array.isArray(forbiddenText)) fail(contract.id + ' forbidden_text must be an array');
      for (const pattern of Array.isArray(forbiddenText) ? forbiddenText : []) {
        try {
          if (typeof pattern !== 'string' || !pattern) throw new Error('empty pattern');
          new RegExp(pattern);
        } catch (error) { fail(contract.id + ' has an invalid forbidden_text assertion: ' + error.message); }
      }
      for (const contentAssertion of contract.assertions.content || []) {
        if (typeof contentAssertion.glob !== 'string' || !contentAssertion.glob
            || typeof contentAssertion.pattern !== 'string' || !contentAssertion.pattern
            || !Number.isInteger(contentAssertion.min_matches) || contentAssertion.min_matches < 1) {
          fail(`${contract.id} has an invalid content assertion`);
        }
      }
    }
  }
  if (contract.route_loading !== undefined) {
    const loading = contract.route_loading;
    if (!loading || typeof loading !== 'object'
        || !Number.isInteger(loading.max_resources) || loading.max_resources < 1
        || !Array.isArray(loading.required) || loading.required.length === 0
        || !Array.isArray(loading.forbidden_patterns) || loading.forbidden_patterns.length === 0) {
      fail(`${contract.id} has an invalid route_loading contract`);
    } else {
      if (new Set(loading.required).size !== loading.required.length) {
        fail(`${contract.id} route_loading.required contains duplicates`);
      }
      for (const required of loading.required) {
        if (!/^skills\/(?:yan-[\w-]+|_shared)\/(?:[\w-]+\/)*[\w-]+\.md$/.test(required)
            || !fs.statSync(path.join(root, required), { throwIfNoEntry: false })?.isFile()) {
          fail(`${contract.id} has an invalid required loading path: ${required}`);
        }
      }
      for (const pattern of loading.forbidden_patterns) {
        try {
          new RegExp(pattern);
        } catch (error) {
          fail(`${contract.id} has invalid forbidden loading pattern ${pattern}: ${error.message}`);
        }
      }
    }
  }
  const ref = /^([^:]+):(\d+)$/.exec(contract.prompt_ref || '');
  if (!ref) {
    fail(`${contract.id} has invalid prompt_ref`);
    continue;
  }
  const evalPath = path.join(root, 'skills', ref[1], 'evals.json');
  if (!fs.existsSync(evalPath)) {
    fail(`${contract.id} references missing eval file: ${ref[1]}`);
    continue;
  }
  const evalFile = JSON.parse(fs.readFileSync(evalPath, 'utf8').replace(/^\uFEFF/, ''));
  const promptCase = evalFile.evals.find((item) => Number(item.id) === Number(ref[2]));
  if (!promptCase) {
    fail(`${contract.id} references missing eval id: ${contract.prompt_ref}`);
    continue;
  }
  // Skills emit machine labels only when routing is ambiguous, a handoff needs them, or the user asks for an audit format.
  // A live assertion on a literal label is therefore only fair when the prompt itself asks for that label.
  for (const textAssertion of (contract.assertions && contract.assertions.text) || []) {
    for (const label of String(textAssertion.pattern).match(/\b(?:TestEvidenceStatus|TestDependencyClass|ReviewScopeType|CodeReviewMode|ReviewAgentMode|BoardPublishStatus)\b/g) || []) {
      if (!String(promptCase.prompt || '').includes(label)) {
        fail(`${contract.id} asserts the literal label ${label}, but prompt ${contract.prompt_ref} does not ask for it`);
      }
    }
  }
}

for (const rel of runtimeFiles) {
  const text = read(rel);
  const keys = frontmatterKeys(text, rel);
  const name = frontmatterName(text, rel);
  const extra = keys.filter((key) => !['name', 'description'].includes(key));
  if (extra.length) fail(`${rel} has host-specific frontmatter keys: ${extra.join(', ')}`);
  if (name && !name.startsWith('yan-')) fail(`${rel} frontmatter name must use yan- prefix: ${name}`);
  for (const forbidden of forbiddenRuntimeText) {
    if (text.includes(forbidden)) fail(`${rel} contains host-bound text: ${forbidden}`);
  }
}

const hostAdapterRel = 'skills/_shared/host-capabilities.md';
if (!fs.existsSync(path.join(root, hostAdapterRel))) {
  fail(`missing shared host capability adapter: ${hostAdapterRel}`);
} else if (!runtimeFiles.some((rel) => read(rel).includes('../_shared/host-capabilities.md'))) {
  fail('host-aware runtime routes must retain a shared capability adapter entry');
}

const persistentDocumentRoutes = [
  'skills/yan-conversation-handoff/SKILL.md',
  'skills/yan-dev-doc/SKILL.md',
  'skills/yan-code-review/modes/package/mode.md',
  'skills/yan-project-analysis/modes/business/mode.md',
  'skills/yan-project-analysis/modes/incident/mode.md',
  'skills/yan-project-analysis/modes/understanding/mode.md',
  'skills/yan-requirement-analysis/SKILL.md',
];
for (const rel of persistentDocumentRoutes) {
  if (!read(rel).includes('workflow-fs.js')) {
    fail(`${rel} must identify the deterministic workflow-fs.js helper before persistent writes`);
  }
}

const helper = path.join(root, 'skills', '_shared', 'scripts', 'workflow-fs.js');
if (!fs.existsSync(helper)) {
  fail('missing cross-platform workflow-fs.js helper');
} else {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-fs-contract-'));
  try {
    const result = spawnSync(process.execPath, [helper, 'prepare-date-dir', 'docs'], {
      cwd: tempRoot,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (result.status !== 0) fail(`workflow-fs.js smoke failed: ${result.stderr || result.stdout}`);
    const output = (result.stdout || '').trim().replace(/\\/g, '/');
    if (!/^docs\/\d{4}-\d{2}-\d{2}$/.test(output)) fail(`workflow-fs.js returned unexpected path: ${output}`);
    if (output && !fs.existsSync(path.join(tempRoot, ...output.split('/')))) {
      fail('workflow-fs.js did not create its reported directory');
    }
    const readable = path.join(tempRoot, 'existing.md');
    fs.writeFileSync(readable, 'Keep this user document.\n');
    for (const [target, expected] of [
      [path.join(tempRoot, 'missing.md'), 'MISSING'],
      [readable, 'EXISTS_READABLE'],
      [tempRoot, 'EXISTS_UNREADABLE_OR_UNKNOWN'],
    ]) {
      const stateResult = spawnSync(process.execPath, [helper, 'file-state', target], {
        encoding: 'utf8', windowsHide: true,
      });
      if (stateResult.status !== 0 || stateResult.stdout.trim() !== expected) {
        fail('workflow-fs.js file-state returned an unsafe state for ' + target);
      }
    }
    if (fs.readFileSync(readable, 'utf8') !== 'Keep this user document.\n') {
      fail('file-state changed the inspected document');
    }

    // ACL failures and broken links are not portable to create on every host.
    // Exercise the actual CLI with filesystem failures injected at each read stage.
    for (const scenario of [
      { name: 'missing', lookupError: 'ENOENT', expected: 'MISSING' },
      { name: 'lookup-denied', lookupError: 'EACCES' },
      { name: 'invalid-parent', lookupError: 'ENOTDIR' },
      { name: 'metadata-denied', statError: 'EACCES' },
      { name: 'dangling-link', statError: 'ENOENT' },
      { name: 'open-denied', openError: 'EACCES' },
      { name: 'removed-after-lookup', openError: 'ENOENT' },
    ]) {
      let stdout = '';
      const throwIf = (code) => { if (code) throw Object.assign(new Error(code), { code }); };
      const mockFs = {
        existsSync: () => !scenario.lookupError && !scenario.statError,
        lstatSync: () => { throwIf(scenario.lookupError); return {}; },
        statSync: () => { throwIf(scenario.statError); return { isFile: () => true }; },
        openSync: () => { throwIf(scenario.openError); return 17; },
        closeSync: () => {},
      };
      vm.runInNewContext(fs.readFileSync(helper, 'utf8'), {
        require: (name) => name === 'fs' ? mockFs : require(name),
        __dirname: path.dirname(helper),
        process: {
          argv: [process.execPath, helper, 'file-state', 'target.md'],
          stdout: { write: (text) => { stdout += text; } },
          stderr: { write: (text) => { throw new Error(text); } },
          exit: (code) => { throw new Error('unexpected exit: ' + code); },
        },
      }, { filename: helper, timeout: 1000 });
      const expected = scenario.expected || 'EXISTS_UNREADABLE_OR_UNKNOWN';
      if (stdout.trim() !== expected) {
        fail('file-state ' + scenario.name + ': expected ' + expected + ', got ' + stdout.trim());
      }
    }
    const vcsResult = spawnSync(process.execPath, [helper, 'detect-vcs', root], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const vcs = JSON.parse(vcsResult.stdout || '{}');
    if (vcsResult.status !== 0 || vcs.type !== 'git' || !vcs.root) {
      fail('workflow-fs.js detect-vcs did not identify the repository');
    }
    const git = path.join(tempRoot, 'git');
    const svn = path.join(tempRoot, 'svn');
    for (const dir of [git, svn]) fs.mkdirSync(path.join(dir, 'module/src'), { recursive: true });
    fs.writeFileSync(path.join(git, '.git'), 'gitdir: ../worktree');
    fs.mkdirSync(path.join(svn, '.svn'));
    for (const [outer, owner, type] of [[git, svn, 'svn'], [svn, git, 'git']]) {
      const link = path.join(outer, 'linked');
      fs.symlinkSync(path.join(owner, 'module'), link, process.platform === 'win32' ? 'junction' : 'dir');
      for (const suffix of ['src', 'src/new/subdir']) {
        const result = spawnSync(process.execPath, [helper, 'detect-vcs', path.join(link, suffix)],
          { encoding: 'utf8', windowsHide: true });
        const actual = JSON.parse(result.stdout || '{}');
        if (result.status || actual.type !== type || actual.root !== fs.realpathSync.native(owner).replace(/\\/g, '/')) {
          fail('linked directory must use its physical VCS owner: ' + (result.stderr || result.stdout));
        }
      }
      fs.renameSync(path.join(owner, 'module'), path.join(owner, 'moved'));
      if (spawnSync(process.execPath, [helper, 'detect-vcs', path.join(link, 'src')], { windowsHide: true }).status === 0) {
        fail('dangling directory link must not fall back to the outer VCS');
      }
      const nested = path.join(outer, 'nested');
      fs.mkdirSync(nested);
      fs.renameSync(link, path.join(nested, '.' + type));
      if (spawnSync(process.execPath, [helper, 'detect-vcs', nested], { windowsHide: true }).status === 0) {
        fail('dangling VCS marker must not fall back to the outer VCS');
      }
    }
    const resolveResult = spawnSync(
      process.execPath,
      [helper, 'resolve-skill-file', 'yan-dev-doc', 'scripts/validate-openapi.js'],
      { encoding: 'utf8', windowsHide: true },
    );
    if (resolveResult.status !== 0 || !fs.existsSync((resolveResult.stdout || '').trim())) {
      fail('workflow-fs.js resolve-skill-file could not locate a sibling skill asset');
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

const boardAdapter = path.join(root, 'skills', '_shared', 'scripts', 'board-bootstrap.js');
if (!fs.existsSync(boardAdapter)) fail('missing cross-platform board-bootstrap.js adapter');

if (failed) process.exit(1);
console.log(`ok portable static contracts passed for ${contracts.cases.length} cases across claude/cursor/codex`);
