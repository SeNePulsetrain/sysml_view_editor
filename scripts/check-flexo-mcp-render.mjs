// Offline playback only. Exercise a local editor build with a synthetic
// saved layout containing two coincident symbols. No gateway or credentials.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { viewSession } from './flexo-mcp-views.mjs';

const model = {
  project: randomUUID(),
  branch: randomUUID(),
  commit: randomUUID(),
  canShareViews: true,
  text: 'package Orchard {\n    part def Plot {\n        part apple : Orchard::Tree;\n        part plum : Orchard::Tree;\n        attribute width = 8;\n    }\n    part def Tree;\n}\n',
};
const args = { base: model.commit, owner: 'Plot', kind: 'overview' };
const signal = AbortSignal.timeout(180000);

async function run() {
  let saved = null;
  const client = {
    async layout(key, _signal, _version, body) {
      assert.equal(body, undefined);
      const version = saved ? 1 : 0;
      return { ...key, version, latest: version, presentation: saved };
    },
  };
  const session = viewSession(client, async () => model, assert.fail);
  const automatic = await session.read('render_view', args, signal);
  const { sourceHash, modelHash, positions } = automatic;
  assert.equal(automatic.edges.length, 3);
  assert.equal(automatic.quality.measuredPaths, 3);
  assert.equal(automatic.quality.measuredLabels, 3);
  assert.ok(automatic.png.length > 1000);
  console.log('Initial overview', JSON.stringify(automatic.quality));
  const anchor = { ...positions.n0, x: positions.n0.x + 0.123456 };
  saved = {
    modelHash,
    sourceHash,
    positions: { ...positions, n0: anchor, n2: positions.n1 },
  };
  const proposal = await session.review(
    { ...args, version: 1, moves: [], arrange: 'separate-overlaps' },
    signal,
  );
  assert.ok(
    proposal.previousQuality.issues.some((issue) => issue.type === 'overlap'),
  );
  assert.ok(!proposal.quality.issues.some((issue) => issue.type === 'overlap'));
  assert.equal(proposal.moves.length, 1);
  assert.ok(proposal.png.length > 1000);
  assert.deepEqual(proposal.before.n2, proposal.before.n1);
  assert.deepEqual(proposal.positions.n0, anchor);
  assert.notDeepEqual(proposal.positions.n2, proposal.positions.n1);
  console.log('Proposal quality', JSON.stringify(proposal.quality));
  console.log(
    'PASS automatic layout inspection and explicit separate-overlaps proposal without saving',
  );
}

async function packageOverview() {
  const sample = {
    ...model,
    text: `package Orchard {
    part def Plot {
        part apple : Orchard::Tree;
        part plum : Orchard::Tree;
        attribute width = 8;
    }
    part def Tree {
        part branch : Orchard::Branch;
        attribute height = 11;
    }
    part def Branch {
        attribute count = 8;
    }
}
`,
  };
  const client = {
    async layout(key, _signal, _version, body) {
      assert.equal(body, undefined);
      return { ...key, version: 0, latest: 0, presentation: null };
    },
  };
  const session = viewSession(client, async () => sample, assert.fail);
  const selection = { base: sample.commit, owner: 'Orchard', kind: 'package' };
  const proposal = await session.review(
    { ...selection, version: 0, moves: [], arrange: 'align-package' },
    signal,
  );
  assert.equal(proposal.symbols.length, 10);
  assert.equal(proposal.quality.measuredLabels, 9);
  assert.equal(proposal.quality.measuredPaths, 9);
  assert.equal(proposal.quality.count, 0);
  assert.ok(proposal.moves.length > 0);
  assert.ok(proposal.png.length > 1000);
  const targets = proposal.edges
    .filter((edge) => edge.kind === 'typing')
    .map((edge) => edge.to);
  assert.equal(targets.length, 3);
  assert.equal(new Set(targets).size, 2);
  assert.equal((await session.read('read_view', selection, signal)).version, 0);
  console.log(
    'PASS package overview with a shared type and three levels of definitions without saving',
  );
}

if (import.meta.main) {
  await run();
  await packageOverview();
}
