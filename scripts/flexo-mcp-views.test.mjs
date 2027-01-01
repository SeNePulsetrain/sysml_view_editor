import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { LabError, stale } from './flexo-mcp-gateway.mjs';
import { viewSession } from './flexo-mcp-views.mjs';

const head = {
  project: randomUUID(),
  branch: randomUUID(),
  commit: randomUUID(),
  canShareViews: true,
  text: 'package Garden {\n    part def Plot {\n        attribute width = 8;\n    }\n}\n',
};
const base = head.commit;
const args = { base, owner: 'Plot', kind: 'overview' };
const first = { ...args, version: 0, moves: [] };
const approval = ({ base, review, version }) => ({
  base,
  review,
  version,
  confirm: true,
});
const signal = AbortSignal.timeout(60000);

async function diagram({ view }, saved, { kind }) {
  assert.equal(view, 'SharedViews::' + kind);
  const modelHash = 'a'.repeat(64);
  const positions = saved?.positions ?? {
    n0: { x: 1, y: 2 },
    n1: { x: 110, y: 2 },
  };
  const symbols = Object.entries(positions).map(([symbol, position]) => ({
    symbol,
    ...position,
    width: 100,
    height: 40,
  }));
  return {
    modelHash,
    positions,
    symbols,
    edges: [],
    png: Buffer.from('fixture'),
  };
}

function fixture(render = diagram) {
  const state = { head, posts: 0, blocked: false, log: [null] };
  const current = async (commit) => {
    if (commit !== state.head.commit) throw new LabError(stale);
    return state.head;
  };
  async function layout(key, _signal, version, body) {
    if (body) {
      state.posts++;
      if (state.race) throw new LabError(stale);
      assert.equal(body.base, state.log.length - 1);
      state.log.push(body.presentation);
      if (state.drop) throw new Error('unconfirmed');
    }
    const latest = state.log.length - 1;
    return {
      ...key,
      version: version ?? latest,
      latest,
      presentation: state.log[version ?? latest],
    };
  }
  const connect = () =>
    viewSession(
      { layout },
      current,
      () => {
        state.blocked = true;
      },
      render,
    );
  return { state, connect };
}

test('layout approvals are session-specific and save once after a checked preview', async () => {
  const { state, connect } = fixture();
  const a = connect(),
    b = connect();
  const draft = await a.review(first, signal);
  assert.equal(state.posts, 0);
  assert.equal(draft.next, 1);
  assert.equal(draft.before, null);
  assert.equal(draft.png.toString(), 'fixture');
  await assert.rejects(b.confirm(approval(draft), signal), /unavailable/);
  await assert.rejects(
    a.confirm({ ...approval(draft), version: 1 }, signal),
    /unavailable/,
  );
  const competing = await b.review(first, signal);
  const saved = await a.confirm(approval(draft), signal);
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.positions, draft.positions);
  await assert.rejects(a.confirm(approval(draft), signal), /unavailable/);
  await assert.rejects(b.confirm(approval(competing), signal), /changed/);
  assert.equal(state.posts, 1);
  const moves = [{ symbol: 'n1', x: 200, y: 90 }];
  const second = await b.review({ ...args, version: 1, moves }, signal);
  assert.deepEqual(second.before, saved.positions);
  assert.equal((await b.confirm(approval(second), signal)).version, 2);
  const current = await a.read('render_view', args, signal);
  const initial = await a.read('render_view', { ...args, version: 1 }, signal);
  assert.deepEqual(current.positions, second.positions);
  assert.deepEqual(initial.positions, draft.positions);
  assert.equal(initial.latest, 2);
  assert.equal(state.posts, 2);
  assert.equal(state.blocked, false);
});

test('reject stale models, unknown symbols, duplicates, overlaps and no-op layouts', async () => {
  const { state, connect } = fixture();
  const a = connect();
  const candidate = { symbol: 'n1', x: 1, y: 1 };
  await assert.rejects(
    a.review({ ...first, moves: [candidate] }, signal),
    /overlap/,
  );
  await assert.rejects(
    a.review({ ...first, moves: [candidate, candidate] }, signal),
    /once/,
  );
  await assert.rejects(
    a.review({ ...first, moves: [{ ...candidate, symbol: 'n3' }] }, signal),
    /existing/,
  );
  const approved = await a.review(first, signal);
  await a.confirm(approval(approved), signal);
  await assert.rejects(a.review({ ...first, version: 1 }, signal), /already/);
  const updated = await a.review(
    { ...first, version: 1, moves: [{ ...candidate, x: 200 }] },
    signal,
  );
  state.head = { ...head, commit: randomUUID() };
  await assert.rejects(a.confirm(approval(updated), signal), /branch/);
  assert.equal(state.posts, 1);
});

test('layout concurrency errors permit fresh reviews but dropped POST responses block all writes', async () => {
  for (const mode of ['race', 'drop']) {
    const { state, connect } = fixture();
    const a = connect();
    const draft = await a.review(first, signal);
    state[mode] = true;
    await assert.rejects(
      a.confirm(approval(draft), signal),
      mode === 'drop' ? /Do not retry/ : /changed/,
    );
    await assert.rejects(a.confirm(approval(draft), signal), /unavailable/);
    assert.equal(state.blocked, mode === 'drop');
    assert.equal(state.posts, 1);
  }
});

test('only an explicit overview arrangement proposes a separation and never auto-saves', async () => {
  const { state, connect } = fixture();
  const a = connect();
  const draft = await a.review(first, signal);
  const layout = await a.confirm(approval(draft), signal);
  const arrange = {
    ...first,
    version: layout.version,
    arrange: 'separate-overlaps',
  };
  await assert.rejects(a.review(arrange, signal), /No overlapping/);
  state.log[1].positions.n1 = state.log[1].positions.n0;
  await assert.rejects(
    a.review({ ...arrange, kind: 'structure' }, signal),
    /needs an overview/,
  );
  await assert.rejects(
    a.review({ ...arrange, moves: [{ symbol: 'n1', x: 10, y: 15 }] }, signal),
    /empty/,
  );
  const preview = await a.review(arrange, signal);
  assert.equal(preview.moves.length, 1);
  assert.equal(preview.previousQuality.count, 1);
  assert.equal(preview.quality.count, 0);
  assert.equal(state.posts, 1);
  assert.equal((await a.confirm(approval(preview), signal)).version, 2);
  assert.equal(state.posts, 2);
});

test('approval and readback use exact JSON coordinates even if the browser reports rounded transforms', async () => {
  const approximated = async (...args) => {
    const scene = await diagram(...args);
    const round = (value) => Math.round(value * 1000) / 1000;
    const symbols = scene.symbols.map((node) => ({
      ...node,
      x: round(node.x),
      y: round(node.y),
    }));
    return {
      ...scene,
      symbols,
      positions: Object.fromEntries(
        symbols.map(({ symbol, x, y }) => [symbol, { x, y }]),
      ),
    };
  };
  const { connect } = fixture(approximated);
  const a = connect();
  const point = { x: 250.123456, y: 205.654321 };
  const draft = await a.review(
    { ...first, moves: [{ symbol: 'n1', ...point }] },
    signal,
  );
  assert.deepEqual(draft.positions.n1, point);
  const saved = await a.confirm(approval(draft), signal);
  assert.deepEqual(saved.positions, draft.positions);
  const opened = await a.read('render_view', args, signal);
  assert.deepEqual(opened.positions, saved.positions);
  assert.equal(opened.symbols.find((node) => node.symbol === 'n1').x, point.x);
});

test('coordinates at signed zero are normalized to their JSON representation before approval', async () => {
  const a = fixture().connect();
  const draft = await a.review(
    { ...first, moves: [{ symbol: 'n1', x: 200, y: -0 }] },
    signal,
  );
  assert.equal(draft.positions.n1.y, 0);
  assert.equal(draft.moves[0].y, 0);
});
