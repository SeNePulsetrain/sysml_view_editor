import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { structureChange } from '../src/lib/workbench/entry/drawing-source.ts';
import { inverseSource } from '../src/lib/workbench/entry/flexo-history.ts';
import { drawingSession } from './serve-drawing.mjs';
import { labTools } from './flexo-mcp-tools.mjs';
import { gateway } from './flexo-mcp-gateway.mjs';
import { serveFlexoMcp } from './flexo-mcp.mjs';

const alias = 'duet';
const source =
  'package Garden {\n    part def Plot {\n        part a : Garden::Tree;\n        attribute width = 8;\n        attribute height = 11;\n    }\n    part def Tree;\n    part def Leaf;\n}\n';
const base = randomUUID();
const project = randomUUID();
const branch = randomUUID();
const privateText = 'gateway-private';
const element = { width: randomUUID(), height: randomUUID(), a: randomUUID() };
const modern = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};

function stdio(t, port, writable = false, views = false, reviewOnly = false) {
  const input = new PassThrough(),
    output = new PassThrough();
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const done = serveFlexoMcp(
    { alias, writable, port, views, reviewOnly },
    input,
    output,
  );
  let next = 0;
  t.after(async () => {
    input.end();
    await done;
    output.end();
  });
  const send = (method, params, id) =>
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  async function receive() {
    const { value } = await lines.next();
    assert.ok(!value.includes(privateText));
    return JSON.parse(value);
  }
  async function rpc(method, params) {
    send(method, params, ++next);
    const msg = await receive();
    assert.equal(msg.id, next);
    return msg;
  }
  async function call(name, args = {}, failure) {
    const message = await rpc('tools/call', {
      name,
      arguments: args,
      _meta: modern,
    });
    assert.equal(message.error, undefined);
    const { result } = message;
    assert.equal(result.resultType, 'complete');
    if (failure) {
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, failure);
      return;
    }
    assert.ok(!result.isError, result.content[0].text);
    assert.deepEqual(
      result.structuredContent,
      JSON.parse(result.content[0].text),
    );
    return result.structuredContent;
  }
  return { input, receive, send, rpc, call };
}

// Exercise the real session ticket/commit checks with a deterministic in-memory publisher.
async function fixture(t) {
  const changes = [];
  const state = {
    head: { project, branch, commit: base, text: source },
    posts: [],
    published: 0,
  };
  const session = drawingSession(
    state.head,
    async (plan, before) => {
      const commit = randomUUID();
      changes.unshift({
        ...structureChange(before.text, plan.text),
        element: plan.element,
        parent: before.commit,
        commit,
        before: before.text,
        after: plan.text,
      });
      state.published++;
      state.head = { project, branch, commit, text: plan.text };
      return { ...state.head, editable: plan.text };
    },
    async (before, text) => {
      const edit = structureChange(before.text, text);
      assert.ok(edit);
      return { ...edit, text, element: element[edit.newName] ?? randomUUID() };
    },
  );
  function history(page = 1) {
    return {
      ...state.head,
      more: changes.length > 4 * page,
      changes: changes
        .map((step, i) => ({
          ...step,
          revertText: inverseSource(state.head.text, step, changes.slice(0, i)),
        }))
        .slice((page - 1) * 4, page * 4),
    };
  }
  const route = '/flexo-api/projects/' + project + '/branches';
  const server = createServer(async (req, res) => {
    assert.equal(
      req.headers.origin,
      'http://127.0.0.1:' + server.address().port,
    );
    assert.equal(req.headers['x-flexo-client'], 'editor');
    assert.equal(req.headers.authorization, undefined);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const post = req.method === 'POST';
    const data = post && JSON.parse(Buffer.concat(chunks).toString());
    if (post) state.posts.push(req.url);
    if (await state.intercept?.(req.url, res, data)) return;
    try {
      switch (req.url) {
        case '/flexo-api/projects':
          return res.end(
            JSON.stringify([
              { id: project, name: alias },
              { id: randomUUID(), name: privateText },
            ]),
          );
        case route:
          return res.end(JSON.stringify([{ id: branch, name: 'Initial' }]));
        case route + '/' + branch + '/snapshot':
          return res.end(
            JSON.stringify({
              ...state.head,
              count: 17,
              pages: 1,
              canHistory: true,
              canExtend: true,
            }),
          );
        case route + '/' + branch + '/history':
          return res.end(JSON.stringify(history()));
        case route + '/' + branch + '/history?page=2':
          return res.end(JSON.stringify(history(2)));
        case '/flexo-api/preview': {
          const preview = await session.preview(data);
          assert.equal(Object.hasOwn(preview, 'ticket'), false);
          return res.end(JSON.stringify(preview));
        }
        case '/flexo-api/review': {
          const reviewed = await session.review(data);
          state.ticket = reviewed.ticket;
          return res.end(
            JSON.stringify(
              state.badReview ? { ...reviewed, owner: 'Other' } : reviewed,
            ),
          );
        }
        case '/flexo-api/commit': {
          const receipt = await session.confirm(data);
          if (state.drop) return res.destroy();
          return res.end(JSON.stringify(receipt));
        }
        default:
          assert.fail('Unexpected endpoint');
      }
    } catch (error) {
      res
        .writeHead(error.status ?? 502)
        .end(JSON.stringify({ error: privateText }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { state, port: server.address().port };
}
const edit = (base, name, value) => ({
  base,
  kind: 'value',
  owner: 'Plot',
  name,
  value,
});
const confirm = ({ review, base }) => ({ review, base, confirm: true });

test('legacy initialize and current discovery default to two read-only tools', async (t) => {
  const { port, state } = await fixture(t);
  const { rpc, send, call } = stdio(t, port);
  assert.equal((await rpc('tools/list')).error.code, -32002);
  const init = await rpc('initialize', {
    protocolVersion: '2025-11-25',
    clientInfo: { name: 'example', version: '1' },
    capabilities: {},
  });
  assert.equal(init.result.protocolVersion, '2025-11-25');
  send('notifications/initialized');
  const listing = await rpc('tools/list');
  assert.deepEqual(
    listing.result.tools.map((tool) => tool.name),
    ['read_model', 'get_history'],
  );
  const discover = await rpc('server/discover', { _meta: modern });
  assert.deepEqual(discover.result.supportedVersions, ['2026-07-28']);
  assert.equal(
    (
      await rpc('tools/list', {
        _meta: {
          ...modern,
          'io.modelcontextprotocol/protocolVersion': '2099-12-01',
        },
      })
    ).error.code,
    -32022,
  );
  const index = await rpc('tools/list', { _meta: modern });
  assert.equal(index.result.cacheScope, 'private');
  assert.equal(index.result.ttlMs, 0);
  const model = await call('read_model');
  assert.deepEqual(model, {
    project,
    branch,
    alias,
    commit: base,
    text: source,
    blocked: false,
  });
  assert.deepEqual((await call('get_history')).changes, []);
  const forbidden = await rpc('tools/call', {
    name: 'review_change',
    arguments: edit(base, 'width', '9'),
  });
  assert.equal(forbidden.error.code, -32602);
  assert.deepEqual(state.posts, []);
});

test('review-only cannot be combined with write access in either order', () => {
  for (const flags of [
    ['--allow-writes', '--review-only'],
    ['--review-only', '--allow-writes'],
    ['--review-only', '--review-only'],
  ]) {
    const attempt = spawnSync(
      process.execPath,
      ['scripts/flexo-mcp.mjs', alias, ...flags],
      { encoding: 'utf8', input: '', timeout: 15000 },
    );
    assert.equal(attempt.status, 1);
    assert.match(attempt.stderr, /Use node/);
    assert.equal(attempt.stdout, '');
  }
});
test('review-only sessions can inspect proposals, but never publish a model or layout', async (t) => {
  const { port, state } = await fixture(t);
  const { call, rpc } = stdio(t, port, false, true, true);
  const listing = await rpc('tools/list', { _meta: modern });
  assert.deepEqual(
    listing.result.tools.map((tool) => tool.name),
    [
      'read_model',
      'get_history',
      'review_change',
      'review_revert',
      'rebase_change',
      'read_view',
      'render_view',
      'review_layout',
      'rebase_layout',
    ],
  );
  const draft = await call('review_change', edit(base, 'width', '9'));
  assert.equal(draft.after, source.replace('width = 8', 'width = 9'));
  assert.equal(state.ticket, undefined);
  assert.ok(!Object.hasOwn(draft, 'ticket'));
  const approval = confirm(draft);
  for (const [name, args] of [
    ['commit_change', approval],
    ['save_layout', { ...approval, version: 1 }],
  ]) {
    const reply = await rpc('tools/call', {
      _meta: modern,
      name,
      arguments: args,
    });
    assert.equal(reply.error.code, -32602);
  }
  assert.deepEqual(state.posts, ['/flexo-api/preview']);
  assert.equal(state.published, 0);
  assert.equal((await call('read_model')).text, source);
  const writer = stdio(t, port, true).call;
  await writer('commit_change', approval, /unavailable/);
  const theirs = await writer('review_change', edit(base, 'height', '13'));
  const published = await writer('commit_change', confirm(theirs));
  const rebased = await call('rebase_change', {
    review: draft.review,
    onto: published.commit,
  });
  assert.equal(
    rebased.after,
    draft.after.replace('height = 11', 'height = 13'),
  );
  const undo = await call('review_revert', {
    base: published.commit,
    commit: published.commit,
  });
  assert.equal(undo.after, source);
  assert.equal(state.published, 1);
  assert.equal((await call('read_model')).text, theirs.after);
});

test('review-only without view tools never enables writes or rendering', async (t) => {
  const { port } = await fixture(t);
  const { rpc } = stdio(t, port, false, false, true);
  const listing = await rpc('tools/list', { _meta: modern });
  assert.deepEqual(
    listing.result.tools.map((tool) => tool.name),
    [
      'read_model',
      'get_history',
      'review_change',
      'review_revert',
      'rebase_change',
    ],
  );
  assert.throws(() => labTools({ alias, writable: true, reviewOnly: true }));
  const restricted = gateway(alias, port, 'preview');
  const current = await restricted.read(AbortSignal.timeout(10000));
  const selection = {
    project,
    branch,
    commit: current.commit,
    owner: 'Plot',
    kind: 'overview',
  };
  await assert.rejects(
    restricted.save(randomUUID(), AbortSignal.timeout(10000)),
    /disabled/,
  );
  await assert.rejects(
    restricted.layout(selection, AbortSignal.timeout(10000), undefined, {
      base: 0,
    }),
    /disabled/,
  );
});

test('two sessions require a fresh review after an independent change and a revert keeps the other edit', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, true).call;
  const b = stdio(t, port, true).call;
  const [left, right] = await Promise.all([
    a('review_change', edit(base, 'width', '9')),
    b('review_change', edit(base, 'height', '13')),
  ]);
  assert.notEqual(left.review, right.review);
  assert.notEqual(right.review, state.ticket);
  assert.ok(!Object.hasOwn(right, 'ticket'));
  await b('commit_change', confirm(left), /unavailable/);
  assert.equal(state.published, 0);
  const first = await a('commit_change', confirm(left));
  assert.equal(first.text, source.replace('width = 8', 'width = 9'));
  await a('commit_change', confirm(left), /unavailable/);
  await b('commit_change', confirm(right), /branch/);
  const fresh = await b('rebase_change', {
    review: right.review,
    onto: first.commit,
  });
  assert.equal(fresh.before, first.text);
  assert.equal(fresh.after, first.text.replace('height = 11', 'height = 13'));
  assert.equal(state.published, 1);
  await b('commit_change', confirm(right), /unavailable/);
  const second = await b('commit_change', confirm(fresh));
  assert.equal(second.text, fresh.after);
  const history = await a('get_history');
  assert.deepEqual(
    history.changes.map((item) => item.commit),
    [second.commit, first.commit],
  );
  assert.ok(!Object.hasOwn(history.changes[0], 'revertText'));
  const reverse = await a('review_revert', {
    base: second.commit,
    commit: first.commit,
  });
  assert.equal(state.published, 2);
  const restored = await a('commit_change', confirm(reverse));
  assert.equal(restored.text, source.replace('height = 11', 'height = 13'));
  assert.notEqual(restored.commit, base);
  assert.equal(state.published, 3);
  assert.equal((await b('read_model')).commit, restored.commit);
});

test('a later edit to the same field prevents transfer and selective revert', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, true).call;
  const b = stdio(t, port, true).call;
  const other = await b('review_change', edit(base, 'width', '30'));
  const first = await a(
    'commit_change',
    confirm(await a('review_change', edit(base, 'width', '9'))),
  );
  const next = await a(
    'commit_change',
    confirm(await a('review_change', edit(first.commit, 'width', '12'))),
  );
  await b(
    'rebase_change',
    { review: other.review, onto: next.commit },
    /conflict/,
  );
  await b(
    'review_revert',
    { base: next.commit, commit: first.commit },
    /safely/,
  );
  assert.equal(state.published, 2);
  assert.equal(state.head.text, source.replace('width = 8', 'width = 12'));
});

test('a missing acknowledgement locks writes and never replays a possibly accepted ticket', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, true).call;
  const review = await a('review_change', edit(base, 'width', '9'));
  state.drop = true;
  await a('commit_change', confirm(review), /Do not retry/);
  const read = await a('read_model');
  assert.equal(read.blocked, true);
  assert.equal(read.text, review.after);
  await a('commit_change', confirm(review), /Do not retry/);
  await a('review_change', edit(read.commit, 'width', '15'), /Do not retry/);
  assert.deepEqual(state.posts, ['/flexo-api/review', '/flexo-api/commit']);
  assert.equal(state.published, 1);
});

test('refuse unknown destinations, forged reviews, mismatched snapshots and untrusted gateway text', async (t) => {
  const { port, state } = await fixture(t);
  const { rpc, call } = stdio(t, port, true);
  const args = edit(base, 'width', '9');
  for (const extra of [
    { url: 'http://127.0.0.1:0' },
    { project: randomUUID() },
    { value: '1;\n' },
    { value: '-2' },
    { value: '1000000' },
  ]) {
    const msg = await rpc('tools/call', {
      name: 'review_change',
      arguments: { ...args, ...extra },
      _meta: modern,
    });
    assert.equal(msg.error.code, -32602);
  }
  await call('review_change', { ...args, owner: 'Other' }, /supported/);
  await call('review_change', { ...args, base: randomUUID() }, /branch/);
  assert.deepEqual(state.posts, []);
  state.badReview = true;
  await call('review_change', args, /did not match/);
  await call(
    'commit_change',
    { review: state.ticket, base, confirm: true },
    /unavailable/,
  );
  state.intercept = (path, res) => res.writeHead(502).end(privateText);
  await call('read_model', {}, /verify/);
  state.intercept = (path, res) =>
    res.end(
      JSON.stringify({
        ...state.head,
        count: 17,
        pages: 1,
        canHistory: true,
        canExtend: true,
        project: randomUUID(),
      }),
    );
  await call('read_model', {}, /unavailable/);
  state.intercept = (path, res) => res.end('x'.repeat(65537));
  await call('read_model', {}, /verify/);
  assert.equal(state.published, 0);
});

test('discard oversized and malformed frames, then accept the next complete request', async (t) => {
  const { port, state } = await fixture(t);
  const { input, receive, rpc } = stdio(t, port, true);
  input.write(' '.repeat(16500));
  input.write(
    JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        _meta: modern,
        name: 'review_change',
        arguments: edit(base, 'width', '9'),
      },
    }) + '\n',
  );
  assert.equal((await receive()).error.code, -32700);
  input.write(Buffer.from([0xff, 10]));
  assert.equal((await receive()).error.code, -32700);
  assert.deepEqual((await rpc('ping')).result, {});
  assert.deepEqual(state.posts, []);
});

test('validate every supported edit against the same source without saving', async (t) => {
  const { port, state } = await fixture(t);
  const { call, rpc } = stdio(t, port, true);
  const cases = [
    ['definition', 'Garden', 'Seed', undefined, 'part def Seed;'],
    ['addition', 'Plot', 'b', 'Tree', 'part b : Garden::Tree;'],
    ['attribute', 'Plot', 'area', '9', 'attribute area = 9;'],
    ['rename', 'Plot', 'a', 'sprout', 'part sprout : Garden::Tree;'],
    ['retype', 'Plot', 'a', 'Leaf', 'part a : Garden::Leaf;'],
    ['value', 'Plot', 'height', '0', 'attribute height = 0;'],
  ];
  let previous;
  for (const [kind, owner, name, value, line] of cases) {
    const review = await call('review_change', {
      base,
      kind,
      owner,
      name,
      value,
    });
    assert.ok(review.after.includes(line));
    if (previous) await call('commit_change', confirm(previous), /unavailable/);
    previous = review;
  }
  const notApproved = await rpc('tools/call', {
    _meta: modern,
    name: 'commit_change',
    arguments: { ...confirm(previous), confirm: false },
  });
  assert.equal(notApproved.error.code, -32602);
  state.head = {
    ...state.head,
    text: source.replace('width = 8', 'width = 18'),
  };
  await call('commit_change', confirm(previous), /branch/);
  assert.equal(state.published, 0);
});

test('wrong receipt, unverified readback or a lost commit reply always block further writes', async (t) => {
  for (const mode of ['old', 'new', 'readback']) {
    const { port, state } = await fixture(t);
    const { call } = stdio(t, port, true);
    const args = edit(base, 'width', '9');
    const request = confirm(await call('review_change', args));
    state.intercept = (path, res) => {
      if (path === '/flexo-api/commit' && mode !== 'readback')
        return res.end(
          JSON.stringify({ commit: mode === 'old' ? base : randomUUID() }),
        );
      if (path.endsWith('/snapshot') && state.published)
        return res.writeHead(409).end();
    };
    await call('commit_change', request, /uncertain/);
    await call('review_change', args, /Do not retry/);
    assert.equal(
      state.posts.filter((p) => p === '/flexo-api/commit').length,
      1,
    );
  }
});

test('cancellation never sends a late response or lets another write race the in-flight call', async (t) => {
  const { port, state } = await fixture(t);
  const { send, receive, input } = stdio(t, port, true);
  const started = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  state.intercept = (path, res) => {
    started.resolve();
    res.once('close', stopped.resolve);
    return true;
  };
  send('tools/call', { _meta: modern, name: 'read_model' }, 2);
  await started.promise;
  send(
    'tools/call',
    {
      _meta: modern,
      name: 'review_change',
      arguments: edit(base, 'width', '9'),
    },
    3,
  );
  assert.equal((await receive()).result.isError, true);
  send('notifications/cancelled', { requestId: 2 });
  await stopped.promise;
  send('ping', {}, 4);
  assert.equal((await receive()).id, 4);
  input.end();
  assert.deepEqual(state.posts, []);
});
test('verify every page and reverse an independent change across the page boundary', async (t) => {
  const { port, state } = await fixture(t);
  const { call } = stdio(t, port, true);
  let head = base;
  for (const [member, value] of [
    ['width', '9'],
    ['height', '12'],
    ['height', '13'],
    ['height', '14'],
    ['height', '15'],
  ]) {
    const review = await call('review_change', edit(head, member, value));
    head = (await call('commit_change', confirm(review))).commit;
  }
  await call('get_history', { page: 2 }, /base/);
  await call('get_history', { base: head, page: 2 }, /sequence/);
  const newest = await call('get_history');
  assert.equal(newest.more, true);
  assert.equal(newest.changes.length, 4);
  await call('get_history', { base, page: 2 }, /branch/);
  const older = await call('get_history', { base: head, page: 2 });
  assert.equal(older.more, false);
  assert.equal(older.changes.length, 1);
  assert.ok(older.changes[0].canRevert);
  const revert = await call('review_revert', {
    base: head,
    page: 2,
    commit: older.changes[0].commit,
  });
  const result = await call('commit_change', confirm(revert));
  assert.equal(result.text, source.replace('height = 11', 'height = 15'));
  await call('get_history', { base: result.commit, page: 2 }, /sequence/);
  assert.equal(state.published, 6);
});

test('layout tools require explicit capability, view flag and closed arguments', async (t) => {
  const { port, state } = await fixture(t);
  const args = { base, owner: 'Plot', kind: 'overview' };
  const { call, rpc } = stdio(t, port, false, true);
  const verbs = async (client) =>
    (await client('tools/list', { _meta: modern })).result.tools.map(
      (tool) => tool.name,
    );
  assert.deepEqual(await verbs(rpc), [
    'read_model',
    'get_history',
    'read_view',
    'render_view',
  ]);
  assert.ok(!(await verbs(stdio(t, port, true).rpc)).includes('save_layout'));
  const enabled = stdio(t, port, true, true);
  assert.ok((await verbs(enabled.rpc)).includes('save_layout'));
  for (const fields of [
    { url: 'http://example.invalid' },
    { path: '../private' },
    { version: 0 },
    { owner: '../Other' },
    { kind: 'other' },
  ]) {
    const reply = await rpc('tools/call', {
      _meta: modern,
      name: 'render_view',
      arguments: { ...args, ...fields },
    });
    assert.equal(reply.error.code, -32602);
  }
  await call('read_view', args, /unavailable/);
  const key = {
    project,
    branch,
    commit: base,
    owner: 'Plot',
    kind: 'overview',
  };
  const path =
    '/flexo-api/projects/' +
    project +
    '/branches/' +
    branch +
    '/views/' +
    base +
    '/Plot/overview';
  let revision = { ...key, version: 0, latest: 0, presentation: null };
  state.intercept = (url, res) => {
    if (url.endsWith('/snapshot'))
      return res.end(
        JSON.stringify({
          ...state.head,
          count: 17,
          pages: 1,
          canHistory: true,
          canExtend: true,
          canShareViews: true,
        }),
      );
    if (url === path || url === path + '/1')
      return res.end(JSON.stringify(revision));
  };
  const result = await call('read_view', args);
  assert.equal(result.version, 0);
  assert.equal(result.positions, null);
  assert.match(result.sourceHash, /^[a-f0-9]{64}$/);
  await call('read_view', { ...args, version: 1 }, /changed/);
  await call('read_view', { ...args, owner: 'Other' }, /definition/);
  revision = {
    ...key,
    version: 1,
    latest: 1,
    presentation: {
      positions: { n0: { x: 1, y: 2 } },
      modelHash: 'b'.repeat(64),
      sourceHash: 'c'.repeat(64),
    },
  };
  await call('read_view', args, /verify/);
  revision.presentation.sourceHash = result.sourceHash;
  assert.deepEqual(
    (await call('read_view', { ...args, version: 1 })).positions,
    { n0: { x: 1, y: 2 } },
  );
  revision.branch = randomUUID();
  await call('read_view', args, /verify/);
  assert.deepEqual(state.posts, []);
});

test('cancel after an accepted write blocks further writes without replay or a late result', async (t) => {
  const { port, state } = await fixture(t);
  const session = stdio(t, port, true, true);
  const proposal = await session.call(
    'review_change',
    edit(base, 'width', '9'),
  );
  const accepted = Promise.withResolvers(),
    closed = Promise.withResolvers();
  state.intercept = (path, res) => {
    if (path !== '/flexo-api/commit') return;
    state.head = { ...state.head, commit: randomUUID(), text: proposal.after };
    res.once('close', closed.resolve);
    accepted.resolve();
    return true;
  };
  session.send(
    'tools/call',
    { _meta: modern, name: 'commit_change', arguments: confirm(proposal) },
    15,
  );
  await accepted.promise;
  session.send('notifications/cancelled', { requestId: 15 });
  await closed.promise;
  assert.deepEqual((await session.rpc('ping')).result, {});
  const reread = await session.call('read_model');
  assert.equal(reread.text, proposal.after);
  assert.equal(reread.blocked, true);
  await session.call('commit_change', confirm(proposal), /Do not retry/);
  await session.call(
    'review_layout',
    {
      base: reread.commit,
      owner: 'Plot',
      kind: 'overview',
      version: 0,
      moves: [],
    },
    /Do not retry/,
  );
  assert.equal(
    state.posts.filter((path) => path === '/flexo-api/commit').length,
    1,
  );
});

test('cancel during preflight consumes the old approval without sending a write', async (t) => {
  const { port, state } = await fixture(t);
  const session = stdio(t, port, true);
  const proposal = await session.call(
    'review_change',
    edit(base, 'width', '9'),
  );
  const checking = Promise.withResolvers(),
    closed = Promise.withResolvers();
  state.intercept = (path, res) => {
    if (!path.endsWith('/snapshot')) return;
    res.once('close', closed.resolve);
    checking.resolve();
    return true;
  };
  session.send(
    'tools/call',
    { _meta: modern, name: 'commit_change', arguments: confirm(proposal) },
    16,
  );
  await checking.promise;
  session.send('notifications/cancelled', { requestId: 16 });
  await closed.promise;
  state.intercept = undefined;
  assert.deepEqual((await session.rpc('ping')).result, {});
  assert.equal((await session.call('read_model')).blocked, false);
  await session.call('commit_change', confirm(proposal), /unavailable/);
  assert.deepEqual(state.posts, ['/flexo-api/review']);
});
