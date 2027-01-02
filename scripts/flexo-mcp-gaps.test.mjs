import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectGeometry, separated } from './flexo-mcp-geometry.mjs';

const box = (symbol, x, y, width = 190, height = 92) => ({
  symbol,
  x,
  y,
  width,
  height,
});
function preview(nodes) {
  const saved = structuredClone(nodes);
  const moves = separated(nodes);
  assert.deepEqual(nodes, saved);
  assert.deepEqual(separated(nodes), moves);
  const result = nodes.map((node) => ({
    ...node,
    ...moves.find((move) => move.symbol === node.symbol),
  }));
  assert.equal(inspectGeometry('overview', result).count, 0);
  assert.throws(() => separated(result), /No overlapping/);
  return moves;
}

test('reuse a narrow horizontal gap while preserving the original row and anchors', () => {
  // Measured box dimensions in a four-symbol browser overview. Stepping
  // down a row costs 142px, but the vacant slot is just 23px away.
  const root = box('n0', 218, 12, 190, 128);
  const left = box('n1', 12, 230);
  const moving = box('n2', 195, 230);
  const right = box('n3', 424.5, 230);
  const nodes = [root, left, moving, right];
  assert.equal(inspectGeometry('overview', nodes).count, 1);
  assert.deepEqual(preview(nodes), [{ symbol: 'n2', x: 218, y: 230 }]);
  const mirrored = { ...moving, x: right.x - moving.width + 7 };
  assert.deepEqual(preview([root, right, mirrored, left]), [
    { symbol: 'n2', x: 218.5, y: 230 },
  ]);
});

test('accept exact clearance on both sides for an uneven vertical stack', () => {
  const top = box('a', 12, 10.25, 200, 70);
  const bottom = box('b', 18, 208.25, 180, 80);
  const moving = box('c', 15.125, 79.25, 190, 96);
  assert.deepEqual(preview([top, bottom, moving]), [
    { symbol: 'c', x: 15.125, y: 96.25 },
  ]);
  assert.deepEqual(preview([top, bottom, { ...moving, y: 113.25 }]), [
    { symbol: 'c', x: 15.125, y: 96.25 },
  ]);
});

test('keep preferred spacing in the open and never squeeze into an undersized slot', () => {
  const first = box('a', 12, 230),
    moving = box('b', 195, 230);
  assert.deepEqual(preview([first, moving]), [{ symbol: 'b', x: 238, y: 230 }]);
  assert.deepEqual(preview([first, moving, box('c', 444, 230)]), [
    { symbol: 'b', x: 218, y: 230 },
  ]);
  assert.deepEqual(preview([first, moving, box('c', 464, 230)]), [
    { symbol: 'b', x: 238, y: 230 },
  ]);
  assert.deepEqual(preview([first, moving, box('c', 423.99, 230)]), [
    { symbol: 'b', x: 195, y: 372 },
  ]);
});

test('keep both proposals separated when two symbols could reuse the same gap', () => {
  const nodes = [
    box('a', 12, 230),
    box('b', 195, 230),
    box('c', 424, 230),
    box('d', 195, 230),
  ];
  assert.deepEqual(preview(nodes), [
    { symbol: 'b', x: 218, y: 230 },
    { symbol: 'd', x: 195, y: 88 },
  ]);
});

test('retain a shorter open-space move when a distant narrow slot is available', () => {
  const first = box('a', 0, 0),
    second = box('b', 412, 0),
    moving = box('c', -185, 0);
  assert.deepEqual(preview([first, second, moving]), [
    { symbol: 'c', x: -226, y: 0 },
  ]);
});
