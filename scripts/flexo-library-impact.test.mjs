import assert from 'node:assert/strict';
import test from 'node:test';
import { compareParts, recordPart } from './flexo-part-impact.mjs';
import {
  compareEvaluatedViews,
  libraryImpact,
} from './flexo-library-impact.mjs';

function evaluated(view, name = 'Shapes::Mark', id = 'source@1') {
  const subject = { id, qualifiedName: name, origin: { file: id } };
  return {
    view,
    status: 'complete',
    renderStatus: 'available',
    selected: [subject],
    correspondence: [{ symbol: 'n0', subject, context: [id] }],
    artifact: { kind: 'tree', nodes: [{ id: 'n0', name: 'Mark' }], edges: [] },
  };
}

function unavailable(view) {
  return { view, status: 'invalid', renderStatus: 'unavailable' };
}

test('match by qualified name and distinguish model changes from evaluation loss', () => {
  const previous = [
    evaluated('A::diagram'),
    evaluated('B::diagram'),
    evaluated('C'),
    evaluated('D'),
    unavailable('E'),
    unavailable('F'),
  ];
  const proposed = [
    unavailable('F'),
    evaluated('E'),
    unavailable('D'),
    evaluated('A::diagram', 'Shapes::Mark', 'library@2'),
    evaluated('B::diagram', 'Other::Mark'),
    evaluated('G'),
  ];
  const { summary, views } = compareEvaluatedViews(previous, proposed);
  assert.deepEqual(summary, {
    current: { views: 6, unavailable: 2 },
    candidate: { views: 6, unavailable: 2 },
    added: 1,
    removed: 1,
    changed: 1,
    lost: 1,
    recovered: 1,
    unchanged: 1,
    unverified: 1,
  });
  assert.deepEqual(views, [
    { view: 'A::diagram', status: 'unchanged' },
    { view: 'B::diagram', status: 'changed' },
    { view: 'C', status: 'removed' },
    { view: 'D', status: 'lost' },
    { view: 'E', status: 'recovered' },
    { view: 'F', status: 'unverified' },
    { view: 'G', status: 'added' },
  ]);
  assert.deepEqual(
    compareEvaluatedViews(previous.reverse(), proposed.reverse()),
    { summary, views },
  );
});

test('object key order in the rendering bridge is immaterial', () => {
  const prior = evaluated('V');
  const next = evaluated('V');
  next.artifact.nodes = [{ name: 'Mark', id: 'n0' }];
  assert.equal(compareEvaluatedViews([prior], [next]).summary.unchanged, 1);
});

test('compare projected edges even when selection is unchanged', () => {
  const next = evaluated('V');
  next.artifact.edges.push({ from: 'n0', to: 'n0', kind: 'reference' });
  assert.equal(
    compareEvaluatedViews([evaluated('V')], [next]).summary.changed,
    1,
  );
});

test('missing names and unknown contexts prevent a claim of equivalence', () => {
  const unknown = evaluated('V');
  unknown.correspondence[0].context = ['missing'];
  const unnamed = evaluated('W', '');
  const ambiguous = evaluated('X');
  ambiguous.selected.push({ id: 'another', qualifiedName: 'Shapes::Mark' });
  const same = [unknown, unnamed, ambiguous];
  const { summary } = compareEvaluatedViews(same, same);
  assert.equal(summary.unverified, 3);
  assert.equal(summary.unchanged, 0);
});

test('unavailable added and removed views still count against their inventory', () => {
  const unsupported = { ...evaluated('B'), renderStatus: 'unsupported' };
  const { summary } = compareEvaluatedViews([unavailable('A')], [unsupported]);
  assert.equal(summary.added, 1);
  assert.equal(summary.removed, 1);
  assert.deepEqual(summary.current, { views: 1, unavailable: 1 });
  assert.deepEqual(summary.candidate, summary.current);
});

test('reject duplicate names and overflows on either side, allow 32 on both', () => {
  const views = Array.from({ length: 32 }, (_, i) => evaluated('V' + i));
  assert.equal(compareEvaluatedViews(views, views).summary.unchanged, 32);
  const overflow = [...views, evaluated('extra')];
  for (const invalid of [[views[0], views[0]], overflow]) {
    assert.throws(() => compareEvaluatedViews(invalid, []), /inventory/);
    assert.throws(() => compareEvaluatedViews([], invalid), /inventory/);
  }
});

function partMap(...symbols) {
  const result = new Map();
  for (const symbol of symbols) recordPart(result, symbol);
  return result;
}

test('dependency cycles terminate and preserve direct evidence', () => {
  const link = (id, targetId) => ({
    id,
    kind: 'partUsage',
    specializations: [{ kind: 'subsets', targetKind: 'partUsage', targetId }],
  });
  const a = link('A', 'B'),
    b = link('B', 'A');
  const before = partMap(a, b);
  const after = partMap(b, { ...a, multiplicity: { lower: '1' } });
  assert.deepEqual(compareParts(before, after), {
    types: [],
    usages: [
      { name: 'A', status: 'changed' },
      { name: 'B', status: 'affected' },
    ],
  });
  assert.deepEqual(compareParts(before, before), { types: [], usages: [] });
});

test('same name with a different declaration kind is a removal and an addition', () => {
  const before = partMap({ id: 'P::item', kind: 'partDef' });
  const after = partMap({ id: 'P::item', kind: 'partUsage' });
  assert.deepEqual(compareParts(before, after), {
    types: [{ name: 'P::item', status: 'removed' }],
    usages: [{ name: 'P::item', status: 'added' }],
  });
});

test('an inherited value or a textual name alone gives no direct evidence of a usage edit', () => {
  const usage = (value) => ({
    id: 'sheet',
    kind: 'partUsage',
    specializations: [{ kind: 'typing', declared: 'Sheet' }],
    members: [{ name: 'width', kind: 'attributeUsage', inherited: true }],
    attributes: [{ name: 'width', value }],
  });
  const type = (value) => ({
    id: 'Sheet',
    kind: 'partDef',
    metadata: { abstract: value },
  });
  const before = partMap(type(false), usage(8));
  const after = partMap(type(true), usage(9));
  assert.deepEqual(compareParts(before, after), {
    types: [{ name: 'Sheet', status: 'changed' }],
    usages: [],
  });
});

test('bad input does not disclose graph details', async () => {
  await assert.rejects(libraryImpact({ root: 'example' }, {}), {
    message: 'Cannot verify the complete view inventory.',
  });
});
