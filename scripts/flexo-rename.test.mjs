import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  drawingChange,
  expectedNotation,
  partNames,
} from './flexo-drawing.mjs';
import { prepareRename, verifyRename } from './flexo-rename.mjs';

// These tests exercise the boundaries before Toolkit loading. The live demo
// covers semantic review and re-import with the actual prepared library.
const drawing = readFileSync(
  new URL('../tests/fixtures/flexo-drawing.sysml', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const edited = (name) => drawing.replace('part mark :', 'part ' + name + ' :');
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

function seed() {
  const elements = [
    { '@id': id(1), '@type': 'Package', declaredName: 'Drawing' },
    {
      '@id': id(2),
      '@type': 'PartUsage',
      declaredName: 'mark',
      name: 'mark',
      qualifiedName: 'Drawing::Canvas::mark',
      owningRelationship: { '@id': id(3) },
      'sysx:sourceText': '        part mark : Dot;\n',
      'sysx:sourceLine': 5,
      'sysx:sourceEndLine': 5,
      'sysx:sourceColumn': 9,
      'sysx:sourceEndColumn': 25,
      'sysx:memberIndex': 0,
      'sysx:hasBody': false,
    },
    {
      '@id': id(3),
      '@type': 'FeatureMembership',
      memberName: 'mark',
      ownedMemberName: 'mark',
      ownedRelatedElement: [{ '@id': id(2) }],
    },
    ...Array.from({ length: 14 }, (_, i) => ({
      '@id': id(4 + i),
      '@type': 'FeatureTyping',
      typedFeature: { '@id': id(2) },
    })),
  ];
  elements.push(
    {
      ...elements[1],
      '@id': id(18),
      declaredName: 'label',
      name: 'label',
      qualifiedName: 'Drawing::Canvas::label',
      owningRelationship: { '@id': id(19) },
      'sysx:sourceText': '        part label : Dot;\n',
      'sysx:sourceLine': 6,
      'sysx:sourceEndLine': 6,
      'sysx:sourceEndColumn': 26,
      'sysx:memberIndex': 1,
    },
    {
      ...elements[2],
      '@id': id(19),
      memberName: 'label',
      ownedMemberName: 'label',
      ownedRelatedElement: [{ '@id': id(18) }],
    },
  );
  return {
    project: id(20),
    branch: id(21),
    commit: id(22),
    count: 19,
    pages: 7,
    elements,
    text: drawing,
  };
}

function readback(newName) {
  const before = seed();
  const plan = {
    ...drawingChange(before, partNames(drawing), partNames(edited(newName))),
    text: edited(newName),
  };
  const { change } = plan;
  const after = structuredClone(before);
  after.commit = id(23);
  for (const { payload, identity } of change.change) {
    const index = after.elements.findIndex((e) => e['@id'] === identity['@id']);
    after.elements[index] = structuredClone(payload);
  }
  after.text = expectedNotation(
    after.elements,
    before.project,
    partNames(plan.text),
    partNames(drawing),
  );
  after.elements.reverse();
  return { before, plan, after };
}

test('rejects multiple operations, collisions, nonidentifiers and formatting changes', async () => {
  const before = seed();
  const original = structuredClone(before);
  for (const text of [
    drawing,
    edited('dots').replace('label', 'other'),
    edited('label'),
    edited('is valid'),
    edited('123'),
    edited('a'.repeat(65)),
    edited('x\npart y'),
    edited('spot') + ' ',
    edited('star').replace('Canvas', 'Frame'),
    edited('spot').replace(' : Dot;', ' : Canvas;'),
    { text: edited('spot') },
  ])
    await assert.rejects(
      prepareRename(before, text),
      /drawing source|one part rename/,
    );
  assert.deepEqual(before, original);
});

test('rejects unrelated seeds, lost IDs and incomplete snapshots before review', async () => {
  const before = seed();
  const text = edited('spot');
  await assert.rejects(
    prepareRename({ ...before, text: drawing + '\n' }, text),
    /drawing notation/,
  );
  await assert.rejects(
    prepareRename({ ...before, project: 'other' }, text),
    /UUID/,
  );
  for (const patch of [
    { pages: 0 },
    { count: 11 },
    { elements: before.elements.slice(1) },
  ]) {
    await assert.rejects(
      prepareRename({ ...before, ...patch }, text),
      /complete drawing/,
    );
  }
  before.elements[11]['@id'] = id(1);
  await assert.rejects(prepareRename(before, text), /Duplicate/);
});

test('checks membership and owner for both candidate names', async () => {
  const before = seed();
  before.elements[2].ownedRelatedElement[0]['@id'] = id(9);
  await assert.rejects(prepareRename(before, edited('star')), /membership/);
  before.elements[1].qualifiedName = 'Drawing::Other::mark';
  await assert.rejects(prepareRename(before, edited('spot')), /drawing part/);
});

test('refuses another branch or project and an unchanged head', async () => {
  const { before, plan, after } = readback('spot');
  for (const patch of [
    { branch: id(30) },
    { project: id(31) },
    { commit: before.commit },
  ]) {
    await assert.rejects(
      verifyRename(before, plan, { ...after, ...patch }),
      /new commit/,
    );
  }
});

test('checks the plan and all returned payloads including unchanged fields', async () => {
  const { before, plan, after } = readback('star');
  after.elements.find((e) => e.typedFeature).typedFeature['@id'] = id(1);
  await assert.rejects(verifyRename(before, plan, after), /full graph/);
  plan.change.change[0].payload.extra = 'not reviewed';
  await assert.rejects(verifyRename(before, plan, after), /rename plan/);
});

test('requires both identity annotations and the exact generated source', async () => {
  const { before, plan, after } = readback('spot');
  for (const text of [
    edited('spot'),
    after.text.replace(plan.element, id(8)),
    after.text.replace(before.project, id(40)),
    after.text + '\n',
  ]) {
    await assert.rejects(
      verifyRename(before, plan, { ...after, text }),
      /identity annotation/,
    );
  }
});

test('edits source columns and membership without mutating earlier snapshots', () => {
  for (const name of ['x', 'pointMarker', '_m3', 'a'.repeat(64)]) {
    const { before, after, plan } = readback(name);
    assert.deepEqual(before, seed());
    const [part, member, scope] = plan.change.change.map((row) => row.payload);
    assert.equal(part['sysx:sourceEndColumn'], 21 + name.length);
    assert.equal(part['sysx:sourceText'], '        part ' + name + ' : Dot;\n');
    assert.equal(member.ownedMemberName, name);
    assert.equal(scope['sysx:projectId'], before.project);
    assert.ok(after.text.includes(plan.element));
    const names = partNames(plan.text);
    const again = drawingChange(after, names, [name, 'tag']);
    assert.equal(again.element, id(18));
    assert.equal(again.change.change.length, 2);
    assert.equal(again.change.change[0].payload['sysx:sourceEndColumn'], 24);
    const undo = drawingChange(after, names, partNames(drawing));
    const restored = after.elements.map(
      (e) =>
        undo.change.change.find((row) => row.identity['@id'] === e['@id'])
          ?.payload ?? e,
    );
    const text = expectedNotation(
      restored,
      before.project,
      partNames(drawing),
      partNames(drawing),
    );
    assert.ok(text.includes(before.project));
    assert.ok(!text.includes(plan.element));
  }
});

test('rejects altered source coordinates and metadata before semantic review', async () => {
  for (const patch of [
    { 'sysx:memberIndex': 1 },
    { 'sysx:sourceEndColumn': 26 },
    { 'sysx:sourceColumn': 8 },
    { 'sysx:hasBody': true },
  ]) {
    const before = seed();
    Object.assign(before.elements[1], patch);
    await assert.rejects(
      prepareRename(before, edited('testPart')),
      /part source/,
    );
  }
  const before = seed();
  before.elements[0]['sysx:projectId'] = id(40);
  await assert.rejects(
    prepareRename(before, edited('testPart')),
    /project scope/,
  );
});
