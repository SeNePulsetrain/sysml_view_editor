// Run after building the editor. The gateway fixture is local and read-only.
// renderView uses the prepared engines and the actual SVG in Chromium.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { layoutDefinition } from '../src/lib/workbench/entry/shared-view.ts';
import { renderView } from './flexo-mcp-render.mjs';
import { viewSession } from './flexo-mcp-views.mjs';

test('move only an allowed obstacle off the real overview node, path and label', async () => {
  const model = {
    project: randomUUID(),
    branch: randomUUID(),
    commit: randomUUID(),
    canShareViews: true,
    text: 'package Garden {\n    part def Plot {\n        attribute width = 8;\n    }\n}\n',
  };
  const labels = { owner: 'Garden', kind: 'package', label: 'Preview' };
  const definition = layoutDefinition(model.text, labels);
  const signal = AbortSignal.timeout(155000);
  const { modelHash, symbols } = await renderView(
    definition,
    null,
    labels,
    signal,
  );
  assert.deepEqual(
    symbols.map((node) => node.kind),
    ['package', 'part def', 'attribute'],
  );
  const positions = {
    n0: { x: 120, y: 118 },
    n1: { x: 120, y: 12 },
    n2: { x: 120, y: 220 },
  };
  const presentation = {
    sourceHash: createHash('sha256')
      .update(JSON.stringify(definition.documents))
      .digest('hex'),
    modelHash,
    positions,
  };
  const client = {
    async layout(key, _signal, _version, body) {
      assert.equal(body, undefined);
      return { ...key, version: 1, latest: 1, presentation };
    },
  };
  const session = viewSession(client, async () => model, assert.fail);
  const review = await session.review(
    {
      base: model.commit,
      kind: labels.kind,
      owner: labels.owner,
      version: 1,
      moves: [],
      arrange: 'improve',
      movable: ['n0'],
    },
    signal,
  );
  assert.deepEqual(
    review.previousQuality.issues.map(({ type }) => type).sort(),
    ['labelOnSymbol', 'lineOnSymbol', 'overlap'],
  );
  assert.equal(review.quality.count, 0);
  assert.equal(review.quality.measuredPaths, 1);
  assert.deepEqual(
    review.moves.map((move) => move.symbol),
    ['n0'],
  );
  assert.deepEqual(review.positions.n1, positions.n1);
  assert.deepEqual(review.positions.n2, positions.n2);
  assert.deepEqual(review.layoutProposal.moves, review.moves);
  assert.equal(review.geometry, undefined);
  assert.ok(review.png.length > 1000);
});
