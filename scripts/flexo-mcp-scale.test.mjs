import assert from 'node:assert/strict';
import test from 'node:test';
import { crop } from './flexo-mcp-render.mjs';
import { alignPackage } from './flexo-mcp-package.mjs';

const scene = (width, height) => ({
  x: -33.25,
  y: 18,
  width,
  height,
  count: 21,
});
const labels = { owner: 'Plot', kind: 'overview', label: 'Preview' };

test('overview previews use spare space on either axis within the existing pixel budget', () => {
  for (const [width, height] of [
    [4712, 420],
    [300, 5900],
    [3200, 1750],
    [1250, 2200],
  ]) {
    const input = scene(width, height);
    const frame = crop(input, labels);
    assert.ok(frame.scale > Math.min(1868 / width, 1480 / height));
    assert.ok(frame.width * frame.height <= 1920 * 1600);
    assert.ok(Math.max(frame.width, frame.height) <= 4096);
    assert.ok(frame.x + input.x * frame.scale >= 23);
    assert.ok(frame.x + (input.x + width) * frame.scale <= frame.width - 23);
    assert.ok(frame.y + (input.y + height) * frame.scale <= frame.height - 23);
  }
  assert.equal(crop(scene(4712, 420), labels).scale, 0.85);
  assert.equal(
    crop(scene(4712, 420), { ...labels, kind: 'package' }).scale,
    0.85,
  );
});

test('preserve small and structural previews, decline excessive or invalid bounds', () => {
  assert.equal(crop(scene(950, 410), labels).scale, 1);
  assert.equal(
    crop(scene(3200, 420), { ...labels, kind: 'structure' }).scale,
    1868 / 3200,
  );
  assert.throws(
    () => crop(scene(4712, 420), { ...labels, kind: 'structure' }),
    /too large/,
  );
  for (const size of [
    [10200, 250],
    [5100, 5100],
    [100, Infinity],
    [-1, 80],
  ]) {
    assert.throws(() => crop(scene(...size), labels), /too large/);
  }
});

function repeated(count) {
  const members = Array.from({ length: 12 }, (_, i) => 'p' + i);
  const types = Array.from({ length: count }, (_, i) => 'definition' + i);
  const node = (symbol, kind, parent) => ({
    symbol,
    kind,
    parent,
    x: 0,
    y: 0,
    width: 190,
    height: 72,
  });
  const symbols = [
    node('package', 'package'),
    node('root', 'part def', 'package'),
    ...members.map((id) => node(id, 'part', 'root')),
    ...types.map((id) => node(id, 'part def', 'package')),
  ];
  const edges = members.flatMap((id, i) => [
    { id: 'owns' + i, kind: 'composition', from: 'root', to: id },
    { id: 'type' + i, kind: 'typing', from: id, to: types[i % types.length] },
  ]);
  const geometry = {
    total: edges.length,
    paths: edges.map(({ id }) => ({ id, label: { width: 34, height: 12 } })),
  };
  return { symbols, edges, geometry };
}

test('group by resolved target within one owner, with stable outside-in SVG order', () => {
  const data = repeated(3);
  const input = structuredClone(data);
  const { symbols, edges, geometry } = data;
  const order = (moves) =>
    moves
      .filter((node) => /^p\d+$/.test(node.symbol))
      .sort((a, b) => a.x - b.x)
      .map(({ symbol }) => symbol);
  const grouped = alignPackage(symbols, edges, geometry, true);
  assert.deepEqual(order(grouped), [
    'p0',
    'p6',
    'p9',
    'p3',
    'p1',
    'p7',
    'p10',
    'p4',
    'p2',
    'p8',
    'p11',
    'p5',
  ]);
  assert.deepEqual(
    order(alignPackage(symbols, edges, geometry)),
    Array.from({ length: 12 }, (_, i) => 'p' + i),
  );
  assert.deepEqual(data, input);
  const applied = symbols.map((node) => ({
    ...node,
    ...grouped.find((move) => move.symbol === node.symbol),
  }));
  assert.deepEqual(alignPackage(applied, edges, geometry, true), []);
});

test('space the bend heights of twelve incoming branches clear of every part', () => {
  const { symbols, edges, geometry } = repeated(1);
  const moves = alignPackage(symbols, edges, geometry, true);
  const y = (id) => moves.find((node) => node.symbol === id).y;
  const rows = Array.from({ length: 12 }, (_, i) => y('p' + i));
  assert.equal(new Set(rows).size, 6);
  assert.ok((y('root') + 72 + Math.max(...rows)) / 2 < Math.min(...rows));
  assert.ok(
    (Math.min(...rows) + 72 + y('definition0')) / 2 > Math.max(...rows) + 72,
  );
});
