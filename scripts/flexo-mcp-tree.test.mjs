import assert from 'node:assert/strict';
import { test } from 'node:test';
import { balanceTree } from './flexo-mcp-tree.mjs';

function example(count = 3) {
  const root = { symbol: 'n0', x: 10, y: 15, width: 120, height: 90 };
  const children = Array.from({ length: count }, (_, i) => ({
    symbol: 'n' + (1 + i),
    parent: root.symbol,
    x: (count - i) * 40,
    y: 130 + i * 12,
    width: 100,
    height: 65,
  }));
  const edges = children.map(({ symbol }, i) => ({
    id: 'edge-' + i,
    from: root.symbol,
    to: symbol,
    label: 'branch' + i,
  }));
  const paths = edges.map(({ id }) => ({
    id,
    label: { width: 40, height: 12 },
  }));
  return {
    symbols: [root, ...children],
    edges,
    geometry: { paths, total: paths.length },
  };
}

const plan = ({ symbols, edges, geometry }) =>
  balanceTree(symbols, edges, geometry);
const center = ({ x, width }) => x + width / 2;
function place(scene) {
  const before = structuredClone(scene);
  const moves = plan(scene);
  assert.deepEqual(scene, before);
  const symbols = scene.symbols.map((node) => ({
    ...node,
    ...moves.find((move) => move.symbol === node.symbol),
  }));
  assert.deepEqual(plan({ ...scene, symbols }), []);
  return symbols;
}

test('align a measured fan and center the parent without reversing children or moving the tree twice', () => {
  const scene = example();
  scene.symbols[1].width = 125;
  scene.symbols[3].height = 110;
  const [parent, right, middle, left] = place(scene);
  assert.equal(center(parent), center(middle));
  assert.equal(center(left) + center(right), 2 * center(middle));
  assert.ok(left.x + left.width < middle.x);
  assert.ok(middle.x + middle.width < right.x);
  assert.equal(left.y, middle.y);
  assert.equal(right.y, middle.y);
  assert.ok(middle.y >= parent.y + parent.height + 80);
});

test('balanced gaps account for long SVG labels, including paired branches with labels at the midpoint', () => {
  for (const size of [2, 3, 7, 48]) {
    const scene = example(size);
    scene.geometry.paths[0].label.width = 320;
    const [parent, ...children] = place(scene);
    assert.equal(
      center(parent),
      (center(children[0]) + center(children.at(-1))) / 2,
    );
    const step = center(children[0]) - center(children[1]);
    assert.ok(step >= (size === 2 ? 2 : 1) * 320);
    assert.ok(children.every((node) => node.y === children[0].y));
  }
});

test('keep widely spaced aligned children and shift only their off-center parent', () => {
  const scene = example();
  const [, a, b, c] = scene.symbols;
  Object.assign(a, { x: 905.25, y: 229 });
  Object.assign(b, { x: 505.25, y: 229 });
  Object.assign(c, { x: 105.25, y: 229 });
  assert.deepEqual(plan(scene), [{ symbol: 'n0', x: 495.25, y: 15 }]);
  place(scene);
});

test('decline empty, nested, incomplete or ambiguous trees and unchecked measurements', () => {
  for (const count of [0, 49])
    assert.throws(() => plan(example(count)), /tree/);
  const invalid = [
    ({ symbols }) => {
      symbols[0].parent = 'n3';
    },
    ({ symbols }) => {
      symbols[2].parent = 'n1';
    },
    ({ symbols }) => {
      symbols[2].symbol = 'n1';
    },
    ({ edges }) => {
      edges[1].to = 'n1';
    },
    ({ edges }) => {
      edges[1].from = 'n3';
    },
    ({ edges }) => {
      edges[1].id = 'edge-0';
    },
    ({ edges }) => {
      edges.pop();
    },
    ({ geometry }) => {
      geometry.nodeOverflow = true;
    },
    ({ geometry }) => {
      geometry.paths[0].label.width = Infinity;
    },
    ({ geometry }) => {
      geometry.paths[0].label.height = 0;
    },
    ({ geometry }) => {
      geometry.paths[0].label = null;
    },
    ({ geometry }) => {
      geometry.paths[1].id = 'edge-2';
    },
    ({ geometry }) => {
      geometry.total++;
    },
    ({ geometry }) => {
      geometry.paths.pop();
    },
    ({ symbols }) => {
      symbols[0].height = 1e7;
    },
  ];
  for (const change of invalid) {
    const scene = example();
    change(scene);
    assert.throws(() => plan(scene), /tree/);
  }
});
