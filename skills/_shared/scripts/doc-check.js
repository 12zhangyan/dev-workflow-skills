#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const USAGE = [
  'usage: node doc-check.js <command> [args]',
  '  refs <markdown-file> [--root <dir>]   verify linked/backticked paths and path:line references, including table cells',
  '  links <index.md> <file> [file ...]   check for relative Markdown links to these existing files',
  '  mermaid <markdown-or-json-file>       lint Mermaid blocks: header, block balance, unquoted reserved labels, size budget',
  '  --self-test                           run built-in fixtures',
  'exit code: 0 = no errors (warnings may be printed), 2 = findings that must be fixed or labeled, 1 = usage/IO error',
].join('\n');

const SOURCE_EXT = 'java|kt|groovy|xml|yml|yaml|properties|sql|js|cjs|mjs|ts|tsx|jsx|vue|json|md|py|go|rs|cs|sh|ps1|cmd|gradle|kts|html|css|scss|proto|conf|toml|ini|txt|jsp|jspx|ftl|ftlh|vm|c|cc|cpp|h|hpp|php|rb|swift|dart|scala|lua';
// A path with a directory part and a `:N` line marker whose extension is not in SOURCE_EXT is still a claim; report it as unchecked instead of dropping it.
const UNKNOWN_EXT_LINE_RE = /^(?:\.{1,2}\/)?[\w@.\-一-龥]+(?:\/[\w@.\-一-龥]+)+\.[A-Za-z0-9]{1,8}(?::L?|#L?)\d/;
// One path may carry several lines or ranges: `A.java:12`, `A.java:12-20`, `A.java:12,40-45`, `A.java:12、40`.
const LINE_SPEC = '\\d+(?:-\\d+)?(?:\\s*[,，、]\\s*\\d+(?:-\\d+)?)*';
const PATH_RE = new RegExp(`^((?:\\.{1,2}/)?[\\w@.\\-\\u4e00-\\u9fa5]+(?:/[\\w@.\\-\\u4e00-\\u9fa5]+)*\\.(?:${SOURCE_EXT}))(?::(${LINE_SPEC}))?$`, 'i');
// A file followed by a line marker that PATH_RE rejects (`A.java#L12`, `A.java:L12`) is a claim this tool did not check.
const LINE_CLAIM_RE = new RegExp(`\\.(?:${SOURCE_EXT})(?::L?|#L?)\\d`, 'i');
const LINK_EXT = new RegExp(`\\.(?:${SOURCE_EXT})$`, 'i');

function findRoot(start) {
  let current = path.resolve(start);
  let workRoot;
  while (true) {
    if (fs.existsSync(path.join(current, '.git')) || fs.existsSync(path.join(current, '.svn'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return workRoot || path.resolve(start);
    // A source export can have managed docs/work/<key>/ material without VCS metadata.
    if (!workRoot && path.basename(parent).toLowerCase() === 'work' && path.basename(path.dirname(parent)).toLowerCase() === 'docs') {
      const root = path.resolve(parent, '..', '..');
      const base = path.join(root, 'docs', 'work');
      if (base === parent || (fs.existsSync(base) && fs.realpathSync.native(base) === fs.realpathSync.native(parent))) workRoot = root;
    }
    current = parent;
  }
}

function stripFences(text) {
  // Fenced code is example content, not a claim about the repository.
  // Fences nested under list items are indented; they are still example content.
  return text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, (block) => block.replace(/[^\n]/g, ' '));
}

function linkDestination(value) {
  const closed = tail => {
    const ending = /^(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?\s*\)/.exec(tail);
    return ending && !/\n[ \t]*\n/.test(ending[0]);
  };
  if (value.startsWith('<')) {
    const angle = /^<([^>\n]+)>/.exec(value);
    return angle && closed(value.slice(angle[0].length)) ? angle[1] : '';
  }
  let depth = 0;
  let end = 0;
  for (; end < value.length && !/\s/.test(value[end]); end++) {
    if (value[end] === '\\' && /[()]/.test(value[end + 1])) {
      end++;
    } else if (value[end] === '(') {
      depth++;
    } else if (value[end] === ')') {
      if (depth === 0) break;
      depth--;
    }
  }
  return depth === 0 && closed(value.slice(end)) ? value.slice(0, end) : '';
}

const inlineCode = /(`+)[^`\n]*?\1/g;

function collectRefs(text, linksOnly = false) {
  const refs = [];
  const unparsed = [];
  let body = stripFences(text).replace(/\r\n/g, '\n');
  if (linksOnly) {
    body = body.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/^(?: {4}|\t).*$/gm, '').replace(inlineCode, 'code');
  }
  let offset = 0;
  body.split('\n').forEach((line, index) => {
    const candidates = [];
    if (!linksOnly) {
      for (const match of line.matchAll(/`([^`\n]+)`/g)) candidates.push({ raw: match[1].trim(), linked: false });
    }
    // The evidence tables can have an unformatted path:line as the entire cell.
    if (!linksOnly && line.includes('|')) {
      for (const cell of line.replace(inlineCode, 'code').split('|')) {
        const raw = cell.trim();
        if (PATH_RE.exec(raw.replace(/\\/g, '/'))?.[2]) candidates.push({ raw, linked: false });
      }
    }
    // The destination may start on the very next line. Ignore any following title.
    const opener = linksOnly ? /(?<![!\\])\[(?:\\.|[^\]\\])*\]\(\s*/g : /\]\(\s*/g;
    for (const opening of line.matchAll(opener)) {
      const destination = body.slice(offset + opening.index + opening[0].length).replace(/^\n[ \t]*/, '');
      const target = linkDestination(destination);
      if (target) candidates.push({ raw: target.replace(/\\([()])/g, '$1'), linked: true });
    }
    offset += line.length + 1;
    for (const { raw: original, linked } of candidates) {
      const [destination, anchor = ''] = linked ? original.split(/#(.*)/) : [original];
      const target = linked ? destination.split('?')[0] : destination;
      let fragment = anchor;
      try { fragment = decodeURIComponent(anchor); } catch { /* Keep malformed line claims visible. */ }
      // Markdown headings such as "L999" can generate a lowercase #l999 anchor.
      const lineMarker = /\.md$/i.test(target) ? /^L\d/.test(fragment) : /^L\d/i.test(fragment);
      const raw = lineMarker ? original : target;
      if (!target || /^[a-z][a-z0-9+.-]*:\/\//i.test(target) || /[*?<>{}|$]/.test(target)) continue;
      // Work indexes percent-encode path components, including spaces, # and parentheses.
      if (linked && LINK_EXT.test(target) && !/^[/\\]|:/.test(target)) {
        try {
          const parts = target.replace(/\\/g, '/').split('/').map(decodeURIComponent);
          if (parts.some(part => /[/:\\\x00-\x1f]/.test(part))) throw new Error('invalid link segment');
          const range = lineMarker && fragment.match(/^L(\d+)(?:-L?(\d+))?$/i);
          // An unsupported line marker still names a file whose existence matters.
          const unchecked = lineMarker && !range;
          if (unchecked) unparsed.push({ raw, docLine: index + 1 });
          const ranges = range ? [[Number(range[1]), Number(range[2] ?? range[1])]] : [];
          refs.push({ raw, linked, docLine: index + 1, file: parts.join('/'), ranges, unchecked });
        } catch {
          unparsed.push({ raw, docLine: index + 1 });
        }
        continue;
      }
      // path:line is valid evidence in prose, but not a Markdown destination.
      if (linksOnly) continue;
      // Windows-style separators name the same repository path.
      const match = raw.replace(/\\/g, '/').match(PATH_RE);
      if (!match) {
        if (LINE_CLAIM_RE.test(raw) || UNKNOWN_EXT_LINE_RE.test(raw.replace(/\\/g, '/'))) unparsed.push({ raw, docLine: index + 1 });
        continue;
      }
      // A Markdown link names a concrete sibling, even when it has no directory part.
      if (!linked && !match[1].includes('/') && !match[2]) continue;
      const ranges = match[2] ? match[2].split(/\s*[,，、]\s*/).map((part) => part.split('-').map(Number)) : [];
      refs.push({ raw, linked, docLine: index + 1, file: match[1], ranges });
    }
  });
  return { refs, unparsed };
}

function checkRefs(docPath, root) {
  const text = fs.readFileSync(docPath, 'utf8');
  const docDir = path.dirname(path.resolve(docPath));
  const problems = [];
  let ok = 0;
  const seen = new Set();
  const { refs, unparsed } = collectRefs(text);
  for (const ref of refs) {
    const key = (ref.linked ? 'link:' : 'code:') + ref.raw;
    if (seen.has(key)) continue;
    seen.add(key);
    const candidates = ref.linked || /^\.{1,2}\//.test(ref.file) ? [path.resolve(docDir, ref.file)]
      : [path.resolve(root, ref.file), path.resolve(docDir, ref.file)];
    const found = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    if (!found) {
      problems.push(`MISSING ${ref.raw} (doc line ${ref.docLine})`);
      continue;
    }
    if (ref.ranges.length) {
      // A trailing newline terminates the last line; it does not start another one.
      const content = fs.readFileSync(found, 'utf8');
      const lineCount = content ? content.replace(/\r?\n$/, '').split(/\r?\n/).length : 0;
      const bad = ref.ranges.some(([start, end = start]) => start < 1 || end > lineCount || end < start);
      if (bad) {
        problems.push(`LINE_OUT_OF_RANGE ${ref.raw} (file has ${lineCount} lines; doc line ${ref.docLine})`);
        continue;
      }
    }
    if (!ref.unchecked) ok += 1;
  }
  return { ok, problems, unparsed };
}

// Check the requested destinations only. Historical entries can be unrelated
// to this publication, and merely mentioning the filename is not a link.
function linkedFiles(index, text) {
  const { refs } = collectRefs(text, true);
  return new Set(refs.filter(ref => !ref.unchecked).map(ref => path.resolve(path.dirname(index), ref.file)));
}

function missingLinks(index, targets) {
  const linked = linkedFiles(index, fs.readFileSync(index, 'utf8'));
  return targets.filter(file => !linked.has(path.resolve(file)) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

const HEADERS = /^(flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|erDiagram|classDiagram|gantt|journey|pie|mindmap|timeline|gitGraph|quadrantChart|C4Context|C4Container|C4Component|block-beta|sankey-beta|xychart-beta|requirementDiagram)\b/;
// Hyphenated ids are allowed, but an id never ends in '-', so compact edges like A-->B keep "A" as the id.
const NODE_ID = '[A-Za-z_]\\w*(?:-\\w+)*';
const BUDGET = {
  flowchart: { nodes: 12, edges: 18 },
  state: { nodes: 12, edges: 18 },
  sequence: { nodes: 8, edges: 24 },
};

function collectMermaid(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const blocks = [];
  if (/\.json$/i.test(filePath)) {
    const visit = (value, where) => {
      if (typeof value === 'string') {
        if (HEADERS.test(value.trim())) blocks.push({ where, source: value });
      } else if (Array.isArray(value)) {
        value.forEach((item, index) => visit(item, `${where}[${index}]`));
      } else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) visit(item, where ? `${where}.${key}` : key);
      }
    };
    visit(JSON.parse(text.replace(/^﻿/, '')), '');
    return blocks;
  }
  // Fences nested under list items are indented.
  const re = /^[ \t]*(`{3,}|~{3,})[ \t]*mermaid[^\n]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm;
  for (const match of text.matchAll(re)) {
    blocks.push({ where: `line ${text.slice(0, match.index).split('\n').length}`, source: match[2] });
  }
  return blocks;
}

function lintMermaid(source) {
  const errors = [];
  const warnings = [];
  const lines = source.split(/\r?\n/).map((line) => line.replace(/%%.*$/, '').trim()).filter(Boolean);
  const header = lines[0] && lines[0].match(HEADERS);
  if (!header) return { kind: 'unknown', errors: ['missing or unknown diagram header'], warnings, nodes: 0, edges: 0 };
  const kind = /^(flowchart|graph)$/.test(header[1]) ? 'flowchart'
    : header[1] === 'sequenceDiagram' ? 'sequence'
      : header[1].startsWith('stateDiagram') ? 'state' : header[1];
  if (source.includes('`')) warnings.push('backtick found; board JSON fields and many renderers reject it');
  const nodes = new Set();
  let edges = 0;
  let depth = 0;
  for (const line of lines.slice(1)) {
    if (kind === 'flowchart') {
      if (/^subgraph\b/.test(line)) depth += 1;
      else if (/^end\b/.test(line)) depth -= 1;
      if (/^(subgraph|end|classDef|class|style|linkStyle|click|direction)\b/.test(line)) continue;
      for (const match of line.matchAll(new RegExp(`(${NODE_ID})\\s*(\\[\\[|\\[\\(|\\(\\(|\\[\\/|\\[\\\\|\\[|\\(\\[|\\(|\\{\\{|\\{|>)([^\\]\\)\\}]*)`, 'g'))) {
        nodes.add(match[1]);
        const label = match[3].trim();
        if (label && !/^"/.test(label) && /[()[\]{}]/.test(label)) {
          errors.push(`unquoted label with reserved characters for node ${match[1]}; wrap the label in double quotes`);
        }
      }
      for (const match of line.matchAll(new RegExp(`(?:^|[\\s\\])}>|])(${NODE_ID})(?=\\s*(?:-->|---|-\\.->|==>|--[xo]|<-->|$|&))`, 'g'))) nodes.add(match[1]);
      edges += (line.match(/-->|---|-\.->|==>|--[xo]\b|<-->/g) || []).length;
    } else if (kind === 'sequence') {
      if (/^(alt|opt|loop|par|critical|break|rect|box)\b/.test(line)) depth += 1;
      else if (/^end\b/.test(line)) depth -= 1;
      const participant = line.match(/^(?:participant|actor)\s+([^\s]+)/);
      if (participant) nodes.add(participant[1]);
      const message = line.match(/^([^\s:-]+)\s*(?:-->>|->>|-->|->|--x|-x|--\)|-\))\s*\+?-?([^\s:]+)\s*:/);
      if (message) {
        nodes.add(message[1]);
        nodes.add(message[2]);
        edges += 1;
      }
    } else if (kind === 'state') {
      if (/^state\s+.*\{\s*$/.test(line)) depth += 1;
      else if (/^\}\s*$/.test(line)) depth -= 1;
      const transition = line.match(/^(\S+)\s*-->\s*(\S+)/);
      if (transition) {
        for (const id of [transition[1], transition[2]]) if (id !== '[*]') nodes.add(id.replace(/:$/, ''));
        edges += 1;
      }
    }
    if (depth < 0) {
      errors.push('unbalanced block: "end" without a matching opener');
      depth = 0;
    }
  }
  if (depth > 0) errors.push(`unbalanced block: ${depth} opener(s) without "end"`);
  const budget = BUDGET[kind];
  if (budget && (nodes.size > budget.nodes || edges > budget.edges)) {
    warnings.push(`over budget (${nodes.size} nodes / ${edges} edges; limit ${budget.nodes} / ${budget.edges}); consider overview + detail diagrams`);
  }
  return { kind, errors, warnings, nodes: nodes.size, edges };
}

function runMermaid(filePath) {
  const blocks = collectMermaid(filePath);
  let errorCount = 0;
  const output = [];
  for (const block of blocks) {
    const result = lintMermaid(block.source);
    errorCount += result.errors.length;
    output.push(`${result.errors.length ? 'ERROR' : result.warnings.length ? 'WARN' : 'OK'} ${block.where} ${result.kind} nodes=${result.nodes} edges=${result.edges}`);
    for (const item of result.errors) output.push(`  error: ${item}`);
    for (const item of result.warnings) output.push(`  warn: ${item}`);
  }
  output.push(`mermaid blocks=${blocks.length} errors=${errorCount}`);
  if (!blocks.length) output.push('WARN no Mermaid block was recognized; nothing was verified, this is not a pass');
  return { errorCount, output };
}

function selfTest() {
  const assert = (condition, message) => {
    if (!condition) throw new Error(`SELF-TEST FAIL: ${message}`);
  };
  const good = lintMermaid('flowchart TD\n  A["提交(草稿)"] --> B{校验}\n  B -->|通过| C[入库]\n  B -->|失败| D[返回错误]');
  assert(good.errors.length === 0 && good.nodes === 4 && good.edges === 3, `valid flowchart misread: ${JSON.stringify(good)}`);
  assert(lintMermaid('flowchart TD\n  A[调用(x)] --> B').errors.length === 1, 'unquoted reserved label not reported');
  assert(lintMermaid('flowchart TD\n  subgraph S\n  A --> B').errors.length === 1, 'missing end not reported');
  assert(lintMermaid('graphs TD\n A --> B').errors.length === 1, 'unknown header not reported');
  const seq = lintMermaid('sequenceDiagram\n  participant C as Client\n  C->>S: 请求\n  alt 成功\n  S-->>C: 200\n  end');
  assert(seq.errors.length === 0 && seq.edges === 2, `sequence misread: ${JSON.stringify(seq)}`);
  const compact = lintMermaid('flowchart TD\nA-->B["提交(草稿)"]\nB-->C\nnode-1 --> C');
  assert(compact.errors.length === 0 && compact.nodes === 4 && compact.edges === 3, `compact edges misread as node ids: ${JSON.stringify(compact)}`);
  assert(lintMermaid('flowchart TD\nA-->B[调用(x)]').errors.length === 1, 'unquoted reserved label after a compact edge not reported');
  const big = ['flowchart LR'];
  for (let i = 0; i < 14; i += 1) big.push(`  N${i} --> N${i + 1}`);
  assert(lintMermaid(big.join('\n')).warnings.some((item) => item.includes('over budget')), 'budget warning missing');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-check-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'App.java'), 'a\nb\nc\n');
    const work = path.join(dir, 'docs', 'work', 'T-1');
    const analysis = path.join(work, 'analysis');
    fs.mkdirSync(analysis, { recursive: true });
    assert(findRoot(analysis) === dir && findRoot(work) === dir, 'work documents in a source export need the project root');
    const alias = path.join(dir, 'Docs', 'Work', 'T-1');
    if (fs.existsSync(alias)) assert(findRoot(alias) === dir, 'work root must accept the actual filesystem spelling');
    assert(findRoot(path.dirname(work)) === path.dirname(work), 'a work parent is not a work item');
    const home = path.join(work, 'README.md');
    fs.writeFileSync(path.join(work, 'requirements.md'), '需求');
    fs.writeFileSync(path.join(dir, 'requirements.md'), 'other\nproject\n');
    const api = path.join(work, 'order #1.openapi.yaml');
    const plan = path.join(work, 'plan.md');
    fs.writeFileSync(api, '{}');
    fs.writeFileSync(plan, '# plan');
    fs.writeFileSync(home, '[old](plan.md.old) <!-- [draft](plan.md) -->\n`[example](plan.md)`\n' +
      '~~~\n[plan](plan.md)\n~~~\n[API](order%20%231.openapi.yaml)\n' +
      '    [code](plan.md)\n![image](plan.md) \\[escaped](plan.md) broken](plan.md)\n[wrong](plan.md:1-2)');
    assert(missingLinks(home, [api, plan]).join() === plan, 'text, comments and examples are not published links');
    fs.appendFileSync(home, '\n[plan](./plan.md "current")');
    assert(!missingLinks(home, [api, plan]).length, 'published relative links were missed');
    fs.unlinkSync(api);
    assert(missingLinks(home, [api, plan]).join() === api, 'link to a missing file');
    fs.writeFileSync(home, [
      '| ID | 位置 | 说明 |', '|---|---|---|',
      '| E-1 | src/App.java:1-2 | 入口 |', '| E-2 | src/App.java:999 | 越界 |',
      '| E-3 | src/Gone.java:2 | 缺失 |', '| E-4 | 示例 src/Gone.java:3 | 正文 |',
      '| E-6 | `command | src/Gone.java:8 | end` | 示例 |',
      '`./requirements.md:2` [source](../../../src/App.java?plain=1#L999)',
      '~~~', '| E-5 | src/Gone.java:4 | 示例 |', '~~~',
    ].join('\n'));
    const evidence = checkRefs(home, dir);
    assert(evidence.ok === 1 && evidence.problems.length === 4 && !evidence.unparsed.length &&
      ['LINE_OUT_OF_RANGE src/App.java:999', 'MISSING src/Gone.java:2', 'LINE_OUT_OF_RANGE ./requirements.md:2',
        'LINE_OUT_OF_RANGE ../../../src/App.java?plain=1#L999'].every(prefix => evidence.problems.some(p => p.startsWith(prefix))),
      'table cells, document-relative paths and query links: ' + JSON.stringify(evidence));
    fs.writeFileSync(path.join(dir, 'missing.md'), 'wrong directory');
    fs.writeFileSync(home, '`src/App.java:2` [材料](requirements.md) [缺失](missing.md) `mention.md`');
    const links = checkRefs(home, findRoot(work));
    assert(links.ok === 2 && links.problems.length === 1 && links.problems[0].startsWith('MISSING missing.md'),
      'sibling links must resolve beside the document: ' + JSON.stringify(links));
    fs.mkdirSync(path.join(dir, '.git'));
    assert(findRoot(path.join(work, 'nested', 'docs', 'work', 'T-2')) === dir, 'VCS root must win over inferred work root');
    const doc = path.join(dir, 'plan.md');
    fs.writeFileSync(doc, '见 `src/App.java:2`、`src/App.java:3`、`src/App.java:4`、`src/App.java:9`、`src/Missing.java` 与 [链接](src/App.java)。\n```\n`src/Ignored.java`\n```\n`https://x.io/a.java` `src/*.java`\n');
    const result = checkRefs(doc, findRoot(dir));
    assert(result.ok === 3, `expected 3 ok refs, got ${result.ok}`);
    assert(result.problems.length === 3 && result.problems.some((item) => item.startsWith('LINE_OUT_OF_RANGE src/App.java:4 (file has 3 lines'))
      && result.problems.some((item) => item.startsWith('LINE_OUT_OF_RANGE src/App.java:9')) && result.problems.some((item) => item.startsWith('MISSING src/Missing.java')), `unexpected problems: ${result.problems.join('; ')}`);
    const multi = path.join(dir, 'multi.md');
    fs.writeFileSync(multi, '`src/App.java:1,3` `src/App.java:1-2, 3` `src/App.java:1、2` `src\\App.java:2` `src/App.java:2,4` `src/App.java#L2` `application.yml:spring.x` `App.java`\n');
    const multiResult = checkRefs(multi, findRoot(dir));
    assert(multiResult.ok === 4, `expected 4 ok multi-line refs, got ${multiResult.ok}: ${multiResult.problems.join('; ')}`);
    assert(multiResult.problems.length === 1 && multiResult.problems[0].startsWith('LINE_OUT_OF_RANGE src/App.java:2,4'), `unexpected multi-line problems: ${multiResult.problems.join('; ')}`);
    assert(multiResult.unparsed.length === 1 && multiResult.unparsed[0].raw === 'src/App.java#L2', `unexpected unparsed: ${JSON.stringify(multiResult.unparsed)}`);
    fs.writeFileSync(multi, '[line](src/App.java#L1) [range](src/App.java#L1-L3) [bad](src/App.java#L999) ' +
      '[end](src/App.java#L1-L999) [reverse](src/App.java#L3-L2) [unsupported](src/App.java#L1-Lx) ' +
      '[gone](src/Missing.java#L1-X) [anchor](plan.md#heading) [outside](https://example.com/src/App.java#L999)');
    const fragments = checkRefs(multi, findRoot(dir));
    assert(fragments.ok === 3 && fragments.problems.length === 4 &&
      ['#L999', '#L1-L999', '#L3-L2'].every(marker => fragments.problems.some(problem =>
        problem.startsWith('LINE_OUT_OF_RANGE src/App.java' + marker + ' '))) &&
      fragments.problems.some(problem => problem.startsWith('MISSING src/Missing.java#L1-X')) &&
      fragments.unparsed.length === 2 && fragments.unparsed[0].raw === 'src/App.java#L1-Lx',
      `linked source ranges must be checked independently: ${JSON.stringify(fragments)}`);
    fs.writeFileSync(multi, '# L999\n[heading](multi.md#l999) [title](src/App.java#L999 "source") [angle](<src/App.java#L1-L999>)');
    const titled = checkRefs(multi, findRoot(dir));
    assert(titled.ok === 1 && titled.problems.length === 2 && titled.problems.every(item =>
      item.startsWith('LINE_OUT_OF_RANGE src/App.java#L')), `unexpected linked line results: ${JSON.stringify(titled)}`);
    fs.writeFileSync(path.join(dir, 'src/App(1).java'), 'line\n');
    fs.writeFileSync(path.join(dir, 'src/App((2)).java'), 'line\n');
    fs.writeFileSync(multi, '[ok](src/App((2)).java#L1) [escaped](src/App\\(1\\).java#L1)');
    assert(checkRefs(multi, dir).ok === 2, 'balanced and escaped parentheses must resolve');
    for (const link of ['( src/App.java#L1-L999 )', '(src/App.java#L1-L999 "source" )',
      '(src/App((2)).java#L999)', '(src/App.java#L%39%39%39)', '(src/App.java#%4C1-L999)',
      '(\n  src/App.java#L999 "source")', '( \r\n <src/App.java#L1-L999>\r\n "source")',
      '(src/App.java#L1-L999 "two \\"words\\"")', '(src/App.java#L1-L999\n "source")', '(src/App(1).java#L999)']) {
      fs.writeFileSync(multi, '[bad]' + link);
      assert(checkRefs(multi, dir).problems[0]?.startsWith('LINE_OUT_OF_RANGE'), 'unchecked line range in ' + link);
    }
    fs.writeFileSync(multi, '[ok](src/App.java#L1) [bad](\n  src/App.java#L999 "source")\n[empty](\n\nsrc/Missing.java)');
    const wrapped = checkRefs(multi, dir);
    assert(wrapped.ok === 1 && wrapped.problems.length === 1 && wrapped.problems[0].includes('doc line 1)'),
      'wrapped destinations must keep their opening line and stop at a blank line');
    fs.writeFileSync(multi, '[incomplete](src/App.java#L999\n[also](<src/App.java#L998>\n[link](src/App.java#L1\n)');
    const unfinished = checkRefs(multi, dir);
    assert(unfinished.ok === 1 && !unfinished.problems.length, 'an unfinished link is not a line claim');
    for (const tail of ['\n\n)', '\n \t\n"title")', ' "title\n\ncontinued")', ' "title"\n\n)']) {
      fs.writeFileSync(multi, '[paragraph](src/App.java#L999' + tail);
      assert(!checkRefs(multi, dir).problems.length, 'a blank line closes the paragraph before the link');
    }
    // Extensions outside the allow-list used to vanish silently; a Java web project mixes .jsp/.ftl with .java.
    const exts = path.join(dir, 'exts.md');
    fs.mkdirSync(path.join(dir, 'web'));
    fs.writeFileSync(path.join(dir, 'web', 'page.jsp'), 'x\n');
    fs.writeFileSync(exts, '`web/page.jsp:1` `web/gone.jsp:5` `web/legacy.zzz:7` `web/other.zzz`\n');
    const extResult = checkRefs(exts, findRoot(dir));
    assert(extResult.ok === 1 && extResult.problems.length === 1 && extResult.problems[0].startsWith('MISSING web/gone.jsp:5'), `jsp refs misread: ${JSON.stringify(extResult)}`);
    assert(extResult.unparsed.length === 1 && extResult.unparsed[0].raw === 'web/legacy.zzz:7', `unknown extension with a line marker must be reported as unchecked: ${JSON.stringify(extResult.unparsed)}`);
    const nested = path.join(dir, 'nested.md');
    fs.writeFileSync(nested, '1. step\n\n   ```mermaid\n   flowchart TD\n     A[call(x)] --> B\n   ```\n\n   ```\n   `web/ignored.jsp:9`\n   ```\n');
    assert(runMermaid(nested).errorCount === 1, 'a Mermaid fence indented under a list item was not linted');
    assert(checkRefs(nested, findRoot(dir)).problems.length === 0, 'an indented fence was treated as a repository claim');
    const json = path.join(dir, 'entry.json');
    fs.writeFileSync(json, JSON.stringify({ bizFlow: 'flowchart TD\n A[x(y)] --> B', title: 'not a diagram' }));
    assert(runMermaid(json).errorCount === 1, 'json mermaid field not linted');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  process.stdout.write('ok doc-check self-test\n');
}

module.exports = { linkedFiles, missingLinks };

function main([command, ...args]) {
  if (command === '--self-test') {
    selfTest();
  } else if (command === 'links') {
    if (args.length < 2) throw new Error('usage: links <index.md> <file> [file ...]');
    const missing = missingLinks(args[0], args.slice(1));
    for (const file of missing) process.stdout.write('MISSING_LINK_OR_FILE ' + file + '\n');
    process.stdout.write('links checked=' + (args.length - 1) + ' missing=' + missing.length + '\n');
    if (missing.length) process.exitCode = 2;
  } else if (command === 'refs') {
    const rootIndex = args.indexOf('--root');
    const root = rootIndex >= 0 ? args[rootIndex + 1] : undefined;
    const file = args.find((_arg, index) => rootIndex < 0 || (index !== rootIndex && index !== rootIndex + 1));
    if (!file || (rootIndex >= 0 && !root)) throw new Error('usage: refs <markdown-file> [--root <dir>]');
    const result = checkRefs(file, path.resolve(root || findRoot(path.dirname(path.resolve(file)))));
    for (const problem of result.problems) process.stdout.write(problem + '\n');
    for (const item of result.unparsed) {
      process.stdout.write(`UNPARSED ${item.raw} (doc line ${item.docLine}): not checked; write path:N, path:N-M or path:N,M-K\n`);
    }
    process.stdout.write(`refs ok=${result.ok} problems=${result.problems.length} unparsed=${result.unparsed.length}\n`);
    if (!result.ok && !result.problems.length) {
      process.stdout.write('WARN no repository path or path:line reference was recognized; nothing was verified, this is not a pass\n');
    }
    process.exit(result.problems.length ? 2 : 0);
  } else if (command === 'mermaid') {
    if (args.length !== 1) throw new Error('usage: mermaid <markdown-or-json-file>');
    const result = runMermaid(args[0]);
    process.stdout.write(result.output.join('\n') + '\n');
    process.exit(result.errorCount ? 2 : 0);
  } else if (command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(USAGE + '\n');
  } else {
    throw new Error(`unknown command: ${command || '(none)'}\n${USAGE}`);
  }
}

try {
  if (require.main === module) main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`ERROR: ${error.message}\n`);
  process.exit(1);
}
