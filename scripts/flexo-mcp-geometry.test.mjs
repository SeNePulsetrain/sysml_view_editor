import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectGeometry, separated } from './flexo-mcp-geometry.mjs';

const box = (symbol, x, y) => ({ symbol, x, y, width: 120, height: 60 });
const first = box('n1', 0, 0);
const second = box('n2', 10, 10);

test('structure overlap checks are scoped to siblings', () => {
  const child = { ...second, parent: 'n1' };
  const nested = [first, child];
  assert.equal(inspectGeometry('structure', nested).count, 0);
  assert.equal(
    inspectGeometry('structure', [...nested, { ...child, symbol: 'n3' }]).count,
    1,
  );
  assert.equal(inspectGeometry('overview', nested).count, 1);
});

test('SVG path inspection distinguishes earlier and later label layers', () => {
  const path = (id, label, x, y) => ({
    id,
    label,
    points: [{ x, y }],
    spacing: 3.1,
  });
  const upper = path('upper', { x: 40, y: 8, width: 40, height: 15 }, 100, 95);
  const lower = path('lower', { x: 90, y: 90, width: 40, height: 15 }, 60, 15);
  const report = inspectGeometry('overview', [], {
    total: 4,
    paths: [upper, lower],
  });
  assert.deepEqual(report.issues, [
    { type: 'lineOnLabel', a: 'lower', b: 'upper' },
  ]);
  assert.equal(report.measuredPaths, 2);
  assert.equal(report.measuredLabels, 2);
  assert.equal(report.totalPaths, 4);
  assert.equal(report.longestSampleGap, 4);
  const symbol = inspectGeometry('overview', [first], {
    total: 1,
    paths: [lower],
  });
  assert.equal(symbol.issues[0].type, 'lineOnSymbol');
  const label = inspectGeometry('overview', [first], {
    total: 1,
    paths: [upper],
  });
  assert.equal(label.issues[0].type, 'labelOnSymbol');
});

test('a bounded separation keeps clear symbols anchored and resolves coincident positions', () => {
  const fixed = box('n3', 180, 10);
  const symbols = [first, second, fixed];
  const moves = separated(symbols);
  assert.deepEqual(
    moves.map((move) => move.symbol),
    ['n2'],
  );
  const result = symbols.map((box) => ({
    ...box,
    ...moves.find((move) => move.symbol === box.symbol),
  }));
  assert.equal(inspectGeometry('overview', result).count, 0);
  assert.throws(() => separated(result), /No overlapping/);
  const large = Array.from({ length: 65 }, (_, i) => box('n' + i, 0, 0));
  assert.throws(() => separated(large), /64/);
  const summary = inspectGeometry('overview', large);
  assert.equal(summary.issues.length, 32);
  assert.equal(summary.count, 2080);
});
