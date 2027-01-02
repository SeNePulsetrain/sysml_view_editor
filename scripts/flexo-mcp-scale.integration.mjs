// Run after npm run build. Only the read-only layout gateway is synthetic.
// Chromium uses the real editor, local evaluation engines and painted paths.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { viewSession } from './flexo-mcp-views.mjs';

function model(typeCount) {
  const types = ['Circle', 'Dot', 'Line'];
  const parts = Array.from(
    { length: 12 },
    (_, i) =>
      '        part layer' + (i + 1) + ' : ' + types[i % typeCount] + ';\n',
  );
  const attributes = Array.from(
    { length: 8 },
    (_, i) => '        attribute size' + (i + 1) + ' = ' + (10 + i) + ';\n',
  );
  return {
    project: randomUUID(),
    branch: randomUUID(),
    commit: randomUUID(),
    canShareViews: true,
    text:
      'package Garden {\n    part def Plot {\n' +
      parts.join('') +
      attributes.join('') +
      '    }\n' +
      types.map((name) => '    part def ' + name + ';\n').join('') +
      '}\n',
  };
}

async function review(kind, typeCount) {
  const head = model(typeCount);
  const client = {
    async layout(key, _signal, _version, body) {
      assert.equal(body, undefined);
      return { ...key, version: 0, latest: 0, presentation: null };
    },
  };
  const session = viewSession(client, async () => head, assert.fail);
  const result = await session.review(
    {
      base: head.commit,
      kind,
      owner: kind === 'package' ? 'Garden' : 'Plot',
      version: 0,
      moves: [],
      arrange: kind === 'package' ? 'improve' : 'balance-tree',
    },
    AbortSignal.timeout(160000),
  );
  const width = result.png.readUInt32BE(16),
    height = result.png.readUInt32BE(20);
  assert.ok(width > 1920 && width <= 4096);
  assert.ok(width * height <= 1920 * 1600);
  assert.ok(result.png.length < 1024 * 1024);
  assert.ok(result.previewScale >= 0.65);
  assert.equal(result.quality.count, 0);
  assert.equal(result.quality.measuredPaths, result.edges.length);
  assert.ok(result.quality.longestSampleGap <= 8);
  return result;
}

test('render and balance a definition with twelve parts and eight attributes', async () => {
  const result = await review('overview', 3);
  assert.equal(result.symbols.length, 21);
  assert.equal(result.edges.length, 20);
});

for (const types of [3, 1]) {
  test(
    'repair a wide package with twelve parts using ' + types + ' shared types',
    async () => {
      const result = await review('package', types);
      assert.equal(result.symbols.length, 25);
      assert.equal(result.edges.length, 32);
      assert.equal(result.quality.measuredLabels, 32);
      assert.ok(
        result.previousQuality.issues.some(
          (issue) => issue.type === 'lineOnLabel',
        ),
      );
      assert.equal(result.quality.crossingPairs, 0);
    },
  );
}
