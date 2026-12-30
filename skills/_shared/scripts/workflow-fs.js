#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

function fail(message) {
  process.stderr.write(`ERROR: ${message}\n`);
  process.exit(1);
}

function todayLocal() {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function findVcs(start) {
  let current = path.resolve(start || process.cwd());
  // A planned directory may be missing below a junction into a different checkout.
  // A dangling junction itself exists, so realpath must fail instead of escaping to its parent.
  while (!fs.lstatSync(current, { throwIfNoEntry: false })) {
    const parent = path.dirname(current);
    if (current === parent) throw new Error('cannot resolve VCS owner: ' + current);
    current = parent;
  }
  current = fs.realpathSync.native(current);
  if (!fs.statSync(current).isDirectory()) throw new Error('expected a directory: ' + current);
  while (true) {
    for (const type of ['git', 'svn']) {
      const marker = path.join(current, '.' + type);
      const info = fs.lstatSync(marker, { throwIfNoEntry: false });
      if (!info) continue;
      if (info.isSymbolicLink()) fs.statSync(marker);
      return { type, root: current };
    }
    const parent = path.dirname(current);
    if (parent === current) return { type: 'none', root: path.resolve(start || process.cwd()) };
    current = parent;
  }
}

function skillRoots() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return [
    path.resolve(fs.realpathSync.native(__dirname), '..', '..'),
    process.env.DEV_WORKFLOW_SKILLS_ROOT,
    home && path.join(home, '.agents', 'skills'),
    home && path.join(home, '.claude', 'skills'),
    home && path.join(home, '.cursor', 'skills'),
    home && path.join(home, '.codex', 'skills'),
  ].filter(Boolean);
}

const LOOKUP_USAGE = 'lookup-delivery <changes.js> [--id <deliveryId>] [--path <docPath>]';
function lookupDelivery([file, ...args]) {
  if (!file || !args.length || args.length % 2) fail(LOOKUP_USAGE);
  const entry = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i] === '--id' ? 'deliveryId' : args[i] === '--path' ? 'sourceDocPath' : null;
    if (!key || key in entry || !args[i + 1].trim()) fail(LOOKUP_USAGE);
    entry[key] = args[i + 1];
  }
  // Parse only the JSON array emitted by the board writer, never run project code.
  let raw;
  try {
    if (!fs.lstatSync(file).isFile()) fail('BOARD_CATALOG_INVALID: expected a regular catalog file');
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'missing' };
    throw error;
  }
  let data = raw.replace(/^\uFEFF/, '').replace(/(^|\n)[ \t]*\/\/[^\r\n]*/g, '$1').trim();
  const parseArray = text => {
    const value = JSON.parse(text.replace(/,\s*\]$/, ']'));
    if (!Array.isArray(value)) throw new Error('expected an array');
    return value;
  };
  let rows;
  try {
    const header = /^const\s+htmlChangelog\s*=\s*/.exec(data);
    if (header) {
      // Ignore semicolons and declarations quoted inside a changelog description.
      for (const token of data.matchAll(/"(?:\\.|[^"\\])*"|;/g)) {
        if (token[0] !== ';') continue;
        parseArray(data.slice(header[0].length, token.index).trim());
        data = data.slice(token.index + 1).trim();
        break;
      }
    }
    const declaration = /^const\s+changes\s*=\s*(\[[\s\S]*\])\s*;?$/.exec(data);
    if (declaration) rows = parseArray(declaration[1]);
  } catch { /* Non-JSON legacy catalogs need explicit inspection. */ }
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    fail('BOARD_CATALOG_INVALID: expected a generated changes array');
  }
  const { reviewTarget, deliveryIdOf } = require('../../yan-dev-doc/assets/board/board-add.js');
  const row = rows[reviewTarget(rows, entry)];
  if (!row) return { status: 'missing' };
  // Only an exact match may reserve the ID migration will assign. A stale path cannot select by hash.
  return { status: 'matched', deliveryId: row.deliveryId || deliveryIdOf(row), docPath: row.docPath };
}

const USAGE = [
  'usage: node workflow-fs.js <command> [args]',
  '  prepare-date-dir <base-directory>      create <base>/<today> and print it',
  '  resolve-work <root> <input.json|->    find an existing work folder without writing',
  '  prepare-work <root> <input.json|->    create or reuse an authorized work folder',
  '  update-work-index <root> <input.json|->  update an authorized managed README',
  '  prepare-board-entry <board-data-dir>   create private data/.entry-*/entry.json containing {}; print path; edit existing file (not wx)',
  '  exists <path>                          print EXISTS | MISSING',
  '  file-state <path>                      print EXISTS_READABLE | MISSING | EXISTS_UNREADABLE_OR_UNKNOWN',
  '  ensure-dir <directory>                 create the directory and print it',
  '  detect-vcs [start-directory]           print {"type":"git|svn|none","root":...}',
  '  resolve-skill-file <skill> <rel-path>  print the installed absolute path',
  '  ' + LOOKUP_USAGE + '  find an existing delivery without writing',
  '  contains <file> <text>                 print YES | NO',
].join('\n');

const [command, ...args] = process.argv.slice(2);

if (command === 'help' || command === '--help' || command === '-h') {
  process.stdout.write(USAGE + '\n');
} else if (['resolve-work', 'prepare-work', 'update-work-index'].includes(command)) {
  try {
    const result = require('./work-folders').run(command, args, todayLocal());
    process.stdout.write(JSON.stringify(result) + '\n');
    if (['conflict', 'blocked', 'ambiguous'].includes(result.status)) process.exitCode = 2;
  } catch (error) {
    fail(error.message);
  }
} else if (command === 'prepare-date-dir') {
  if (args.length !== 1 || !args[0]) fail('usage: prepare-date-dir <base-directory>');
  const relative = path.join(args[0], todayLocal());
  fs.mkdirSync(relative, { recursive: true });
  process.stdout.write(relative.replace(/\\/g, '/') + '\n');
} else if (command === 'prepare-board-entry') {
  if (args.length !== 1 || !args[0]) fail('usage: prepare-board-entry <board-data-directory>');
  const directory = fs.mkdtempSync(path.join(path.resolve(args[0]), '.entry-'));
  const entry = path.join(directory, 'entry.json');
  fs.writeFileSync(entry, '{}\n', { encoding: 'utf8', flag: 'wx' });
  process.stdout.write(entry.replace(/\\/g, '/') + '\n');
} else if (command === 'exists') {
  if (args.length !== 1 || !args[0]) fail('usage: exists <path>');
  process.stdout.write(fs.existsSync(args[0]) ? 'EXISTS\n' : 'MISSING\n');
} else if (command === 'file-state') {
  if (args.length !== 1 || !args[0]) fail('usage: file-state <path>');
  let state = 'EXISTS_UNREADABLE_OR_UNKNOWN';
  let found = false;
  try {
    // existsSync also returns false for access errors and dangling links.
    // Only a failed lookup with ENOENT establishes a missing directory entry.
    fs.lstatSync(args[0]);
    found = true;
  } catch (error) {
    if (error.code === 'ENOENT') state = 'MISSING';
  }
  if (found) {
    try {
      const stat = fs.statSync(args[0]);
      if (!stat.isFile()) throw new Error('target is not a regular file');
      const descriptor = fs.openSync(args[0], 'r');
      fs.closeSync(descriptor);
      state = 'EXISTS_READABLE';
    } catch (_error) {
      // Keep unknown even if the entry disappears after the initial lookup.
    }
  }
  process.stdout.write(state + '\n');
} else if (command === 'ensure-dir') {
  if (args.length !== 1 || !args[0]) fail('usage: ensure-dir <directory>');
  fs.mkdirSync(args[0], { recursive: true });
  process.stdout.write(args[0].replace(/\\/g, '/') + '\n');
} else if (command === 'detect-vcs') {
  if (args.length > 1) fail('usage: detect-vcs [start-directory]');
  try {
    const result = findVcs(args[0]);
    process.stdout.write(JSON.stringify({ ...result, root: result.root.replace(/\\/g, '/') }) + '\n');
  } catch (error) { fail(error.message); }
} else if (command === 'resolve-skill-file') {
  if (args.length !== 2 || !args[0] || !args[1]) fail('usage: resolve-skill-file <skill-name> <relative-path>');
  const [name, file] = args;
  if (!/^[\w-][\w.-]*$/.test(name) || /^(?:[\\/]|[a-z]:)/i.test(file) || file.split(/[\\/]/).includes('..')) {
    fail('expected a skill name and a path inside it');
  }
  for (const skillsRoot of new Set(skillRoots())) {
    const directory = path.join(skillsRoot, name);
    const candidate = path.join(directory, ...file.split(/[\\/]/));
    if (!fs.existsSync(candidate)) continue;
    const real = fs.realpathSync.native(candidate);
    const rel = path.relative(fs.realpathSync.native(directory), real);
    if (path.isAbsolute(rel) || rel.split(path.sep)[0] === '..' || !fs.statSync(real).isFile()) {
      fail('expected a regular resource inside the skill');
    }
    process.stdout.write(real.replace(/\\/g, '/') + '\n');
    process.exit(0);
  }
  fail(`skill file not found: ${args[0]}/${args[1]}`);
} else if (command === 'lookup-delivery') {
  try { process.stdout.write(JSON.stringify(lookupDelivery(args)) + '\n'); }
  catch (error) { fail(error.message); }
} else if (command === 'contains') {
  if (args.length !== 2 || !args[0]) fail('usage: contains <file> <text>');
  if (!fs.existsSync(args[0])) fail(`file not found: ${args[0]}`);
  process.stdout.write(fs.readFileSync(args[0], 'utf8').includes(args[1]) ? 'YES\n' : 'NO\n');
} else {
  fail(`unknown command: ${command || '(none)'}\n${USAGE}`);
}
