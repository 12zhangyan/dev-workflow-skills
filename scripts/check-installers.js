#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const root = path.resolve(__dirname, '..');
const legacyNames = [
  'dev-doc', 'project-analysis', 'code-review', 'conversation-handoff',
  'bug-fix', 'biz-flow', 'code-reading',
  'review-fix', 'review-check', 'review-repair', 'review-loop',
];
const targets = [
  { name: 'agents', dotDir: '.agents', stripSkillBom: true },
];
let failed = false;

function fail(message) {
  failed = true;
  console.error(`FAIL: ${message}`);
}

function run(command, args, options, label, expectedStatus = 0) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 120000,
    windowsHide: true,
    ...options,
  });
  if (result.error) {
    fail(`${label} could not start: ${result.error.message}`);
    return result;
  }
  if (result.status !== expectedStatus) {
    fail(`${label} exited with ${result.status}; expected ${expectedStatus}`);
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  return result;
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function requireText(rel, needles) {
  const text = read(rel);
  for (const needle of needles) {
    if (!text.includes(needle)) fail(`${rel} missing required text: ${needle}`);
  }
}


function smokeIncompleteRollback(tempRoot) {
  const vm = require('vm');
  // Load functions without the CLI entry point; inject only the failing I/O.
  const source = read('scripts/install-core.js').split('const options = parseArgs(process.argv.slice(2));')[0];
  for (const failure of ['skill-restore', 'manifest-restore', 'active-cleanup', 'false-negative']) {
    const home = path.join(tempRoot, 'rollback-' + failure);
    const skillsRoot = path.join(home, '.agents/skills');
    const transactionRoot = path.join(home, '.yan-dev-workflow-skills-backups/agents/snapshot');
    const stageRoot = path.join(home, '.yan-dev-workflow-skills-staging/agents/snapshot');
    const active = path.join(skillsRoot, 'yan-dev-doc');
    const held = path.join(transactionRoot, 'yan-dev-doc');
    const manifest = path.join(transactionRoot, '.yan-dev-workflow-skills.json');
    fs.mkdirSync(held, { recursive: true });
    fs.mkdirSync(skillsRoot, { recursive: true });
    fs.mkdirSync(stageRoot, { recursive: true });
    fs.writeFileSync(path.join(held, 'SKILL.md'), 'original user-modified Skill');
    fs.writeFileSync(manifest, 'original manifest');
    if (failure === 'active-cleanup') {
      fs.mkdirSync(active);
      fs.writeFileSync(path.join(active, 'SKILL.md'), 'new installation');
    }
    const context = {
      home, targetName: 'agents', skillsRoot, transactionRoot, stageRoot,
      manifestWritten: false, previousManifestMoved: true,
      activated: failure === 'active-cleanup' ? [{ name: 'yan-dev-doc', active }] : [], moved: [{ active, held }],
    };
    const blocked = Object.assign(new Error('simulated rollback I/O failure'), { code: 'EACCES' });
    const io = Object.assign({}, fs, {
      existsSync(file) {
        if (failure === 'false-negative' && (file === held || file === manifest)) return false;
        return fs.existsSync(file);
      },
      renameSync(from, to) {
        if ((failure === 'skill-restore' && from === held)
          || (failure === 'active-cleanup' && from === active)
          || (failure === 'manifest-restore' && from === manifest)) throw blocked;
        return fs.renameSync(from, to);
      },
    });
    let message = '';
    try {
      vm.runInNewContext(source + '\nrollbackInstall(testContext);', {
        require: name => name === 'fs' ? io : require(name),
        process: { env: {}, stdout: { write() {} } }, testContext: context,
      }, { timeout: 5000 });
    } catch (error) { message = error.message; }
    if (failure === 'false-negative') {
      const restored = path.join(active, 'SKILL.md');
      const restoredManifest = path.join(skillsRoot, '.yan-dev-workflow-skills.json');
      if (message || !fs.existsSync(restored) || fs.readFileSync(restored, 'utf8') !== 'original user-modified Skill'
          || !fs.existsSync(restoredManifest) || fs.readFileSync(restoredManifest, 'utf8') !== 'original manifest') {
        fail('rollback skipped a recorded original after a false-negative existence check');
      }
      continue;
    }
    if (!message.includes('rollback incomplete') || !message.includes(transactionRoot)) {
      fail('incomplete rollback must report its recovery directory: ' + failure);
    }
    const original = failure === 'manifest-restore' ? manifest : path.join(held, 'SKILL.md');
    const expected = failure === 'manifest-restore' ? 'original manifest' : 'original user-modified Skill';
    if (!fs.existsSync(original) || fs.readFileSync(original, 'utf8') !== expected) {
      fail('incomplete rollback deleted the last recoverable original: ' + failure);
    }
    if (failure !== 'manifest-restore' && fs.readFileSync(path.join(skillsRoot, '.yan-dev-workflow-skills.json'), 'utf8') !== 'original manifest') {
      fail('one restore failure must not stop other restoration attempts');
    }
  }
}

function smokeInstallTransactions(tempRoot) {
  const source = path.join(tempRoot, 'tiny-source');
  const home = path.join(tempRoot, 'transaction-home');
  const skillsRoot = path.join(home, '.agents', 'skills');
  const skill = path.join(skillsRoot, 'yan-test');
  const manifestPath = path.join(skillsRoot, '.yan-dev-workflow-skills.json');
  fs.mkdirSync(path.join(source, 'skills', 'yan-test'), { recursive: true });
  fs.writeFileSync(path.join(source, 'skills', 'yan-test', 'SKILL.md'), '\ufefforiginal');
  // Source hashing covers more than the files selected for deployment.
  fs.writeFileSync(path.join(source, 'skills', 'README.md'), 'not a Skill');
  fs.mkdirSync(path.join(source, 'skills', 'dev-doc'));
  fs.writeFileSync(path.join(source, 'skills', 'dev-doc', 'SKILL.md'), 'legacy');
  const core = (command, code = 0, preloader, args = []) => run(process.execPath, [
    ...(preloader ? ['--require', preloader] : []),
    'scripts/install-core.js', command, '--source', source, '--version', 'fixture', '--home', home, ...args,
  ], { cwd: root }, 'installer transaction ' + command, code);
  core('install');
  core('install');
  if (core('backups').stdout.includes('BACKUP\t')) fail('an unchanged reinstall should not create backups');

  const saveActivated = path.join(tempRoot, 'save-after-activation.cjs');
  fs.writeFileSync(saveActivated, `
    const fs = require('fs'), path = require('path');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      const result = rename(from, to);
      if (to === ${JSON.stringify(skill)}) {
        fs.renameSync = rename;
        const restoring = process.argv[2] === 'restore';
        fs.writeFileSync(path.join(to, restoring ? 'during-restore.txt' : 'during-rollback.txt'), 'new user edit');
        process.env.DEV_WORKFLOW_SKILLS_FAILPOINT = restoring ? 'restore-activate:agents:yan-test' : 'manifest:agents';
      }
      return result;
    };
  `);
  const interrupted = core('install', 1, saveActivated);
  const firstBackup = core('backups').stdout;
  const saved = findFile(backupRoot(home, targets[0]), 'during-rollback.txt');
  if (!interrupted.stdout.includes('[ROLLBACK]') || !interrupted.stdout.includes('[BACKUP]')
      || saved.length !== 1 || fs.readFileSync(saved[0], 'utf8') !== 'new user edit'
      || !firstBackup.includes('yan-test')) fail('rollback discarded an edit made after activation');
  core('status');

  const snapshotId = firstBackup.split('\t')[2];
  const restore = core('restore', 1, saveActivated, ['--backup', snapshotId]);
  const restoredEdits = findFile(backupRoot(home, targets[0]), 'during-restore.txt');
  const snapshots = core('backups').stdout.split(/\r?\n/).filter(line => line.startsWith('BACKUP\tagents\t'));
  if (!restore.stderr.includes('restore-activate:agents:yan-test') || restoredEdits.length !== 1
      || fs.readFileSync(restoredEdits[0], 'utf8') !== 'new user edit'
      || !fs.existsSync(saved[0]) || snapshots.length !== 2) {
    fail('restore rollback must keep the original snapshot and separately back up post-activation edits');
  }
  core('status');

  // Interleave real user saves with the CLI at a deterministic rename boundary.
  const hook = path.join(tempRoot, 'save-during-install.cjs');
  fs.writeFileSync(hook, `
    const fs = require('fs'), path = require('path');
    const skill = ${JSON.stringify(skill)};
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (from === skill || to === skill) {
        fs.mkdirSync(skill, { recursive: true });
        fs.writeFileSync(path.join(skill, 'note.txt'), 'saved while installing');
        fs.renameSync = rename;
      }
      return rename(from, to);
    };
  `);
  const reinstalled = core('install', 0, hook);
  const notes = findFile(backupRoot(home, targets[0]), 'note.txt');
  if (!reinstalled.stdout.includes('[BACKUP] yan-test') || notes.length !== 1
      || fs.readFileSync(notes[0], 'utf8') !== 'saved while installing') {
    fail('install discarded a file saved during staging');
  }
  const readError = path.join(tempRoot, 'unreadable-backup.cjs');
  fs.writeFileSync(readError, `
    const fs = require('fs');
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (String(file).startsWith(${JSON.stringify(backupRoot(home, targets[0]))})) throw Error('read failure');
      return read(file, ...args);
    };
  `);
  const previousCopies = findFile(backupRoot(home, targets[0]), 'SKILL.md').length;
  const unverified = core('install', 0, readError);
  const held = findFile(backupRoot(home, targets[0]), 'SKILL.md');
  if (!unverified.stdout.includes('[BACKUP] yan-test') || held.length !== previousCopies + 1
      || held.some(file => fs.readFileSync(file, 'utf8') !== 'original')) {
    fail('unable to verify a moved Skill must preserve the original contents');
  }
  core('status');
  const manifestText = fs.readFileSync(manifestPath, 'utf8');
  fs.renameSync(skill, path.join(tempRoot, 'previous-skill'));
  // The first activation encounters a newly created nonempty directory, after moving the old manifest.
  const aborted = core('install', 1, hook);
  if (!aborted.stdout.includes('[ROLLBACK]') || !fs.existsSync(manifestPath)
      || fs.readFileSync(manifestPath, 'utf8') !== manifestText
      || fs.readFileSync(path.join(skill, 'note.txt'), 'utf8') !== 'saved while installing') {
    fail('failure before the first activation must restore the old manifest and keep concurrent files');
  }
  if (!core('status', 2).stdout.includes('DRIFT')) fail('rollback should preserve managed status');

  const extra = path.join(skillsRoot, 'user-owned');
  fs.mkdirSync(extra);
  fs.writeFileSync(path.join(extra, 'note.txt'), 'private');
  for (const change of [
    m => { m.sourceTreeHash = 'bad'; },
    m => { delete m.sourceTreeHash; },
    m => { m.managedSkills = []; },
    m => { m.managedSkills = ['user-owned']; },
    m => { m.managedSkills.push('user-owned'); },
    m => { m.managedSkills.push('yan-test'); },
    m => { m.installedHashes['yan-test'] = 'damaged'; },
  ]) {
    const manifest = JSON.parse(manifestText);
    change(manifest);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const before = hashTree(home);
    const status = core('status', 2);
    const install = core('install', 1);
    if (!status.stdout.includes('DRIFT') || !status.stdout.includes('invalid-managed-contract')
        || !install.stderr.includes('invalid-managed-contract') || hashTree(home) !== before) {
      fail('inconsistent manifest must be reported as drift and block installation without moving files');
    }
  }

  // Repair the concurrent modification left by the rollback fixture before testing an upgrade.
  fs.writeFileSync(manifestPath, manifestText);
  core('install');
  const transientSource = path.join(tempRoot, 'transient-source.cjs');
  fs.writeFileSync(transientSource, `
    const fs = require('fs'), path = require('path');
    const copy = fs.cpSync;
    fs.cpSync = (from, ...args) => {
      const file = path.join(from, 'SKILL.md');
      const original = fs.readFileSync(file);
      fs.writeFileSync(file, '');
      try { return copy(from, ...args); } finally { fs.writeFileSync(file, original); }
    };
  `);
  const beforeTransient = hashTree(home);
  if (!core('install', 1, transientSource).stderr.includes('source changed during staging')
      || hashTree(home) !== beforeTransient) {
    fail('staging a transient source edit must abort even if the source has already reverted');
  }
  const overwriteNormalized = path.join(tempRoot, 'overwrite-normalized.cjs');
  fs.writeFileSync(overwriteNormalized, `
    const fs = require('fs'), path = require('path');
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, ...args) => {
      write(file, ...args);
      if (typeof file === 'string' && path.basename(file) === 'SKILL.md') write(file, 'unexpected normalized bytes');
    };
  `);
  const beforeOverwrite = hashTree(home);
  core('install', 1, overwriteNormalized);
  if (hashTree(home) !== beforeOverwrite) fail('a modified normalized Skill reached activation');

  const overwriteAtRename = path.join(tempRoot, 'overwrite-at-rename.cjs');
  fs.writeFileSync(overwriteAtRename, `
    const fs = require('fs'), path = require('path');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to === ${JSON.stringify(skill)}) {
        fs.renameSync = rename;
        fs.writeFileSync(path.join(from, 'late-edit.txt'), 'edit at activation');
      }
      return rename(from, to);
    };
  `);
  const previousInstall = hashTree(skillsRoot);
  core('install', 1, overwriteAtRename);
  const lateEdits = findFile(backupRoot(home, targets[0]), 'late-edit.txt');
  if (hashTree(skillsRoot) !== previousInstall || lateEdits.length !== 1
      || fs.readFileSync(lateEdits[0], 'utf8') !== 'edit at activation') {
    fail('a change at activation must roll back and remain recoverable');
  }
  core('status');
  const changeSource = path.join(tempRoot, 'change-source.cjs');
  const second = path.join(source, 'skills', 'yan-second');
  fs.writeFileSync(changeSource, `
    const fs = require('fs'), path = require('path');
    const copy = fs.cpSync;
    fs.cpSync = (from, ...args) => {
      const result = copy(from, ...args);
      if (path.basename(from) === 'yan-test') {
        const second = ${JSON.stringify(second)};
        if (fs.existsSync(second)) fs.renameSync(second, ${JSON.stringify(path.join(tempRoot, 'retired'))});
        else fs.mkdirSync(second);
      }
      return result;
    };
  `);
  for (const action of ['add', 'remove']) {
    const before = hashTree(home);
    if (!core('install', 1, changeSource).stderr.includes('source changed during staging') || hashTree(home) !== before) {
      fail('changing source directories during staging must abort before activation: ' + action);
    }
    if (!core('status', 2).stdout.includes('OUTDATED')) fail('an empty Skill changes the distribution');
    core('install');
    core('status');
  }
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(source, 'skills', 'yan-second', 'SKILL.md'), 'second');
  if (!core('status', 2).stdout.includes('OUTDATED')) fail('a changed distribution should be upgradable');
  core('install');
  const complete = fs.readFileSync(manifestPath, 'utf8');
  fs.renameSync(path.join(skillsRoot, 'yan-second'), path.join(tempRoot, 'missing-second'));
  for (const replacement of [null, 'user-owned']) {
    const manifest = JSON.parse(complete);
    manifest.managedSkills = manifest.managedSkills.filter(name => name !== 'yan-second');
    delete manifest.installedHashes['yan-second'];
    if (replacement) {
      manifest.managedSkills.push(replacement);
      manifest.installedHashes[replacement] = hashTree(extra);
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const before = hashTree(home);
    if (!core('status', 2).stdout.includes('DRIFT') || !core('doctor').stdout.includes('agents\tDRIFT')
        || !core('install', 1).stderr.includes('invalid-managed-contract') || hashTree(home) !== before) {
      fail('an unchanged distribution must agree with the full set of managed Skills');
    }
  }
}

function sourceDirectories() {
  return fs.readdirSync(path.join(root, 'skills'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !legacyNames.includes(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function listTree(dir, base = dir) {
  const entries = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      entries.push(`D:${rel}`);
      entries.push(...listTree(full, base));
    } else if (entry.isFile()) entries.push(`F:${rel}`);
  }
  return entries.sort();
}

function withoutUtf8Bom(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    ? bytes.subarray(3)
    : bytes;
}

function hashTree(dir) {
  const hash = crypto.createHash('sha256');
  for (const item of listTree(dir).filter((entry) => entry.startsWith('F:'))) {
    const rel = item.slice(2);
    hash.update(rel);
    hash.update('\0');
    hash.update(fs.readFileSync(path.join(dir, ...rel.split('/'))));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function seedRemovedManagedSkill(home) {
  for (const target of targets) {
    const skillsRoot = path.join(home, target.dotDir, 'skills');
    const removed = path.join(skillsRoot, 'yan-removed-skill');
    fs.mkdirSync(removed, { recursive: true });
    fs.writeFileSync(path.join(removed, 'removed-marker.txt'), 'recover me\n');
    const manifestPath = path.join(skillsRoot, '.yan-dev-workflow-skills.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.managedSkills.push('yan-removed-skill');
    manifest.installedHashes['yan-removed-skill'] = hashTree(removed);
    // This fixture represents an earlier distribution that still contained the removed Skill.
    manifest.sourceTreeHash = hashTree(skillsRoot);
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

function seedStaleManagedFile(home) {
  for (const target of targets) {
    const skillsRoot = path.join(home, target.dotDir, 'skills');
    const managed = path.join(skillsRoot, 'yan-code-review');
    fs.writeFileSync(path.join(managed, 'stale-from-previous-release.txt'), 'remove me before reinstall\n');
    const manifestPath = path.join(skillsRoot, '.yan-dev-workflow-skills.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.installedHashes['yan-code-review'] = hashTree(managed);
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

function downgradeManifestToV1(home) {
  for (const target of targets) {
    const manifestPath = path.join(home, target.dotDir, 'skills', '.yan-dev-workflow-skills.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.schemaVersion = 1;
    delete manifest.installMode;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

function seedHome(home) {
  for (const target of targets) {
    const skillsRoot = path.join(home, target.dotDir, 'skills');
    fs.mkdirSync(path.join(skillsRoot, 'user-owned-skill'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, 'user-owned-skill', 'marker.txt'), 'preserve me\n');
    fs.mkdirSync(path.join(skillsRoot, 'yan-dev-doc'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, 'yan-dev-doc', 'stale-from-old-install.txt'), 'back me up\n');
    fs.mkdirSync(path.join(skillsRoot, '.yan-backups', 'legacy-install'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, '.yan-backups', 'legacy-install', 'old-backup-marker.txt'), 'keep me\n');
    for (const legacy of legacyNames) {
      fs.mkdirSync(path.join(skillsRoot, legacy), { recursive: true });
      fs.writeFileSync(path.join(skillsRoot, legacy, 'legacy-marker.txt'), 'unknown owner\n');
    }
  }
}

function findFile(rootDir, fileName) {
  if (!fs.existsSync(rootDir)) return [];
  const found = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) found.push(...findFile(full, fileName));
    else if (entry.name === fileName) found.push(full);
  }
  return found;
}

function backupRoot(home, target) {
  return path.join(home, '.yan-dev-workflow-skills-backups', target.name);
}

function skillRootsState(home) {
  return JSON.stringify(targets.map((target) => {
    const rootDir = path.join(home, target.dotDir, 'skills');
    return fs.existsSync(rootDir) ? listTree(rootDir) : [];
  }));
}

function assertInstall(home) {
  for (const target of targets) {
    const skillsRoot = path.join(home, target.dotDir, 'skills');
    if (!fs.existsSync(path.join(skillsRoot, 'user-owned-skill', 'marker.txt'))) {
      fail(`${target.name} removed an unrelated user skill`);
    }
    const manifestPath = path.join(skillsRoot, '.yan-dev-workflow-skills.json');
    if (!fs.existsSync(manifestPath)) {
      fail(`${target.name} missing install manifest`);
      continue;
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.distribution !== 'dev-workflow-skills' || manifest.target !== target.name) {
      fail(`${target.name} manifest identity mismatch`);
    }
    if (!manifest.sourceVersion || !manifest.sourceTreeHash || !manifest.installedAt) {
      fail(`${target.name} manifest missing version/hash/time`);
    }
    if (manifest.installMode !== 'clean-replace') {
      fail(`${target.name} manifest did not record clean replacement mode`);
    }
    if (manifest.schemaVersion !== 2) {
      fail(`${target.name} manifest did not migrate to schema 2`);
    }

    for (const legacy of legacyNames) {
      const exists = fs.existsSync(path.join(skillsRoot, legacy));
      if (exists) fail(`${target.name} clean install kept known legacy directory: ${legacy}`);
    }
    if (findFile(backupRoot(home, target), 'legacy-marker.txt').length < legacyNames.length) {
      fail(`${target.name} did not move every known legacy directory out of discovery roots`);
    }
    if (findFile(backupRoot(home, target), 'stale-from-old-install.txt').length < 1) {
      fail(`${target.name} did not back up a pre-manifest same-name skill`);
    }
    if (!fs.existsSync(path.join(skillsRoot, '.yan-backups', 'legacy-install', 'old-backup-marker.txt'))) {
      fail(`${target.name} removed a pre-existing legacy in-root backup`);
    }
    if (findFile(path.join(skillsRoot, '.yan-backups'), 'stale-from-old-install.txt').length) {
      fail(`${target.name} wrote a new backup inside the active skills root`);
    }

    for (const name of sourceDirectories()) {
      const source = path.join(root, 'skills', name);
      const installed = path.join(skillsRoot, name);
      if (!fs.existsSync(installed)) {
        fail(`${target.name} missing copied directory: ${name}`);
        continue;
      }
      if (JSON.stringify(listTree(source)) !== JSON.stringify(listTree(installed))) {
        fail(`${target.name} tree mismatch for ${name}`);
        continue;
      }
      for (const item of listTree(source).filter((entry) => entry.startsWith('F:'))) {
        const rel = item.slice(2);
        const sourceBytes = fs.readFileSync(path.join(source, ...rel.split('/')));
        const expected = target.stripSkillBom && path.basename(rel) === 'SKILL.md'
          ? withoutUtf8Bom(sourceBytes)
          : sourceBytes;
        const actual = fs.readFileSync(path.join(installed, ...rel.split('/')));
        if (!actual.equals(expected)) fail(`${target.name} byte mismatch: skills/${name}/${rel}`);
      }
    }
  }
}

function smokeSharedBoundary(tempRoot) {
  const home = path.join(tempRoot, 'shared-boundary-home');
  fs.mkdirSync(home, { recursive: true });
  for (const host of ['claude', 'cursor', 'codex']) {
    const legacy = path.join(home, '.' + host, 'skills', 'yan-dev-doc');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'SKILL.md'), 'user-owned legacy copy');
  }
  // Built-in skills must never be copied or moved into the shared discovery root.
  fs.mkdirSync(path.join(home, '.codex', 'skills', '.system', 'builtin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'skills', '.system', 'builtin', 'SKILL.md'), 'system');
  const before = hashTree(home);
  const core = (command, args = [], code = 0) => run(process.execPath,
    ['scripts/install-core.js', command, '--home', home, '--source', root, ...args],
    { cwd: root }, 'shared boundary ' + command, code);
  core('install', ['--dry-run']);
  if (hashTree(home) !== before) fail('shared dry run modified legacy roots');
  for (const host of ['claude', 'cursor', 'codex']) {
    core('install', ['--targets', host], 1);
    core('restore', ['--backup', 'unknown', '--targets', host], 1);
  }
  if (hashTree(home) !== before) fail('rejected legacy writes modified the home');
  core('install');
  const shared = path.join(home, '.agents', 'skills');
  if (!fs.existsSync(path.join(shared, '_shared', 'scripts', 'workflow-fs.js'))) fail('shared dependencies were not installed');
  if (fs.existsSync(path.join(shared, '.system'))) fail('built-in skills were copied');
  for (const host of ['claude', 'cursor', 'codex']) {
    const content = fs.readFileSync(path.join(home, '.' + host, 'skills', 'yan-dev-doc', 'SKILL.md'), 'utf8');
    if (content !== 'user-owned legacy copy') fail('shared install touched ' + host);
  }
  const installed = hashTree(home);
  const result = core('doctor');
  if (!result.stdout.includes('DUPLICATE\tyan-dev-doc\tagents,claude,cursor,codex')
    || !result.stdout.includes('LEGACY_ROOT\tcodex\tREAD_ONLY')) fail('doctor missed shared/legacy duplicates');
  if (hashTree(home) !== installed) fail('doctor modified an installation');
  core('status');

  if (!result.stdout.includes('DIVERGED\tyan-dev-doc')) fail('doctor missed independent drift');
  const linkedHome = path.join(tempRoot, 'linked-home');
  const protectedDirectory = path.join(tempRoot, 'protected-legacy');
  fs.mkdirSync(linkedHome);
  fs.mkdirSync(protectedDirectory);
  fs.writeFileSync(path.join(protectedDirectory, 'marker'), 'preserve');
  try {
    const alias = path.join(home, '技能 联接');
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    const name = 'yan-code-review';
    const linked = path.join(home, '.codex', 'skills', name);
    fs.symlinkSync(path.join(shared, name), alias, kind);
    fs.symlinkSync(alias, linked, kind);
    const aliases = core('doctor').stdout;
    if (!aliases.includes('ALIAS\tcodex\t' + name + '\tagents') || !aliases.includes('USE_REALPATH\tcodex\t' + name)
        || aliases.includes('DUPLICATE\t' + name + '\t')) fail('doctor missed chained junction or missing sibling');
    const helper = path.join(fs.realpathSync.native(linked), '..', '_shared', 'scripts', 'workflow-fs.js');
    const resource = run(process.execPath, [helper, 'resolve-skill-file', name, 'modes\\check\\mode.md'],
      { cwd: root }, 'resolve through chained aliases').stdout.trim();
    // The runner's temp directory itself can be a symlink or a Windows short path.
    const expected = fs.realpathSync.native(path.join(shared, name, 'modes/check/mode.md'));
    if (path.resolve(resource) !== expected) fail(`wrong mode resource: expected ${expected}, got ${resource}`);
    run(process.execPath, [helper, 'resolve-skill-file', name, '../_shared/workflow-gates.md'],
      { cwd: root }, 'reject unsafe resource', 1);
    fs.symlinkSync(protectedDirectory, path.join(linkedHome, '.agents'), process.platform === 'win32' ? 'junction' : 'dir');
    const protectedHash = hashTree(protectedDirectory);
    run(process.execPath, ['scripts/install-core.js', 'install', '--home', linkedHome, '--source', root],
      { cwd: root }, 'reject linked shared root', 1);
    if (hashTree(protectedDirectory) !== protectedHash) fail('linked shared root wrote into legacy directory');
  } catch (error) {
    // Environments without symlink privileges cannot exercise this fixture.
    if (!['EPERM', 'ENOTSUP', 'EACCES'].includes(error.code)) throw error;
    console.log('skip shared-root symlink fixture: ' + error.code);
  }
}

function smokeWindows(tempRoot) {
  const cmdHome = path.join(tempRoot, 'cmd-home');
  fs.mkdirSync(cmdHome, { recursive: true });
  seedHome(cmdHome);
  const cmdEnv = { ...process.env, USERPROFILE: cmdHome, HOME: cmdHome };
  const beforeDryRun = JSON.stringify(listTree(cmdHome));
  const dryRun = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd --dry-run agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd dry run');
  if (!dryRun.stdout.includes('[PLAN]') || !dryRun.stdout.includes('No files were changed')) {
    fail('install-local.cmd dry run did not print a cleanup/install plan');
  }
  if (JSON.stringify(listTree(cmdHome)) !== beforeDryRun) {
    fail('install-local.cmd dry run modified the home directory');
  }
  run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd default');
  assertInstall(cmdHome);
  // SHIFT also moves %0: arguments must not make the wrapper resolve the checkout from the caller's cwd.
  const elsewhere = path.join(tempRoot, 'elsewhere');
  fs.mkdirSync(elsewhere, { recursive: true });
  const outsideStatus = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', `call "${path.join(root, 'install-local.cmd')}" status agents`],
    { cwd: elsewhere, env: cmdEnv, windowsVerbatimArguments: true }, 'install-local.cmd status from another directory');
  if (!outsideStatus.stdout.includes('agents\tCURRENT')) fail('install-local.cmd status from another directory did not resolve the checkout');
  const beforeDoctor = JSON.stringify(listTree(cmdHome));
  const doctor = run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd doctor'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd doctor');
  if (!doctor.stdout.includes('ROOT\tagents\tPRESENT')
    || !doctor.stdout.includes('MANIFEST\tagents\tCURRENT')) {
    fail('doctor did not inspect the shared root');
  }
  if (doctor.stdout.includes('LEGACY\t')) fail('clean install left a known legacy directory discoverable');
  if (JSON.stringify(listTree(cmdHome)) !== beforeDoctor) fail('install-local.cmd doctor modified the home directory');
  downgradeManifestToV1(cmdHome);
  const oldSchema = run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd status'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd schema 1 status', 2);
  if (!oldSchema.stdout.includes('OUTDATED') || !oldSchema.stdout.includes('schema-migrated:1->2')) {
    fail('status did not report the supported schema 1 migration');
  }
  seedRemovedManagedSkill(cmdHome);
  seedStaleManagedFile(cmdHome);
  const migrated = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd --migrate-legacy agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd clean reinstall');
  if (!migrated.stderr.includes('[DEPRECATED]')) {
    fail('deprecated --migrate-legacy did not emit a warning');
  }
  assertInstall(cmdHome);
  for (const target of targets) {
    const skillsRoot = path.join(cmdHome, target.dotDir, 'skills');
    if (fs.existsSync(path.join(skillsRoot, 'yan-removed-skill'))) {
      fail(`${target.name} kept a Skill removed from the managed distribution`);
    }
    if (findFile(backupRoot(cmdHome, target), 'removed-marker.txt').length !== 1) {
      fail(`${target.name} did not back up a Skill removed from the managed distribution`);
    }
    if (fs.existsSync(path.join(skillsRoot, 'yan-code-review', 'stale-from-previous-release.txt'))) {
      fail(`${target.name} clean reinstall retained a stale managed file`);
    }
  }

  const beforeFailure = JSON.stringify(listTree(cmdHome));
  run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd agents'],
    {
      cwd: root,
      env: { ...cmdEnv, DEV_WORKFLOW_SKILLS_FAILPOINT: 'manifest:agents' },
    },
    'install-local.cmd activation rollback', 1);
  if (JSON.stringify(listTree(cmdHome)) !== beforeFailure) {
    fail('cross-target activation failure did not roll back the complete installation');
  }
  run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd agents'],
    {
      cwd: root,
      env: { ...cmdEnv, DEV_WORKFLOW_SKILLS_FAILPOINT: 'stage:agents:yan-code-review' },
    },
    'install-local.cmd staging failure', 1);
  if (JSON.stringify(listTree(cmdHome)) !== beforeFailure) {
    fail('staging failure modified the active installation');
  }

  const lockPath = path.join(cmdHome, '.agents', '.yan-dev-workflow-skills.lock');
  fs.writeFileSync(lockPath, `${JSON.stringify({ pid: process.pid, startedAt: 'test' })}\n`);
  run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd concurrent lock', 1);
  fs.rmSync(lockPath, { force: true });
  if (JSON.stringify(listTree(cmdHome)) !== beforeFailure) {
    fail('lock rejection modified the active installation');
  }
  fs.writeFileSync(lockPath, 'stale lock\n');
  const staleTime = new Date(Date.now() - 7 * 60 * 60 * 1000);
  fs.utimesSync(lockPath, staleTime, staleTime);
  const staleLock = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd stale lock recovery');
  if (!staleLock.stderr.includes('[RECOVER]') || fs.existsSync(lockPath)) {
    fail('stale installer lock was not recovered');
  }
  assertInstall(cmdHome);

  const agentsManifestPath = path.join(
    cmdHome,
    '.agents',
    'skills',
    '.yan-dev-workflow-skills.json',
  );
  const validManifestText = fs.readFileSync(agentsManifestPath, 'utf8');
  const unsupportedManifest = JSON.parse(validManifestText);
  unsupportedManifest.schemaVersion = 99;
  fs.writeFileSync(agentsManifestPath, `${JSON.stringify(unsupportedManifest, null, 2)}\n`);
  const beforeUnsupportedSchema = JSON.stringify(listTree(cmdHome));
  const unsupported = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd --dry-run agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd unsupported schema', 1);
  if (!unsupported.stderr.includes('unsupported-schema:99')) {
    fail('unsupported manifest schema did not fail explicitly');
  }
  if (JSON.stringify(listTree(cmdHome)) !== beforeUnsupportedSchema) {
    fail('unsupported manifest schema changed the installation');
  }
  fs.writeFileSync(agentsManifestPath, validManifestText);

  const backupList = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd backups agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd backup list');
  const restoreLine = backupList.stdout.split(/\r?\n/)
    .find((line) => line.startsWith('BACKUP\tagents\t') && line.split('\t')[3].split(',').includes('yan-dev-doc'));
  if (!restoreLine) {
    fail('backups command did not list the pre-manifest yan-dev-doc snapshot');
  } else {
    const backupId = restoreLine.split('\t')[2];
    const beforeRestoreFailure = JSON.stringify(listTree(cmdHome));
    run(process.env.ComSpec || 'cmd.exe',
      ['/d', '/q', '/c', `call .\\install-local.cmd restore --backup ${backupId} --skill yan-dev-doc agents`],
      {
        cwd: root,
        env: { ...cmdEnv, DEV_WORKFLOW_SKILLS_FAILPOINT: 'restore-activate:agents:yan-dev-doc' },
      },
      'install-local.cmd restore rollback', 1);
    if (JSON.stringify(listTree(cmdHome)) !== beforeRestoreFailure) {
      fail('restore activation failure did not roll back the active Skill');
    }
    run(process.env.ComSpec || 'cmd.exe',
      ['/d', '/q', '/c', `call .\\install-local.cmd restore --backup ${backupId} --skill yan-dev-doc agents`],
      { cwd: root, env: cmdEnv }, 'install-local.cmd restore');
    if (!fs.existsSync(path.join(cmdHome, '.agents', 'skills', 'yan-dev-doc', 'stale-from-old-install.txt'))) {
      fail('restore did not recover the selected backup Skill');
    }
    const restoredStatus = run(process.env.ComSpec || 'cmd.exe',
      ['/d', '/q', '/c', 'call .\\install-local.cmd status agents'],
      { cwd: root, env: cmdEnv }, 'install-local.cmd restored drift status', 2);
    if (!restoredStatus.stdout.includes('agents\tDRIFT')) {
      fail('status did not report a restored historical Skill as drift');
    }
    run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd agents'],
      { cwd: root, env: cmdEnv }, 'install-local.cmd reinstall after restore');
    assertInstall(cmdHome);
  }

  const status = run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd status'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd status');
  if (!status.stdout.includes('agents\tCURRENT')) {
    fail('install-local.cmd status did not report current targets');
  }

  const agentsSkill = path.join(cmdHome, '.agents', 'skills', 'yan-dev-doc', 'SKILL.md');
  fs.appendFileSync(agentsSkill, '\nlocal drift\n');
  const drift = run(process.env.ComSpec || 'cmd.exe', ['/d', '/q', '/c', 'call .\\install-local.cmd status agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd drift status', 2);
  if (!drift.stdout.includes('agents\tDRIFT')) fail('status did not detect local drift');

  const beforePrune = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd backups agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd backups before prune').stdout;
  const beforePruneCount = beforePrune.split(/\r?\n/).filter((line) => line.startsWith('BACKUP\tagents\t')).length;
  run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd backup-prune --keep 1 --dry-run agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd backup prune dry run');
  const afterDryPrune = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd backups agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd backups after dry prune').stdout;
  const afterDryPruneCount = afterDryPrune.split(/\r?\n/)
    .filter((line) => line.startsWith('BACKUP\tagents\t')).length;
  if (afterDryPruneCount !== beforePruneCount) fail('backup prune dry run removed snapshots');
  run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd backup-prune --keep 1 agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd backup prune');
  const afterPrune = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'call .\\install-local.cmd backups agents'],
    { cwd: root, env: cmdEnv }, 'install-local.cmd backups after prune').stdout;
  if (afterPrune.split(/\r?\n/).filter((line) => line.startsWith('BACKUP\tagents\t')).length !== 1) {
    fail('backup prune did not retain exactly the requested snapshot count');
  }

  const psHome = path.join(tempRoot, 'powershell-home');
  fs.mkdirSync(psHome, { recursive: true });
  seedHome(psHome);
  const beforePowerShellDryRun = skillRootsState(psHome);
  run('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'install.ps1', '-DryRun'],
    {
      cwd: root,
      env: {
        ...process.env,
        USERPROFILE: psHome,
        HOME: psHome,
        DEV_WORKFLOW_SKILLS_SOURCE: root,
      },
    },
    'install.ps1 dry run');
  if (skillRootsState(psHome) !== beforePowerShellDryRun) {
    fail('install.ps1 dry run modified an active Skill root');
  }
  run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'install.ps1'],
    {
      cwd: root,
      env: {
        ...process.env,
        USERPROFILE: psHome,
        HOME: psHome,
        DEV_WORKFLOW_SKILLS_SOURCE: root,
      },
    },
    'install.ps1 default');
  assertInstall(psHome);
  const aliasTemp = path.join(tempRoot, 'windows-long-temporary-directory');
  fs.mkdirSync(aliasTemp);
  const shortPath = run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/q', '/c', 'for %I in ("' + aliasTemp + '") do @echo %~sI'],
    { cwd: root, windowsVerbatimArguments: true }, 'resolve temporary directory short path').stdout.trim();
  if (!shortPath || !fs.statSync(shortPath).isDirectory()) throw new Error('short-path fixture is not a directory');
  run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'install.ps1', '-DryRun'],
    { cwd: root, env: { ...process.env, USERPROFILE: psHome, HOME: psHome,
      TEMP: shortPath, TMP: shortPath, DEV_WORKFLOW_SKILLS_SOURCE: root } },
    'install.ps1 short TEMP alias cleanup');
  if (fs.readdirSync(aliasTemp).length !== 0) fail('PowerShell installer left its temporary directory behind');
  const psBackups = run('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'install.ps1', '-Backups', '-Targets', 'agents'],
    {
      cwd: root,
      env: {
        ...process.env,
        USERPROFILE: psHome,
        HOME: psHome,
        DEV_WORKFLOW_SKILLS_SOURCE: root,
      },
    },
    'install.ps1 backups');
  if (!psBackups.stdout.includes('BACKUP\tagents\t')) {
    fail('install.ps1 did not route the backups command');
  }
  for (const keep of ['5', '0']) {
    const prune = run('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'install.ps1', '-BackupPrune', '-Keep', keep, '-DryRun'],
      { cwd: root, env: { ...process.env, USERPROFILE: psHome, HOME: psHome, DEV_WORKFLOW_SKILLS_SOURCE: root } },
      'install.ps1 backup prune keep ' + keep);
    if (prune.stdout.includes('[PLAN] agents/') !== (keep === '0')) fail('PowerShell lost -Keep ' + keep);
  }
  const backupsBeforeInvalidKeep = hashTree(backupRoot(psHome, targets[0]));
  run('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'install.ps1', '-BackupPrune', '-Keep', '0.4'],
    { cwd: root, env: { ...process.env, USERPROFILE: psHome, HOME: psHome, DEV_WORKFLOW_SKILLS_SOURCE: root } },
    'install.ps1 reject fractional backup count', 1);
  if (!fs.existsSync(backupRoot(psHome, targets[0])) || hashTree(backupRoot(psHome, targets[0])) !== backupsBeforeInvalidKeep) {
    fail('PowerShell rounded a fractional retention count and removed backups');
  }
}

function smokePosix(tempRoot) {
  const home = path.join(tempRoot, 'home');
  const fixtureParent = path.join(tempRoot, 'fixture');
  const fixtureRoot = path.join(fixtureParent, 'dev-workflow-skills-main');
  const archive = path.join(tempRoot, 'dev-workflow-skills-main.tar.gz');
  fs.mkdirSync(path.join(fixtureRoot, 'scripts'), { recursive: true });
  fs.cpSync(path.join(root, 'skills'), path.join(fixtureRoot, 'skills'), { recursive: true });
  fs.copyFileSync(path.join(root, 'scripts', 'install-core.js'), path.join(fixtureRoot, 'scripts', 'install-core.js'));
  fs.mkdirSync(home, { recursive: true });
  seedHome(home);
  run('tar', ['-czf', archive, '-C', fixtureParent, path.basename(fixtureRoot)], { cwd: root }, 'fixture archive');
  const archiveSha256 = hashFile(archive);
  run('bash', ['install.sh', '--ref', 'fixture-v1', '--sha256', archiveSha256, 'agents'],
    {
      cwd: root,
      env: { ...process.env, HOME: home, DEV_WORKFLOW_SKILLS_TARBALL: pathToFileURL(archive).href },
    },
    'install.sh default');
  assertInstall(home);
  for (const target of targets) {
    const manifest = JSON.parse(fs.readFileSync(
      path.join(home, target.dotDir, 'skills', '.yan-dev-workflow-skills.json'),
      'utf8',
    ));
    if (manifest.sourceVersion !== 'fixture-v1') {
      fail(`${target.name} did not record the pinned archive ref`);
    }
  }
  const beforeChecksumFailure = JSON.stringify(listTree(home));
  run('bash', ['install.sh', '--sha256', '0'.repeat(64), 'agents'],
    {
      cwd: root,
      env: { ...process.env, HOME: home, DEV_WORKFLOW_SKILLS_TARBALL: pathToFileURL(archive).href },
    },
    'install.sh checksum rejection', 1);
  if (JSON.stringify(listTree(home)) !== beforeChecksumFailure) {
    fail('checksum rejection modified the installed home');
  }
}

requireText('install.sh', [
  'scripts/install-core.js',
  'Node.js is required',
  'backup-prune',
  '--dry-run',
  '--sha256',
]);
requireText('install.ps1', [
  'scripts\\install-core.js',
  'Node.js is required',
  'DEV_WORKFLOW_SKILLS_SOURCE',
  'BackupPrune',
  'Get-FileHash',
]);
requireText('install-local.cmd', [
  'scripts\\install-core.js',
  'backups',
  'restore',
  'backup-prune',
  '--dry-run',
]);
requireText('scripts/install-core.js', [
  '.yan-dev-workflow-skills.json',
  '.yan-dev-workflow-skills-backups',
  '.yan-dev-workflow-skills-staging',
  '.yan-dev-workflow-skills.lock',
  'function doctor',
  'LEGACY_ROOT',
  'DUPLICATE',
  'known legacy cleanup',
  'clean-replace',
  'rollbackInstall',
  'backupSnapshots',
  'schema-migrated:1->2',
  'removeUtf8BomFromSkillFiles',
  'sourceTreeHash',
]);
if (/\bpython3\b|\bperl\b/.test(read('install.sh'))) {
  fail('install.sh must not depend on python3/perl for shared SKILL.md BOM normalization');
}

const cmdBytes = fs.readFileSync(path.join(root, 'install-local.cmd'));
cmdBytes.forEach((byte, index) => {
  if (byte > 0x7f) fail(`install-local.cmd must stay ASCII; non-ASCII byte at ${index}`);
});

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-workflow-skills-installer-'));
try {
  smokeInstallTransactions(tempRoot);
  smokeIncompleteRollback(tempRoot);
  smokeSharedBoundary(tempRoot);
  if (process.platform === 'win32') smokeWindows(tempRoot);
  else smokePosix(tempRoot);
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

if (failed) process.exit(1);
console.log(`ok transactional installer rollback, lock, backup lifecycle, schema, checksum, BOM, and ${process.platform} smoke passed`);
