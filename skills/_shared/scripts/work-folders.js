#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const BASE = 'docs/work';
const START = '<!-- workflow-index:start -->';
const END = '<!-- workflow-index:end -->';
const META = /<!-- workflow-index:data ([A-Za-z0-9+/=]+) -->/;
const relative = (from, to) => path.relative(from, to).split(path.sep).join('/');
const keyOf = value => value.normalize('NFC').trim().toLowerCase();
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const plain = value => value.replace(/[\r\n]+/g, ' ').trim();
const markdown = value => plain(value).replace(/[\\`*_{}\[\]()#+.!<>|~-]/g, '\\$&');
const url = value => value.split('/').map(part =>
  encodeURIComponent(part).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16))).join('/');

function stat(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function pathParts(value) {
  const parts = value.replace(/\\/g, '/').split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[<>:"|?*\x00-\x1f]|[ .]$/.test(part)
    || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error('WORK_INVALID_PATH: ' + value);
  }
  return parts;
}

function local(root, value, { historicalSource = false } = {}) {
  let file = root;
  const parts = pathParts(value);
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    const info = stat(file);
    if (!info) {
      if (historicalSource) return null;
      const parent = fs.realpathSync.native(path.dirname(file));
      return path.join(parent, ...parts.slice(index));
    }
    if (info.isSymbolicLink() || (index < parts.length - 1 && !info.isDirectory())) {
      if (historicalSource) return null;
      throw new Error('WORK_UNSAFE_PATH: ' + value);
    }
  }
  // Resolve spelling only after checking every existing component for links.
  // Lowercasing here would conflate distinct files on case-sensitive volumes.
  return fs.realpathSync.native(file);
}

function readIndex(root, dir) {
  const file = local(root, dir + '/README.md');
  const info = stat(file);
  if (!info) return null;
  if (!info.isFile()) throw new Error('WORK_INDEX_NOT_FILE: ' + dir);
  const content = fs.readFileSync(file, 'utf8');
  const start = content.indexOf(START);
  const end = content.indexOf(END);
  if (start < 0 && end < 0) return null;
  if (start < 0 || end <= start || content.indexOf(START, start + START.length) >= 0
    || content.indexOf(END, end + END.length) >= 0) throw new Error('WORK_INDEX_MARKERS_INVALID: ' + dir);
  const encoded = content.slice(start, end).match(META);
  if (!encoded) throw new Error('WORK_INDEX_DATA_MISSING: ' + dir);
  const data = JSON.parse(Buffer.from(encoded[1], 'base64').toString('utf8'));
  if (data.version !== 1 || typeof data.title !== 'string' || typeof data.issue !== 'string'
    || !Array.isArray(data.aliases) || !Array.isArray(data.artifacts)) throw new Error('WORK_INDEX_DATA_INVALID: ' + dir);
  return { dir, content, data, start, end: end + END.length, file, revision: hash(content) };
}

function listWork(root) {
  const base = local(root, BASE);
  if (!stat(base)) return [];
  return fs.readdirSync(base, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => readIndex(root, relative(root, base) + '/' + entry.name)).filter(Boolean);
}

function resolveWork(root, input) {
  const { issue = '', title = '', newWork = false, workDir = '' } = input;
  if (!Array.isArray(input.sources || [])) throw new Error('WORK_INVALID_SOURCES');
  const sources = (input.sources || []).map(source => {
    const file = local(root, source);
    if (!stat(file)?.isFile()) throw new Error('WORK_SOURCE_MISSING: ' + source);
    return relative(root, file);
  });
  if (workDir && !/^docs\/work\/[^/]+$/i.test(workDir.replace(/\\/g, '/'))) throw new Error('WORK_INVALID_DIRECTORY: ' + workDir);
  const requested = workDir && relative(root, local(root, workDir));
  const records = listWork(root);
  if (requested && !records.some(record => record.dir === requested)) throw new Error('WORK_INDEX_NOT_MANAGED: ' + requested);
  // Older indexes may use an alias of an external file. Resolve each distinct
  // path once, leaving in-folder artifacts to the directory match below.
  const external = new Map();
  const workPrefix = relative(root, local(root, BASE)) + '/';
  const groups = sources.map(source => {
    const owner = records.find(record => source.startsWith(record.dir + '/'));
    if (owner) return [owner.dir];
    if (source.startsWith(workPrefix) && source.slice(workPrefix.length).includes('/')) {
      throw new Error('WORK_INDEX_NOT_MANAGED: ' + source.split('/').slice(0, 3).join('/'));
    }
    return records.filter(record => record.data.artifacts.some(({ path: stored }) => {
      if (stored.startsWith(record.dir + '/')) return false;
      if (!external.has(stored)) {
        const file = local(root, stored, { historicalSource: true });
        external.set(stored, file && relative(root, file));
      }
      return external.get(stored) === source;
    })).map(record => record.dir);
  });
  if (requested) groups.push([requested]);
  if (issue) groups.push(records.filter(record => record.data.issue && keyOf(record.data.issue) === keyOf(issue))
    .map(record => record.dir));
  const evidence = groups.filter(matches => matches.length > 0);
  const matches = evidence.length ? evidence[0].filter(dir => evidence.every(group => group.includes(dir))) : [];
  if (matches.length === 1) {
    const record = records.find(item => item.dir === matches[0]);
    if (issue && record.data.issue && keyOf(record.data.issue) !== keyOf(issue)) {
      return { status: 'ambiguous', candidates: matches, reason: 'issue-conflict' };
    }
    return { status: 'found', workDir: record.dir, index: record.dir + '/README.md',
      revision: record.revision, issue: record.data.issue, title: record.data.title, reason: 'source-or-issue' };
  }
  if (evidence.length) return { status: 'ambiguous', candidates: [...new Set(evidence.flat())].sort(), reason: 'conflicting-sources' };
  const candidates = records.filter(record => title && [record.data.title, ...record.data.aliases]
    .some(name => keyOf(name) === keyOf(title))).map(record => record.dir).sort();
  if (newWork === true && title.trim() && (issue || candidates.length === 0 || input.distinct === true)) {
    return { status: 'new', candidates };
  }
  return { status: candidates.length > 1 ? 'ambiguous' : 'blocked', candidates, reason: 'work-identity-required' };
}

function namePart(value) {
  const name = Array.from(plain(value).normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-').replace(/^[.-]+|[. -]+$/g, '')).slice(0, 44).join('').replace(/[. -]+$/g, '');
  return name || 'work';
}

function render(data, prefix = '') {
  const metadata = Buffer.from(JSON.stringify(data)).toString('base64');
  // Older indexes have an unmanaged heading. Keep it and show current identity below.
  const heading = (/^#\s/m.test(prefix) ? '当前标题　' : '# ') + markdown(data.title);
  const identity = [heading, ...(data.issue ? ['', '工单　' + markdown(data.issue)] : [])];
  const notes = [data.status, data.next && '下一步　' + data.next].filter(Boolean).map(markdown);
  const rows = data.artifacts.map(item => `- [${markdown(item.label)}](${url(item.link)})${item.note ? ' · ' + markdown(item.note) : ''}`);
  return [START, `<!-- workflow-index:data ${metadata} -->`, '', ...identity, '', '## 当前进展', '', ...notes,
    '', '## 材料', '', ...rows, '', END].join('\n');
}

function withLock(root, action) {
  const base = local(root, BASE);
  fs.mkdirSync(base, { recursive: true });
  const lock = path.join(base, '.workflow.lock');
  let descriptor;
  try {
    descriptor = fs.openSync(lock, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('WORK_LOCKED: ' + lock);
    throw error;
  }
  try {
    fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid, host: require('node:os').hostname() }));
    return action();
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
}

function createFolder(root, input, today) {
  const slug = namePart(input.issue || today) + '-' + namePart(input.title);
  const used = new Set(fs.readdirSync(local(root, BASE)).map(keyOf));
  let name = slug;
  for (let suffix = 2; used.has(keyOf(name)); suffix++) name = slug + '-' + suffix;
  const dir = BASE + '/' + name;
  const directory = local(root, dir);
  fs.mkdirSync(directory);
  const data = { version: 1, title: plain(input.title), issue: plain(input.issue || ''), aliases: [],
    status: '', next: '', artifacts: [] };
  try {
    fs.writeFileSync(path.join(directory, 'README.md'), render(data) + '\n', { flag: 'wx' });
  } catch (error) {
    try { fs.rmdirSync(directory); } catch { /* Keep any file that was written. */ }
    throw error;
  }
  return { ...resolveWork(root, { workDir: dir }), reason: 'created' };
}

function prepareWork(root, input, today) {
  const target = input.target && input.target.replace(/\\/g, '/');
  if (target) {
    // Check the relative path before allocating a directory.
    pathParts(target);
    if (keyOf(target) === 'readme.md') throw new Error('WORK_INDEX_IS_MANAGED');
  }
  const initial = resolveWork(root, input);
  if (!['found', 'new'].includes(initial.status)) return initial;
  return withLock(root, () => {
    const current = resolveWork(root, input);
    const found = current.status === 'new' ? createFolder(root, input, today) : current;
    return prepareTarget(root, found, target);
  });
}

function prepareTarget(root, found, target) {
  if (!target || found.status !== 'found') return found;
  const targetPath = found.workDir + '/' + target;
  const file = local(root, targetPath);
  const info = stat(file);
  if (info) {
    if (!info.isFile()) throw new Error('WORK_TARGET_NOT_FILE: ' + targetPath);
    fs.accessSync(file, fs.constants.R_OK);
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  return { ...found, target: relative(root, file), fileState: info ? 'EXISTS_READABLE' : 'MISSING' };
}

function updateIndex(root, input) {
  if (!input.workDir || !input.revision) throw new Error('WORK_INDEX_TARGET_REQUIRED');
  const found = resolveWork(root, { workDir: input.workDir, issue: input.issue });
  if (found.status !== 'found') return found;
  return withLock(root, () => {
    const check = resolveWork(root, { workDir: found.workDir, issue: input.issue });
    if (check.status !== 'found') return check;
    const record = readIndex(root, found.workDir);
    if (record.revision !== input.revision) return { status: 'conflict', workDir: record.dir, revision: record.revision };
    const data = record.data;
    if (input.issue) data.issue = plain(input.issue);
    if (input.title && plain(input.title) !== data.title) {
      if (!data.aliases.includes(data.title)) data.aliases.push(data.title);
      data.title = plain(input.title);
    }
    for (const field of ['status', 'next']) {
      if (Object.hasOwn(input, field)) data[field] = plain(input[field]);
    }
    // Removing an exact index entry never needs to traverse its former location.
    // Other spellings must still resolve safely on the actual filesystem.
    const removals = new Set((input.remove || []).map(value => pathParts(value).join('/')));
    const recorded = new Set(data.artifacts.map(item => item.path));
    const artifacts = new Map();
    for (const item of data.artifacts) {
      if (removals.has(item.path)) continue;
      const target = local(root, item.path);
      const artifactPath = relative(root, target);
      artifacts.set(artifactPath, { ...item, path: artifactPath, link: relative(path.dirname(record.file), target) });
    }
    for (const removal of removals) {
      if (!recorded.has(removal)) artifacts.delete(relative(root, local(root, removal)));
    }
    for (const item of input.artifacts || []) {
      const target = local(root, item.path);
      if (!stat(target)?.isFile() || target === record.file) throw new Error('WORK_ARTIFACT_INVALID: ' + item.path);
      fs.accessSync(target, fs.constants.R_OK);
      const artifactPath = relative(root, target);
      const previous = artifacts.get(artifactPath);
      artifacts.set(artifactPath, { path: artifactPath, label: plain(item.label || previous?.label || path.basename(target)),
        link: relative(path.dirname(record.file), target), note: plain(item.note ?? previous?.note ?? '') });
    }
    data.artifacts = [...artifacts.values()].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    const missing = data.artifacts.filter(item => !stat(local(root, item.path))?.isFile()).map(item => item.path);
    const prefix = record.content.slice(0, record.start);
    const content = prefix + render(data, prefix) + record.content.slice(record.end);
    if (content !== record.content) {
      const temp = path.join(path.dirname(record.file), '.index-' + crypto.randomUUID() + '.tmp');
      try {
        fs.writeFileSync(temp, content, { flag: 'wx' });
        if (hash(fs.readFileSync(record.file, 'utf8')) !== record.revision) {
          return { status: 'conflict', workDir: record.dir, revision: hash(fs.readFileSync(record.file, 'utf8')) };
        }
        fs.renameSync(temp, record.file);
      } finally {
        if (stat(temp)) fs.unlinkSync(temp);
      }
    }
    return { status: 'updated', index: record.dir + '/README.md', revision: hash(content),
      artifacts: data.artifacts.map(item => item.path), missing };
  });
}

function run(command, args, today) {
  if (args.length !== 2) throw new Error('usage: ' + command + ' <project-root> <input.json|->');
  const root = fs.realpathSync.native(args[0]);
  const input = JSON.parse(fs.readFileSync(args[1] === '-' ? 0 : args[1], 'utf8').replace(/^\uFEFF/, ''));
  if (command === 'resolve-work') return resolveWork(root, input);
  if (command === 'prepare-work') return prepareWork(root, input, today);
  return updateIndex(root, input);
}

// A visible link and its stored path must agree for a successor to find the artifact.
function indexedArtifacts(root, dir) {
  root = fs.realpathSync.native(root);
  const record = readIndex(root, dir);
  if (!record) throw new Error('WORK_INDEX_NOT_MANAGED');
  const body = record.content.slice(record.start, record.end);
  const linked = require('./doc-check').linkedFiles(record.file, body);
  return record.data.artifacts.filter(item => {
    const target = path.join(root, item.path);
    return item.link === relative(path.dirname(record.file), target) && linked.has(target);
  }).map(item => item.path);
}

module.exports = { run, indexedArtifacts };
