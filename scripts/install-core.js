#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// fs.cpSync and fs.rmSync (Node 16.7+) are required; below the floor the installer used to die with a bare TypeError.
const MIN_NODE_MAJOR = 18;
const nodeVersion = process.versions && process.versions.node;
if (nodeVersion && Number(nodeVersion.split('.')[0]) < MIN_NODE_MAJOR) {
  process.stderr.write(`[ERROR] Node.js ${MIN_NODE_MAJOR} or newer is required (found ${nodeVersion}).\n`);
  process.exit(1);
}

const DISTRIBUTION = 'dev-workflow-skills';
const LOCK_STALE_MS = 6 * 60 * 60 * 1000;
const MANIFEST = '.yan-dev-workflow-skills.json';
const MANIFEST_SCHEMA = 2;
const BACKUP_DIR = '.yan-dev-workflow-skills-backups';
const STAGING_DIR = '.yan-dev-workflow-skills-staging';
const LOCK = '.yan-dev-workflow-skills.lock';
const LEGACY_NAMES = new Set([
  'dev-doc', 'project-analysis', 'code-review', 'conversation-handoff',
  'bug-fix', 'biz-flow', 'code-reading',
  'review-fix', 'review-check', 'review-repair', 'review-loop',
]);
const TARGETS = {
  agents: { dotDir: '.agents', label: 'Shared Agents', stripSkillBom: true },
  claude: { dotDir: '.claude', label: 'Claude Code', stripSkillBom: false },
  cursor: { dotDir: '.cursor', label: 'Cursor', stripSkillBom: false },
  codex: { dotDir: '.codex', label: 'Codex', stripSkillBom: true },
};

function fail(message) {
  process.stderr.write(`[ERROR] ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const result = { command: argv[0], targets: [] };
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--source') result.source = argv[++index];
    else if (arg === '--home') result.home = argv[++index];
    else if (arg === '--version') result.version = argv[++index];
    else if (arg === '--migrate-legacy') result.migrateLegacy = true;
    else if (arg === '--dry-run') result.dryRun = true;
    else if (arg === '--backup') result.backup = argv[++index];
    else if (arg === '--skill') result.skill = argv[++index];
    else if (arg === '--keep') result.keep = argv[++index];
    else if (arg === '--targets') {
      while (index + 1 < argv.length && !argv[index + 1].startsWith('--')) {
        result.targets.push(argv[++index].toLowerCase());
      }
    } else fail(`unknown argument: ${arg}`);
  }
  return result;
}

function validateTargets(targets, command) {
  const selected = targets.length ? targets : command === 'doctor' ? Object.keys(TARGETS) : ['agents'];
  for (const target of selected) {
    if (!TARGETS[target]) fail('unknown target: ' + target + ' (allowed: agents; legacy read-only: claude cursor codex)');
    if (target !== 'agents' && !['status', 'doctor', 'backups'].includes(command)) {
      fail('legacy target ' + target + ' is read-only; shared skills belong in ~/.agents/skills');
    }
  }
  return [...new Set(selected)];
}

function listFiles(root, base = root, regularOnly = false) {
  if (!regularOnly && !fs.existsSync(root)) return [];
  const result = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) result.push(...listFiles(full, base, regularOnly));
    else if (entry.isFile()) result.push(path.relative(base, full).replace(/\\/g, '/'));
    else if (regularOnly) throw new Error('cannot verify non-regular entry: ' + full);
  }
  return result.sort();
}

function addFileToHash(hash, rel, bytes) {
  hash.update(rel);
  hash.update('\0');
  hash.update(bytes);
  hash.update('\0');
}

function hashTree(root, regularOnly = false, skillNames = [], onFile) {
  const hash = crypto.createHash('sha256');
  const files = listFiles(root, root, regularOnly);
  // Preserve existing digests for ordinary releases. Empty Skill directories
  // also affect the managed set, but have no file paths to represent them.
  for (const name of skillNames) {
    if (!files.some(file => file.startsWith(name + '/'))) hash.update(name + '/\0');
  }
  for (const rel of files) {
    const bytes = fs.readFileSync(path.join(root, ...rel.split('/')));
    addFileToHash(hash, rel, bytes);
    if (onFile) onFile(rel, bytes);
  }
  return hash.digest('hex');
}

function readManifest(skillsRoot, targetName) {
  const file = path.join(skillsRoot, MANIFEST);
  if (!fs.existsSync(file)) return { manifest: null, state: 'missing', notes: [] };
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.distribution !== DISTRIBUTION) {
      return { manifest: null, state: 'foreign', notes: ['foreign-distribution'] };
    }
    const schemaVersion = value.schemaVersion === undefined ? 1 : value.schemaVersion;
    if (![1, MANIFEST_SCHEMA].includes(schemaVersion)) {
      return { manifest: null, state: 'unsupported', notes: [`unsupported-schema:${schemaVersion}`] };
    }
    const { managedSkills, installedHashes } = value;
    if ((schemaVersion === MANIFEST_SCHEMA && (typeof value.sourceTreeHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.sourceTreeHash)))
      || !Array.isArray(managedSkills) || !managedSkills.length
      || new Set(managedSkills).size !== managedSkills.length
      || !installedHashes || typeof installedHashes !== 'object' || Array.isArray(installedHashes)
      || Object.keys(installedHashes).length !== managedSkills.length
      || !managedSkills.every(name => safeManagedName(name) && Object.hasOwn(installedHashes, name)
        && typeof installedHashes[name] === 'string' && /^[a-f0-9]{64}$/.test(installedHashes[name]))) {
      return { manifest: null, state: 'invalid', notes: ['invalid-managed-contract'] };
    }
    if (value.target && targetName && value.target !== targetName) {
      return { manifest: null, state: 'invalid', notes: [`target-mismatch:${value.target}`] };
    }
    const migrated = schemaVersion === 1;
    return {
      manifest: {
        ...value,
        schemaVersion: MANIFEST_SCHEMA,
        installMode: value.installMode || 'legacy-update',
        managedLegacy: Array.isArray(value.managedLegacy) ? value.managedLegacy : [],
        preservedLegacy: Array.isArray(value.preservedLegacy) ? value.preservedLegacy : [],
      },
      state: migrated ? 'migrated-v1' : 'valid',
      notes: migrated ? ['schema-migrated:1->2'] : [],
    };
  } catch (error) {
    return { manifest: null, state: 'invalid', notes: [`invalid-json:${error.message}`] };
  }
}

function sourceSnapshot(sourceRoot, target) {
  const names = sourceSkillNames(sourceRoot);
  const root = path.join(sourceRoot, 'skills');
  if (!target) return { names, hash: hashTree(root, false, names) };
  // The distribution digest includes root files and legacy directories that are never staged.
  // Derive both copied and normalized bytes from the same source read.
  const managedFiles = crypto.createHash('sha256');
  const skills = new Map(names.map(name => [name, crypto.createHash('sha256')]));
  const hash = hashTree(root, false, names, (rel, bytes) => {
    const slash = rel.indexOf('/');
    if (slash < 0) return;
    const skill = skills.get(rel.slice(0, slash));
    if (!skill) return;
    addFileToHash(managedFiles, rel, bytes);
    const strip = target.stripSkillBom && path.basename(rel) === 'SKILL.md';
    addFileToHash(skill, rel.slice(slash + 1), strip ? withoutUtf8Bom(bytes) : bytes);
  });
  const installedHashes = Object.fromEntries(names.map(name => [name, skills.get(name).digest('hex')]));
  return { names, hash, managedFilesHash: managedFiles.digest('hex'), installedHashes };
}

function loadManifest(skillsRoot, targetName, sourceRoot, snapshot) {
  const loaded = readManifest(skillsRoot, targetName);
  if (!loaded.manifest || !sourceRoot || !fs.existsSync(path.join(sourceRoot, 'skills'))) return loaded;
  // A changed release can add or retire Skills. An identical distribution must
  // own exactly its own directories, even if both manifest lists were edited.
  const { names, hash } = snapshot || sourceSnapshot(sourceRoot);
  if (loaded.manifest.sourceTreeHash !== hash) {
    return { ...loaded, sourceChanged: true };
  }
  const managed = loaded.manifest.managedSkills;
  if (managed.length !== names.length || !names.every(name => managed.includes(name))) {
    return { manifest: null, state: 'invalid', notes: ['invalid-managed-contract'] };
  }
  return loaded;
}

function withoutUtf8Bom(bytes) {
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
}

function removeUtf8BomFromSkillFiles(root) {
  for (const rel of listFiles(root)) {
    if (path.basename(rel) !== 'SKILL.md') continue;
    const file = path.join(root, ...rel.split('/'));
    const bytes = fs.readFileSync(file);
    const normalized = withoutUtf8Bom(bytes);
    if (normalized !== bytes) fs.writeFileSync(file, normalized);
  }
}

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}

function transactionId() {
  return `${timestamp()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
}

function atomicWrite(file, content) {
  const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(temporary, content);
  try {
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function maybeFail(point) {
  if (process.env.DEV_WORKFLOW_SKILLS_FAILPOINT === point) {
    throw new Error(`injected installer failure at ${point}`);
  }
}

function targetPaths(home, targetName) {
  const target = TARGETS[targetName];
  const targetRoot = path.resolve(home, target.dotDir);
  const skillsRoot = path.resolve(targetRoot, 'skills');
  if (targetName === 'agents') {
    for (const directory of [targetRoot, skillsRoot]) {
      try {
        const stat = fs.lstatSync(directory);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new Error('shared install root must be a real directory, not a link or file: ' + directory);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  const relative = path.relative(targetRoot, skillsRoot);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`unsafe skills target for ${targetName}: ${skillsRoot}`);
  }
  return {
    target,
    targetRoot,
    skillsRoot,
    lockPath: path.join(targetRoot, LOCK),
  };
}

function acquireLock(home, targetName) {
  const paths = targetPaths(home, targetName);
  fs.mkdirSync(paths.targetRoot, { recursive: true });
  let handle;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      handle = fs.openSync(paths.lockPath, 'wx');
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const lock = JSON.parse(fs.readFileSync(paths.lockPath, 'utf8'));
        if (Number.isInteger(lock.pid) && lock.pid > 0) {
          try {
            process.kill(lock.pid, 0);
          } catch (processError) {
            stale = processError.code === 'ESRCH';
          }
        }
        // An install takes seconds; a live-looking pid on a lock older than the limit is a reused pid.
        const startedAt = Date.parse(lock.startedAt);
        if (!stale && Number.isFinite(startedAt) && Date.now() - startedAt > LOCK_STALE_MS) stale = true;
      } catch (_error) {
        const ageMs = Date.now() - fs.statSync(paths.lockPath).mtimeMs;
        stale = ageMs > LOCK_STALE_MS;
      }
      if (!stale || attempt > 0) {
        throw new Error(`another installer is active for ${targetName}: ${paths.lockPath}`);
      }
      const stalePath = `${paths.lockPath}.stale-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
      fs.renameSync(paths.lockPath, stalePath);
      fs.rmSync(stalePath, { force: true });
      process.stderr.write(`  [RECOVER] removed stale installer lock for ${targetName}\n`);
    }
  }
  if (handle === undefined) throw new Error(`could not acquire installer lock for ${targetName}`);
  fs.writeFileSync(handle, `${JSON.stringify({
    distribution: DISTRIBUTION,
    target: targetName,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  })}\n`);
  return () => {
    try {
      fs.closeSync(handle);
    } finally {
      fs.rmSync(paths.lockPath, { force: true });
    }
  };
}

function cleanupEmptyParents(start, stop) {
  let current = start;
  const relative = path.relative(stop, current);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return;
  while (fs.existsSync(current)) {
    if (fs.readdirSync(current).length) break;
    fs.rmdirSync(current);
    if (current === stop) break;
    current = path.dirname(current);
  }
}

function sourceSkillNames(sourceRoot) {
  const skills = path.join(sourceRoot, 'skills');
  if (!fs.existsSync(skills)) throw new Error(`source does not contain skills/: ${sourceRoot}`);
  const names = fs.readdirSync(skills, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !LEGACY_NAMES.has(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!names.length || !names.every(safeManagedName)) throw new Error('empty or invalid source Skill list');
  return names;
}

function safeManagedName(name) {
  return typeof name === 'string'
    && /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(name)
    && name !== '.'
    && name !== '..';
}

function sourceVersion(sourceRoot, explicit) {
  if (explicit) return explicit;
  const result = spawnSync('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) return 'archive-main';
  // 未提交的 skills/ 改动会被安装，版本号需标明并非 HEAD 原样内容
  const dirty = spawnSync('git', ['-C', sourceRoot, 'status', '--porcelain', '--', 'skills'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const suffix = dirty.status === 0 && dirty.stdout.trim() ? '+dirty' : '';
  return result.stdout.trim() + suffix;
}

function addPlanItem(plan, name, disposition, reason) {
  const existing = plan.get(name);
  if (!existing || (existing.disposition === 'discard' && disposition === 'backup')) {
    plan.set(name, { name, disposition, reason });
  }
}

function prepareInstallContext(sourceRoot, home, targetName, version) {
  const paths = targetPaths(home, targetName);
  const snapshot = sourceSnapshot(sourceRoot);
  const manifestState = loadManifest(paths.skillsRoot, targetName, sourceRoot, snapshot);
  if (['foreign', 'unsupported', 'invalid'].includes(manifestState.state)) {
    throw new Error(
      `cannot safely replace ${targetName}: ${MANIFEST} is ${manifestState.state}`
      + ` (${manifestState.notes.join(', ')})`,
    );
  }
  const previous = manifestState.manifest;
  const names = snapshot.names;
  const previousHashes = previous ? previous.installedHashes : {};
  const plan = new Map();

  const removedManaged = previous
    ? previous.managedSkills.filter((name) => !names.includes(name))
    : [];
  for (const name of removedManaged) {
    if (fs.existsSync(path.join(paths.skillsRoot, name))) {
      addPlanItem(plan, name, 'backup', 'removed from current distribution');
    }
  }
  for (const legacy of LEGACY_NAMES) {
    if (!fs.existsSync(path.join(paths.skillsRoot, legacy))) continue;
    const previouslyManaged = previous && previous.managedLegacy.includes(legacy);
    addPlanItem(
      plan,
      legacy,
      'backup',
      previouslyManaged ? 'managed legacy cleanup' : 'known legacy cleanup',
    );
  }
  for (const name of names) {
    const destination = path.join(paths.skillsRoot, name);
    if (!fs.existsSync(destination)) continue;
    const currentHash = hashTree(destination);
    if (previousHashes[name] && previousHashes[name] === currentHash) {
      addPlanItem(plan, name, 'discard', 'previous managed install');
    } else {
      addPlanItem(
        plan,
        name,
        'backup',
        previousHashes[name] ? 'locally modified managed skill' : 'pre-manifest skill',
      );
    }
  }

  const id = transactionId();
  return {
    ...paths,
    sourceRoot,
    home,
    targetName,
    version,
    sourceTreeHash: snapshot.hash,
    names,
    plan: [...plan.values()],
    manifestState,
    stageRoot: path.join(home, STAGING_DIR, targetName, id),
    transactionRoot: path.join(home, BACKUP_DIR, targetName, id),
    stagedHashes: Object.create(null),
    moved: [],
    activated: [],
    previousManifestMoved: false,
    manifestWritten: false,
  };
}

function printInstallPlan(context) {
  process.stdout.write(`==> ${context.target.label}: ${context.skillsRoot}\n`);
  if (context.manifestState.state === 'migrated-v1') {
    process.stdout.write('  [MIGRATE] manifest schema 1 -> 2\n');
  }
  for (const item of context.plan) {
    process.stdout.write(
      `  [PLAN] ${item.disposition === 'discard' ? 'REMOVE' : 'BACKUP'}`
      + ` ${item.name} (${item.reason})\n`,
    );
  }
  for (const name of context.names) process.stdout.write(`  [PLAN] INSTALL ${name}\n`);
}

function verifyInstallFiles(context, root) {
  for (const name of context.names) {
    const skill = path.join(root, name);
    if (!fs.lstatSync(skill).isDirectory() || hashTree(skill, true) !== context.stagedHashes[name]) {
      throw new Error('installed Skill differs from source: ' + skill);
    }
  }
}

function stageInstall(context) {
  const stagedSkills = path.join(context.stageRoot, 'skills');
  fs.mkdirSync(stagedSkills, { recursive: true });
  for (const name of context.names) {
    const source = path.join(context.sourceRoot, 'skills', name);
    fs.cpSync(source, path.join(stagedSkills, name), { recursive: true });
    maybeFail(`stage:${context.targetName}:${name}`);
  }
  // A source file can change and revert during cpSync. Capture the copied bytes before stripping BOMs.
  const copiedHash = hashTree(stagedSkills);
  if (context.target.stripSkillBom) removeUtf8BomFromSkillFiles(stagedSkills);
  const current = sourceSnapshot(context.sourceRoot, context.target);
  if (current.hash !== context.sourceTreeHash || current.names.join('/') !== context.names.join('/')
      || copiedHash !== current.managedFilesHash) {
    throw new Error('source changed during staging; retry installation');
  }
  context.stagedHashes = current.installedHashes;
  verifyInstallFiles(context, stagedSkills);
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA,
    distribution: DISTRIBUTION,
    target: context.targetName,
    sourceVersion: context.version,
    sourceTreeHash: context.sourceTreeHash,
    installedAt: new Date().toISOString(),
    installMode: 'clean-replace',
    managedSkills: context.names,
    installedHashes: context.stagedHashes,
    managedLegacy: [],
    preservedLegacy: [],
  };
  atomicWrite(
    path.join(context.stageRoot, MANIFEST),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  process.stdout.write(`  [STAGED] ${context.names.length} Skill directories\n`);
}

function activateInstall(context) {
  fs.mkdirSync(context.skillsRoot, { recursive: true });
  fs.mkdirSync(context.transactionRoot, { recursive: true });
  for (const item of context.plan) {
    const active = path.join(context.skillsRoot, item.name);
    if (!fs.existsSync(active)) throw new Error(`planned Skill disappeared before activation: ${active}`);
    const held = path.join(context.transactionRoot, item.name);
    fs.renameSync(active, held);
    context.moved.push({ ...item, active, held });
  }

  const activeManifest = path.join(context.skillsRoot, MANIFEST);
  if (context.manifestState.manifest || fs.existsSync(activeManifest)) {
    fs.renameSync(activeManifest, path.join(context.transactionRoot, MANIFEST));
    context.previousManifestMoved = true;
  }

  for (const name of context.names) {
    const staged = path.join(context.stageRoot, 'skills', name);
    const active = path.join(context.skillsRoot, name);
    fs.renameSync(staged, active);
    context.activated.push({ name, active });
    maybeFail(`activate:${context.targetName}:${name}`);
  }
  maybeFail(`manifest:${context.targetName}`);
  verifyInstallFiles(context, context.skillsRoot);
  fs.renameSync(path.join(context.stageRoot, MANIFEST), activeManifest);
  context.manifestWritten = true;
}

function rollbackInstall(context) {
  const errors = [];
  const attempt = (operation) => {
    try {
      operation();
    } catch (error) {
      errors.push(error.message);
    }
  };
  if (context.manifestWritten) {
    attempt(() => fs.rmSync(path.join(context.skillsRoot, MANIFEST), { force: true }));
  }
  // A user can save into a just-activated directory during install or restore.
  // Keep those edits in a separate, restorable snapshot.
  const activatedRoot = context.transactionRoot + '-activation';
  for (const item of [...context.activated].reverse()) {
    attempt(() => {
      fs.mkdirSync(activatedRoot, { recursive: true });
      const held = path.join(activatedRoot, item.name);
      fs.renameSync(item.active, held);
      const reason = backupReason(held, context.stagedHashes[item.name]);
      if (reason) process.stdout.write(`  [BACKUP] ${item.name} (${reason}) -> ${held.replace(/\\/g, '/')}\n`);
      else fs.rmSync(held, { recursive: true, force: true });
    });
  }
  attempt(() => cleanupEmptyParents(activatedRoot, path.dirname(activatedRoot)));
  for (const item of [...context.moved].reverse()) {
    attempt(() => fs.renameSync(item.held, item.active));
  }
  if (context.previousManifestMoved) {
    attempt(() => fs.renameSync(
      path.join(context.transactionRoot, MANIFEST),
      path.join(context.skillsRoot, MANIFEST),
    ));
  }
  attempt(() => fs.rmSync(context.stageRoot, { recursive: true, force: true }));
  attempt(() => cleanupEmptyParents(
    path.dirname(context.stageRoot),
    path.join(context.home, STAGING_DIR),
  ));
  // An unsuccessful restore may leave the only copy of a Skill or manifest here.
  if (errors.length) {
    throw new Error('rollback incomplete for ' + context.targetName + ': ' + errors.join('; ')
      + '; recovery files retained at ' + context.transactionRoot);
  }
  attempt(() => cleanupEmptyParents(
    context.transactionRoot,
    path.join(context.home, BACKUP_DIR, context.targetName),
  ));
  if (errors.length) throw new Error(`rollback incomplete for ${context.targetName}: ${errors.join('; ')}`);
  process.stdout.write(`  [ROLLBACK] ${context.targetName} restored previous installation\n`);
}

function backupReason(held, expectedHash) {
  // Saves during staging can invalidate the plan. Verify the moved copy just before deleting it.
  try {
    if (fs.lstatSync(held).isDirectory() && hashTree(held, true) === expectedHash) return null;
    return 'modified during installation';
  } catch (error) {
    return 'could not verify previous installation: ' + error.message;
  }
}

function finalizeInstall(context) {
  const cleanup = (operation, label) => {
    try {
      operation();
    } catch (error) {
      process.stderr.write(`  [WARN] ${label}: ${error.message}\n`);
    }
  };
  if (context.previousManifestMoved) {
    cleanup(
      () => fs.rmSync(path.join(context.transactionRoot, MANIFEST), { force: true }),
      `could not remove previous manifest backup for ${context.targetName}`,
    );
  }
  for (const item of context.moved) {
    const reason = item.disposition === 'backup' ? item.reason
      : backupReason(item.held, context.manifestState.manifest.installedHashes[item.name]);
    if (reason === null) {
      cleanup(
        () => fs.rmSync(item.held, { recursive: true, force: true }),
        `could not remove replaced managed Skill ${item.name}`,
      );
      process.stdout.write(`  [CLEAN] ${item.name} (${item.reason})\n`);
    } else {
      process.stdout.write(
        `  [BACKUP] ${item.name} (${reason}) -> ${item.held.replace(/\\/g, '/')}\n`,
      );
    }
  }
  cleanup(
    () => fs.rmSync(context.stageRoot, { recursive: true, force: true }),
    `could not remove staging directory for ${context.targetName}`,
  );
  cleanup(
    () => cleanupEmptyParents(path.dirname(context.stageRoot), path.join(context.home, STAGING_DIR)),
    `could not clean empty staging parents for ${context.targetName}`,
  );
  cleanup(
    () => cleanupEmptyParents(context.transactionRoot, path.join(context.home, BACKUP_DIR, context.targetName)),
    `could not clean empty backup parents for ${context.targetName}`,
  );
  for (const name of context.names) process.stdout.write(`  [OK] ${name}\n`);
  process.stdout.write(`  [MANIFEST] ${MANIFEST} (schema ${MANIFEST_SCHEMA})\n\n`);
}

function installTargets(sourceRoot, home, targetNames, version, dryRun) {
  let contexts = [];
  const releases = [];
  try {
    if (!dryRun) {
      for (const targetName of targetNames) releases.push(acquireLock(home, targetName));
    }
    contexts = targetNames.map(targetName => prepareInstallContext(sourceRoot, home, targetName, version));
    for (const context of contexts) printInstallPlan(context);
    if (dryRun) {
      process.stdout.write('Dry run complete. No files were changed.\n');
      return;
    }
    for (const context of contexts) stageInstall(context);
    for (const context of contexts) activateInstall(context);
    for (const context of contexts) finalizeInstall(context);
  } catch (error) {
    const rollbackErrors = [];
    for (const context of [...contexts].reverse()) {
      if (!context.moved.length && !context.activated.length && !context.previousManifestMoved && !context.manifestWritten) {
        fs.rmSync(context.stageRoot, { recursive: true, force: true });
        cleanupEmptyParents(path.dirname(context.stageRoot), path.join(context.home, STAGING_DIR));
        continue;
      }
      try {
        rollbackInstall(context);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError.message);
      }
    }
    if (rollbackErrors.length) {
      throw new Error(`${error.message}; ${rollbackErrors.join('; ')}`);
    }
    throw error;
  } finally {
    for (const release of releases.reverse()) release();
  }
}

function backupSnapshots(home, targetName) {
  const root = path.join(home, BACKUP_DIR, targetName);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const directory = path.join(root, entry.name);
      const skills = fs.readdirSync(directory, { withFileTypes: true })
        .filter((child) => child.isDirectory() && safeManagedName(child.name))
        .map((child) => child.name)
        .sort();
      return { id: entry.name, directory, skills, mtimeMs: fs.statSync(directory).mtimeMs };
    })
    .filter((snapshot) => snapshot.skills.length)
    .sort((left, right) => right.mtimeMs - left.mtimeMs || right.id.localeCompare(left.id));
}

function listBackups(home, targetNames) {
  let count = 0;
  for (const targetName of targetNames) {
    for (const snapshot of backupSnapshots(home, targetName)) {
      process.stdout.write(
        `BACKUP\t${targetName}\t${snapshot.id}\t${snapshot.skills.join(',')}`
        + `\t${snapshot.directory.replace(/\\/g, '/')}\n`,
      );
      count += 1;
    }
  }
  if (!count) process.stdout.write('No managed backup snapshots found.\n');
}

function parseKeep(value) {
  if (value === undefined) throw new Error('--keep <count> is required');
  if (!/^\d+$/.test(String(value))) throw new Error(`invalid --keep count: ${value}`);
  const count = Number(value);
  if (!Number.isSafeInteger(count)) throw new Error(`invalid --keep count: ${value}`);
  return count;
}

function pruneBackups(home, targetNames, keep, dryRun) {
  const releases = [];
  try {
    if (!dryRun) {
      for (const targetName of targetNames) releases.push(acquireLock(home, targetName));
    }
    for (const targetName of targetNames) {
      const snapshots = backupSnapshots(home, targetName);
      for (const snapshot of snapshots.slice(keep)) {
        process.stdout.write(
          `  [${dryRun ? 'PLAN' : 'PRUNE'}] ${targetName}/${snapshot.id}`
          + ` (${snapshot.skills.join(', ')})\n`,
        );
        if (!dryRun) fs.rmSync(snapshot.directory, { recursive: true, force: true });
      }
    }
  } finally {
    for (const release of releases.reverse()) release();
  }
  if (dryRun) process.stdout.write('Dry run complete. No backup snapshots were removed.\n');
}

function selectRestoreSnapshot(home, targetName, backupId) {
  if (!backupId || !safeManagedName(backupId)) {
    throw new Error('restore requires --backup <snapshot-id> from the backups command');
  }
  const snapshot = backupSnapshots(home, targetName).find((item) => item.id === backupId);
  if (!snapshot) throw new Error(`backup snapshot not found for ${targetName}: ${backupId}`);
  return snapshot;
}

function restoreBackup(home, targetName, backupId, skillName, dryRun) {
  if (skillName && !safeManagedName(skillName)) throw new Error(`invalid Skill name: ${skillName}`);
  const paths = targetPaths(home, targetName);
  const snapshot = selectRestoreSnapshot(home, targetName, backupId);
  const names = skillName ? snapshot.skills.filter((name) => name === skillName) : snapshot.skills;
  if (!names.length) {
    throw new Error(`backup snapshot ${backupId} does not contain ${skillName || 'any Skill'}`);
  }
  process.stdout.write(`==> Restore ${targetName} backup ${backupId}\n`);
  for (const name of names) {
    const action = fs.existsSync(path.join(paths.skillsRoot, name)) ? 'BACKUP+RESTORE' : 'RESTORE';
    process.stdout.write(`  [PLAN] ${action} ${name}\n`);
  }
  if (dryRun) {
    process.stdout.write('Dry run complete. No files were changed.\n');
    return;
  }

  const release = acquireLock(home, targetName);
  const id = transactionId();
  const stageRoot = path.join(home, STAGING_DIR, targetName, `${id}-restore`);
  const displacedRoot = path.join(home, BACKUP_DIR, targetName, `${id}-restore`);
  const activated = [];
  const displaced = [];
  const stagedHashes = Object.create(null);
  try {
    fs.mkdirSync(stageRoot, { recursive: true });
    for (const name of names) {
      const staged = path.join(stageRoot, name);
      fs.cpSync(path.join(snapshot.directory, name), staged, { recursive: true });
      stagedHashes[name] = hashTree(staged);
      maybeFail(`restore-stage:${targetName}:${name}`);
    }
    fs.mkdirSync(paths.skillsRoot, { recursive: true });
    fs.mkdirSync(displacedRoot, { recursive: true });
    for (const name of names) {
      const active = path.join(paths.skillsRoot, name);
      if (!fs.existsSync(active)) continue;
      const held = path.join(displacedRoot, name);
      fs.renameSync(active, held);
      displaced.push({ active, held, name });
    }
    for (const name of names) {
      const active = path.join(paths.skillsRoot, name);
      fs.renameSync(path.join(stageRoot, name), active);
      activated.push({ active, name });
      maybeFail(`restore-activate:${targetName}:${name}`);
    }
    fs.rmSync(stageRoot, { recursive: true, force: true });
    cleanupEmptyParents(path.dirname(stageRoot), path.join(home, STAGING_DIR, targetName));
    cleanupEmptyParents(path.dirname(displacedRoot), path.join(home, BACKUP_DIR, targetName));
  } catch (error) {
    try {
      rollbackInstall({
        home, targetName, stageRoot, transactionRoot: displacedRoot,
        activated, moved: displaced, stagedHashes,
      });
    } catch (rollbackError) {
      throw new Error(error.message + '; ' + rollbackError.message);
    }
    throw error;
  } finally {
    release();
  }
  for (const name of names) process.stdout.write(`  [RESTORED] ${name}\n`);
  if (displaced.length) {
    process.stdout.write(`  [BACKUP] replaced current Skills -> ${displacedRoot.replace(/\\/g, '/')}\n`);
  }
  process.stdout.write('Restore complete. Run status; restored Skills are expected to report DRIFT.\n');
}

function inspectManifest(sourceRoot, skillsRoot, targetName) {
  const loaded = loadManifest(skillsRoot, targetName, sourceRoot);
  const manifest = loaded.manifest;
  if (!manifest && loaded.state === 'missing') {
    return { state: 'UNMANAGED', version: '-', notes: [] };
  }
  if (!manifest) {
    return { state: 'DRIFT', version: '-', notes: loaded.notes };
  }
  let state = loaded.state === 'migrated-v1' ? 'OUTDATED' : 'CURRENT';
  const notes = [...loaded.notes];
  const managedSkills = manifest.managedSkills;
  const installedHashes = manifest.installedHashes;
  for (const name of managedSkills) {
    if (!safeManagedName(name)) {
      state = 'DRIFT';
      notes.push('invalid-managed-name');
      continue;
    }
    const installed = path.join(skillsRoot, name);
    if (!fs.existsSync(installed)) {
      state = 'DRIFT';
      notes.push(`missing:${name}`);
    } else if (installedHashes[name] !== hashTree(installed)) {
      state = 'DRIFT';
      notes.push(`modified:${name}`);
    }
  }
  if (loaded.sourceChanged) {
    if (state === 'CURRENT') state = 'OUTDATED';
    notes.push('source-tree-changed');
  }
  // A branch name such as "main" says nothing about which commit was installed; the tree hash prefix does.
  const treeTag = manifest.sourceTreeHash ? `#${String(manifest.sourceTreeHash).slice(0, 8)}` : '';
  return { state, version: manifest.sourceVersion ? manifest.sourceVersion + treeTag : '-', notes };
}

function statusTarget(sourceRoot, home, targetName) {
  const target = TARGETS[targetName];
  const skillsRoot = path.resolve(home, target.dotDir, 'skills');
  const result = inspectManifest(sourceRoot, skillsRoot, targetName);
  if (result.state === 'UNMANAGED') {
    process.stdout.write(`${targetName}\tUNMANAGED\t${skillsRoot}\n`);
    return false;
  }
  process.stdout.write(`${targetName}\t${result.state}\t${result.version}\t${result.notes.join(',') || '-'}\n`);
  return result.state === 'CURRENT';
}

function doctor(sourceRoot, home, targets) {
  const skillOwners = new Map();
  const managed = new Set(sourceSkillNames(sourceRoot));
  const orderedTargets = Object.keys(TARGETS).filter((targetName) => targets.includes(targetName));
  for (const targetName of orderedTargets) {
    const target = TARGETS[targetName];
    const skillsRoot = path.resolve(home, target.dotDir, 'skills');
    const rootState = fs.existsSync(skillsRoot) && fs.statSync(skillsRoot).isDirectory() ? 'PRESENT' : 'MISSING';
    const manifest = inspectManifest(sourceRoot, skillsRoot, targetName);
    process.stdout.write(`ROOT\t${targetName}\t${rootState}\t${skillsRoot.replace(/\\/g, '/')}\n`);
    process.stdout.write(`MANIFEST\t${targetName}\t${manifest.state}\t${manifest.version}\t${manifest.notes.join(',') || '-'}\n`);
    if (rootState === 'MISSING') continue;
    if (targetName !== 'agents') process.stdout.write('LEGACY_ROOT\t' + targetName + '\tREAD_ONLY\n');
    const entries = fs.readdirSync(skillsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const name = entry.name;
      if (name === '.yan-backups' || !(entry.isDirectory() || (entry.isSymbolicLink() && managed.has(name)))) continue;
      if (LEGACY_NAMES.has(name)) process.stdout.write('LEGACY\t' + targetName + '\t' + name + '\tPRESENT\n');
      const dir = path.join(skillsRoot, name);
      let real;
      try {
        real = fs.realpathSync.native(dir);
        if (!fs.statSync(real).isDirectory()) throw new Error('not a directory');
      } catch {
        process.stdout.write('UNRESOLVED\t' + targetName + '\t' + name + '\n');
        continue;
      }
      if (managed.has(name) && name !== '_shared') {
        const resource = path.join('_shared', 'scripts', 'workflow-fs.js');
        const sibling = path.join(path.dirname(real), resource);
        const visible = path.join(skillsRoot, resource);
        if (!fs.existsSync(sibling)) process.stdout.write('MISSING_SHARED\t' + targetName + '\t' + name + '\n');
        else if (!fs.existsSync(visible) || fs.realpathSync.native(visible) !== fs.realpathSync.native(sibling)) {
          process.stdout.write('USE_REALPATH\t' + targetName + '\t' + name + '\n');
        }
      }
      if (!skillOwners.has(name)) skillOwners.set(name, []);
      const owners = skillOwners.get(name);
      const alias = owners.find(o => o.real === real);
      if (alias) process.stdout.write('ALIAS\t' + targetName + '\t' + name + '\t' + alias.target + '\n');
      else owners.push({ target: targetName, real });
    }
  }
  for (const [name, owners] of [...skillOwners.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
    if (owners.length < 2) continue;
    const targetsText = owners.map((owner) => owner.target).join(',');
    process.stdout.write('DUPLICATE\t' + name + '\t' + targetsText + '\n');
    if (managed.has(name)) {
      try {
        const copies = new Set(owners.map(o => hashTree(o.real, true)));
        process.stdout.write((copies.size === 1 ? 'IDENTICAL' : 'DIVERGED') + '\t' + name + '\n');
      } catch {
        process.stdout.write('UNVERIFIED\t' + name + '\n');
      }
    }
  }
}

const options = parseArgs(process.argv.slice(2));
const commands = ['install', 'status', 'doctor', 'backups', 'restore', 'backup-prune'];
if (!commands.includes(options.command)) {
  fail(
    'usage: install-core.js <install|status|doctor|backups|restore|backup-prune>'
    + ' --home <home> [--source <repo-root>] [--targets ...] [--dry-run]'
    + ' [--backup <snapshot-id>] [--skill <name>] [--keep <count>]',
  );
}
const homeInput = options.home || process.env.USERPROFILE || process.env.HOME;
if (!homeInput) fail('home directory is required');
const home = path.resolve(homeInput);
const targets = validateTargets(options.targets, options.command);

try {
  if (options.command === 'install') {
    if (!options.source) throw new Error('--source is required for install');
    if (options.migrateLegacy) {
      process.stderr.write(
        '[DEPRECATED] --migrate-legacy is no longer required; every install performs clean replacement.\n',
      );
    }
    const sourceRoot = path.resolve(options.source);
    const version = sourceVersion(sourceRoot, options.version);
    installTargets(sourceRoot, home, targets, version, Boolean(options.dryRun));
    if (!options.dryRun) {
      process.stdout.write('Done. Open a new host session if the current one does not refresh its skill catalog.\n');
    }
  } else if (options.command === 'status') {
    const sourceRoot = options.source ? path.resolve(options.source) : null;
    let current = true;
    for (const target of targets) current = statusTarget(sourceRoot, home, target) && current;
    process.exitCode = current ? 0 : 2;
  } else if (options.command === 'doctor') {
    doctor(options.source ? path.resolve(options.source) : null, home, targets);
  } else if (options.command === 'backups') {
    listBackups(home, targets);
  } else if (options.command === 'backup-prune') {
    pruneBackups(home, targets, parseKeep(options.keep), Boolean(options.dryRun));
  } else {
    if (targets.length !== 1) throw new Error('restore requires exactly one target');
    restoreBackup(home, targets[0], options.backup, options.skill, Boolean(options.dryRun));
  }
} catch (error) {
  fail(error.message);
}
