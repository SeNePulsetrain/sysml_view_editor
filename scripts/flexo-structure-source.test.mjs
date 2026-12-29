import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  parseStructure,
  structureChange,
  structureDraft,
} from '../src/lib/workbench/entry/drawing-source.ts';

const seed = readFileSync(
  new URL('../tests/fixtures/flexo-drawing.sysml', import.meta.url),
  'utf8',
);
const withFrame = seed.slice(0, -2) + '    part def Frame;\n}\n';
const corner = 'part corner : Drawing::Dot;';
const count = 'attribute count = 0;';

function frameBody(children, source = withFrame) {
  const lines = children.map((child) => '        ' + child + '\n').join('');
  return source.replace('Frame;', 'Frame {\n' + lines + '    }');
}

function checkEdit(before, edit, after, selected = edit.newName) {
  assert.deepEqual(structureChange(before, after), edit);
  const start = after.lastIndexOf(selected);
  assert.deepEqual(structureDraft(before, edit), {
    text: after,
    start,
    end: start + selected.length,
  });
}

test('a new definition opens for its first child and keeps mixed declaration order', () => {
  const create = { oldName: null, oldType: null };
  checkEdit(
    seed,
    {
      ...create,
      kind: 'definition',
      owner: 'Drawing',
      newName: 'Frame',
      newType: 'Frame',
    },
    withFrame,
  );
  const addition = {
    ...create,
    kind: 'addition',
    owner: 'Frame',
    newName: 'corner',
    newType: 'Dot',
  };
  const first = frameBody([corner]);
  checkEdit(withFrame, addition, first);
  assert.deepEqual(
    structureChange(withFrame, frameBody(['part corner : Dot;'])),
    addition,
  );
  const mixed = frameBody([corner, count]);
  checkEdit(
    first,
    {
      ...create,
      kind: 'attribute',
      owner: 'Frame',
      newName: 'count',
      newType: '0',
    },
    mixed,
  );
  checkEdit(
    mixed,
    { ...addition, newName: 'center' },
    frameBody([corner, count, 'part center : Drawing::Dot;']),
  );
  checkEdit(
    mixed,
    {
      kind: 'value',
      owner: 'Frame',
      oldName: 'count',
      newName: 'count',
      oldType: '0',
      newType: '999999',
    },
    frameBody([corner, 'attribute count = 999999;']),
    '999999',
  );
  const model = parseStructure(mixed);
  assert.deepEqual(model.owners, ['Canvas', 'Frame']);
  assert.deepEqual(model.types, ['Dot', 'Ring', 'Frame']);
  assert.deepEqual(model.attributes, [
    { owner: 'Frame', name: 'count', value: '0' },
  ]);
});

test('Canvas can reference a custom type while a cyclic draft is rejected', () => {
  const before = frameBody([corner]);
  const addition = {
    kind: 'addition',
    owner: 'Canvas',
    oldName: null,
    oldType: null,
    newName: 'outline',
    newType: 'Frame',
  };
  checkEdit(
    before,
    addition,
    before.replace(
      'part label : Dot;',
      'part label : Dot;\n        part outline : Drawing::Frame;',
    ),
  );
  assert.equal(
    structureDraft(before, { ...addition, owner: 'Frame' }),
    undefined,
  );
});

test('the same qualified declaration in two owners edits only the chosen occurrence', () => {
  const source = withFrame.replace('part mark : Dot;', corner);
  const both = frameBody([corner], source);
  assert.deepEqual(parseStructure(both).parts.at(-1), {
    owner: 'Frame',
    name: 'corner',
    type: 'Dot',
    reference: 'Drawing::Dot',
    typeStart: both.lastIndexOf('Dot'),
  });
  const part = { owner: 'Frame', oldName: 'corner', oldType: 'Dot' };
  const retype = {
    ...part,
    kind: 'retype',
    newName: 'corner',
    newType: 'Ring',
  };
  const changed = frameBody(['part corner : Drawing::Ring;'], source);
  checkEdit(both, retype, changed, 'Ring');
  const rename = { ...part, kind: 'rename', newName: 'tip', newType: 'Dot' };
  checkEdit(both, rename, frameBody(['part tip : Drawing::Dot;'], source));
  assert.equal(structureDraft(changed, rename), undefined);
  assert.equal(
    structureChange(both, frameBody(['part corner : Ring;'], source)),
    undefined,
  );
});

test('rejects simultaneous changes, moves and reordered declarations', () => {
  const first = frameBody([corner, count]);
  for (const after of [
    first,
    frameBody([count, corner]),
    frameBody(['part tip : Drawing::Ring;', count]),
    frameBody([corner, 'attribute count = 1;']).replace(
      'part mark',
      'part spot',
    ),
    frameBody([count]).replace(
      'part mark : Dot;',
      'part mark : Dot;\n        ' + corner,
    ),
  ])
    assert.equal(structureChange(first, after), undefined, after);
});

test('rejects invalid names, unresolved types, ownership cycles and invalid values', () => {
  for (const invalid of [
    frameBody([corner, 'attribute corner = 1;']),
    frameBody(['part Dot : Ring;']),
    frameBody(['part tip : Missing;']),
    frameBody(['part selfLink : Frame;']),
    frameBody(['part child : Layer;']).slice(0, -2) +
      '    part def Layer {\n        part link : Drawing::Frame;\n    }\n}\n',
    ...['-1', '1.5', '1000000'].map((value) =>
      frameBody(['attribute count = ' + value + ';']),
    ),
  ])
    assert.equal(parseStructure(invalid), undefined, invalid);
});

test('limits count definitions, parts and attributes across the whole drawing', () => {
  const extras = Array.from({ length: 10 }, (_, i) => 'part p' + i + ' : Dot;');
  const attributes = Array.from(
    { length: 8 },
    (_, i) => 'attribute a' + i + ' = 0;',
  );
  const source = withFrame.replace(
    'part mark : Dot;',
    'part mark : Dot;\n        ' + attributes[0],
  );
  const full =
    frameBody([...extras, ...attributes.slice(1)], source).slice(0, -2) +
    '    part def A;\n    part def B;\n    part def C;\n}\n';
  assert.ok(parseStructure(full));
  assert.equal(
    parseStructure(full.replace('def C;', 'def C;\n    part def D;')),
    undefined,
  );
  for (const child of ['part extra : Dot;', 'attribute extra = 1;']) {
    assert.equal(
      parseStructure(full.replace('part p0', child + '\n        part p0')),
      undefined,
    );
  }
});

const emptyGarden = 'package Garden {\n    part def Plot;\n}\n';
const garden = 'package Garden {\n    part def Plot;\n    part def Tree;\n}\n';
const planted = garden.replace(
  'Plot;',
  'Plot {\n        part oak : Garden::Tree;\n    }',
);
const oak = {
  kind: 'addition',
  owner: 'Plot',
  oldName: null,
  oldType: null,
  newName: 'oak',
  newType: 'Tree',
};

test('a single empty root accepts its first type, qualified part and attribute', () => {
  const initial = parseStructure(emptyGarden);
  assert.equal(initial?.packageName, 'Garden');
  assert.deepEqual(initial.owners, ['Plot']);
  assert.deepEqual(initial.types, []);
  checkEdit(
    emptyGarden,
    {
      kind: 'definition',
      owner: 'Garden',
      oldName: null,
      oldType: null,
      newName: 'Tree',
      newType: 'Tree',
    },
    garden,
  );
  checkEdit(garden, oak, planted);
  assert.deepEqual(
    structureChange(garden, planted.replace('Garden::Tree', 'Tree')),
    oak,
  );
  const model = parseStructure(planted);
  assert.deepEqual(model.owners, ['Plot', 'Tree']);
  assert.deepEqual(model.types, ['Tree']);
  assert.deepEqual(model.parts, [
    {
      owner: 'Plot',
      name: 'oak',
      type: 'Tree',
      reference: 'Garden::Tree',
      typeStart: planted.indexOf('Tree'),
    },
  ]);
  checkEdit(
    planted,
    {
      ...oak,
      kind: 'attribute',
      newName: 'height',
      newType: '12',
    },
    planted.replace(
      'Garden::Tree;',
      'Garden::Tree;\n        attribute height = 12;',
    ),
  );
});

test('a type reference can only qualify its own package and cannot target the root', () => {
  for (const reference of [
    'Drawing::Tree',
    'Plot::Tree',
    'garden::Tree',
    'Garden::Plot::Tree',
    'Garden::Plot',
  ]) {
    const misplaced = planted.replace('Garden::Tree', reference);
    assert.equal(parseStructure(misplaced), undefined, reference);
    assert.equal(structureChange(garden, misplaced), undefined, reference);
  }
  assert.equal(structureDraft(garden, { ...oak, owner: 'Canvas' }), undefined);
  assert.equal(
    structureDraft(garden, { ...oak, newType: 'Garden::Tree' }),
    undefined,
  );
  assert.equal(
    structureChange(garden, planted.replaceAll('Garden', 'Orchard')),
    undefined,
  );
});
