import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retypePlan } from './flexo-retype.mjs';
import { drawing } from './flexo-rename.mjs';
import { verifyReadback } from './flexo-drawing.mjs';

const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ref = (n) => ({ '@id': id(n) });
const partTypes = [
  'type',
  'definition',
  'occurrenceDefinition',
  'itemDefinition',
  'partDefinition',
];
const changed = (type) =>
  drawing.replace('part mark : Dot;', 'part mark : ' + type + ';');

function model() {
  const row = (n, type, qualifiedName) => ({
    ...ref(n),
    '@type': type,
    qualifiedName,
  });
  const usage = {
    ...row(1, 'PartUsage', 'Drawing::Canvas::mark'),
    ...Object.fromEntries(partTypes.map((key) => [key, [ref(2)]])),
    'sysx:sourceText': '        part mark : Dot;\n',
    'sysx:sourceEndColumn': 25,
    ownedRelationship: [ref(4)],
    custom: 'keep this',
  };
  const edge = {
    ...ref(4),
    '@type': 'FeatureTyping',
    typedFeature: ref(1),
    type: ref(2),
    general: ref(2),
    target: [ref(2)],
    relatedElement: [ref(1), ref(2)],
    specific: ref(1),
    source: [ref(1)],
    custom: 'also keep this',
  };
  return {
    elements: [
      usage,
      row(2, 'PartDefinition', 'Drawing::Dot'),
      row(3, 'PartDefinition', 'Drawing::Ring'),
      edge,
    ],
  };
}

test('retyping keeps the part and relationship identities, source and all mirrors', () => {
  const before = model();
  for (const target of ['Ring', 'Drawing::Ring']) {
    const text = changed(target);
    const plan = retypePlan(before, drawing, text);
    assert.deepEqual(before, model());
    assert.equal(plan.oldName, 'mark');
    assert.equal(plan.newName, 'mark');
    assert.equal(plan.oldType, 'Dot');
    assert.equal(plan.newType, 'Ring');
    assert.equal(plan.element, id(1));
    assert.deepEqual(
      plan.change.change.map((row) => row.identity),
      [ref(1), ref(4)],
    );
    const [part, edge] = plan.change.change.map((row) => row.payload);
    for (const key of partTypes) assert.deepEqual(part[key], [ref(3)]);
    assert.equal(part.custom, 'keep this');
    assert.equal(
      part['sysx:sourceText'],
      '        part mark : ' + target + ';\n',
    );
    assert.equal(part['sysx:sourceEndColumn'], part['sysx:sourceText'].length);
    assert.deepEqual(edge, {
      ...before.elements[3],
      type: ref(3),
      general: ref(3),
      relatedElement: [ref(1), ref(3)],
      target: [ref(3)],
    });
    const after = { elements: [part, ...before.elements.slice(1, 3), edge] };
    verifyReadback(before.elements, plan.change, after.elements);
    const back = retypePlan(after, text, drawing);
    verifyReadback(after.elements, back.change, before.elements);
  }
});

test('rejects simultaneous edits, a spelling change alone and unknown definitions', () => {
  for (const text of [
    drawing,
    changed('Drawing::Dot'),
    changed('unknown'),
    changed('Canvas'),
    changed('Ring').replace('mark', 'first'),
    changed('Ring').replace('label : Dot', 'label : Ring'),
    changed('Other::Ring'),
  ]) {
    assert.throws(() => retypePlan(model(), drawing, text));
  }
});

test('refuses missing, ambiguous or inconsistent typing evidence', () => {
  for (const invalid of [
    (b) => b.pop(),
    (b) => b.push(b.at(-1)),
    (b) => b.splice(2, 1),
    (b) => b.push(b[2]),
    (b) => (b[3].relatedElement = [ref(1), ref(3)]),
    (b) => (b[3].target = [ref(3)]),
    (b) => (b[3].general = ref(3)),
    (b) => (b[3].typedFeature = ref(2)),
    ...partTypes.map((key) => (b) => (b[0][key] = [ref(3)])),
  ]) {
    const before = model();
    invalid(before.elements);
    assert.throws(() => retypePlan(before, drawing, changed('Ring')));
  }
});
