import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  inspectImport,
  maxImportBytes,
  validAlias,
} from '../src/lib/workbench/entry/import-source.ts';

const minimal = 'package Garden {part def Plot;}';
const canonical = [
  'package Garden {',
  '    part def Plot {',
  '        part oak : Garden::Tree;',
  '        attribute count = 0;',
  '        part pine : Tree;',
  '    }',
  '    part def Tree {',
  '        attribute age = 999999;',
  '    }',
  '}',
  '',
].join('\n');

function reject(source, reason) {
  const result = inspectImport(source);
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result).sort(), ['error', 'ok']);
  assert.match(result.error, reason);
  assert.doesNotMatch(result.error, /PrivateMarker/);
}

test('normalizes only whitespace and keeps member order, type spelling and integer tokens', () => {
  const compact =
    'package Garden{part def Plot{part oak:Garden::Tree;attribute count=0;part pine:Tree;}part def Tree{attribute age=999999;}}';
  const multiline =
    '\uFEFF\r\n\tpackage\tGarden \r\n{\r\n  part\r\ndef Plot{\n' +
    'part oak:\tGarden ::\r\n Tree;\n\nattribute count=0 ;part pine : Tree;\r\n}' +
    '\r\npart def Tree {attribute age = \n999999;}\n}\t';
  for (const text of [compact, multiline, canonical]) {
    assert.deepEqual(inspectImport(text), {
      ok: true,
      text: canonical,
      packageName: 'Garden',
      rootName: 'Plot',
      definitions: 2,
      parts: 2,
      attributes: 2,
    });
  }
});

test('counts the BOM and raw UTF-8 bytes separately from the formatted source', () => {
  const exact = '\uFEFF' + minimal.padEnd(maxImportBytes - 3);
  assert.deepEqual(inspectImport(exact), {
    ok: true,
    text: 'package Garden {\n    part def Plot;\n}\n',
    packageName: 'Garden',
    rootName: 'Plot',
    definitions: 1,
    parts: 0,
    attributes: 0,
  });
  reject(exact + ' ', /16 KiB/);
  reject(null, /UTF-8/);
  reject(minimal + '\uD800', /UTF-8/);
  reject(minimal + '\uFFFD', /UTF-8/);
  const pkg = 'P'.repeat(64),
    type = 'T'.repeat(64);
  const parts = Array.from(
    { length: 12 },
    (_, i) =>
      'part ' + ('p' + i).padEnd(64, '_') + ':' + pkg + '::' + type + ';',
  );
  const attributes = Array.from(
    { length: 8 },
    (_, i) => 'attribute ' + ('a' + i).padEnd(64, '_') + '=999999;',
  );
  const extra = ['A', 'B', 'C'].map(
    (name) => 'part def ' + name.repeat(64) + ';',
  );
  const raw =
    'package ' +
    pkg +
    '{part def Root{' +
    parts.join('') +
    attributes.join('') +
    '}part def ' +
    type +
    ';' +
    extra.join('') +
    '}';
  assert.ok(raw.length < maxImportBytes);
  reject(raw, /3500/);
});

test('reports original lines without echoing unsupported comments, metadata or trailing input', () => {
  for (const comment of [
    '// PrivateMarker',
    '/* PrivateMarker */',
    'doc /* PrivateMarker */',
  ])
    reject('\uFEFF\r\n\r\n' + comment + '\r\n' + minimal, /Line 3.*Comments/);
  reject(
    'package Garden {\n @PrivateMarker\n part def Plot;}',
    /Line 2.*metadata/,
  );
  reject(minimal + '\npackage PrivateMarker {}', /Line 2.*extra content/);
  reject('package Garden {part def Plot {\n port PrivateMarker;}}', /Line 2/);
  reject(minimal.replace('Garden', 'Drawing'), /Drawing.*reserved/);
});

test('refuses split or joined tokens, invalid numbers and unsupported notation', () => {
  for (const source of [
    '',
    'packageGarden {part def Plot;}',
    'package Garden {partdef Plot;}',
    'package Garden {part defPlot;}',
    'package Garden {part def Pl ot;}',
    'package Garden {part def Plot {}}',
    'package Garden {part def Plot;',
    minimal + '\0',
    '\uFEFF\uFEFF' + minimal,
    canonical.replace('::', ': :'),
    canonical.replace('part oak', 'partoak'),
    canonical.replace('Tree;', 'Tree[2];'),
    canonical.replace('oak', "'oak'"),
    ...['-1', '+1', '00', '10 0', '1e2', '1.0', '1000000', '9_0'].map((value) =>
      canonical.replace('count = 0', 'count = ' + value),
    ),
  ])
    reject(source, /Line \d+/);
});

test('requires a valid structure including root, package, ownership and local types', () => {
  reject(
    canonical.replace('Garden::Tree', 'Other::Tree'),
    /Line 3.*another package/,
  );
  reject(canonical.replace('pine : Tree', 'pine : Plot'), /Line 5.*root/);
  reject(canonical.replace('pine : Tree', 'pine : Missing'), /Line 5.*missing/);
  reject(
    canonical.replace('pine : Tree', 'count : Tree'),
    /Line 5.*unique names/,
  );
  reject(
    canonical.replace('attribute age = 999999;', 'part loop : Tree;'),
    /Line 8.*cycle/,
  );
  reject(
    canonical.replace(
      'part def Tree {',
      'part def A; part def B; part def C; part def D; part def Tree {',
    ),
    /Line 7.*5 definitions/,
  );
});

test('maps structural errors to original declarations even after whitespace normalization', () => {
  const header = '\uFEFFpackage Garden {part def Plot;\r\n\r\n part def Tree {';
  reject(header + 'part PrivateMarker:Tree;}}', /Line 3.*cycle/);
  reject(
    header + '\npart leaf:Limb;} part def Limb {\n\npart branch:Tree;}}',
    /Line 6.*cycle/,
  );
  reject(header + '\nattribute Tree = 1;}}', /Line 4.*distinct/);
  reject(header + 'attribute a=0;}\npart def Garden;}', /Line 4.*unique names/);
  reject(header + '\npart\nleaf:PrivateMarker;}}', /Line 4.*missing/);
  const fields = (n, make) =>
    Array.from({ length: n }, (_, i) => '\n' + make(i)).join('');
  reject(
    header + fields(9, (i) => 'attribute x' + i + ' = 0;') + '}}',
    /Line 12.*8 attributes/,
  );
  reject(
    header + fields(13, (i) => 'part x' + i + ' : Leaf;') + '} part def Leaf;}',
    /Line 16.*12 parts/,
  );
});

test('aliases use the local library rules and exclude its reserved slot', () => {
  for (const alias of ['a', 'garden-2', 'z'.repeat(24)])
    assert.equal(validAlias(alias), true);
  for (const alias of [
    '',
    'demo',
    'A',
    '0a',
    '../a',
    'a_b',
    'a\n',
    'z'.repeat(25),
    null,
    undefined,
  ])
    assert.equal(validAlias(alias), false);
});
