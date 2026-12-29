import assert from 'node:assert/strict';
import { test } from 'node:test';
import { additionPlan } from './flexo-addition.mjs';
import { flexoPayload, localConverter } from './flexo-convert.mjs';
import { partNames, plainDrawing } from './flexo-drawing.mjs';

const id = (n) => '1a000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ref = (n) => ({ '@id': id(n) });
const row = (n, type, fields = {}) => ({ ...ref(n), '@type': type, ...fields });

function model() {
  const membership = [ref(4), ref(5)],
    parts = [ref(6), ref(7)];
  const canvas = row(3, 'PartDefinition', {
    qualifiedName: 'Drawing::Canvas',
    'sysx:sourceEndLine': 6,
    ownedMembership: membership,
    ownedRelationship: membership,
    ownedFeatureMembership: membership,
    ownedMember: parts,
    ownedFeature: parts,
    ownedElement: parts,
    usage: [...parts, ref(101)],
    ownedUsage: parts,
    ownedOccurrence: parts,
    ownedItem: parts,
    ownedPart: parts,
  });
  const base = [
    row(1, 'Package', { declaredName: 'Drawing', 'sysx:sourceEndLine': 7 }),
    row(2, 'PartDefinition', { qualifiedName: 'Drawing::Dot' }),
    canvas,
  ];
  const extended = [
    { ...base[0], 'sysx:sourceEndLine': 8 },
    base[1],
    { ...canvas, 'sysx:sourceEndLine': 7 },
    row(8, 'PartUsage', {
      qualifiedName: 'Drawing::Canvas::extra',
      owningRelationship: ref(9),
    }),
    row(9, 'FeatureMembership', {
      owningRelatedElement: ref(3),
      ownedRelatedElement: [ref(8)],
    }),
    row(10, 'Multiplicity'),
    row(11, 'FeatureTyping', {
      type: ref(2),
      typedFeature: ref(8),
      general: ref(2),
      target: [ref(2)],
      relatedElement: [ref(8), ref(2)],
      specific: ref(8),
      source: [ref(8)],
    }),
    row(12, 'OwningMembership', {
      owningRelatedElement: ref(8),
      ownedRelatedElement: [ref(10)],
    }),
  ];
  for (const [key, value] of Object.entries(canvas)) {
    if (!Array.isArray(value)) continue;
    extended[2][key] = value.toSpliced(
      2,
      0,
      value === membership ? ref(9) : ref(8),
    );
  }
  return {
    before: { elements: structuredClone(base) },
    proposed: structuredClone(extended),
  };
}

test('adding a typed part changes only the two parents and five new objects', () => {
  const { before, proposed } = model();
  const plan = additionPlan(before, proposed, 'extra', 2);
  assert.deepEqual({ before, proposed }, model());
  assert.equal(plan.oldName, null);
  assert.equal(plan.element, id(8));
  assert.deepEqual(
    plan.change.change.map((e) => e.identity['@id']),
    [1, 3, 8, 9, 10, 11, 12].map(id),
  );
  for (const item of plan.change.change)
    assert.equal(item.payload['@id'], item.identity['@id']);
});

test('rejects altered owner, missing typing, reordered links or unrelated changes', () => {
  for (const breakGraph of [
    (a) => a.splice(6, 1),
    (a) => (a[6].general = ref(3)),
    (a) => a[6].relatedElement.reverse(),
    (a) => a[6].target.push(ref(3)),
    (a) => a[4].ownedRelatedElement.push(ref(6)),
    (a) => a[7].ownedRelatedElement.push(ref(8)),
    (a) => (a[5]['@id'] = id(1).toUpperCase()),
    (a) => (a[6].type = ref(3)),
    (a) => (a[6].typedFeature = ref(6)),
    (a) => (a[7].ownedRelatedElement = [ref(6)]),
    (a) => (a[4].owningRelatedElement = ref(2)),
    (a) => (a[4].ownedRelatedElement = [ref(7)]),
    (a) => a[2].usage.reverse(),
    (a) => a[2].ownedFeature.splice(0, 1),
    (a) => (a[1].declaredName = 'changed'),
    (a) => (a[0]['sysx:sourceEndLine'] = 7),
    (a) => a.push(row(13, 'PartUsage')),
    (a) => (a[3]['@id'] = id(2)),
  ]) {
    const { before, proposed } = model();
    breakGraph(proposed);
    assert.throws(() => additionPlan(before, proposed, 'extra', 2));
  }
});

test('requires a bounded, unique sequence of typed part identifiers', () => {
  const names = Array.from({ length: 12 }, (_, i) => 'point' + i);
  assert.deepEqual(partNames(plainDrawing(names)), names);
  for (const invalid of [
    names.slice(0, 1),
    [...names, 'another'],
    ['a', 'a'],
    ['a', 'b"'],
    ['first', 'x'.repeat(65)],
  ]) {
    assert.throws(() => partNames(plainDrawing(invalid)));
  }
});

test('normalizes only the two verified completion mirrors', () => {
  const source = { 'sysx:completedProperties': ['z', 'a'], name: 'test' };
  assert.deepEqual(flexoPayload(source), {
    ...source,
    completedProperties: ['z', 'a'],
    'sysx:completedProperties': ['a', 'z'],
  });
  for (const bad of [
    {},
    { ...source, completedProperties: [] },
    { 'sysx:completedProperties': ['x', 'x'] },
    { 'sysx:completedProperties': [1] },
  ]) {
    assert.throws(() => flexoPayload(bad));
  }
});

test('converts only on the fixed loopback endpoint with no bearer and rejects diagnostics', async (t) => {
  const records = [];
  const source = {
    fromFormat: 'sysml',
    toFormat: 'api-json',
    content: '[{"sysx:completedProperties":["name"]}]',
  };
  const pending = [
    source,
    { ...source, diagnostics: [{}] },
    { ...source, error: 'bad' },
    { ...source, toFormat: 'sysml' },
    null,
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    records.push({ url, options });
    const body = pending.shift();
    return body ? Response.json(body) : new Response('error', { status: 500 });
  });
  assert.equal((await localConverter.compile('example')).length, 1);
  for (let i = 0; i < 4; i++)
    await assert.rejects(localConverter.compile('example'));
  for (const { url, options } of records) {
    assert.equal(url, 'http://127.0.0.1:5182/sysml.SysMLService/Convert');
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).has('Authorization'), false);
    assert.deepEqual(JSON.parse(options.body), {
      content: 'example',
      fromFormat: 'sysml',
      toFormat: 'api-json',
      idForm: 'uuid',
      includeCheckDiagnostics: true,
    });
  }
});
