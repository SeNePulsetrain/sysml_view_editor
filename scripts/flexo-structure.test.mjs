import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawing } from './flexo-rename.mjs';
import {
  changedPayloads,
  prepareStructure,
  verifyStructureBase,
  verifyRestoredElements,
} from './flexo-structure.mjs';
import { checkMutation } from './flexo-structure-graph.mjs';
import {
  checkedStructure,
  elementCount,
  idMap,
  nextOriginals,
  originalSource,
  verifyProjection,
} from './flexo-structure-identity.mjs';
import { record } from './flexo-checkpoint.mjs';

const id = (n) => 'abcdef01-0000-4000-8000-' + String(n).padStart(12, '0');
const ref = (n) => ({ '@id': id(n) });
const part = (n, type, props = {}) => ({ ...ref(n), '@type': type, ...props });
const frame =
  drawing.slice(0, -2) +
  '    part def Frame {\n        part corner : Drawing::Ring;\n        attribute size = 1;\n    }\n}\n';

test('a compensating projection must restore every API field except first-rename scope', () => {
  const root = part(1, 'Package', {
    declaredName: 'Garden',
    qualifiedName: 'Garden',
  });
  const member = part(2, 'PartUsage', { declaredName: 'leaf' });
  const before = { project: id(10), elements: [root, member] };
  const scoped = { ...root, 'sysx:projectId': before.project };
  verifyRestoredElements(before, [member, root], 'value');
  verifyRestoredElements(before, [member, scoped], 'rename');
  assert.equal(root['sysx:projectId'], undefined);
  for (const restored of [
    [root, member],
    [scoped, { ...member, '@id': id(3) }],
    [scoped, { ...member, hidden: true }],
    [{ ...scoped, 'sysx:projectId': id(11) }, member],
    [scoped],
  ])
    assert.throws(() => verifyRestoredElements(before, restored, 'rename'));
  assert.throws(() =>
    verifyRestoredElements(before, [member, scoped], 'retype'),
  );
});

test('checkout history follows owner and order after inserting a Canvas usage before a renamed nested part', () => {
  const text = frame.replace('part corner', 'part edge');
  const originals = ['mark', 'label', 'corner'];
  assert.equal(originalSource(text, originals), frame);
  const expanded = text.replace(
    '    }\n    part def Frame',
    '        part edge : Frame;\n    }\n    part def Frame',
  );
  const names = nextOriginals(
    checkedStructure(text),
    originals,
    checkedStructure(expanded),
  );
  assert.deepEqual(names, ['mark', 'label', 'edge', 'corner']);
  assert.equal(
    originalSource(expanded, names),
    expanded.replace('edge : Drawing::Ring', 'corner : Drawing::Ring'),
  );
  const state = record(
    { name: 'Drawing-' + id(1), project: id(2), branch: id(3) },
    {
      project: id(2),
      branch: id(3),
      commit: id(4),
      editable: expanded,
      originalNames: names,
    },
    { head: id(4), tag: '"etag"' },
    id(5),
  );
  assert.equal(state.editable, expanded);
  assert.deepEqual(state.originalNames, names);
  for (const invalid of [
    names.slice(1),
    names.with(2, 'mark'),
    names.with(1, null),
    names.with(3, 'Frame'),
  ])
    assert.throws(() => originalSource(expanded, invalid));
});

test('unsupported edits fail before any converter or server request', async () => {
  let calls = 0;
  const converter = {
    compile() {
      calls++;
      throw new Error('unexpected compile');
    },
  };
  for (const text of [
    frame,
    frame
      .replace('part corner', 'part renamed')
      .replace('size = 1', 'size = 2'),
    frame.replace('Drawing::Ring', 'Drawing::Frame'),
    frame.replace('size = 1', 'size = -1'),
  ]) {
    await assert.rejects(
      prepareStructure({ editable: frame }, text, converter),
      /exactly one/,
    );
  }
  assert.equal(calls, 0);
});

const valueEdit = {
  kind: 'value',
  owner: 'Frame',
  newName: 'size',
  oldName: 'size',
  oldType: '1',
  newType: '0',
};
const attributeElements = [
  part(1, 'PartDefinition', {
    qualifiedName: 'Drawing::Frame',
    ownedRelationship: [ref(2)],
  }),
  part(2, 'FeatureMembership', {
    owningRelatedElement: ref(1),
    ownedRelatedElement: [ref(3)],
  }),
  part(3, 'AttributeUsage', {
    declaredName: 'size',
    qualifiedName: 'Drawing::Frame::size',
    owningRelationship: ref(2),
    ownedRelationship: [ref(4)],
    value: ref(5),
  }),
  part(4, 'FeatureValue', {
    owningRelatedElement: ref(3),
    ownedRelatedElement: [ref(5)],
  }),
  part(5, 'LiteralInteger', { value: 1, owningRelationship: ref(4) }),
  part(6, 'Package', { declaredName: 'Drawing', qualifiedName: 'Drawing' }),
];

test('a value update changes the linked literal and no unrelated owner, mirror or identity', () => {
  const after = structuredClone(attributeElements);
  after[4].value = 0;
  checkMutation(attributeElements, after, after, valueEdit);
  assert.deepEqual(changedPayloads(attributeElements, after, valueEdit), [
    after[4],
  ]);
  const moved = structuredClone(after);
  moved[1].owningRelatedElement = ref(6);
  assert.throws(() =>
    checkMutation(attributeElements, moved, moved, valueEdit),
  );
  assert.throws(
    () => changedPayloads(attributeElements, moved, valueEdit),
    /Unexpected change/,
  );
  assert.throws(
    () => changedPayloads(attributeElements, after.toSpliced(4, 1), valueEdit),
    /disappeared/,
  );
  assert.throws(() =>
    checkMutation(attributeElements, after, after, {
      ...valueEdit,
      oldType: '2',
    }),
  );
  const other = structuredClone(after);
  other[3].ownedRelatedElement = [ref(9)];
  assert.throws(() =>
    checkMutation(attributeElements, other, other, valueEdit),
  );
});

test('a new definition must be owned by this package through the new membership', () => {
  const original = part(1, 'Package', {
    declaredName: 'Drawing',
    qualifiedName: 'Drawing',
    ownedRelationship: [],
  });
  const owner = { ...original, ownedRelationship: [ref(2)] };
  const link = part(2, 'OwningMembership', {
    owningRelatedElement: ref(1),
    ownedRelatedElement: [ref(3)],
  });
  const target = part(3, 'PartDefinition', {
    qualifiedName: 'Drawing::Frame',
    declaredName: 'Frame',
    owningRelationship: ref(2),
  });
  const edit = { kind: 'definition', owner: 'Drawing', newName: 'Frame' };
  const valid = [owner, link, target];
  checkMutation([original], valid, valid, edit);
  for (const invalid of [
    [original, link, target],
    [owner, { ...link, ownedRelatedElement: [ref(1)] }, target],
    [owner, link, { ...target, ownedRelationship: [ref(2)] }],
    [...valid, part(4, 'FeatureMembership')],
  ])
    assert.throws(() => checkMutation([original], invalid, invalid, edit));
});

test('comparison includes raw notation, every API field and case-insensitive ID uniqueness', () => {
  const expected = { notation: 'checked', elements: attributeElements };
  const read = {
    text: 'checked',
    elements: attributeElements.toReversed(),
    count: attributeElements.length,
    pages: 2,
  };
  verifyProjection(read, expected);
  assert.throws(
    () => idMap([ref(1), { '@id': id(1).toUpperCase() }]),
    /Duplicate/,
  );
  for (const change of [
    { pages: 0 },
    { pages: read.count + 1 },
    { count: 4 },
    { text: 'other' },
    { elements: read.elements.slice(1) },
    { elements: read.elements.with(0, { ...read.elements[0], value: 2 }) },
  ])
    assert.throws(() => verifyProjection({ ...read, ...change }, expected));
});

const garden = 'package Garden {\n    part def Plot;\n}\n';
const gardenRoot = part(1, 'Package', {
  declaredName: 'Garden',
  qualifiedName: 'Garden',
  ownedRelationship: [ref(2)],
});
const plot = part(3, 'PartDefinition', {
  declaredName: 'Plot',
  qualifiedName: 'Garden::Plot',
  owningRelationship: ref(2),
});

test('a custom checkout requires the exact package, root and explicit name history', async () => {
  const elements = [
    gardenRoot,
    part(2, 'OwningMembership', {
      owningRelatedElement: ref(1),
      ownedRelatedElement: [ref(3)],
    }),
    plot,
    part(4, 'Namespace'),
    part(5, 'OwningMembership'),
  ];
  const before = {
    project: id(10),
    branch: id(11),
    commit: id(12),
    text: garden,
    editable: garden,
    originalNames: [],
    count: elements.length,
    pages: 1,
    elements,
  };
  const converter = { compile: () => elements, print: () => garden };
  const base = await verifyStructureBase(before, converter);
  assert.deepEqual(base.originals, []);
  assert.equal(base.text, garden);
  for (const change of [
    { originalNames: undefined },
    { originalNames: ['mark', 'label'] },
    { editable: undefined },
    { editable: garden.replace('Plot', 'Other') },
    { editable: garden.replace('Garden', 'Other') },
    { elements: elements.with(3, { ...gardenRoot, ...ref(4) }) },
  ])
    await assert.rejects(
      verifyStructureBase({ ...before, ...change }, converter),
    );
  assert.equal(elementCount(checkedStructure(drawing)), 19);
  const expanded = garden.replace(
    'Plot;',
    'Plot {\n        part row : Garden::Crop;\n    }\n    part def Crop;',
  );
  const next = checkedStructure(expanded);
  assert.equal(elementCount(next), 12);
  assert.deepEqual(nextOriginals(checkedStructure(garden), [], next), ['row']);
  assert.equal(
    originalSource(expanded.replace('part row', 'part bed'), ['row']),
    expanded,
  );
});

test('the first typed part can open a leaf and retype only within its package', () => {
  const crop = part(4, 'PartDefinition', { qualifiedName: 'Garden::Crop' });
  const tree = part(5, 'PartDefinition', { qualifiedName: 'Garden::Tree' });
  const before = [gardenRoot, plot, crop, tree];
  const after = [
    gardenRoot,
    { ...plot, ownedRelationship: [ref(6)] },
    crop,
    tree,
    part(6, 'FeatureMembership', {
      owningRelatedElement: ref(3),
      ownedRelatedElement: [ref(7)],
    }),
    part(7, 'PartUsage', {
      declaredName: 'row',
      qualifiedName: 'Garden::Plot::row',
      owningRelationship: ref(6),
      ownedRelationship: [ref(8), ref(9)],
    }),
    part(8, 'FeatureTyping', {
      owningRelatedElement: ref(7),
      typedFeature: ref(7),
      type: ref(4),
    }),
    part(9, 'OwningMembership', {
      owningRelatedElement: ref(7),
      ownedRelatedElement: [ref(10)],
    }),
    part(10, 'Multiplicity', { owningRelationship: ref(9) }),
  ];
  const edit = {
    kind: 'addition',
    owner: 'Plot',
    newName: 'row',
    newType: 'Crop',
  };
  checkMutation(before, after, after, edit);
  assert.deepEqual(changedPayloads(before, after, edit), [
    after[1],
    ...after.slice(4),
  ]);
  assert.equal(plot.ownedRelationship, undefined);
  const retype = {
    ...edit,
    kind: 'retype',
    oldName: 'row',
    oldType: 'Crop',
    newType: 'Tree',
  };
  const changed = after.with(6, { ...after[6], type: ref(5) });
  checkMutation(after, changed, changed, retype);
  const foreign = changed.with(3, { ...tree, qualifiedName: 'Drawing::Tree' });
  assert.throws(() => checkMutation(after, changed, foreign, retype));
});
