import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { Compile } from 'typebox/compile';
import { layoutDefinition } from '../src/lib/workbench/entry/shared-view.ts';
import { viewSession, reviewViews } from './flexo-mcp-views.mjs';

const model = {
  project: randomUUID(),
  branch: randomUUID(),
  commit: randomUUID(),
  canShareViews: true,
  text: 'package Garden {\n    part def Plot {\n        attribute width = 8;\n    }\n}\n',
};
const base = model.commit;
const modelHash = 'a'.repeat(64);
const request = {
  base,
  owner: 'Garden',
  kind: 'package',
  version: 1,
  moves: [],
  arrange: 'improve',
  movable: ['n0'],
};
const sourceHash = createHash('sha256')
  .update(JSON.stringify(layoutDefinition(model.text, request).documents))
  .digest('hex');
const positions = {
  n0: { x: 120, y: 120 },
  n1: { x: 120.25, y: 12.5 },
  n2: { x: 120.25, y: 270.5 },
};
const point = (x, y) => ({ x, y });

function diagram(saved) {
  const values = saved?.positions ?? positions;
  const symbols = [
    { symbol: 'n0', kind: 'package' },
    { symbol: 'n1', kind: 'part def', parent: 'n0' },
    { symbol: 'n2', kind: 'attribute', parent: 'n1' },
  ].map((node) => ({
    ...node,
    ...values[node.symbol],
    width: 100,
    height: 65,
  }));
  const edges = [
    { id: 'e', from: 'n1', to: 'n2', label: 'width', kind: 'reference' },
  ];
  const points = Array.from({ length: 48 }, (_, i) =>
    point(170.25, 79 + 4 * i),
  );
  const path = {
    id: 'e',
    spacing: 4,
    points,
    label: { x: 150, y: 160, width: 40, height: 12 },
  };
  return {
    modelHash,
    symbols,
    positions: values,
    edges,
    geometry: { paths: [path], total: 1 },
    png: Buffer.from('fixture'),
  };
}

function connect({
  version = 1,
  initial = positions,
  render = diagram,
  race = false,
} = {}) {
  let reads = 0;
  const client = {
    async layout(key, _signal, _version, body) {
      assert.equal(body, undefined);
      reads++;
      const latest = version + (race && reads > 1 ? 1 : 0);
      return {
        ...key,
        version: latest,
        latest,
        presentation: latest
          ? { modelHash, sourceHash, positions: initial }
          : null,
      };
    },
  };
  const session = viewSession(
    client,
    async () => model,
    assert.fail,
    (_definition, saved) => render(saved),
  );
  return (args = request) => session.review(args, AbortSignal.timeout(10000));
}

test('repair a blocked route without overlapping boxes, preserving exact protected positions', async () => {
  const review = connect();
  const first = await review(),
    again = await review();
  assert.deepEqual(first.moves, again.moves);
  assert.deepEqual(
    first.previousQuality.issues.map(({ type }) => type),
    ['labelOnSymbol', 'lineOnSymbol'],
  );
  assert.deepEqual(
    first.moves.map((move) => move.symbol),
    ['n0'],
  );
  assert.equal(first.quality.count, 0);
  assert.deepEqual(first.before, positions);
  assert.deepEqual(first.positions.n1, positions.n1);
  assert.deepEqual(first.positions.n2, positions.n2);
  assert.deepEqual(first.layoutProposal.moves, first.moves);
  assert.equal(first.geometry, undefined);
  assert.equal(first.lines, undefined);
});

test('the tool schema and session protect manual coordinates and the supported scope', async () => {
  const check = Compile(
    reviewViews.find(([name]) => name === 'review_layout')[2],
  );
  assert.ok(check.Check(request));
  assert.ok(!check.Check({ ...request, movable: ['n0', 'n0'] }));
  assert.ok(!check.Check({ ...request, movable: ['other'] }));
  const review = connect();
  for (const args of [
    { movable: undefined },
    { movable: [] },
    { movable: ['n0', 'n0'] },
    { movable: ['n7'] },
    { kind: 'structure' },
    { arrange: 'balance-tree' },
    { arrange: undefined },
    { moves: [{ symbol: 'n0', x: 10, y: 15 }] },
  ])
    await assert.rejects(
      review({ ...request, ...args }),
      /movable|overview|empty moves/,
    );
  const automatic = await connect({ version: 0 })({
    ...request,
    version: 0,
    movable: undefined,
  });
  assert.equal(automatic.quality.count, 0);
  assert.equal(automatic.layoutProposal, undefined);
});

test('refuse stale, already clean, incomplete and still obstructed previews', async () => {
  await assert.rejects(connect({ race: true })(), /changed/);
  const clear = { ...positions, n0: point(410, 120) };
  await assert.rejects(connect({ initial: clear })(), /No measured/);
  for (const corrupt of [
    (image) => {
      image.geometry.nodeOverflow = true;
    },
    (image) => {
      image.geometry.paths = [];
    },
    (image) => {
      image.geometry.paths[0].label = null;
    },
    (image) => {
      image.geometry.paths[0].spacing = 20;
    },
    (image) => {
      image.geometry.paths[0].id = 'unknown';
    },
    (image) => {
      image.edges[0].to = 'unknown';
    },
  ]) {
    const review = connect({
      render(saved) {
        const image = diagram(saved);
        corrupt(image);
        return image;
      },
    });
    await assert.rejects(review(), /fully measured/);
  }
  const obstruction = connect({
    render(saved) {
      const image = diagram(saved);
      const { x, y } = saved.positions.n0;
      image.geometry.paths[0].label = {
        x: x + 10,
        y: y + 10,
        width: 20,
        height: 12,
      };
      return image;
    },
  });
  await assert.rejects(obstruction(), /No verified repair/);
});

// A deliberately crossed pair of independent references. The existing
// package template restores owner order across rows.
function crossed(saved) {
  const symbols = [
    ['package'],
    ['part def', 'n0'],
    ['part def', 'n0'],
    ['attribute', 'n1'],
    ['attribute', 'n2'],
  ].map(([kind, parent], i) => ({
    kind,
    parent,
    symbol: 'n' + i,
    width: 100,
    height: 60,
    ...saved.positions['n' + i],
  }));
  const edges = [1, 2].map((index) => ({
    from: 'n' + index,
    to: 'n' + (index + 2),
    label: 'value',
    kind: 'reference',
    id: 'e' + index,
  }));
  const paths = edges.map(({ id }, index) => {
    const a = symbols[1 + index],
      b = symbols[3 + index];
    const points = Array.from({ length: 100 }, (_, i) =>
      point(
        a.x + 50 + ((b.x - a.x) * i) / 99,
        a.y + 62 + ((b.y - a.y - 64) * i) / 99,
      ),
    );
    return {
      id,
      points,
      spacing: 4,
      label: { ...points[15], width: 18, height: 10 },
    };
  });
  return {
    modelHash,
    symbols,
    positions: saved.positions,
    edges,
    geometry: { paths, total: 2 },
    png: Buffer.from('fixture'),
  };
}

test('fall back to the measured package template for two independent crossing paths', async () => {
  const initial = {
    n0: point(0, 12),
    n1: point(180, 12),
    n2: point(390, 12),
    n3: point(390, 280),
    n4: point(180, 280),
  };
  const review = connect({ initial, render: crossed });
  const result = await review({ ...request, movable: Object.keys(initial) });
  assert.equal(result.previousQuality.count, 1);
  assert.equal(result.previousQuality.crossingPairs, 1);
  assert.equal(result.quality.crossingPairs, 0);
  assert.equal(result.quality.count, 0);
  assert.ok(result.positions.n3.x < result.positions.n4.x);
  await assert.rejects(review(), /No verified repair/);
});
