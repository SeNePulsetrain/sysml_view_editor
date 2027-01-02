// Opt-in local replay. Three MCP processes and the built editor render real
// PNGs against a disposable layout store. No Flexo instance or token needed.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtempDisposable } from 'node:fs/promises';
import { createServer } from 'node:http';
import { sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectMcpProbe } from './check-flexo-mcp.mjs';
import { layoutRoute, versionedLayout } from './flexo-layout.mjs';

const project = randomUUID(),
  branch = randomUUID(),
  commit = randomUUID();
const model = {
  project,
  branch,
  commit,
  count: 18,
  pages: 1,
  canExtend: true,
  canHistory: true,
  canShareViews: true,
  text: 'package Orchard {\n    part def Plot {\n        part apple : Orchard::Tree;\n        part plum : Orchard::Tree;\n        attribute width = 8;\n    }\n    part def Tree;\n}\n',
};
const base = { base: commit, owner: 'Plot', kind: 'overview' };
const save = ({ review, version }) => ({
  base: commit,
  review,
  version,
  confirm: true,
});
const rebase = ({ review }, onto) => ({ base: commit, review, onto });

function localStore(directory, state) {
  const projects = '/flexo-api/projects';
  const branches = projects + '/' + project + '/branches';
  const snapshot = branches + '/' + branch + '/snapshot';
  return createServer(async (req, res) => {
    const send = (value) =>
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(value));
    try {
      assert.equal(
        req.headers.origin,
        'http://127.0.0.1:' + req.socket.localPort,
      );
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers['x-flexo-client'], 'editor');
      if (req.method === 'GET') {
        if (req.url === projects) return send([{ id: project, name: 'duet' }]);
        if (req.url === branches)
          return send([{ id: branch, name: 'Initial' }]);
        if (req.url === snapshot) return send(model);
      }
      const route = layoutRoute(req.url);
      assert.deepEqual(route.key, {
        project,
        branch,
        commit,
        owner: base.owner,
        kind: base.kind,
      });
      let body;
      if (req.method === 'POST') {
        assert.ok(!route.version && !route.prior);
        state.writes++;
        let text = '';
        for await (const chunk of req) {
          text += chunk;
          assert.ok(text.length <= 32768);
        }
        body = JSON.parse(text);
      } else assert.equal(req.method, 'GET');
      const result = await versionedLayout(directory, route, model.text, body);
      if (body && state.drop) return res.destroy();
      send(result);
    } catch (error) {
      res.writeHead(error.status ?? 500).end();
    }
  });
}

async function compete([a, b, c], state) {
  const initial = await a('review_layout', { ...base, version: 0, moves: [] });
  assert.equal(initial.symbols.length, 4);
  const balanced = await c('review_layout', {
    ...base,
    version: 0,
    moves: [],
    arrange: 'balance-tree',
  });
  assert.equal(state.writes, 0);
  assert.equal(balanced.quality.count, 0);
  assert.equal(balanced.previousQuality.measuredLabels, 3);
  assert.deepEqual(balanced.edges, initial.edges);
  const [parent, ...children] = balanced.symbols;
  const centers = children.map((item) => item.x + item.width / 2);
  assert.equal(
    parent.x + parent.width / 2,
    (Math.min(...centers) + Math.max(...centers)) / 2,
  );
  assert.ok(children.every((child) => child.y === children[0].y));
  assert.equal((await a('save_layout', save(initial))).version, 1);
  await c('save_layout', save(balanced), /changed/);
  assert.equal(state.writes, 1);
  const move = (symbol, dy) => ({
    symbol,
    x: initial.positions[symbol].x,
    y: initial.positions[symbol].y + dy,
  });
  const propose = (call, symbol, dy) =>
    call('review_layout', { ...base, version: 1, moves: [move(symbol, dy)] });
  const left = await propose(a, 'n1', 60);
  const right = await propose(b, 'n2', 70);
  const third = await propose(c, 'n3', 80);
  await b('rebase_layout', rebase(left, 2), /unavailable/);
  assert.equal((await a('save_layout', save(left))).version, 2);
  await b('save_layout', save(right), /changed/);
  const second = await b('rebase_layout', rebase(right, 2));
  assert.deepEqual(second.positions.n1, left.positions.n1);
  assert.deepEqual(second.positions.n2, right.positions.n2);
  assert.equal(second.transferredFrom, 1);
  assert.equal(state.writes, 2);
  await a('save_layout', save(second), /unavailable/);
  const alternate = await c('rebase_layout', rebase(third, 2));
  assert.equal((await c('save_layout', save(alternate))).version, 3);
  await b('save_layout', save(second), /changed/);
  const fresh = await b('rebase_layout', rebase(second, 3));
  assert.deepEqual(fresh.before, alternate.positions);
  assert.deepEqual(fresh.positions, {
    ...second.positions,
    n3: third.positions.n3,
  });
  assert.equal(fresh.transferredFrom, 2);
  assert.equal(fresh.version, 3);
  assert.equal(state.writes, 3);
  console.log(
    'PASS three independent clients, checked PNGs and a second transfer after a stale preview',
  );
  state.drop = true;
  await b('save_layout', save(fresh), /uncertain/);
  await b('save_layout', save(fresh), /Do not retry/);
  await b('rebase_layout', rebase(fresh, 4), /Do not retry/);
  assert.equal((await b('read_model')).blocked, true);
  const after = await a('render_view', base);
  assert.equal(after.version, 4);
  assert.deepEqual(after.positions, fresh.positions);
  assert.deepEqual(
    (await c('read_view', { ...base, version: 1 })).positions,
    initial.positions,
  );
  assert.equal(state.writes, 4);
  console.log(
    'PASS an accepted save with a lost response was never retried, all three moves remained visible',
  );
}

async function returnedMove([a, , c], state) {
  state.drop = false;
  const before = await a('read_view', base);
  const position = before.positions.n1;
  const check = (client, version, dy) =>
    client('review_layout', {
      ...base,
      version,
      moves: [{ symbol: 'n1', x: position.x, y: position.y + dy }],
    });
  const held = await check(c, before.version, 50);
  const moved = await check(a, before.version, 30);
  const next = await a('save_layout', save(moved));
  const undone = await check(a, next.version, 0);
  const current = await a('save_layout', save(undone));
  assert.deepEqual(current.positions, before.positions);
  await c(
    'rebase_layout',
    rebase(held, current.version),
    /Conflicting moves for n1/,
  );
  const actual = await c('read_view', base);
  assert.equal(actual.version, before.version + 2);
  assert.deepEqual(actual.positions, before.positions);
  assert.equal(state.writes, 6);
  console.log(
    'PASS a competing move followed by a reversal blocks a stale layout transfer without saving',
  );
}

async function run() {
  const sandbox = new URL('../sandbox/', import.meta.url);
  await mkdir(sandbox, { recursive: true });
  await using folder = await mkdtempDisposable(new URL('layout-mcp-', sandbox));
  const state = { writes: 0, drop: false };
  const server = localStore(pathToFileURL(folder.path + sep), state);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const clients = [];
  try {
    for (let i = 0; i < 3; i++)
      clients.push(connectMcpProbe(server.address().port, true));
    const calls = clients.map((client) => client.call);
    await compete(calls, state);
    await returnedMove(calls, state);
    await undoLayout(calls, state);
    const proposer = connectMcpProbe(server.address().port, true, 'preview');
    clients.push(proposer);
    await handoffLayout(calls, state, proposer.call);
  } finally {
    for (const client of clients) client.close();
    server.close();
    server.closeAllConnections();
  }
}
if (import.meta.main) await run();

async function undoLayout([a, b, c], state) {
  const { positions } = await a('read_view', base);
  const delta = await b('compare_layout', { ...base, from: 4, version: 6 });
  const before = positions.n1;
  const after = { ...before, y: before.y + 30 };
  assert.equal(delta.from, 4);
  assert.equal(delta.version, 6);
  assert.deepEqual(delta.changes, [
    { version: 5, moves: [{ symbol: 'n1', before, after }] },
    { version: 6, moves: [{ symbol: 'n1', before: after, after: before }] },
  ]);
  const revert = (revision, version) => ({ ...base, revision, version });
  await b('review_layout_revert', revert(2, 6), /Do not retry/);
  await c('review_layout_revert', revert(2, 6), /n1|conflict|changed|moved/i);
  assert.equal(state.writes, 6);

  const first = await a('read_view', { ...base, version: 1 });
  const restore = async (call, version, symbols) => {
    const preview = await call('review_layout', {
      ...base,
      version,
      moves: symbols.map((symbol) => ({ symbol, ...first.positions[symbol] })),
    });
    const saved = await call('save_layout', save(preview));
    assert.equal(saved.version, version + 1);
    assert.deepEqual(saved.positions, preview.positions);
  };
  await restore(a, 6, ['n1', 'n3']);
  await restore(c, 7, ['n2']);
  const undo = await a('review_layout_revert', revert(7, 8));
  assert.equal(undo.revertedRevision, 7);
  assert.equal(undo.version, 8);
  assert.deepEqual(undo.before, first.positions);
  assert.deepEqual(undo.positions, { ...positions, n2: first.positions.n2 });
  await c('save_layout', save(undo), /unavailable/);
  assert.equal(state.writes, 8);
  const saved = await a('save_layout', save(undo));
  assert.equal(saved.version, 9);
  assert.deepEqual(saved.positions, undo.positions);
  assert.deepEqual((await b('read_view', base)).positions, undo.positions);
  assert.equal(state.writes, 9);
  console.log(
    'PASS layout history retained a cancelled move and selective undo preserved a later independent move',
  );
}

async function handoffLayout([a, b, c], state, propose) {
  const { positions } = await propose('read_view', { ...base, version: 1 });
  const restore = (call, symbol) =>
    call('review_layout', {
      ...base,
      version: 9,
      moves: [{ symbol, ...positions[symbol] }],
    });
  const draft = await restore(propose, 'n1');
  const proposal = draft.layoutProposal;
  assert.equal(proposal.version, 9);
  assert.deepEqual(proposal.moves, [{ symbol: 'n1', ...positions.n1 }]);
  assert.ok(!Object.hasOwn(proposal, 'review'));
  await a('save_layout', save(draft), /unavailable/);
  const peer = await restore(c, 'n3');
  assert.equal(state.writes, 9);
  const later = await c('save_layout', save(peer));
  assert.equal(later.version, 10);
  const review = await a('review_layout_proposal', { proposal, onto: 10 });
  assert.notEqual(review.review, draft.review);
  assert.equal(review.version, 10);
  assert.deepEqual(review.before, later.positions);
  assert.deepEqual(review.positions, {
    ...later.positions,
    n1: draft.positions.n1,
  });
  assert.deepEqual(review.positions, positions);
  await c('save_layout', save(review), /unavailable/);
  assert.equal(state.writes, 10);
  const saved = await a('save_layout', save(review));
  assert.equal(saved.version, 11);
  assert.deepEqual(saved.positions, review.positions);
  assert.deepEqual((await b('read_view', base)).positions, positions);
  assert.equal(state.writes, 11);
  console.log(
    'PASS a review-only proposal retained a peer move and required fresh approval in the receiving client',
  );
}
