#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const pathMetadata = name => ['summary', 'description', 'servers', 'parameters'].includes(name) || name.startsWith('x-');
const localPointer = /^#(?:\/|%2f)/i;

function fail(message) {
  throw new Error(message);
}

function walkRefs(doc) {
  const refs = [];
  const seen = new Set();
  function visit(value, kind = '') {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (typeof value.$ref === 'string') refs.push(value.$ref);
    for (const [name, child] of Object.entries(value)) {
      // An Example can itself be a Reference. Its payload is literal data,
      // including any property the example API happens to call "$ref".
      if ((kind === 'example' && name === 'value') || (kind === 'inline' && name === 'example')) continue;
      if (kind === 'schema' && (name === 'example' || name === 'examples')) continue;
      if (kind === 'schemas') visit(child, 'schema');
      else if ((value === doc.components && name === 'schemas') ||
          (kind === 'schema' && ['properties', 'patternProperties', '$defs', 'allOf', 'oneOf', 'anyOf', 'prefixItems'].includes(name))) {
        visit(child, 'schemas');
      } else if ((kind === 'inline' && name === 'schema') ||
          (kind === 'schema' && ['items', 'additionalProperties', 'not', 'contains', 'if', 'then', 'else'].includes(name))) {
        visit(child, 'schema');
      } else if (kind === 'examples') visit(child, 'example');
      else if (kind === 'inline-map' || (kind === 'content' && name.includes('/'))) visit(child, 'inline');
      else if (name === 'examples' && (value === doc.components || kind === 'inline')) visit(child, 'examples');
      else if (name === 'content') visit(child, 'content');
      else if ((value === doc.components && ['parameters', 'headers', 'mediaTypes'].includes(name))
          || (name === 'parameters' && Array.isArray(child)) || (name === 'headers' && typeof value.description === 'string')) {
        visit(child, 'inline-map');
      } else visit(child);
    }
  }
  visit(doc);
  return refs;
}

function resolvePointer(doc, ref) {
  // This check resolves JSON Pointers; external refs and named anchors are outside its scope.
  if (!localPointer.test(ref)) return undefined;
  let pointer;
  try { pointer = decodeURIComponent(ref.slice(1)); } catch (_) { return undefined; }
  let current = doc;
  for (const rawPart of pointer.slice(1).split('/')) {
    if (/~(?:[^01]|$)/.test(rawPart)) return undefined;
    const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined;
    if (Array.isArray(current) && !/^(?:0|[1-9]\d*)$/.test(part)) return undefined;
    current = current[part];
  }
  return current;
}

function minorVersion(version) {
  const match = typeof version === 'string' && /^3\.(0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.exec(version);
  if (!match) fail('openapi must declare a 3.x.y version');
  return Number(match[1]);
}

function pathFields(doc, apiPath, item) {
  const seen = new Set();
  const fields = new Map();
  while (true) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('invalid Path Item: ' + apiPath);
    if (seen.has(item)) fail('circular Path Item $ref: ' + apiPath);
    seen.add(item);
    for (const [name, value] of Object.entries(item)) {
      if (name === '$ref') continue;
      if (fields.has(name)) fail('OPENAPI_VALIDATION_UNAVAILABLE: conflicting Path Item field ' + name + ' at ' + apiPath);
      fields.set(name, value);
    }
    if (!Object.hasOwn(item, '$ref')) return fields;
    const ref = item.$ref;
    if (typeof ref !== 'string' || !localPointer.test(ref)) {
      fail('OPENAPI_VALIDATION_UNAVAILABLE: expected local Path Item pointer at ' + apiPath);
    }
    item = resolvePointer(doc, ref);
    if (item === undefined) fail('unresolved local $ref: ' + ref);
  }
}

function validateParsed(doc) {
  if (!doc || typeof doc !== 'object') fail('document root must be an object');
  const minor = minorVersion(doc.openapi);
  if (!doc.paths || typeof doc.paths !== 'object' || Array.isArray(doc.paths)) fail('paths must be a non-empty object');

  const ids = new Set();
  function addOperation(apiPath, method, operation) {
    const operationId = operation?.operationId;
    if (typeof operationId !== 'string' || !operationId.trim()) fail(method.toUpperCase() + ' ' + apiPath + ' missing operationId');
    if (ids.has(operationId)) fail('duplicate operationId: ' + operationId);
    ids.add(operationId);
  }
  for (const [apiPath, pathItem] of Object.entries(doc.paths)) {
    if (!apiPath.startsWith('/')) continue;
    for (const [method, operation] of pathFields(doc, apiPath, pathItem)) {
      if (HTTP_METHODS.has(method) || (minor >= 2 && method === 'query')) {
        addOperation(apiPath, method, operation);
      } else if (minor >= 2 && method === 'additionalOperations') {
        if (!operation || typeof operation !== 'object' || Array.isArray(operation)) fail('invalid additionalOperations');
        for (const [name, value] of Object.entries(operation)) {
          if (!/^[!#$%&'*+.^_\x60|~\w-]+$/.test(name)) fail('invalid HTTP method: ' + name);
          if (name === name.toUpperCase() && (HTTP_METHODS.has(name.toLowerCase()) || name === 'QUERY')) {
            fail('reserved additional method: ' + name);
          }
          addOperation(apiPath, name, value);
        }
      } else if (!pathMetadata(method)) {
        fail('OPENAPI_VALIDATION_UNAVAILABLE: unexpected Path Item field ' + method + ' at ' + apiPath);
      }
    }
  }
  if (!ids.size) fail('paths contains no HTTP operations');
  for (const ref of walkRefs(doc)) {
    if (localPointer.test(ref) && resolvePointer(doc, ref) === undefined) fail('unresolved local $ref: ' + ref);
  }
  return [...ids];
}

function optionalParser(paths = [process.cwd(), __dirname]) {
  for (const name of ['yaml', 'js-yaml']) {
    try {
      const resolved = require.resolve(name, { paths });
      const pkg = require(resolved);
      return { name, parse: name === 'yaml' ? pkg.parse : pkg.load };
    } catch (_) {
      // Optional parser is not installed; deterministic light validation remains available.
    }
  }
  return null;
}

function lightOperationId(value) {
  const scalar = value.trim();
  if (!scalar || scalar.startsWith('#')) return '';
  const quoted = scalar.match(/^"([^"\\]*)"(?:\s+#.*)?$/) || scalar.match(/^'((?:[^']|'')*)'(?:\s+#.*)?$/);
  if (quoted) return scalar[0] === "'" ? quoted[1].replace(/''/g, "'") : quoted[1];
  // Only accept plain tokens that cannot resolve to another YAML type.
  const plain = scalar.match(/^([\p{L}_][\p{L}\p{N}_./:-]*)(?:\s+#.*)?$/u);
  if (plain && !/^(?:null|true|false|yes|no|on|off)$/i.test(plain[1])) return plain[1];
  fail('OPENAPI_VALIDATION_UNAVAILABLE: ambiguous operationId; quote a string or use JSON or yaml/js-yaml');
}

// Only check where a quoted scalar or flow collection ends. Brackets inside
// strings and comments cannot close a collection on this line.
function endsOnThisLine(value) {
  const closers = [];
  for (const match of value.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|["'#{}[\]]/g)) {
    const token = match[0];
    if (token === '{' || token === '[') closers.push(token === '{' ? '}' : ']');
    else if (token.length === 1 && token !== closers.pop()) return false;
    if (!closers.length) return /^\s*(?:#.*)?$/.test(value.slice(match.index + token.length));
  }
  return false;
}

// A continuation can look like a method or operationId at the same indentation.
function checkLightValue(value) {
  if (/^[&*!]/.test(value) || (/^[{["']/.test(value) && !endsOnThisLine(value))) {
    fail('OPENAPI_VALIDATION_UNAVAILABLE: complex field requires JSON or yaml/js-yaml');
  }
}

function isLightListItem(line) {
  const item = line.match(/^\s*-(?=\s|$)\s*(.*)$/);
  if (!item) return false;
  // Indentless lists can start a scalar, a flow collection or a compact mapping.
  const value = item[1].replace(/^(?:-\s+)+/, '');
  // A plain key may contain spaces or non-ASCII characters. A quoted key may
  // even contain ": ". Never strip a member from inside a flow collection.
  const mapping = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^"'[{&*!#].*?)\s*:(?=\s|$)\s*/.exec(value);
  checkLightValue(mapping ? value.slice(mapping[0].length) : value);
  return true;
}

function validateText(raw) {
  // A regex cannot resolve arbitrary YAML mappings, aliases or JSON Pointers.
  // Refuse incomplete validation instead of blessing only the schemas subset.
  if (/\$ref["']?\s*:/.test(raw)) {
    fail('OPENAPI_VALIDATION_UNAVAILABLE: YAML $ref validation requires yaml/js-yaml; use a JSON-form document for dependency-free validation');
  }
  const lines = raw.split(/\r?\n/);
  const top = lines.filter(line => line.trim() && !line.trimStart().startsWith('#') && !line.startsWith('%'));
  if (top.slice(1).some(line => /^---(?:\s|$)/.test(line)) || top.slice(0, -1).some(line => /^\.\.\.(?:\s|$)/.test(line))) {
    fail('OPENAPI_VALIDATION_UNAVAILABLE: expected a single YAML document');
  }
  const versionKey = /^(["']?)openapi\1\s*:/;
  const pathsKey = /^(["']?)paths\1\s*:/;
  const versions = top.filter(line => versionKey.test(line));
  if (versions.length !== 1 || top.filter(line => pathsKey.test(line)).length > 1) {
    fail('expected a single openapi and paths declaration');
  }
  const minor = minorVersion(versions[0].replace(versionKey, '').match(/^\s+(["']?)([\d.]+)\1(?:\s+#.*)?\s*$/)?.[2]);
  const indentOf = (line) => (line.match(/^\s*/) || [''])[0].length;
  const pathsIndex = lines.findIndex(line => pathsKey.test(line));
  if (pathsIndex < 0) fail('missing paths mapping');
  if (!/^(?:\s+#.*)?\s*$/.test(lines[pathsIndex].replace(pathsKey, ''))) {
    fail('OPENAPI_VALIDATION_UNAVAILABLE: paths needs block style or a YAML parser');
  }
  const pathsIndent = indentOf(lines[pathsIndex]);
  let currentPath = null;
  let currentPathIndent = -1;
  let pathsChildIndent = null;
  let pathFieldIndent = null;
  const operationIds = [];
  const paths = new Set();
  const methods = new Set();

  for (let i = pathsIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const indent = indentOf(line);
    if (indent <= pathsIndent) break;
    if (pathsChildIndent === null) pathsChildIndent = indent;
    // Path keys may be quoted ("/items/{id}") or contain colons (/users:batchGet); a trailing comment is allowed.
    const pathMatch = line.match(/^\s*"(\/[^"]*)"\s*:\s*(?:#.*)?$/) || line.match(/^\s*'(\/[^']*)'\s*:\s*(?:#.*)?$/)
      || line.match(/^\s*(\/.*?):\s*(?:#.*)?$/);
    if (indent === pathsChildIndent) {
      // A key this light parser cannot read must not make its operations vanish from the result.
      if (!pathMatch) fail(`OPENAPI_VALIDATION_UNAVAILABLE: unrecognized entry under paths (${line.trim().slice(0, 60)}); use a JSON-form document or install yaml/js-yaml`);
      if (line.trimStart().startsWith('"') && pathMatch[1].includes('\\')) {
        fail('OPENAPI_VALIDATION_UNAVAILABLE: escaped path requires JSON or yaml/js-yaml');
      }
      currentPath = line.trimStart().startsWith('/') ? pathMatch[1].trimEnd() : pathMatch[1];
      if (paths.has(currentPath)) fail('duplicate path: ' + currentPath);
      paths.add(currentPath);
      methods.clear();
      currentPathIndent = indent;
      pathFieldIndent = null;
      continue;
    }
    if (!currentPath || indent <= currentPathIndent) continue;
    if (pathFieldIndent === null) pathFieldIndent = indent;
    if (indent !== pathFieldIndent || isLightListItem(line)) continue;
    const field = line.match(/^\s*(["']?)([A-Za-z0-9_.-]+)\1\s*:\s*(.*)$/);
    if (!field) fail('OPENAPI_VALIDATION_UNAVAILABLE: unrecognized path item key; use JSON or yaml/js-yaml');
    const method = field[2];
    if (method === 'additionalOperations') {
      fail('OPENAPI_VALIDATION_UNAVAILABLE: additionalOperations requires JSON or yaml/js-yaml');
    }
    if (!HTTP_METHODS.has(method) && !(minor >= 2 && method === 'query')) {
      if (!pathMetadata(method)) fail('OPENAPI_VALIDATION_UNAVAILABLE: unexpected Path Item field ' + method);
      checkLightValue(field[3]);
      continue;
    }
    if (methods.has(method)) fail('duplicate method: ' + method + ' ' + currentPath);
    methods.add(method);
    if (field[3] && !field[3].startsWith('#')) {
      fail(`OPENAPI_VALIDATION_UNAVAILABLE: inline value for ${method.toUpperCase()} ${currentPath}; use block style, a JSON-form document or install yaml/js-yaml`);
    }
    let operationId;
    let operationFieldIndent = null;
    let readingId = false;
    for (let j = i + 1; j < lines.length; j += 1) {
      const child = lines[j];
      if (!child.trim() || child.trimStart().startsWith('#')) continue;
      const childIndent = indentOf(child);
      if (childIndent <= indent) break;
      if (operationFieldIndent === null) operationFieldIndent = childIndent;
      if (readingId && childIndent > operationFieldIndent) {
        fail('OPENAPI_VALIDATION_UNAVAILABLE: multiline operationId requires JSON or yaml/js-yaml');
      }
      if (childIndent !== operationFieldIndent || isLightListItem(child)) continue;
      const entry = child.match(/^\s*(["']?)([A-Za-z0-9_.-]+)\1\s*:(?=\s|$)\s*(.*)$/);
      if (!entry) fail('OPENAPI_VALIDATION_UNAVAILABLE: unrecognized operation field; use JSON or yaml/js-yaml');
      const value = entry[3];
      readingId = entry[2] === 'operationId';
      if (readingId) {
        if (operationId !== undefined) fail('duplicate operationId field');
        operationId = lightOperationId(value);
      } else {
        checkLightValue(value);
      }
    }
    if (!operationId?.trim()) fail(`${method.toUpperCase()} ${currentPath} missing operationId`);
    operationIds.push(operationId);
  }
  if (operationIds.length === 0) fail('paths contains no HTTP operations');
  const duplicates = operationIds.filter((id, index) => operationIds.indexOf(id) !== index);
  if (duplicates.length) fail(`duplicate operationId: ${[...new Set(duplicates)].join(',')}`);

  return operationIds;
}

// Only scan syntactically valid JSON. JSON.parse has already checked nesting
// and escaping, but silently keeps the last value for duplicate object keys.
function checkJsonKeys(raw) {
  const objects = [];
  for (const [token, colon] of raw.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
    if (token === '{') objects.push(new Set());
    else if (token === '}') objects.pop();
    else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length));
      const names = objects.at(-1);
      if (names.has(key)) fail('OPENAPI_VALIDATION_UNAVAILABLE: duplicate JSON key ' + JSON.stringify(key));
      names.add(key);
    }
  }
}

function validateRaw(raw, parser) {
  // JSON is also a YAML-compatible representation; it needs no optional parser.
  if (raw.trimStart().startsWith('{')) {
    let json;
    try { json = JSON.parse(raw); } catch (error) {
      if (!parser) fail('OPENAPI_VALIDATION_UNAVAILABLE: invalid JSON or flow-style YAML; a YAML parser is required');
    }
    if (json !== undefined) {
      checkJsonKeys(raw);
      return { mode: 'full:json', operationIds: validateParsed(json) };
    }
  }
  const operationIds = parser ? validateParsed(parser.parse(raw)) : validateText(raw);
  return { mode: parser ? `full:${parser.name}` : 'light:no-yaml-parser', operationIds };
}

function validateFile(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return validateRaw(raw, optionalParser());
}

function selfTest() {
  const valid = 'openapi: "3.0.3"\npaths:\n  /ping:\n    get:\n      operationId: ping\n      responses:\n        "200":\n          description: ok\n';
  const ids = validateText(valid);
  if (ids.join(',') !== 'ping') fail('self-test operationId mismatch');
  let duplicateRejected = false;
  try {
    validateText(`${valid}  /pong:\n    get:\n      operationId: ping\n`);
  } catch (error) {
    duplicateRejected = error.message.includes('duplicate operationId');
  }
  if (!duplicateRejected) fail('self-test did not reject duplicate operationId');
  const assert = require('node:assert/strict');
  for (const header of ['"openapi" : "3.0.3"\n\'paths\' : # APIs', "'openapi': 3.1.0\n\"paths\":"]) {
    const quoted = valid.replace(/^openapi:.*\npaths:/, header);
    assert.deepEqual(validateText(quoted), ['ping']);
    assert.throws(() => validateText(quoted + 'paths:\n'), /single openapi/);
  }
  assert.throws(() => validateText(valid.replace('paths:', 'paths: {}')), /UNAVAILABLE/);
  const list = { get: { operationId: 'list' } };
  const pointer = { $ref: '#/components/pathItems/List' };
  const referenced = { openapi: '3.1.1', paths: { '/list': pointer },
    components: { pathItems: { List: { $ref: '#/components/pathItems/Shared' }, Shared: list, Unused: { post: {} } } } };
  const parsed = doc => validateRaw(JSON.stringify(doc), null).operationIds;
  assert.deepEqual(parsed(referenced), ['list']);
  for (const key of ['get', 'g\\u0065t']) {
    const duplicate = '{"openapi":"3.1.1","paths":{"/x":{"get":{},"' + key + '" :{"operationId":"x"}}}}';
    assert.throws(() => validateRaw(duplicate, null), /duplicate JSON key/);
  }
  assert.deepEqual(parsed({ ...referenced, info: { title: 'A "key": {', 'x-items': [{ a: '}' }, { a: '{' }] } }), ['list']);
  const literal = { $ref: '#/payload/0' };
  const media = { examples: { demo: { $ref: '#/components/examples/Demo' }, inline: { value: literal } } };
  const examples = { openapi: '3.1.1', paths: { '/demo': { get: { operationId: 'demo',
    responses: { 200: { description: 'ok', content: { 'application/json': media } } } } } },
    components: { examples: { Demo: { value: literal } } } };
  assert.deepEqual(parsed(examples), ['demo']);
  delete examples.components.examples.Demo;
  assert.throws(() => parsed(examples), /unresolved/);
  media.example = literal;
  delete media.examples;
  assert.deepEqual(parsed(examples), ['demo']);
  examples.components.schemas = { example: { properties: { examples: { properties: { value: literal } } } } };
  assert.throws(() => parsed(examples), /unresolved/);
  examples.components.schemas = { parameters: { properties: { example: literal } } };
  assert.throws(() => parsed(examples), /unresolved/);
  examples.components.schemas = { Model: { example: literal, properties: { data: { examples: [literal] } } } };
  media.schema = { items: { example: literal } };
  assert.deepEqual(parsed(examples), ['demo']);
  media.schema.items.$ref = '#/components/schemas/Missing';
  assert.throws(() => parsed(examples), /unresolved/);
  referenced.paths['/ping'] = { post: { operationId: 'ping' } };
  for (const [item, error] of [[{ get: {} }, /missing operationId/], [{ post: { operationId: 'ping' } }, /duplicate operationId/],
    [pointer, /circular/], [{ $ref: 'other.yaml#/Endpoint' }, /UNAVAILABLE/], [{ $ref: '#/missing' }, /unresolved/],
    [{ $ref: '#%2Fmissing' }, /unresolved/], [[], /invalid Path Item/],
    [{ type: 'object' }, /unexpected Path Item/], [{ $ref: '#/paths/~1ping/post' }, /unexpected Path Item/]]) {
    referenced.components.pathItems.Shared = item;
    assert.throws(() => parsed(referenced), error);
  }
  referenced.components.pathItems.Shared = list;
  assert.throws(() => parsed({ ...referenced, paths: { '/list': { ...pointer, ...list } } }), /conflicting/);
  assert.deepEqual(parsed({ ...referenced, paths: { '/list': { ...pointer, post: { operationId: 'save' } } } }), ['save', 'list']);
  const extra = { openapi: '3.2.0', paths: { '/list': { query: { operationId: 'search' },
    additionalOperations: { PROPFIND: { operationId: 'props' } } } } };
  assert.deepEqual(parsed(extra), ['search', 'props']);
  for (const method of ['', 'M SEARCH', 'POST']) {
    assert.throws(() => parsed({ ...extra, paths: { '/list': { additionalOperations: { [method]: list.get } } } }), /method/);
  }
  assert.deepEqual(parsed({ ...extra, paths: { '/list': { additionalOperations: { 'M-SEARCH': list.get } } } }), ['list']);
  extra.paths['/list'].additionalOperations.PROPFIND.operationId = 'search';
  assert.throws(() => parsed(extra), /duplicate operationId/);
  assert.throws(() => parsed({ ...referenced, openapi: '3.invalid' }), /version/);
  assert.throws(() => validateText(valid.replace('3.0.3', '3.invalid')), /version/);
  assert.throws(() => validateText(valid + '    "get":\n      operationId: other\n'), /duplicate method/);
  assert.throws(() => validateText(valid + '  "/ping":\n    post:\n      operationId: other\n'), /duplicate path/);
  assert.throws(() => validateText(valid + '  /ping  :\n    post:\n      operationId: other\n'), /duplicate path/);
  assert.throws(() => validateText(valid + '  "/p\\u0069ng":\n    post:\n      operationId: other\n'), /UNAVAILABLE/);
  assert.throws(() => validateText(valid + '    AdditionalOperations: {}\n'), /UNAVAILABLE/);
  assert.deepEqual(validateText('%YAML 1.2\n---\n' + valid), ['ping']);
  assert.throws(() => validateText(valid + '---\npaths: {}\n'), /single YAML document/);
  assert.throws(() => validateText(valid + 'paths: {}\n'), /single openapi/);
  assert.throws(() => validateText(valid + '    additionalOperations:\n      PROPFIND: {}\n'), /UNAVAILABLE/);
  assert.deepEqual(validateText('---\n' + valid.replace('3.0.3', '3.2.0').replace('get:', 'query:')), ['ping']);
  for (const method of ['"post"', "'post'", 'post ']) {
    const second = valid + '  /pong:\n    ' + method + ': # second operation\n      ';
    assert.throws(() => validateRaw(second + 'summary: hello\n', null), /POST \/pong missing operationId/);
    assert.throws(() => validateRaw(second + 'operationId: ping\n', null), /duplicate operationId/);
    assert.deepEqual(validateRaw(second + 'operationId: pong\n', null).operationIds, ['ping', 'pong']);
    assert.throws(() => validateText(valid + '  /pong:\n    ' + method + ': {summary: hello}\n'),
      /OPENAPI_VALIDATION_UNAVAILABLE/);
  }
  assert.throws(() => validateText(valid + '  /pong:\n    "p\\u006fst":\n      summary: hidden\n'),
    /OPENAPI_VALIDATION_UNAVAILABLE/);
  const withId = id => valid.replace('operationId: ping', 'operationId: ' + id);
  for (const id of ['null', 'TRUE', 'false', '~', '123', '-1.5e2', '.inf', '0xFF', '[]', '{}', '*alias', '|']) {
    assert.throws(() => validateRaw(withId(id), null), /OPENAPI_VALIDATION_UNAVAILABLE|missing operationId/, id);
  }
  for (const id of ['123', 'null', 'true', '[]', 'user details', '查订单']) {
    assert.deepEqual(validateText(withId('"' + id + '" # quoted')), [id]);
    assert.deepEqual(validateText(withId("'" + id + "'")), [id]);
  }
  assert.deepEqual(validateText(withId('get.order-v2_byId')), ['get.order-v2_byId']);
  assert.throws(() => validateText(withId('"   "')), /missing operationId/);
  for (const first of ['', '""', 'ping']) {
    assert.throws(() => validateText(withId(first + '\n      "operationId": second')), /duplicate operationId field/);
  }
  assert.throws(() => validateText(withId('get\n        user') +
    '    delete:\n      operationId: "get user"\n'), /OPENAPI_VALIDATION_UNAVAILABLE/);
  assert.throws(() => validateText(valid.replace('operationId: ping', 'operationId:fake')),
    /missing operationId|OPENAPI_VALIDATION_UNAVAILABLE/);
  for (const content of ['{operationId: false,\n      x-example: {\n      operationId: fake\n      }}',
    'x-example: {\n      operationId: fake\n      }', 'summary: "line\n      operationId: fake\n      end"',
    'x-example:\n      - "line\n      operationId: fake #"',
    'x-example:\n      - a b: "line\n      operationId: fake #"',
    'x-example:\n      - "a: b": "line\n      operationId: fake #"',
    'x-example:\n      - 中文: [\n      operationId: fake #\n      ]',
    'x-example:\n      - text: "line\n      operationId: fake #"']) {
    assert.throws(() => validateText(valid + '    "post":\n      ' + content), /OPENAPI_VALIDATION_UNAVAILABLE/);
  }
  const note = '"line\n    post:\n      operationId: fake #"';
  for (const content of [note, '\n    - ' + note, '{text: ' + note + '}']) {
    assert.throws(() => validateText(valid + '    x-note: ' + content), /OPENAPI_VALIDATION_UNAVAILABLE/);
  }
  assert.deepEqual(validateText(valid + '    x-note: "line" # text\n    parameters:\n    - name: "id"\n      in: query\n' +
    '    post:\n      tags:\n      - "plain"\n      - other\n      operationId: create\n'), ['ping', 'create']);
  const inline = 'openapi: 3.0.3\npaths:\n  /ping:\n    get:\n      operationId: ping\n      ';
  for (const field of ['tags: [one, two]', 'x-empty: {} # inline', 'responses: {"200": {description: ok}}',
    'security: [{bearerAuth: []}]', 'x-example: [{text: "} # ]", operationId: fake}] # inline']) {
    assert.deepEqual(validateText(inline + field), ['ping']);
  }
  for (const field of ['x-example: {inner: {}', 'x-example: [{text: "]"}', 'x-example: [one # ]',
    'x-example: {items: [one, two}]', 'summary: "unfinished']) {
    assert.throws(() => validateText(inline + field), /OPENAPI_VALIDATION_UNAVAILABLE/);
  }
  const flexibleIndent = 'openapi: 3.0.3\npaths:\n    /items:\n        post:\n            operationId: createItem\n            responses:\n                "200":\n                    description: ok\ncomponents:\n    schemas:\n        Item:\n            type: object\n';
  if (validateText(flexibleIndent).join(',') !== 'createItem') fail('self-test rejected valid flexible indentation');
  let misplacedRejected = false;
  try {
    validateText('openapi: 3.0.3\npaths:\n  /ping:\n    parameters:\n      operationId: notAnOperation\n');
  } catch (error) {
    misplacedRejected = error.message.includes('no HTTP operations');
  }
  if (!misplacedRejected) fail('self-test accepted operationId outside an HTTP operation');
  for (const section of ['schemas', 'parameters', 'responses', 'requestBodies', 'headers']) {
    const ref = `#/components/${section}/Example`;
    const doc = {
      openapi: '3.0.3',
      paths: { '/ping': { get: { operationId: 'ping', responses: { '200': { $ref: ref } } } } },
      components: { [section]: { Example: { description: 'fixture' } } }
    };
    if (validateRaw(JSON.stringify(doc), null).mode !== 'full:json') fail('JSON reference validation unavailable');
    delete doc.components[section].Example;
    let rejected = false;
    try { validateRaw(JSON.stringify(doc), null); } catch (error) { rejected = error.message.includes('unresolved local $ref'); }
    if (!rejected) fail(`missing ${section} reference was accepted`);
    rejected = false;
    try { validateRaw(`${valid}components:\n  ${section}:\n    Example:\n      $ref: "${ref}"\n`, null); }
    catch (error) { rejected = error.message.includes('OPENAPI_VALIDATION_UNAVAILABLE'); }
    if (!rejected) fail(`YAML ${section} reference silently passed without a parser`);
  }
  let nestedPathsRejected = false;
  try { validateText('openapi: 3.0.3\ninfo:\n  paths:\n    /ping:\n      get:\n        operationId: fake\n'); }
  catch (error) { nestedPathsRejected = error.message.includes('missing paths mapping'); }
  if (!nestedPathsRejected) fail('nested paths mapping was accepted as top-level paths');
  // IDs and methods inside response examples are data, not operation metadata.
  const nestedExample = 'openapi: 3.0.3\npaths:\n  /ping:\n    get:\n      responses:\n        "200":\n          description: ok\n          content:\n            application/json:\n              example:\n                operationId: nestedId\n';
  for (const raw of [nestedExample, JSON.stringify({ openapi: '3.0.3', paths: {
    '/ping': { get: { responses: { '200': { description: 'ok', example: { operationId: 'nestedId' } } } } }
  } })]) {
    let rejected = false;
    try { validateRaw(raw, null); } catch (error) { rejected = error.message.includes('missing operationId'); }
    if (!rejected) fail('nested example operationId was accepted as operation metadata');
  }
  const withRealId = nestedExample.replace('    get:\n', '    get:\n      operationId: actualId\n');
  if (validateText(withRealId).join(',') !== 'actualId') fail('nested example overwrote the real operationId');
  const nestedMethod = valid + '          example:\n            post:\n              operationId: nestedMethod\n';
  if (validateText(nestedMethod).join(',') !== 'ping') fail('nested example was counted as an HTTP operation');
  const nestedPath = valid + '          example:\n            /not-a-path:\n              get:\n                operationId: nestedPath\n';
  if (validateText(nestedPath).join(',') !== 'ping') fail('nested example was counted as an API path');
  // Quoted keys, colon paths and commented method lines used to drop whole operations and still "pass".
  const awkward = 'openapi: 3.0.3\npaths:\n  "/quoted/{id}":\n    get: # list\n      operationId: quoted # trailing\n  /users:batchGet:\n    post:\n      operationId: batchGet\n';
  if (validateText(awkward).join(',') !== 'quoted,batchGet') fail('quoted/colon paths or commented method lines were skipped');
  let quotedMissing = false;
  try { validateText(awkward.replace('      operationId: quoted # trailing\n', '      summary: no id\n')); }
  catch (error) { quotedMissing = error.message.includes('GET /quoted/{id} missing operationId'); }
  if (!quotedMissing) fail('a quoted path without operationId was accepted');
  let inlineRejected = false;
  try { validateText('openapi: 3.0.3\npaths:\n  /ping:\n    get: {operationId: ping}\n'); }
  catch (error) { inlineRejected = error.message.includes('OPENAPI_VALIDATION_UNAVAILABLE'); }
  if (!inlineRejected) fail('an inline method value was silently skipped');
  const pointerDoc = { components: { schemas: { 'A/B ~': { type: 'string' } } } };
  if (!resolvePointer(pointerDoc, '#/components/schemas/A~1B%20~0')) fail('escaped local pointer was rejected');
  if (resolvePointer(pointerDoc, '#/components/schemas/toString')) fail('inherited property was accepted as a ref');
  console.log('ok validate-openapi self-test passed');
}

// Evaluation must never load parsers from the workspace produced by the agent.
module.exports = { validateArtifact: raw => validateRaw(raw.replace(/^\uFEFF/, ''), optionalParser([__dirname])) };

if (require.main === module) try {
  if (process.argv[2] === '--self-test') {
    selfTest();
  } else {
    const input = process.argv[2];
    if (!input) fail('usage: validate-openapi.js <openapi.yaml> | --self-test');
    const file = path.resolve(input);
    if (!fs.existsSync(file)) fail(`file not found: ${file}`);
    const result = validateFile(file);
    console.log(`OPENAPI_VALIDATION_MODE=${result.mode}`);
    console.log(`ok OpenAPI validation passed (${result.mode}); operationIds=${result.operationIds.join(',')}`);
    if (result.mode.startsWith('light:')) console.log('note: YAML parser and actual Apifox import were not verified');
  }
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exit(1);
}
