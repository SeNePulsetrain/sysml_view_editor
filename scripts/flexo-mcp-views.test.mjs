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
    const presentation = state.log[version ?? latest];
    if (body) state.afterWrite?.(structuredClone(body.presentation));
    return {
      ...key,
      version: version ?? latest,
      latest,
      presentation,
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

test('a package preview uses the package name and requires an independent layout approval', async () => {
  const { state, connect } = fixture(async (definition, saved, labels) => {
    assert.equal(definition.view, 'SharedViews::packageOverview');
    assert.match(definition.documents[1].text, /expose Garden;/);
    assert.equal(labels.kind, 'package');
    return diagram({ view: 'SharedViews::overview' }, saved, {
      kind: 'overview',
    });
  });
  const a = connect(),
    b = connect();
  const choice = { ...first, kind: 'package', owner: 'Garden' };
  await assert.rejects(
    a.read('read_view', { ...choice, owner: 'Plot' }, signal),
    /package/,
  );
  const proposed = await a.review(choice, signal);
  assert.equal(state.posts, 0);
  assert.equal(proposed.kind, 'package');
  assert.equal(proposed.owner, 'Garden');
  await assert.rejects(b.confirm(approval(proposed), signal), /unavailable/);
  const saved = await a.confirm(approval(proposed), signal);
  assert.equal(saved.version, 1);
  assert.equal(state.posts, 1);
  await assert.rejects(
    b.read('render_view', choice, signal),
    /revision mismatch/,
  );
  assert.deepEqual(
    (
      await b.read(
        'render_view',
        { base, kind: choice.kind, owner: choice.owner, version: 1 },
        signal,
      )
    ).positions,
    proposed.positions,
  );
});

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

test('read back the exact saved layout when a peer appends a revision after the receipt', async () => {
  const { state, connect } = fixture();
  const a = connect();
  const draft = await a.review(first, signal);
  state.afterWrite = (peer) => {
    peer.positions.n0.y = 81;
    state.log.push(peer);
  };
  const saved = await a.confirm(approval(draft), signal);
  assert.equal(saved.version, 1);
  assert.equal(saved.latest, 2);
  assert.deepEqual(saved.positions, draft.positions);
  assert.equal((await a.read('read_view', args, signal)).positions.n0.y, 81);
  assert.equal(state.blocked, false);
  await assert.rejects(a.confirm(approval(draft), signal), /unavailable/);
  assert.equal(state.posts, 1);
});

test('a later revision cannot stand in for a missing or inconsistent saved layout', async () => {
  for (const missing of [false, true]) {
    const { state, connect } = fixture();
    const a = connect();
    const draft = await a.review(first, signal);
    state.afterWrite = (peer) => {
      state.log.push(peer);
      const changed = structuredClone(peer);
      changed.positions.n1.y = 101;
      state.log[1] = missing ? null : changed;
    };
    await assert.rejects(a.confirm(approval(draft), signal), /Do not retry/);
    assert.equal(state.blocked, true);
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

test('a later restoration of a symbol still conflicts with a pending move on that symbol', async () => {
  const { a, b, state } = await savedLayout();
  const local = await a.review(propose(1, 'n1', 180, 90), signal);
  for (const move of [propose(1, 'n1', 200, 150), propose(2, 'n1', 110, 2)]) {
    await b.confirm(approval(await b.review(move, signal)), signal);
  }
  assert.deepEqual(state.log[3], state.log[1]);
  await assert.rejects(
    a.rebase(onto(local, 3), signal),
    /Conflicting moves for n1/,
  );
  assert.equal(state.posts, 3);
  assert.equal(state.blocked, false);
});

test('allow unrelated intermediate moves across saved versions only after a new review', async () => {
  const { a, b, state } = await savedLayout();
  const local = await a.review(propose(1, 'n1', 180, 90), signal);
  for (const move of [
    propose(1, 'n0', 1, 150),
    propose(2, 'n0', 1, 2),
    propose(3, 'n0', 1, 60),
  ]) {
    await b.confirm(approval(await b.review(move, signal)), signal);
  }
  const fresh = await a.rebase(onto(local, 4), signal);
  assert.equal(fresh.transferredFrom, 1);
  assert.deepEqual(fresh.positions, {
    n0: { x: 1, y: 60 },
    n1: { x: 180, y: 90 },
  });
  await assert.rejects(a.confirm(approval(local), signal), /unavailable/);
  assert.equal(state.posts, 4);
  assert.equal((await a.confirm(approval(fresh), signal)).version, 5);
});

test('reject inconsistent or absent intermediate layouts even if the latest appears independent', async () => {
  for (const altered of [
    null,
    { modelHash: 'b'.repeat(64) },
    { positions: { n0: { x: 1, y: 10 } } },
  ]) {
    const { a, state } = await savedLayout();
    const local = await a.review(propose(1, 'n1', 180, 90), signal);
    state.log.push(altered && { ...state.log[1], ...altered }, {
      ...state.log[1],
      positions: { n0: { x: 1, y: 60 }, n1: { x: 110, y: 2 } },
    });
    await assert.rejects(a.rebase(onto(local, 3), signal), /no longer match/);
    assert.equal(state.posts, 1);
    assert.equal(state.blocked, false);
  }
});

test('rebase never renews an expired review or follows unbounded history', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 });
  let expire = false;
  const { a, b, state } = await savedLayout(async (...input) => {
    if (expire) t.mock.timers.tick(300000);
    return diagram(...input);
  });
  const local = await a.review(propose(1, 'n1', 180, 90), signal);
  await b.confirm(
    approval(await b.review(propose(1, 'n0', 1, 60), signal)),
    signal,
  );
  await assert.rejects(
    a.rebase(onto(local, 66), signal),
    /Too many layout versions/,
  );
  expire = true;
  await assert.rejects(a.rebase(onto(local, 2), signal), /unavailable/);
  await assert.rejects(a.confirm(approval(local), signal), /unavailable/);
  assert.equal(state.posts, 2);
  assert.equal(state.blocked, false);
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

async function saveMoves(client, version, ...moves) {
  const draft = await client.review({ ...args, version, moves }, signal);
  return client.confirm(approval(draft), signal);
}

const left = { symbol: 'n0', x: 1, y: 80 };
const right = { symbol: 'n1', x: 240.125, y: 90 };
const compare = (client, version) =>
  client.read('compare_layout', { ...args, from: 1, version }, signal);
const undoSecond = (client, version) =>
  client.revert({ ...args, revision: 2, version }, signal);

test('compare every saved move in order, even after a restoration, without replacing a review', async () => {
  const { a, b, state } = await savedLayout();
  await saveMoves(b, 1, right);
  await saveMoves(b, 2, { symbol: 'n1', ...state.log[1].positions.n1 });
  const held = await a.review(propose(3, 'n0', 1, 80), signal);
  const delta = await compare(a, 3);
  assert.equal(delta.from, 1);
  assert.equal(delta.version, 3);
  const before = { x: 110, y: 2 },
    after = { x: 240.125, y: 90 };
  assert.deepEqual(delta.changes, [
    { version: 2, moves: [{ symbol: 'n1', before, after }] },
    { version: 3, moves: [{ symbol: 'n1', before: after, after: before }] },
  ]);
  assert.equal(state.posts, 3);
  await a.confirm(approval(held), signal);
});

test('preview a selective layout reversal, keep later disjoint moves and require fresh approval', async () => {
  const { a, b, c, state } = await savedLayout();
  await saveMoves(a, 1, right);
  const latest = await saveMoves(b, 2, left);
  const inverse = await undoSecond(c, 3);
  assert.equal(inverse.revertedRevision, 2);
  assert.equal(inverse.version, 3);
  assert.deepEqual(inverse.before, latest.positions);
  assert.deepEqual(inverse.positions, {
    n0: latest.positions.n0,
    n1: { x: 110, y: 2 },
  });
  assert.ok(inverse.png.length);
  await assert.rejects(a.confirm(approval(inverse), signal), /unavailable/);
  assert.equal(state.posts, 3);
  const saved = await c.confirm(approval(inverse), signal);
  assert.equal(saved.version, 4);
  assert.deepEqual(saved.positions, inverse.positions);
  await assert.rejects(c.confirm(approval(inverse), signal), /unavailable/);
  assert.equal(state.posts, 4);
});

test('reject the entire reversal if one of two targets moved away and back', async () => {
  const { a, b, state } = await savedLayout();
  await saveMoves(b, 1, left, right);
  await saveMoves(b, 2, { ...left, y: 140 });
  await saveMoves(b, 3, left);
  assert.deepEqual(state.log[2], state.log[4]);
  const held = await a.review(propose(4, 'n0', 1, 240), signal);
  await assert.rejects(undoSecond(a, 4));
  assert.equal(state.posts, 4);
  await a.confirm(approval(held), signal);
});

test('reject stale comparisons, stale reversals and an inverse that would overlap a later move', async () => {
  const { a, b, state } = await savedLayout();
  await saveMoves(b, 1, right);
  await saveMoves(b, 2, { symbol: 'n0', x: 110, y: 2 });
  await assert.rejects(compare(a, 2));
  await assert.rejects(undoSecond(a, 2));
  await assert.rejects(undoSecond(a, 3), /overlap/);
  assert.equal(state.posts, 3);
  assert.equal(state.blocked, false);
});

test('neither a comparison nor an inverse may skip missing or inconsistent intermediate layouts', async () => {
  const { a, b, state } = await savedLayout();
  await saveMoves(b, 1, right);
  await saveMoves(b, 2, left);
  await saveMoves(b, 3, { ...left, y: 140 });
  const step = state.log[3];
  for (const invalid of [
    null,
    { ...step, modelHash: 'b'.repeat(64) },
    { ...step, sourceHash: 'c'.repeat(64) },
    { ...step, positions: { n0: step.positions.n0 } },
  ]) {
    state.log[3] = invalid;
    await assert.rejects(compare(a, 4));
    await assert.rejects(undoSecond(a, 4));
  }
  assert.equal(state.posts, 4);
});

test('bound comparisons and reversals to 64 transitions including the original move', async () => {
  const { a, b, state } = await savedLayout();
  await saveMoves(b, 1, right);
  const seed = state.log[2];
  const append = (y) =>
    state.log.push({
      ...seed,
      positions: { ...seed.positions, n0: { x: 1, y } },
    });
  for (let y = 3; y <= 65; y++) append(y);
  assert.equal((await compare(a, 65)).changes.length, 64);
  assert.equal((await undoSecond(a, 65)).positions.n0.y, 65);
  append(66);
  await assert.rejects(compare(a, 66));
  await assert.rejects(undoSecond(a, 66));
  assert.equal(state.posts, 2);
});

test('a stale layout reversal needs a new review even for an independent move', async () => {
  const { a, b, state } = await savedLayout();
  await saveMoves(b, 1, right);
  const inverse = await undoSecond(a, 2);
  await saveMoves(b, 2, left);
  await assert.rejects(a.confirm(approval(inverse), signal), /changed/);
  await assert.rejects(a.rebase(onto(inverse, 3), signal), /reversal/);
  const current = await undoSecond(a, 3);
  assert.notEqual(current.review, inverse.review);
  assert.equal(current.positions.n0.y, left.y);
  assert.equal(state.posts, 3);
});

test('discard an inverse when the model changes while rendering its preview', async () => {
  let during;
  const { a, b, state } = await savedLayout(async (...params) => {
    during?.();
    return diagram(...params);
  });
  await saveMoves(b, 1, right);
  during = () => {
    state.head = { ...head, commit: randomUUID() };
  };
  await assert.rejects(undoSecond(a, 2), /branch/);
  assert.equal(state.posts, 2);
  assert.equal(state.blocked, false);
});

const receive = (client, proposal, onto) =>
  client.receive({ proposal, onto }, signal);

test('hand off only effective moves, then forward a fresh proposal without sharing approval', async () => {
  const { a, b, c, state } = await savedLayout();
  const unchanged = { symbol: 'n0', ...state.log[1].positions.n0 };
  const draft = await a.review(
    { ...args, version: 1, moves: [unchanged, right] },
    signal,
  );
  const proposal = JSON.parse(JSON.stringify(draft)).layoutProposal;
  assert.match(proposal.layoutHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(proposal, {
    ...args,
    project: head.project,
    branch: head.branch,
    version: 1,
    sourceHash: state.log[1].sourceHash,
    modelHash: state.log[1].modelHash,
    layoutHash: proposal.layoutHash,
    moves: [right],
  });
  const same = await receive(b, proposal, 1);
  assert.deepEqual(same.positions, draft.positions);
  assert.notEqual(same.review, draft.review);
  await assert.rejects(b.confirm(approval(draft), signal), /unavailable/);
  const peer = await saveMoves(c, 1, left);
  const merged = await receive(b, proposal, 2);
  assert.deepEqual(merged.before, peer.positions);
  assert.deepEqual(merged.positions, {
    n0: peer.positions.n0,
    n1: draft.positions.n1,
  });
  assert.ok(merged.png.length);
  const rebased = await a.rebase(onto(draft, 2), signal);
  assert.equal(merged.layoutProposal.version, 2);
  assert.deepEqual(merged.layoutProposal, rebased.layoutProposal);
  const forwarded = await receive(c, merged.layoutProposal, 2);
  await assert.rejects(c.confirm(approval(merged), signal), /unavailable/);
  assert.equal(state.posts, 2);
  const saved = await c.confirm(approval(forwarded), signal);
  assert.deepEqual(saved.positions, merged.positions);
  assert.equal(saved.version, 3);
});

test('reject foreign, altered or ineffective proposals without replacing an independent review', async () => {
  const { a, b, c, state } = await savedLayout();
  const { layoutProposal } = await a.review(propose(1, 'n1', 220, 90), signal);
  await saveMoves(c, 1, left);
  const held = await b.review(propose(2, 'n0', 1, 180), signal);
  const other = 'e'.repeat(64);
  for (const edit of [
    { project: randomUUID() },
    { branch: randomUUID() },
    { base: randomUUID() },
    { sourceHash: other },
    { modelHash: other },
    { layoutHash: other },
    { version: 2 },
    { moves: [{ symbol: 'n1', ...state.log[1].positions.n1 }] },
  ])
    await assert.rejects(receive(b, { ...layoutProposal, ...edit }, 2));
  await assert.rejects(receive(b, layoutProposal, 1));
  assert.equal(state.posts, 2);
  await b.confirm(approval(held), signal);
});

test('recheck intervening moves and overlaps before accepting another client proposal', async () => {
  const { a, b, c, state } = await savedLayout();
  const { layoutProposal } = await a.review(propose(1, 'n1', 240, 90), signal);
  await saveMoves(c, 1, { symbol: 'n0', x: 240, y: 90 });
  await assert.rejects(receive(b, layoutProposal, 2), /overlap/);
  await saveMoves(c, 2, left);
  await saveMoves(c, 3, { ...right, x: 300 });
  await saveMoves(c, 4, { symbol: 'n1', ...state.log[1].positions.n1 });
  await assert.rejects(receive(b, layoutProposal, 5), /n1/);
  assert.equal(state.posts, 5);
});

test('only saved overview edits can cross sessions as layout proposals', async () => {
  const a = fixture().connect();
  assert.equal((await a.review(first, signal)).layoutProposal, undefined);
  const initial = await a.review({ ...first, kind: 'structure' }, signal);
  await a.confirm(approval(initial), signal);
  const nested = await a.review(
    { ...first, kind: 'structure', version: 1, moves: [right] },
    signal,
  );
  assert.equal(nested.layoutProposal, undefined);
  const { b, c } = await savedLayout();
  await saveMoves(b, 1, right);
  assert.equal((await undoSecond(c, 2)).layoutProposal, undefined);
});

test('layout handoff accepts exactly 64 intervening moves and stops on a missing step', async () => {
  const { a, b, state } = await savedLayout();
  const { layoutProposal } = await a.review(propose(1, 'n1', 220, 90), signal);
  const add = (y) =>
    state.log.push({
      ...state.log[1],
      positions: { ...state.log[1].positions, n0: { x: 1, y } },
    });
  for (let i = 1; i <= 64; i++) add(10 + i);
  const fresh = await receive(b, layoutProposal, 65);
  assert.deepEqual(fresh.positions.n0, { x: 1, y: 74 });
  assert.equal(fresh.positions.n1.x, 220);
  const saved = state.log[24];
  state.log[24] = null;
  await assert.rejects(receive(b, layoutProposal, 65));
  state.log[24] = saved;
  add(75);
  await assert.rejects(receive(b, layoutProposal, 66));
  assert.equal(state.posts, 1);
});

test('detect replaced coordinates even when the recorded version is unchanged', async () => {
  const { a, b, state } = await savedLayout();
  const { layoutProposal } = await a.review(propose(1, 'n1', 220, 90), signal);
  const seed = state.log[1];
  state.log[1] = {
    ...seed,
    positions: { ...seed.positions, n0: { x: 1, y: 80 } },
  };
  await assert.rejects(receive(b, layoutProposal, 1));
  assert.equal(state.posts, 1);
});
