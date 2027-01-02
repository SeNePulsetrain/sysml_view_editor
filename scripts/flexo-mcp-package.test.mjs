import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignPackage } from './flexo-mcp-package.mjs';

function example() {
  const symbols = [
    ['package'],
    ['part def', 'n0'],
    ['part', 'n1'],
    ['part', 'n1'],
    ['attribute', 'n1'],
    ['part def', 'n0'],
    ['attribute', 'n5'],
  ].map(([kind, parent], index) => ({
    symbol: 'n' + index,
    kind,
    parent,
    width: 190,
    height: 128,
    x: 120,
    y: 25,
  }));
  const edges = [
    ['n1', 'n2', 'composition'],
    ['n1', 'n3', 'composition'],
    ['n1', 'n4', 'reference'],
    ['n2', 'n5', 'typing'],
    ['n3', 'n5', 'typing'],
    ['n5', 'n6', 'reference'],
  ].map(([from, to, kind], index) => ({ from, to, kind, id: 'edge-' + index }));
  return {
    symbols,
    edges,
    geometry: {
      total: edges.length,
      paths: edges.map(({ id }) => ({ id, label: { width: 60, height: 12 } })),
    },
  };
}
const plan = ({ symbols, edges, geometry }) =>
  alignPackage(symbols, edges, geometry);
function apply(scene) {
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
const middle = (node) => node.x + node.width / 2;

test('two parts use one definition on the following row, with the package clear of the root', () => {
  const scene = example();
  const [pkg, root, left, right, attr, type, field] = apply(scene);
  assert.ok(pkg.x + pkg.width < root.x);
  assert.equal(left.y, right.y);
  assert.equal(right.y, attr.y);
  assert.ok(left.y > root.y + root.height);
  assert.ok(type.y > left.y + left.height);
  assert.ok(field.y > type.y + type.height);
  assert.equal(middle(type), (middle(left) + middle(right)) / 2);
  assert.equal(middle(type), middle(field));
  assert.equal(middle(root), (middle(left) + middle(attr)) / 2);
  assert.ok(left.x + left.width < right.x);
  assert.ok(right.x + right.width < attr.x);
});

test('layout respects measured labels, varying symbol widths and independent definitions', () => {
  const scene = example();
  scene.symbols.push({ ...scene.symbols[1], symbol: 'n7', width: 265 });
  scene.symbols[3].width = 326;
  scene.geometry.paths[2].label.width = 263;
  const nodes = apply(scene);
  assert.ok(nodes[7].x > nodes[1].x + nodes[1].width);
  assert.ok(middle(nodes[3]) - middle(nodes[2]) >= 2 * 263);
  for (const node of nodes)
    assert.ok(Number.isFinite(node.x) && node.x >= 12 && node.y >= 12);
});

test('decline cycles, ambiguous ownership, missing endpoints and incomplete measurements', () => {
  for (const change of [
    ({ symbols }) => {
      symbols[2].symbol = 'n3';
    },
    ({ symbols }) => {
      symbols[2].parent = 'n5';
    },
    ({ symbols }) => {
      symbols[0].kind = 'part def';
    },
    ({ edges }) => {
      edges[3].to = 'n1';
    },
    ({ edges }) => {
      edges[3].to = 'n99';
    },
    ({ edges }) => {
      edges[2].from = 'n5';
    },
    ({ edges }) => {
      edges[2].id = 'edge-0';
    },
    ({ geometry }) => {
      geometry.nodeOverflow = true;
    },
    ({ geometry }) => {
      geometry.paths[1].label = null;
    },
    ({ geometry }) => {
      geometry.paths[1].label.width = Infinity;
    },
    ({ geometry }) => {
      geometry.paths.pop();
    },
    ({ geometry }) => {
      geometry.total++;
    },
  ]) {
    const scene = example();
    change(scene);
    assert.throws(() => plan(scene), /package/);
  }
});
