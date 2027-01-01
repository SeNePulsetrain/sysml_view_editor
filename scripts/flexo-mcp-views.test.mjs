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

const onto = ({ review }, version) => ({ review, base, onto: version });
const propose = (version, symbol, x, y) => ({
  ...args,
  version,
  moves: [{ symbol, x, y }],
});

async function savedLayout(render = diagram) {
  const { connect, state } = fixture(render);
  const a = connect(),
    b = connect(),
    c = connect();
  const seed = await a.review(first, signal);
  await a.confirm(approval(seed), signal);
  return { a, b, c, state };
}

test('rebase only disjoint moves and always require a fresh session-scoped approval', async () => {
  const { a, b, c, state } = await savedLayout();
  const left = await a.review(propose(1, 'n0', 1, 60), signal);
  const right = await b.review(propose(1, 'n1', 200, 90), signal);
  await a.confirm(approval(left), signal);
  await assert.rejects(a.rebase(onto(right, 2), signal), /unavailable/);
  await assert.rejects(b.confirm(approval(right), signal), /changed/);
  await assert.rejects(b.confirm(approval(right), signal), /unavailable/);
  await assert.rejects(b.rebase(onto(right, 3), signal), /changed/);
  await assert.rejects(
    b.rebase({ ...onto(right, 2), base: randomUUID() }, signal),
    /unavailable/,
  );
  const fresh = await b.rebase(onto(right, 2), signal);
  assert.notEqual(fresh.review, right.review);
  assert.equal(fresh.transferredFrom, 1);
  assert.equal(fresh.version, 2);
  assert.equal(fresh.next, 3);
  assert.deepEqual(fresh.before, left.positions);
  assert.deepEqual(fresh.positions, {
    n0: { x: 1, y: 60 },
    n1: { x: 200, y: 90 },
  });
  assert.deepEqual(fresh.moves, right.moves);
  assert.ok(fresh.png.length);
  assert.equal(state.posts, 2);
  await assert.rejects(a.confirm(approval(fresh), signal), /unavailable/);
  await assert.rejects(b.confirm(approval(right), signal), /unavailable/);
  const race = await c.review(propose(2, 'n0', 1, 120), signal);
  await c.confirm(approval(race), signal);
  await assert.rejects(b.confirm(approval(fresh), signal), /changed/);
  const again = await b.rebase(onto(fresh, 3), signal);
  assert.deepEqual(again.positions, {
    n0: { x: 1, y: 120 },
    n1: { x: 200, y: 90 },
  });
  assert.equal(state.posts, 3);
  assert.equal((await b.confirm(approval(again), signal)).version, 4);
  assert.equal(state.posts, 4);
  await assert.rejects(b.rebase(onto(again, 5), signal), /unavailable/);
});

test('equal moves need no write and competing or overlapping moves are refused', async () => {
  for (const [remote, reason] of [
    [propose(1, 'n0', 400, 80), /already present/],
    [propose(1, 'n0', 400, 120), /Conflicting moves for n0/],
    [propose(1, 'n1', 400, 80), /overlap/],
  ]) {
    const { a, b, state } = await savedLayout();
    const local = await a.review(propose(1, 'n0', 400, 80), signal);
    await b.confirm(approval(await b.review(remote, signal)), signal);
    await assert.rejects(a.rebase(onto(local, 2), signal), reason);
    assert.equal(state.posts, 2);
    assert.equal(state.blocked, false);
  }
});

test('unpublished, nested, incomplete or changed-model layouts cannot transfer', async () => {
  const { connect, state } = fixture();
  const a = connect();
  const seed = await a.review(first, signal);
  await assert.rejects(a.rebase(onto(seed, 1), signal), /saved overview/);
  const structure = await a.review({ ...first, kind: 'structure' }, signal);
  await assert.rejects(a.rebase(onto(structure, 1), signal), /saved overview/);
  await a.confirm(approval(structure), signal);
  const nested = await a.review(
    { ...propose(1, 'n1', 200, 70), kind: 'structure' },
    signal,
  );
  await assert.rejects(a.rebase(onto(nested, 2), signal), /saved overview/);
  assert.equal(state.posts, 1);
  const overview = await savedLayout();
  const old = await overview.a.review(propose(1, 'n1', 200, 70), signal);
  const current = overview.state;
  current.log.push({ ...current.log[1], positions: { n0: { x: 22, y: 15 } } });
  await assert.rejects(
    overview.a.rebase(onto(old, 2), signal),
    /no longer match/,
  );
  current.head = { ...head, commit: randomUUID() };
  await assert.rejects(overview.a.rebase(onto(old, 2), signal), /branch/);
  assert.equal(current.posts, 1);
});

test('a layout change during rendering invalidates the candidate before issuing a fresh approval', async () => {
  let during;
  const { a, b, state } = await savedLayout(async (...args) => {
    during?.();
    return diagram(...args);
  });
  const old = await b.review(propose(1, 'n1', 200, 30), signal);
  await a.confirm(
    approval(await a.review(propose(1, 'n0', 1, 80), signal)),
    signal,
  );
  during = () =>
    state.log.push({
      ...state.log[2],
      positions: { n0: { x: 1, y: 120 }, n1: { x: 110, y: 2 } },
    });
  await assert.rejects(b.rebase(onto(old, 2), signal), /changed/);
  assert.equal(state.posts, 2);
  assert.equal(state.blocked, false);
});

test('never replay a transferred layout after an uncertain acknowledgement', async () => {
  const { a, b, state } = await savedLayout();
  const old = await b.review(propose(1, 'n1', 200, 60), signal);
  await a.confirm(
    approval(await a.review(propose(1, 'n0', 1, 80), signal)),
    signal,
  );
  const merged = await b.rebase(onto(old, 2), signal);
  state.drop = true;
  await assert.rejects(b.confirm(approval(merged), signal), /Do not retry/);
  assert.equal(state.blocked, true);
  await assert.rejects(b.confirm(approval(merged), signal), /unavailable/);
  await assert.rejects(b.rebase(onto(merged, 3), signal), /unavailable/);
  assert.equal(state.posts, 3);
  assert.deepEqual(
    (await a.read('read_view', args, signal)).positions,
    merged.positions,
  );
});

async function treeDiagram(...args) {
  const view = await diagram(...args);
  const [parent, child] = view.symbols;
  Object.assign(parent, { subject: 'Garden::Plot', kind: 'part def' });
  Object.assign(child, {
    subject: 'Garden::Plot::width',
    parent: parent.symbol,
    kind: 'attribute',
  });
  const edge = {
    id: 'edge-0',
    from: parent.symbol,
    to: child.symbol,
    label: 'width',
    kind: 'reference',
  };
  const path = {
    id: edge.id,
    label: { x: child.x + 38, y: child.y - 23, width: 24, height: 12 },
    points: [
      { x: parent.x + 50, y: parent.y + 43 },
      { x: child.x + 50, y: child.y - 2 },
    ],
    spacing: 4,
  };
  return { ...view, edges: [edge], geometry: { total: 1, paths: [path] } };
}

const balance = { ...first, arrange: 'balance-tree' };

test('balance-tree reviews an overview and saves only the approved geometry', async () => {
  const { state, connect } = fixture(treeDiagram);
  const a = connect();
  await assert.rejects(
    a.review({ ...balance, kind: 'structure' }, signal),
    /overview/,
  );
  const move = { symbol: 'n1', x: 9, y: 7 };
  await assert.rejects(
    a.review({ ...balance, moves: [move] }, signal),
    /empty moves/,
  );
  const preview = await a.review(balance, signal);
  const { n0, n1 } = preview.positions;
  assert.equal(n0.x, n1.x);
  assert.ok(n1.y - n0.y >= 120);
  assert.equal(preview.quality.count, 0);
  assert.equal(preview.previousQuality.measuredLabels, 1);
  assert.equal(preview.geometry, undefined);
  assert.equal(preview.tree, undefined);
  assert.equal(state.posts, 0);
  const saved = await a.confirm(approval(preview), signal);
  assert.equal(state.posts, 1);
  assert.deepEqual(saved.positions, preview.positions);
  await assert.rejects(a.review({ ...balance, version: 1 }, signal), /already/);
  assert.equal(state.posts, 1);
});

test('reject incomplete or defective balanced renders without replacing an earlier valid review', async () => {
  for (const defect of ['missing', 'label', 'branch']) {
    const { state, connect } = fixture(async (...params) => {
      const result = await treeDiagram(...params);
      if (params[1]) {
        const [path] = result.geometry.paths;
        if (defect === 'missing') path.label = null;
        if (defect === 'label') Object.assign(path.label, result.positions.n0);
        if (defect === 'branch') result.edges[0].to = 'n2';
      }
      return result;
    });
    const a = connect();
    const previous = await a.review(first, signal);
    await assert.rejects(a.review(balance, signal), /tree|preview/);
    assert.equal(state.posts, 0);
    const saved = await a.confirm(approval(previous), signal);
    assert.deepEqual(saved.positions, previous.positions);
    assert.equal(state.posts, 1);
  }
});

test('a concurrent change during tree balancing discards the stale preview', async () => {
  const { state, connect } = fixture(async (...params) => {
    const result = await treeDiagram(...params);
    if (params[1]) state.head = { ...head, commit: randomUUID() };
    return result;
  });
  await assert.rejects(connect().review(balance, signal), /branch/);
  assert.equal(state.posts, 0);
});
