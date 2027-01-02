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
async function fixture(t, members = element) {
  const changes = [];
  const state = {
    head: { project, branch, commit: base, text: source },
    posts: [],
    published: 0,
    reversals: 0,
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
      return {
        ...edit,
        text,
        element:
          state.element ??
          members[edit.oldName ?? edit.newName] ??
          randomUUID(),
      };
    },
    {
      history: () => history(),
      async verifyReversal(before, plan) {
        assert.ok(!state.invalidUndo);
        assert.equal(before.commit, state.head.commit);
        assert.ok(structureChange(plan.text, before.text));
        state.reversals++;
      },
    },
  );
  async function publish(data, res) {
    const receipt = await session.confirm(data);
    if (state.drop) return res.destroy();
    await state.afterReceipt?.(receipt, changes);
    return res.end(JSON.stringify(receipt));
  }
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
      const historyPath = route + '/' + branch + '/history?page=';
      if (req.url.startsWith(historyPath)) {
        const page = Number(req.url.slice(historyPath.length));
        assert.ok(Number.isInteger(page) && page > 1 && page <= 16);
        return res.end(JSON.stringify(history(page)));
      }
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
        case '/flexo-api/commit':
          return await publish(data, res);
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

test('connection previews accept only direct sibling parts on the reviewed base and never request a ticket', async (t) => {
  const { port, state } = await fixture(t);
  const { call, rpc } = stdio(t, port, false, false, true);
  const args = { base, owner: 'Plot', name: 'wire', from: 'a', to: 'width' };
  const listing = await rpc('tools/list', { _meta: modern });
  const tool = listing.result.tools.find(
    (item) => item.name === 'preview_connection',
  );
  assert.equal(tool.annotations.readOnlyHint, true);
  for (const fields of [
    {},
    { to: 'a' },
    { name: 'a' },
    { owner: 'Tree' },
    { to: 'unknown' },
  ])
    await call('preview_connection', { ...args, ...fields }, /distinct/);
  await call('preview_connection', { ...args, base: randomUUID() }, /branch/);
  for (const input of [
    { ...args, text: source },
    { ...args, from: 'a.b' },
  ]) {
    const reply = await rpc('tools/call', {
      name: 'preview_connection',
      arguments: input,
      _meta: modern,
    });
    assert.equal(reply.error.code, -32602);
  }
  assert.deepEqual(state.posts, []);
});

test('require an inverse before approval and hand off only a verified reversal across clients', async (t) => {
  const { port, state } = await fixture(t);
  const writer = stdio(t, port, true);
  const peer = stdio(t, port, true);
  const preview = stdio(t, port, false, false, true);
  const options = { ...edit(base, 'width', '9'), requireReversible: true };
  const draft = await preview.call('review_change', options);
  assert.equal(draft.proposal.requireReversible, true);
  assert.equal(state.ticket, undefined);
  const reviewed = await writer.call('review_proposal', {
    proposal: draft.proposal,
    onto: base,
  });
  assert.equal(reviewed.requireReversible, true);
  assert.equal(state.reversals, 3);
  assert.equal(state.published, 0);
  const saved = await writer.call('commit_change', confirm(reviewed));
  assert.deepEqual(saved.reversal, {
    project,
    branch,
    base: saved.commit,
    kind: 'revert',
    commit: saved.commit,
    element: element.width,
  });
  const later = await peer.call(
    'review_change',
    edit(saved.commit, 'height', '12'),
  );
  const next = await peer.call('commit_change', confirm(later));
  const undo = await peer.call('review_proposal', {
    proposal: saved.reversal,
    onto: next.commit,
  });
  assert.equal(undo.rebasedAcross, 1);
  assert.equal(undo.after, source.replace('height = 11', 'height = 12'));
  assert.equal(state.published, 2);
  const restored = await peer.call('commit_change', confirm(undo));
  assert.notEqual(restored.commit, saved.commit);
  assert.equal(restored.text, undo.after);
  assert.equal(state.published, 3);
});

test('a reversible part review checks the inverse again on rebase and refuses unverified heads', async (t) => {
  const { port, state } = await fixture(t);
  const first = stdio(t, port, true);
  const second = stdio(t, port, true);
  const request = {
    base,
    kind: 'retype',
    owner: 'Plot',
    name: 'a',
    value: 'Leaf',
    requireReversible: true,
  };
  const part = await first.call('review_change', request);
  const editOther = await second.call(
    'review_change',
    edit(base, 'height', '13'),
  );
  const head = await second.call('commit_change', confirm(editOther));
  const rebased = await first.call('rebase_change', {
    review: part.review,
    onto: head.commit,
  });
  assert.equal(rebased.requireReversible, true);
  assert.equal(state.reversals, 2);
  const saved = await first.call('commit_change', confirm(rebased));
  assert.equal(saved.reversal.element, element.a);
  const undo = await second.call('review_proposal', {
    proposal: saved.reversal,
    onto: saved.commit,
  });
  assert.equal(undo.after, head.text);
  assert.equal(state.published, 2);
});

test('a failed or missing inverse check never authorizes a reversible edit', async (t) => {
  const { port, state } = await fixture(t);
  const { call } = stdio(t, port, true);
  const change = { ...edit(base, 'width', '10'), requireReversible: true };
  await call(
    'review_change',
    { ...change, kind: 'attribute', name: 'depth' },
    /reversible|reverse/i,
  );
  assert.deepEqual(state.posts, []);
  state.invalidUndo = true;
  await call('review_change', change, /refused/i);
  assert.equal(state.ticket, undefined);
  state.intercept = (url, res) => {
    if (url !== '/flexo-api/review') return false;
    res.end(
      JSON.stringify({
        project,
        branch,
        commit: base,
        ticket: randomUUID(),
        element: element.width,
        ...structureChange(source, source.replace('width = 8', 'width = 10')),
      }),
    );
    return true;
  };
  await call('review_change', change, /did not match/i);
  assert.equal(state.published, 0);
});

test('a confirmed save without fresh inverse evidence never returns a reversal or replays the write', async (t) => {
  const { port, state } = await fixture(t);
  const { call } = stdio(t, port, true);
  const reviewed = await call('review_change', {
    ...edit(base, 'height', '12'),
    requireReversible: true,
  });
  state.intercept = (url, res) => {
    if (!url.endsWith('/history')) return false;
    res.writeHead(502).end();
    return true;
  };
  const saved = await call('commit_change', confirm(reviewed));
  assert.equal(saved.reversal, null);
  assert.equal(saved.commit, state.head.commit);
  await call('commit_change', confirm(reviewed), /unavailable/);
  assert.equal(state.published, 1);
});

test('legacy initialize and current discovery default to four read-only tools', async (t) => {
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
    ['read_model', 'get_history', 'compare_model', 'find_type_usages'],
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

test('type usages distinguish direct declarations and enclosing parts in source order', async (t) => {
  const { port, state } = await fixture(t);
  state.head.text = [
    'package Garden {',
    '    part def Plot {',
    '        part child : Garden::Branch;',
    '        part bud : Leaf;',
    '    }',
    '    part def Branch {',
    '        part child : Tree;',
    '        part other : Garden::Tree;',
    '    }',
    '    part def Tree {',
    '        part child : Leaf;',
    '        part bud : Garden::Leaf;',
    '        attribute count = 0;',
    '    }',
    '    part def Leaf;',
    '}',
    '',
  ].join('\n');
  const { call, rpc } = stdio(t, port);
  const listing = await rpc('tools/list', { _meta: modern });
  const tool = listing.result.tools.find(
    (item) => item.name === 'find_type_usages',
  );
  assert.deepEqual(tool.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  });
  assert.deepEqual(await call('find_type_usages', { base, type: 'Leaf' }), {
    project,
    branch,
    commit: base,
    packageName: 'Garden',
    type: 'Leaf',
    direct: [
      { owner: 'Plot', name: 'bud', type: 'Leaf', reference: 'Leaf' },
      { owner: 'Tree', name: 'child', type: 'Leaf', reference: 'Leaf' },
      { owner: 'Tree', name: 'bud', type: 'Leaf', reference: 'Garden::Leaf' },
    ],
    indirect: [
      {
        owner: 'Plot',
        name: 'child',
        type: 'Branch',
        reference: 'Garden::Branch',
      },
      { owner: 'Branch', name: 'child', type: 'Tree', reference: 'Tree' },
      {
        owner: 'Branch',
        name: 'other',
        type: 'Tree',
        reference: 'Garden::Tree',
      },
    ],
  });
  assert.deepEqual(state.posts, []);
});

test('type usages require a local type at the exact head and preserve an outstanding review', async (t) => {
  const { port, state } = await fixture(t);
  const { call, rpc } = stdio(t, port, true);
  for (const args of [
    { type: 'Tree' },
    { base },
    { base, type: 'Garden::Tree' },
    { base, type: 'Tree', project },
    { base, type: 'Tree', ticket: randomUUID() },
  ]) {
    const reply = await rpc('tools/call', {
      name: 'find_type_usages',
      arguments: args,
      _meta: modern,
    });
    assert.equal(reply.error.code, -32602);
  }
  for (const type of ['Plot', 'tree', 'width', 'Unknown'])
    await call('find_type_usages', { base, type }, /local part type/);
  const draft = await call(
    'review_change',
    partEdit(base, 'retype', 'a', 'Leaf'),
  );
  const empty = await call('find_type_usages', { base, type: 'Leaf' });
  assert.deepEqual(empty.direct, []);
  assert.deepEqual(empty.indirect, []);
  assert.deepEqual(state.posts, ['/flexo-api/review']);
  const saved = await call('commit_change', confirm(draft));
  const next = stdio(t, port, false, false, true).call;
  await next('find_type_usages', { base, type: 'Leaf' }, /branch/);
  const current = await next('find_type_usages', {
    base: saved.commit,
    type: 'Leaf',
  });
  assert.equal(current.commit, saved.commit);
  assert.deepEqual(current.direct, [
    { owner: 'Plot', name: 'a', type: 'Leaf', reference: 'Garden::Leaf' },
  ]);
  assert.deepEqual(current.indirect, []);
  assert.deepEqual(state.posts, ['/flexo-api/review', '/flexo-api/commit']);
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
const planEdits = [
  { kind: 'value', owner: 'Plot', name: 'width', value: '9' },
  { kind: 'value', owner: 'Plot', name: 'height', value: '12' },
];

test('plan preview keeps writer approvals and returns only independent proposals for fresh review', async (t) => {
  const { port, state } = await fixture(t);
  const local = stdio(t, port, true).call;
  const peer = stdio(t, port, true).call;
  const pending = await local('review_change', edit(base, 'width', '9'));
  const ticket = state.ticket;
  const outputs = [];
  for (const client of [local, stdio(t, port, false, false, true).call]) {
    const plan = await client('review_plan', { base, edits: planEdits });
    outputs.push(plan);
    assert.deepEqual(plan, {
      project,
      branch,
      base,
      before: source,
      previewText: source
        .replace('width = 8', 'width = 9')
        .replace('height = 11', 'height = 12'),
      proposals: [
        pending.proposal,
        {
          ...pending.proposal,
          element: element.height,
          oldName: 'height',
          newName: 'height',
          oldType: '11',
          newType: '12',
        },
      ],
    });
  }
  assert.equal(state.ticket, ticket);
  assert.deepEqual(state.posts, [
    '/flexo-api/review',
    ...Array(4).fill('/flexo-api/preview'),
  ]);
  assert.equal(state.published, 0);
  const saved = await local('commit_change', confirm(pending));
  assert.equal(saved.text, pending.after);
  assert.notEqual(saved.text, outputs[0].previewText);
  await peer(
    'review_proposal',
    { proposal: outputs[1].proposals[0], onto: saved.commit },
    /already saved/,
  );
  const second = await peer('review_proposal', {
    proposal: outputs[1].proposals[1],
    onto: saved.commit,
  });
  assert.equal(second.after, outputs[1].previewText);
  assert.equal(state.published, 1);
  assert.equal(
    (await peer('commit_change', confirm(second))).text,
    outputs[1].previewText,
  );
});

test('plan preview validates one to eight closed single edits against the same base', async (t) => {
  const { port, state } = await fixture(t);
  const { call, rpc } = stdio(t, port, false, false, true);
  const read = stdio(t, port).rpc;
  const invoke = (client, args) =>
    client('tools/call', {
      name: 'review_plan',
      arguments: args,
      _meta: modern,
    });
  assert.equal(
    (await invoke(read, { base, edits: planEdits })).error.code,
    -32602,
  );
  const edits = [
    ...planEdits,
    { kind: 'rename', owner: 'Plot', name: 'a', value: 'sprout' },
    { kind: 'definition', owner: 'Garden', name: 'Bud' },
    { kind: 'addition', owner: 'Plot', name: 'b', value: 'Leaf' },
    ...['age', 'rate', 'depth'].map((name) => ({
      kind: 'attribute',
      owner: 'Plot',
      name,
      value: '0',
    })),
  ];
  for (const args of [
    { edits },
    { base, edits: [] },
    { base, edits: [...edits, edits[0]] },
    { base, edits, confirm: true },
    { base, edits: [{ ...edits[0], base }] },
    { base, edits: [{ ...edits[0], ticket: randomUUID() }] },
    { base, edits: [{ ...edits[0], kind: 'revert' }] },
  ])
    assert.equal((await invoke(rpc, args)).error.code, -32602);
  await call('review_plan', { base: randomUUID(), edits }, /branch/);
  assert.deepEqual(state.posts, []);
  const plan = await call('review_plan', { base, edits });
  assert.equal(plan.proposals.length, 8);
  assert.deepEqual(
    plan.proposals.map((p) => p.element),
    [element.width, element.height, element.a, null, null, null, null, null],
  );
  assert.ok(plan.previewText.includes('part sprout : Garden::Tree;'));
  assert.ok(plan.previewText.includes('attribute depth = 0;'));
  assert.deepEqual(state.posts, Array(8).fill('/flexo-api/preview'));
  const single = await call('review_plan', { base, edits: [edits[0]] });
  assert.deepEqual(single.proposals, [plan.proposals[0]]);
  assert.equal(single.previewText, source.replace('width = 8', 'width = 9'));
  assert.equal(state.ticket, undefined);
});

test('plan preview rejects repeated targets, dependencies and cycles before contacting the preview endpoint', async (t) => {
  const { port, state } = await fixture(t);
  const { call } = stdio(t, port, true);
  const child = {
    kind: 'addition',
    owner: 'Leaf',
    name: 'child',
    value: 'Tree',
  };
  for (const edits of [
    [planEdits[0], { ...planEdits[0], value: '10' }],
    [
      { kind: 'rename', owner: 'Plot', name: 'a', value: 'b' },
      { kind: 'retype', owner: 'Plot', name: 'a', value: 'Leaf' },
    ],
    [
      { kind: 'definition', owner: 'Garden', name: 'Bud' },
      { ...child, value: 'Bud' },
    ],
    [child, { ...child, owner: 'Tree', value: 'Leaf' }],
  ])
    await call('review_plan', { base, edits }, /different|supported/);
  assert.deepEqual(state.posts, []);
});

test('plan preview returns no partial proposals on stale heads or inconsistent gateway responses', async (t) => {
  for (const problem of [
    'changed commit',
    'changed text',
    'ticket',
    'identity',
    'refused',
  ]) {
    const { port, state } = await fixture(t);
    const { rpc } = stdio(t, port, true);
    state.intercept = (path, res, data) => {
      if (!path.endsWith('/preview') || state.posts.length !== 2) return;
      if (problem === 'changed commit') {
        state.head.commit = randomUUID();
        return;
      }
      if (problem === 'changed text') {
        state.head.text = source.replace('width = 8', 'width = 9');
        return;
      }
      if (problem === 'refused')
        return res.writeHead(422).end(JSON.stringify({ error: privateText }));
      const edit = structureChange(source, data.text);
      return res.end(
        JSON.stringify({
          project,
          branch,
          commit: base,
          ...edit,
          element: element.width.toUpperCase(),
          ...(problem === 'ticket'
            ? { ticket: privateText, element: element.height }
            : {}),
        }),
      );
    };
    const { result } = await rpc('tools/call', {
      name: 'review_plan',
      arguments: { base, edits: planEdits },
      _meta: modern,
    });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.equal(result.content.length, 1);
    assert.doesNotMatch(result.content[0].text, /width|height|proposals/);
    assert.deepEqual(state.posts, Array(2).fill('/flexo-api/preview'));
    assert.equal(state.ticket, undefined);
    assert.equal(state.published, 0);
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
      'compare_model',
      'find_type_usages',
      'preview_connection',
      'review_change',
      'review_plan',
      'check_proposals',
      'review_revert',
      'rebase_change',
      'review_proposal',
      'read_view',
      'render_view',
      'compare_layout',
      'review_layout',
      'rebase_layout',
      'review_layout_revert',
      'review_layout_proposal',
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
      'compare_model',
      'find_type_usages',
      'preview_connection',
      'review_change',
      'review_plan',
      'check_proposals',
      'review_revert',
      'rebase_change',
      'review_proposal',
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

test('integer adjustments become absolute reviewed edits and support selective reversal', async (t) => {
  const { port, state } = await fixture(t);
  const local = stdio(t, port, true).call;
  const peer = stdio(t, port, true).call;
  const change = await local(
    'review_change',
    edit(base, 'width', { expected: '8', delta: '-2' }),
  );
  const after = source.replace('width = 8', 'width = 6');
  assert.equal(change.before, source);
  assert.equal(change.after, after);
  assert.deepEqual(change.proposal, {
    project,
    branch,
    base,
    element: element.width,
    ...structureChange(source, after),
  });
  assert.equal(state.published, 0);
  const next = await advance(peer, base, [['height', '12']]);
  const fresh = await local('rebase_change', {
    review: change.review,
    onto: next,
  });
  assert.equal(fresh.oldType, '8');
  assert.equal(fresh.newType, '6');
  const saved = await local('commit_change', confirm(fresh));
  assert.equal(saved.text, after.replace('height = 11', 'height = 12'));
  const undo = await peer('review_revert', {
    base: saved.commit,
    commit: saved.commit,
  });
  assert.equal(undo.oldType, '6');
  assert.equal(undo.newType, '8');
  const restored = await peer('commit_change', confirm(undo));
  assert.equal(restored.text, source.replace('height = 11', 'height = 12'));
});

test('concurrent integer adjustments never apply the delta twice or replay it after restoration', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, true).call,
    b = stdio(t, port, true).call;
  const args = edit(base, 'width', { expected: '8', delta: '+1' });
  const preview = stdio(t, port, false, false, true).call;
  const [left, right, lower] = await Promise.all([
    a('review_change', args),
    b('review_change', args),
    preview(
      'review_change',
      edit(base, 'width', { expected: '8', delta: '-2' }),
    ),
  ]);
  const saved = await a('commit_change', confirm(left));
  const onto = saved.commit;
  const posts = state.posts.length;
  await b('commit_change', confirm(right), /branch/);
  await b('rebase_change', { review: right.review, onto }, /already saved/);
  await b(
    'review_proposal',
    { proposal: right.proposal, onto },
    /already saved/,
  );
  await preview('rebase_change', { review: lower.review, onto }, /conflicts/);
  await b('review_proposal', { proposal: lower.proposal, onto }, /conflicts/);
  await b('review_change', args, /branch/);
  await b('review_change', { ...args, base: onto }, /expected/);
  assert.equal(state.posts.length, posts);
  assert.equal(state.head.text, source.replace('width = 8', 'width = 9'));
  const restored = await advance(a, onto, [['width', '8']]);
  await b(
    'rebase_change',
    { review: right.review, onto: restored },
    /later changes/,
  );
  await b(
    'review_proposal',
    { proposal: right.proposal, onto: restored },
    /later changes/,
  );
  assert.equal(state.published, 2);
  assert.equal(state.head.text, source);
});

test('adjustments require canonical operands within bounds and an existing attribute', async (t) => {
  const { port, state } = await fixture(t);
  const { call, rpc } = stdio(t, port, false, false, true);
  const value = { expected: '8', delta: '+1' };
  for (const invalid of [
    { delta: '+1' },
    { expected: '8' },
    { ...value, expected: 8 },
    { ...value, expected: '08' },
    { ...value, confirm: true },
    ...[
      1,
      '1',
      '+0',
      '-0',
      '+01',
      '-1.0',
      '+1e2',
      '+1000000',
      '-99999999999999999999',
    ].map((delta) => ({ ...value, delta })),
  ]) {
    const reply = await rpc('tools/call', {
      name: 'review_change',
      arguments: edit(base, 'width', invalid),
      _meta: modern,
    });
    assert.equal(reply.error.code, -32602);
  }
  for (const delta of ['-9', '+999992'])
    await call(
      'review_change',
      edit(base, 'width', { ...value, delta }),
      /range/,
    );
  await call(
    'review_change',
    edit(base, 'width', { ...value, expected: '7' }),
    /expected/,
  );
  await call('review_change', edit(base, 'a', value), /supported/);
  await call(
    'review_change',
    { ...edit(base, 'area', value), kind: 'attribute' },
    /supported/,
  );
  await call(
    'review_plan',
    { base, edits: [planEdits[0], { ...planEdits[1], value }] },
    /expected/,
  );
  assert.deepEqual(state.posts, []);
  const plan = await call('review_plan', {
    base,
    edits: [
      { ...planEdits[0], value: { expected: '8', delta: '-8' } },
      { ...planEdits[1], value: { expected: '11', delta: '+999988' } },
    ],
  });
  assert.deepEqual(
    plan.proposals.map((p) => [p.oldType, p.newType]),
    [
      ['8', '0'],
      ['11', '999999'],
    ],
  );
  assert.deepEqual(state.posts, Array(2).fill('/flexo-api/preview'));
  assert.equal(state.ticket, undefined);
});

test('a gateway disagreement on either adjustment endpoint rejects the review', async (t) => {
  const { port, state } = await fixture(t);
  const preview = stdio(t, port, false, false, true).call;
  for (const mismatch of [{ oldType: '7' }, { newType: '10' }]) {
    state.intercept = (path, res, data) => {
      if (path.endsWith('/preview'))
        return res.end(
          JSON.stringify({
            project,
            branch,
            commit: base,
            element: element.width,
            ...structureChange(source, data.text),
            ...mismatch,
          }),
        );
    };
    await preview(
      'review_change',
      edit(base, 'width', { expected: '8', delta: '+1' }),
      /did not match/,
    );
  }
  assert.equal(state.published, 0);
});

const partEdit = (base, kind, name, value) => ({
  base,
  kind,
  owner: 'Plot',
  name,
  value,
});

async function savePart(writer, base, kind, name, value) {
  const review = await writer(
    'review_change',
    partEdit(base, kind, name, value),
  );
  return writer('commit_change', confirm(review));
}

test('part transfer follows the original UUID after a rename and reuse of the old name', async (t) => {
  const members = { ...element, b: element.a };
  const { port, state } = await fixture(t, members);
  const local = stdio(t, port, true).call;
  const peer = stdio(t, port, true).call;
  const draft = await local(
    'review_change',
    partEdit(base, 'retype', 'a', 'Leaf'),
  );
  const renamed = await savePart(peer, base, 'rename', 'a', 'b');
  members.a = randomUUID();
  const next = await savePart(peer, renamed.commit, 'addition', 'a', 'Tree');
  const onto = next.commit;
  await local('commit_change', confirm(draft), /branch/);
  const received = await peer('review_proposal', {
    proposal: draft.proposal,
    onto,
  });
  const fresh = await local('rebase_change', { review: draft.review, onto });
  assert.equal(fresh.element, element.a);
  assert.equal(
    fresh.after,
    next.text.replace('b : Garden::Tree', 'b : Garden::Leaf'),
  );
  assert.equal(received.element, fresh.element);
  assert.equal(received.after, fresh.after);
  assert.equal(state.published, 2);
  const saved = await local('commit_change', confirm(fresh));
  await peer('commit_change', confirm(received), /branch/);
  await peer(
    'review_revert',
    { base: saved.commit, commit: renamed.commit },
    /safely/,
  );
  assert.equal(state.published, 3);
});

test('part transfer refuses a mismatched rename or unrelated edit claiming the target UUID before review', async (t) => {
  for (const rename of [true, false]) {
    const { port, state } = await fixture(t, { ...element, b: element.a });
    const local = stdio(t, port, true).call;
    const peer = stdio(t, port, true).call;
    const draft = await local(
      'review_change',
      partEdit(base, 'retype', 'a', 'Leaf'),
    );
    // Keep the endpoint review plausible while returning contradictory history.
    state.afterReceipt = (_, changes) => {
      changes[0].element = rename ? randomUUID() : element.a;
    };
    const onto = rename
      ? (await savePart(peer, base, 'rename', 'a', 'b')).commit
      : await advance(peer, base, [['height', '12']]);
    const start = state.posts.length;
    await local(
      'rebase_change',
      { review: draft.review, onto },
      /different element/,
    );
    await peer(
      'review_proposal',
      { proposal: draft.proposal, onto },
      /different element/,
    );
    assert.equal(state.posts.length, start);
    assert.equal(state.published, 1);
  }
});

test('part retype ABA blocks both a stale proposal and an earlier reversal', async (t) => {
  const { port, state } = await fixture(t);
  const local = stdio(t, port, true).call;
  const peer = stdio(t, port, true).call;
  const first = await savePart(peer, base, 'retype', 'a', 'Leaf');
  const { reversal } = await peer('review_revert', {
    base: first.commit,
    commit: first.commit,
  });
  const draft = await local(
    'review_change',
    partEdit(first.commit, 'retype', 'a', 'Tree'),
  );
  const reset = await savePart(peer, first.commit, 'retype', 'a', 'Tree');
  const latest = await savePart(peer, reset.commit, 'retype', 'a', 'Leaf');
  const onto = latest.commit;
  assert.equal(latest.text, first.text);
  const start = state.posts.length;
  await local('rebase_change', { review: draft.review, onto }, /later changes/);
  await peer(
    'review_proposal',
    { proposal: draft.proposal, onto },
    /later changes/,
  );
  await peer('review_proposal', { proposal: reversal, onto }, /unavailable/);
  await local('review_revert', { base: onto, commit: first.commit }, /safely/);
  assert.equal(state.posts.length, start);
});

test('parts sharing a type can be retyped independently and one change can be reverted', async (t) => {
  const { port, state } = await fixture(t, { ...element, b: randomUUID() });
  const local = stdio(t, port, true).call;
  const peer = stdio(t, port, true).call;
  const initial = await savePart(peer, base, 'addition', 'b', 'Tree');
  const [a, b] = await Promise.all([
    local('review_change', partEdit(initial.commit, 'retype', 'a', 'Leaf')),
    peer('review_change', partEdit(initial.commit, 'retype', 'b', 'Leaf')),
  ]);
  assert.notEqual(a.element, b.element);
  const first = await local('commit_change', confirm(a));
  const fresh = await peer('rebase_change', {
    review: b.review,
    onto: first.commit,
  });
  assert.equal(fresh.element, b.element);
  const merged = await peer('commit_change', confirm(fresh));
  assert.equal(merged.text, initial.text.replaceAll('::Tree;', '::Leaf;'));
  const reverse = await local('review_revert', {
    base: merged.commit,
    commit: first.commit,
  });
  const saved = await local('commit_change', confirm(reverse));
  assert.equal(saved.text, b.after);
  assert.equal(state.published, 4);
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
  const preview = stdio(t, port, false, false, true).call;
  const receiver = stdio(t, port, true).call;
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
    const previousTicket = state.ticket;
    const start = state.posts.length;
    const transferred = await preview('review_proposal', {
      proposal: review.proposal,
      onto: base,
    });
    assert.equal(transferred.rebasedAcross, 0);
    assert.equal(transferred.after, review.after);
    assert.deepEqual(transferred.proposal, review.proposal);
    assert.equal(state.ticket, previousTicket);
    assert.deepEqual(state.posts.slice(start), ['/flexo-api/preview']);
    const accepted = await receiver('review_proposal', {
      proposal: review.proposal,
      onto: base,
    });
    assert.equal(accepted.after, review.after);
    assert.deepEqual(accepted.proposal, review.proposal);
    assert.deepEqual(
      state.posts.slice(start + 1),
      review.proposal.element
        ? ['/flexo-api/preview', '/flexo-api/review']
        : ['/flexo-api/review'],
    );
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

async function competingSave(t, count, tamper) {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, true).call;
  const b = stdio(t, port, true).call;
  const reviewed = await a('review_change', edit(base, 'width', '9'));
  const commits = [];
  state.afterReceipt = async (receipt, changes) => {
    state.afterReceipt = undefined;
    commits.push(receipt.commit);
    for (let i = 0; i < count; i++) {
      const draft = await b(
        'review_change',
        edit(commits.at(-1), 'height', String(12 + i)),
      );
      const saved = await b('commit_change', confirm(draft));
      commits.push(saved.commit);
    }
    tamper?.(receipt, changes.at(-1));
  };
  return { a, state, reviewed, commits };
}

test('a later writer can advance the branch before readback without losing the exact save receipt', async (t) => {
  for (const count of [1, 5]) {
    const { a, state, reviewed, commits } = await competingSave(t, count);
    const saved = await a('commit_change', confirm(reviewed));
    assert.equal(saved.commit, commits[0]);
    assert.equal(saved.text, reviewed.after);
    assert.equal(saved.newerHead, commits.at(-1));
    assert.equal(saved.changesSinceSave, count);
    const latest = await a('read_model');
    assert.equal(latest.commit, saved.newerHead);
    assert.notEqual(latest.text, saved.text);
    assert.equal(latest.blocked, false);
    await a('commit_change', confirm(reviewed), /unavailable/);
    const next = await a('review_change', edit(latest.commit, 'width', '10'));
    assert.equal(next.before, latest.text);
    assert.equal(state.published, count + 1);
    assert.equal(
      state.posts.filter((p) => p.endsWith('/commit')).length,
      count + 1,
    );
  }
});

test('reject a mismatched receipt, parent or reviewed identity during concurrent readback', async (t) => {
  for (const tamper of [
    (receipt) => {
      receipt.commit = randomUUID();
    },
    (_, saved) => {
      saved.parent = randomUUID();
    },
    (_, saved) => {
      saved.element = randomUUID();
    },
    (_, saved) => {
      saved.after = source;
    },
  ]) {
    const { a, state, reviewed } = await competingSave(t, 1, tamper);
    await a('commit_change', confirm(reviewed), /uncertain/);
    assert.equal((await a('read_model')).blocked, true);
    await a('commit_change', confirm(reviewed), /Do not retry/);
    assert.equal(state.published, 2);
    assert.equal(state.posts.filter((p) => p.endsWith('/commit')).length, 2);
  }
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
async function advance(writer, head, edits) {
  for (const [member, value] of edits) {
    const review = await writer('review_change', edit(head, member, value));
    head = (await writer('commit_change', confirm(review))).commit;
  }
  return head;
}

const independentEdits = Array.from({ length: 5 }, (_, i) => [
  'height',
  String(12 + i),
]);

test('a reversal reference crosses clients and pages without carrying a ticket or an earlier approval', async (t) => {
  const { port, state } = await fixture(t);
  const preview = stdio(t, port, false, false, true).call;
  const writer = stdio(t, port, true).call;
  const original = await advance(writer, base, [['width', '9']]);
  const offered = await preview('review_revert', {
    base: original,
    commit: original,
  });
  const reference = {
    project,
    branch,
    base: original,
    kind: 'revert',
    commit: original,
    element: element.width,
  };
  assert.deepEqual(offered.reversal, reference);
  assert.equal(Object.hasOwn(offered, 'proposal'), false);
  const onto = await advance(writer, original, independentEdits);
  const start = state.posts.length;
  const fresh = await writer('review_proposal', {
    proposal: offered.reversal,
    onto,
  });
  assert.equal(fresh.rebasedAcross, 5);
  assert.deepEqual(fresh.reversal, { ...reference, base: onto });
  assert.equal(fresh.after, source.replace('height = 11', 'height = 16'));
  assert.equal(fresh.before, state.head.text);
  assert.notEqual(fresh.review, offered.review);
  assert.deepEqual(state.posts.slice(start), [
    '/flexo-api/preview',
    '/flexo-api/review',
  ]);
  await writer('commit_change', confirm(offered), /unavailable/);
  await writer('rebase_change', { review: fresh.review, onto }, /revert again/);
  assert.equal(state.published, 6);
  const result = await writer('commit_change', confirm(fresh));
  assert.equal(result.text, fresh.after);
  assert.equal(state.published, 7);
  const latest = await preview('compare_model', {
    from: onto,
    base: result.commit,
  });
  assert.equal(latest.changes.length, 1);
  assert.equal(latest.changes[0].element, element.width);
});

test('a reversal reference fits 63 later commits but a 64th puts the original beyond page sixteen', async (t) => {
  const { port, state } = await fixture(t);
  const writer = stdio(t, port, true).call;
  const preview = stdio(t, port, false, false, true).call;
  const original = await advance(writer, base, [['width', '9']]);
  const { reversal } = await preview('review_revert', {
    base: original,
    commit: original,
  });
  const onto = await advance(
    writer,
    original,
    Array.from({ length: 63 }, (_, i) => ['height', String(12 + i)]),
  );
  const pages = [];
  state.intercept = (path) => {
    if (path.includes('/history'))
      pages.push(Number(path.split('page=')[1] ?? 1));
  };
  const expected = Array.from({ length: 16 }, (_, i) => i + 1);
  const last = await writer('review_proposal', { proposal: reversal, onto });
  assert.equal(last.rebasedAcross, 63);
  assert.equal(last.reversal.commit, original);
  assert.equal(last.after, source.replace('height = 11', 'height = 74'));
  assert.deepEqual(pages, expected);

  const next = await advance(writer, onto, [['height', '75']]);
  pages.length = 0;
  const start = state.posts.length;
  await writer(
    'review_proposal',
    { proposal: last.reversal, onto: next },
    /reversal is unavailable/,
  );
  assert.deepEqual(pages, expected);
  assert.equal(state.posts.length, start);
  assert.equal(state.published, 65);
});

test('a reversal relayed by a review-only client needs fresh approval from the third client', async (t) => {
  const { port, state } = await fixture(t);
  const sender = stdio(t, port, true).call;
  const relay = stdio(t, port, false, false, true).call;
  const receiver = stdio(t, port, true).call;
  const original = await advance(sender, base, [['width', '9']]);
  const offered = await sender('review_revert', {
    base: original,
    commit: original,
  });
  const middle = await advance(receiver, original, [['height', '12']]);
  const start = state.posts.length;
  const forwarded = await relay('review_proposal', {
    proposal: offered.reversal,
    onto: middle,
  });
  assert.equal(forwarded.rebasedAcross, 1);
  assert.deepEqual(forwarded.reversal, { ...offered.reversal, base: middle });
  assert.deepEqual(state.posts.slice(start), ['/flexo-api/preview']);

  const head = await advance(receiver, middle, [['height', '13']]);
  const fresh = await receiver('review_proposal', {
    proposal: forwarded.reversal,
    onto: head,
  });
  assert.equal(fresh.rebasedAcross, 1);
  assert.deepEqual(fresh.reversal, { ...offered.reversal, base: head });
  assert.equal(fresh.before, state.head.text);
  assert.equal(fresh.after, source.replace('height = 11', 'height = 13'));
  const checked = state.posts.length;
  for (const prior of [offered, forwarded]) {
    assert.notEqual(fresh.review, prior.review);
    await receiver(
      'commit_change',
      { ...confirm(prior), base: head },
      /unavailable/,
    );
  }
  assert.equal(state.posts.length, checked);
  const saved = await receiver('commit_change', confirm(fresh));
  assert.equal(saved.text, fresh.after);
  await receiver('commit_change', confirm(fresh), /unavailable/);
  assert.deepEqual(state.posts.slice(checked), ['/flexo-api/commit']);
  assert.equal(state.published, 4);
});

test('a reversal reference must identify the branch, ancestor, original change and exact element', async (t) => {
  const { port, state } = await fixture(t);
  const { call: writer, rpc } = stdio(t, port, true);
  const original = await advance(writer, base, [['width', '9']]);
  const onto = await advance(writer, original, [['height', '12']]);
  const { reversal } = await writer('review_revert', {
    base: onto,
    commit: original,
  });
  assert.ok(reversal);
  const start = state.posts.length;
  const args = { proposal: reversal, onto };
  for (const other of [
    { project: randomUUID() },
    { branch: randomUUID() },
    { element: element.height },
    { commit: randomUUID() },
    { base },
    { base: randomUUID() },
    { commit: onto },
  ]) {
    await writer(
      'review_proposal',
      { ...args, proposal: { ...reversal, ...other } },
      /branch|reversal/,
    );
  }
  for (const extra of [
    { ticket: randomUUID() },
    { review: randomUUID() },
    { revertText: source },
  ]) {
    const reply = await rpc('tools/call', {
      _meta: modern,
      name: 'review_proposal',
      arguments: { ...args, proposal: { ...reversal, ...extra } },
    });
    assert.equal(reply.error.code, -32602);
  }
  await writer(
    'review_proposal',
    { proposal: reversal, onto: original },
    /branch/,
  );
  assert.equal(state.posts.length, start);
});

test('a reversal reference never reinstates a superseded value even after a later restoration', async (t) => {
  const { port, state } = await fixture(t);
  const writer = stdio(t, port, true).call;
  const original = await advance(writer, base, [['width', '9']]);
  const { reversal } = await writer('review_revert', {
    base: original,
    commit: original,
  });
  assert.ok(reversal);
  const onto = await advance(writer, original, [
    ['width', '15'],
    ['width', '9'],
  ]);
  const start = state.posts.length;
  await writer('review_proposal', { proposal: reversal, onto }, /reversal/);
  assert.equal(state.posts.length, start);
  assert.equal(state.published, 3);
});

test('rebase verifies a second page and requires a fresh approval for the exact combined change', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, true).call;
  const b = stdio(t, port, true).call;
  const draft = await a('review_change', edit(base, 'width', '9'));
  const onto = await advance(b, base, independentEdits);
  const fresh = await a('rebase_change', { review: draft.review, onto });
  assert.equal(fresh.base, onto);
  assert.equal(fresh.rebasedAcross, 5);
  assert.equal(fresh.before, source.replace('height = 11', 'height = 16'));
  assert.equal(fresh.after, fresh.before.replace('width = 8', 'width = 9'));
  assert.equal(fresh.element, draft.element);
  assert.notEqual(fresh.review, draft.review);
  await a('commit_change', confirm(draft), /unavailable/);
  assert.equal(state.published, 5);
  const saved = await a('commit_change', confirm(fresh));
  assert.equal(saved.text, fresh.after);
  assert.equal(state.published, 6);
});

test('a same-field match must belong to the proposal target before calling it a duplicate', async (t) => {
  const { port, state } = await fixture(t);
  const proposer = stdio(t, port, false, false, true).call;
  const receiver = stdio(t, port, true).call;
  const { proposal } = await proposer(
    'review_change',
    edit(base, 'width', '9'),
  );
  const onto = await advance(receiver, base, [['width', '9']]);
  const start = state.posts.length;
  await receiver(
    'review_proposal',
    { proposal: { ...proposal, element: element.height }, onto },
    /different element/,
  );
  await receiver('review_proposal', { proposal, onto }, /already saved/);
  assert.equal(state.posts.length, start);
});

test('a duplicate edit followed by a reversal is never reported as the current result or replayed', async (t) => {
  const { port, state } = await fixture(t);
  const writer = stdio(t, port, true).call;
  const other = stdio(t, port, true).call;
  const pending = await writer('review_change', edit(base, 'width', '9'));
  const onto = await advance(other, base, [
    ['width', '9'],
    ['width', '8'],
  ]);
  const start = state.posts.length;
  await writer('commit_change', confirm(pending), /branch/);
  await writer(
    'rebase_change',
    { review: pending.review, onto },
    /later changes/,
  );
  await writer(
    'review_proposal',
    { proposal: pending.proposal, onto },
    /later changes/,
  );
  assert.equal(state.posts.length, start);
  assert.equal(state.head.text, source);
  assert.equal(state.published, 2);
});

test('rebase refuses an edit changed and restored on the older page before unrelated edits', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, false, false, true).call;
  const b = stdio(t, port, true).call;
  const draft = await a('review_change', edit(base, 'width', '9'));
  const onto = await advance(b, base, [
    ['width', '10'],
    ['width', '8'],
    ...independentEdits,
  ]);
  const posts = state.posts.length;
  await a('rebase_change', { review: draft.review, onto }, /conflicts/);
  assert.equal(state.posts.length, posts);
  assert.equal(state.head.text, source.replace('height = 11', 'height = 16'));
});

test('a different head on the second history page invalidates rebase before review', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, true).call;
  const b = stdio(t, port, true).call;
  const draft = await a('review_change', edit(base, 'width', '9'));
  const onto = await advance(b, base, independentEdits);
  let requested = false;
  state.intercept = (url, res) => {
    if (!url.endsWith('/history?page=2')) return;
    requested = true;
    res.writeHead(409).end();
    return true;
  };
  const posts = state.posts.length;
  await a('rebase_change', { review: draft.review, onto }, /branch/);
  assert.ok(requested);
  assert.equal(state.posts.length, posts);
});

test('the last verified page can rebase a preview but no seventeenth page is requested', async (t) => {
  const { port, state } = await fixture(t);
  const writer = stdio(t, port, true).call;
  const preview = stdio(t, port, false, false, true).call;
  const older = stdio(t, port, false, false, true).call;
  const original = await older('review_change', edit(base, 'width', '10'));
  const next = await advance(writer, base, [['height', '12']]);
  const pending = await preview('review_change', edit(next, 'width', '9'));
  const changes = Array.from({ length: 64 }, (_, i) => [
    'height',
    String(13 + i),
  ]);
  const onto = await advance(writer, next, changes);
  const pages = [];
  state.intercept = (url) => {
    if (url.includes('/history'))
      pages.push(Number(url.split('page=')[1] ?? 1));
  };
  const expectedPages = Array.from({ length: 16 }, (_, i) => i + 1);
  const before = state.posts.length;
  await older('rebase_change', { review: original.review, onto }, /outside/);
  assert.deepEqual(pages, expectedPages);
  assert.equal(state.posts.length, before);
  pages.length = 0;
  const fresh = await preview('rebase_change', {
    review: pending.review,
    onto,
  });
  assert.equal(fresh.rebasedAcross, 64);
  assert.equal(
    fresh.after,
    source
      .replace('height = 11', 'height = 76')
      .replace('width = 8', 'width = 9'),
  );
  assert.deepEqual(pages, expectedPages);
  assert.deepEqual(state.posts.slice(before), ['/flexo-api/preview']);
  await writer('commit_change', confirm(fresh), /unavailable/);
  assert.equal(state.published, 65);
});

test('a writable client reconstructs a preview on a verified newer head and never imports an approval', async (t) => {
  const { port, state } = await fixture(t);
  const preview = stdio(t, port, false, false, true).call;
  const writer = stdio(t, port, true).call;
  const other = stdio(t, port, true).call;
  const proposed = await preview('review_change', edit(base, 'width', '9'));
  const proposal = proposed.proposal;
  assert.deepEqual(proposal, {
    project,
    branch,
    base,
    element: element.width,
    kind: 'value',
    owner: 'Plot',
    oldName: 'width',
    newName: 'width',
    oldType: '8',
    newType: '9',
  });
  const onto = await advance(other, base, independentEdits);
  await writer('commit_change', confirm(proposed), /unavailable/);
  const start = state.posts.length;
  const accepted = await writer('review_proposal', { proposal, onto });
  assert.deepEqual(state.posts.slice(start), [
    '/flexo-api/preview',
    '/flexo-api/review',
  ]);
  assert.equal(accepted.base, onto);
  assert.notEqual(accepted.review, proposed.review);
  assert.equal(accepted.rebasedAcross, 5);
  assert.equal(accepted.before, state.head.text);
  assert.equal(
    accepted.after,
    state.head.text.replace('width = 8', 'width = 9'),
  );
  assert.equal(state.published, 5);
  const saved = await writer('commit_change', confirm(accepted));
  assert.equal(saved.text, accepted.after);
  assert.equal(state.published, 6);
  await writer(
    'review_proposal',
    { proposal, onto: saved.commit },
    /already saved/,
  );
  const reverse = await writer('review_revert', {
    base: saved.commit,
    commit: saved.commit,
  });
  assert.equal(Object.hasOwn(reverse, 'proposal'), false);
});

test('rejected proposal identities cannot evict a writer at the gateway ticket limit', async (t) => {
  const { port, state } = await fixture(t);
  const proposer = stdio(t, port, false, false, true).call;
  const writer = stdio(t, port, true).call;
  const receiver = stdio(t, port, true).call;
  const { proposal } = await proposer(
    'review_change',
    edit(base, 'width', '9'),
  );
  const onto = await advance(writer, base, [['height', '12']]);
  const pending = await writer('review_change', edit(onto, 'height', '13'));
  const start = state.posts.length;
  await receiver(
    'review_proposal',
    { proposal: { ...proposal, element: element.height }, onto },
    /different element/,
  );
  assert.equal(state.posts.length, start);
  // A UUID absent from the history still needs a ticket-free preview.
  const wrong = { ...proposal, element: randomUUID() };
  for (let i = 0; i < 16; i++)
    await receiver(
      'review_proposal',
      { proposal: wrong, onto },
      /different element/,
    );
  const actions = state.posts.slice(start);
  const saved = await writer('commit_change', confirm(pending));
  assert.equal(saved.text, pending.after);
  assert.equal(state.published, 2);
  assert.deepEqual(actions, Array(16).fill('/flexo-api/preview'));
});

test('a writable handoff needs a ticket-free identity check and checks the issued review again', async (t) => {
  for (const mode of ['unavailable', 'wrong identity', 'stale']) {
    const { port, state } = await fixture(t);
    const proposer = stdio(t, port, false, false, true).call;
    const receiver = stdio(t, port, true).call;
    const { proposal } = await proposer(
      'review_change',
      edit(base, 'width', '9'),
    );
    const start = state.posts.length;
    state.intercept = (path, res) => {
      if (mode === 'unavailable' && path.endsWith('/preview'))
        return res.writeHead(404).end();
      if (!path.endsWith('/review')) return;
      if (mode === 'stale') return res.writeHead(412).end();
      if (mode === 'wrong identity')
        return res.end(
          JSON.stringify({
            ...proposal,
            commit: base,
            ticket: randomUUID(),
            element: element.height,
          }),
        );
    };
    const error =
      mode === 'unavailable'
        ? /Could not verify/
        : mode === 'stale'
          ? /branch/
          : /different element/;
    await receiver('review_proposal', { proposal, onto: base }, error);
    assert.deepEqual(
      state.posts.slice(start),
      mode === 'unavailable'
        ? ['/flexo-api/preview']
        : ['/flexo-api/preview', '/flexo-api/review'],
    );
    assert.equal(state.published, 0);
  }
});

test('refuse foreign, inconsistent or conflicting proposals and never accept a ticket', async (t) => {
  const { port, state } = await fixture(t);
  const preview = stdio(t, port, false, false, true).call;
  const { call, rpc } = stdio(t, port, true);
  const { proposal } = await preview('review_change', edit(base, 'width', '9'));
  assert.ok(proposal);
  const posts = state.posts.length;
  for (const changed of [{ project: randomUUID() }, { branch: randomUUID() }]) {
    await call(
      'review_proposal',
      { proposal: { ...proposal, ...changed }, onto: base },
      /project or branch/,
    );
  }
  for (const changed of [
    { oldType: '6' },
    { newName: 'height' },
    { element: null },
  ]) {
    await call(
      'review_proposal',
      { proposal: { ...proposal, ...changed }, onto: base },
      /supported/,
    );
  }
  for (const forbidden of [
    { ticket: randomUUID() },
    { review: randomUUID() },
    { before: source },
    { confirm: true },
  ]) {
    const reply = await rpc('tools/call', {
      _meta: modern,
      name: 'review_proposal',
      arguments: { proposal: { ...proposal, ...forbidden }, onto: base },
    });
    assert.equal(reply.error.code, -32602);
  }
  assert.equal(state.posts.length, posts);
  await call(
    'review_proposal',
    { proposal: { ...proposal, element: randomUUID() }, onto: base },
    /different element/,
  );
  const onto = await advance(call, base, [
    ['width', '15'],
    ['width', '8'],
  ]);
  await call('review_proposal', { proposal, onto: base }, /branch/);
  await call('review_proposal', { proposal, onto }, /conflicts/);
  assert.equal(state.published, 2);
});

test('read-only comparison follows the exact ancestry, including edits that cancel out', async (t) => {
  const { port, state } = await fixture(t);
  const read = stdio(t, port).call;
  const writer = stdio(t, port, true).call;
  const head = await advance(writer, base, [
    ['width', '15'],
    ['width', '8'],
    ...independentEdits,
  ]);
  const posts = state.posts.length;
  const delta = await read('compare_model', { from: base, base: head });
  assert.equal(delta.before, source);
  assert.equal(delta.after, state.head.text);
  assert.equal(delta.from, base);
  assert.equal(delta.commit, head);
  assert.equal(delta.changes.length, 7);
  assert.equal(delta.changes[0].parent, base);
  assert.equal(delta.changes.at(-1).commit, head);
  assert.deepEqual(
    delta.changes.map((step) => step.newType),
    ['15', '8', '12', '13', '14', '15', '16'],
  );
  const commits = delta.changes.map((step) => step.commit);
  assert.deepEqual(delta.netChanges, [
    {
      element: element.width,
      kind: 'attribute',
      owner: 'Plot',
      status: 'restored',
      before: { name: 'width', value: '8' },
      after: { name: 'width', value: '8' },
      commits: commits.slice(0, 2),
    },
    {
      element: element.height,
      kind: 'attribute',
      owner: 'Plot',
      status: 'modified',
      before: { name: 'height', value: '11' },
      after: { name: 'height', value: '16' },
      commits: commits.slice(2),
    },
  ]);
  const pair = await read('compare_model', {
    from: delta.changes[4].commit,
    base: head,
  });
  assert.equal(pair.changes.length, 2);
  assert.deepEqual(pair.netChanges, [
    {
      ...delta.netChanges[1],
      before: { name: 'height', value: '14' },
      commits: commits.slice(-2),
    },
  ]);
  assert.equal(pair.before, source.replace('height = 11', 'height = 14'));
  const same = await read('compare_model', { from: head, base: head });
  assert.deepEqual(same.changes, []);
  assert.deepEqual(same.netChanges, []);
  assert.equal(same.before, same.after);
  await read('compare_model', { from: randomUUID(), base: head }, /outside/);
  await read('compare_model', { from: base, base: randomUUID() }, /branch/);
  assert.equal(state.posts.length, posts);
});

test('comparison follows a renamed part through retyping and reuse of the old name', async (t) => {
  const { port, state } = await fixture(t);
  const writer = stdio(t, port, true).call;
  const definition = randomUUID(),
    added = randomUUID(),
    count = randomUUID();
  const steps = [
    ['rename', 'a', 'b', element.a],
    ['definition', 'Shrub', undefined, definition],
    ['addition', 'a', 'Tree', added],
    ['retype', 'b', 'Shrub', element.a.toUpperCase()],
    ['attribute', 'count', '1', count],
    ['value', 'count', '0', count],
  ];
  const commits = [];
  for (const [kind, name, value, id] of steps) {
    // This publisher normally assigns fixture IDs by name. Supply stable
    // declaration IDs across a rename, just as the real gateway does.
    state.element = id;
    const review = await writer('review_change', {
      base: commits.at(-1) ?? base,
      kind,
      name,
      value,
      owner: kind === 'definition' ? 'Garden' : 'Plot',
    });
    commits.push((await writer('commit_change', confirm(review))).commit);
  }
  const delta = await stdio(t, port).call('compare_model', {
    from: base,
    base: commits.at(-1),
  });
  assert.deepEqual(
    delta.changes.map((step) => step.kind),
    steps.map(([kind]) => kind),
  );
  assert.deepEqual(delta.netChanges, [
    {
      element: element.a,
      kind: 'part',
      owner: 'Plot',
      status: 'modified',
      before: { name: 'a', type: 'Tree' },
      after: { name: 'b', type: 'Shrub' },
      commits: [commits[0], commits[3]],
    },
    {
      element: definition,
      kind: 'definition',
      owner: 'Garden',
      status: 'added',
      before: null,
      after: { name: 'Shrub' },
      commits: [commits[1]],
    },
    {
      element: added,
      kind: 'part',
      owner: 'Plot',
      status: 'added',
      before: null,
      after: { name: 'a', type: 'Tree' },
      commits: [commits[2]],
    },
    {
      element: count,
      kind: 'attribute',
      owner: 'Plot',
      status: 'added',
      before: null,
      after: { name: 'count', value: '0' },
      commits: commits.slice(-2),
    },
  ]);
});

test('comparison rejects conflicting identities across pages without returning a partial delta', async (t) => {
  for (const [name, id] of [
    ['height', randomUUID()],
    ['width', element.height],
  ]) {
    const { port, state } = await fixture(t);
    const writer = stdio(t, port, true).call;
    state.element = id;
    const first = await advance(writer, base, [[name, '10']]);
    delete state.element;
    const latest = await advance(writer, first, independentEdits.slice(0, 4));
    const posts = state.posts.length;
    const { result } = await stdio(t, port).rpc('tools/call', {
      name: 'compare_model',
      arguments: { from: base, base: latest },
      _meta: modern,
    });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.deepEqual(result.content, [
      {
        type: 'text',
        text: 'Could not verify the local Flexo response. Check the gateway and import.',
      },
    ]);
    assert.equal(state.posts.length, posts);
  }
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

test('a short comparison preserves the path to a verified reversal on page three', async (t) => {
  const { port, state } = await fixture(t);
  const writer = stdio(t, port, true).call;
  const first = await advance(writer, base, [['width', '9']]);
  const head = await advance(
    writer,
    first,
    Array.from({ length: 8 }, (_, i) => ['height', String(12 + i)]),
  );
  const newest = await writer('get_history');
  await writer('get_history', { base: head, page: 2 });
  const older = await writer('get_history', { base: head, page: 3 });
  assert.equal(older.changes[0].commit, first);
  const delta = await writer('compare_model', {
    from: newest.changes[0].parent,
    base: head,
  });
  assert.equal(delta.changes.length, 1);
  const revert = await writer('review_revert', {
    base: head,
    page: 3,
    commit: first,
  });
  assert.equal(revert.after, source.replace('height = 11', 'height = 19'));
  assert.equal(state.published, 9);
});

test('a repeated page cannot silently replace a previously verified identity at the same head', async (t) => {
  const { port, state } = await fixture(t);
  const writer = stdio(t, port, true).call;
  const commit = await advance(writer, base, [['width', '9']]);
  await writer('get_history');
  const after = state.head.text;
  const altered = {
    ...structureChange(source, after),
    commit,
    parent: base,
    element: element.height,
    before: source,
    after,
    revertText: source,
  };
  state.intercept = (path, res) => {
    if (path.endsWith('/history'))
      return res.end(
        JSON.stringify({ ...state.head, more: false, changes: [altered] }),
      );
  };
  await writer('get_history', { base: commit }, /branch/);
  assert.equal(state.published, 1);
});

test('layout handoff accepts only a bounded proposal with no approval or ticket', () => {
  const digest = 'a'.repeat(64);
  const target = {
    project,
    branch,
    base,
    version: 1,
    kind: 'package',
    owner: 'Garden',
    sourceHash: digest,
    modelHash: digest,
    layoutHash: digest,
    moves: [{ symbol: 'n1', x: 10, y: 15 }],
  };
  const accepts = (options, extra = {}) =>
    labTools({ alias, ...options }).accepts('review_layout_proposal', {
      proposal: { ...target, ...extra },
      onto: 1,
    });
  const receiver = { reviewOnly: true, views: true };
  assert.ok(accepts(receiver));
  assert.ok(accepts({ writable: true, views: true }));
  assert.ok(!accepts({ views: true }));
  assert.ok(!accepts({ writable: true }));
  for (const invalid of [
    { version: 0 },
    { kind: 'structure' },
    { review: randomUUID() },
    { ticket: randomUUID() },
    { confirm: true },
    { layoutHash: 'missing' },
    { moves: [] },
    { moves: Array(65).fill(target.moves[0]) },
    { moves: [{ ...target.moves[0], x: 1e8 }] },
  ]) {
    assert.ok(!accepts(receiver, invalid));
  }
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
    'compare_model',
    'find_type_usages',
    'read_view',
    'render_view',
    'compare_layout',
  ]);
  assert.ok(!(await verbs(stdio(t, port, true).rpc)).includes('save_layout'));
  const enabled = stdio(t, port, true, true);
  assert.ok((await verbs(enabled.rpc)).includes('save_layout'));
  const listed = (await rpc('tools/list', { _meta: modern })).result.tools;
  assert.equal(
    listed.find((t) => t.name === 'compare_layout').annotations.readOnlyHint,
    true,
  );
  for (const [client, name, fields] of [
    [rpc, 'review_layout_revert', { revision: 2 }],
    [rpc, 'compare_layout', { from: 0 }],
    [rpc, 'compare_layout', { from: 1, kind: 'structure' }],
    [enabled.rpc, 'review_layout_revert', { revision: 1 }],
    [enabled.rpc, 'review_layout_revert', { revision: 2, confirm: true }],
    [enabled.rpc, 'review_layout_revert', { revision: 2, kind: 'structure' }],
  ]) {
    const reply = await client('tools/call', {
      _meta: modern,
      name,
      arguments: { ...args, version: 2, ...fields },
    });
    assert.equal(reply.error.code, -32602);
  }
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
test('check_proposals identifies the first conflicting commit and keeps the writer review intact', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, false, false, true).call;
  const b = stdio(t, port, true).call;
  const { proposals } = await a('review_plan', { base, edits: planEdits });
  const third = await a('review_change', {
    ...edit(base, 'width', '10'),
    requireReversible: true,
  });
  const peer = await b('review_change', edit(base, 'height', '13'));
  const saved = await b('commit_change', confirm(peer));
  const pending = await b('review_change', edit(saved.commit, 'width', '15'));
  const ticket = state.ticket;
  const args = {
    onto: saved.commit,
    proposals: [...proposals, third.proposal, peer.proposal],
  };
  const expected = ['reviewable', 'conflict', 'reviewable', 'matched'];
  for (const call of [a, b]) {
    const offset = state.posts.length;
    const previousChecks = state.reversals;
    const result = await call('check_proposals', args);
    assert.equal(state.reversals, previousChecks + 1);
    assert.deepEqual(
      result.results.map((r) => r.status),
      expected,
    );
    assert.equal(result.onto, saved.commit);
    assert.equal(result.base, base);
    assert.equal(result.steps, 1);
    assert.equal(result.results[1].change.commit, saved.commit);
    assert.equal(result.results[1].change.oldType, '11');
    assert.equal(result.results[1].change.newType, '13');
    assert.equal(result.results[3].change.commit, saved.commit);
    assert.deepEqual(result.results[0].overlapsWith, [2]);
    assert.deepEqual(result.results[2].overlapsWith, [0]);
    assert.equal(result.results[2].edit.newType, '10');
    assert.doesNotMatch(
      JSON.stringify(result),
      /ticket|"review"|"after"|"before"/,
    );
    assert.deepEqual(
      state.posts.slice(offset),
      Array(2).fill('/flexo-api/preview'),
    );
    assert.equal(state.ticket, ticket);
  }
  assert.equal(state.published, 1);
  const next = await b('commit_change', confirm(pending));
  const follow = await a('check_proposals', { ...args, onto: next.commit });
  assert.deepEqual(
    follow.results.map((r) => r.status),
    ['conflict', 'conflict', 'conflict', 'matchedEarlier'],
  );
  assert.equal(follow.results[3].change.commit, saved.commit);
  assert.equal(follow.results[0].change.commit, next.commit);
  assert.equal(state.published, 2);
});

test('check_proposals refuses mixed origins, forged targets, stale reads and write fields', async (t) => {
  const { port, state } = await fixture(t);
  const { rpc, call } = stdio(t, port, false, false, true);
  const listing = await rpc('tools/list', { _meta: modern });
  assert.equal(
    listing.result.tools.find((item) => item.name === 'check_proposals')
      .annotations.readOnlyHint,
    true,
  );
  const { proposal: p } = await call('review_change', edit(base, 'width', '9'));
  const invoke = async (proposals, extra = {}) =>
    rpc('tools/call', {
      _meta: modern,
      name: 'check_proposals',
      arguments: { onto: base, proposals, ...extra },
    });
  for (const list of [
    [],
    Array(9).fill(p),
    [{ ...p, ticket: randomUUID() }],
    [{ ...p, kind: 'revert' }],
  ])
    assert.equal((await invoke(list)).error.code, -32602);
  assert.equal((await invoke([p], { confirm: true })).error.code, -32602);
  state.posts.length = 0;
  for (const key of ['project', 'branch', 'base'])
    await call(
      'check_proposals',
      { onto: base, proposals: [p, { ...p, [key]: randomUUID() }] },
      /same project/,
    );
  assert.deepEqual(state.posts, []);
  await call(
    'check_proposals',
    { onto: base, proposals: [{ ...p, element: randomUUID() }] },
    /different element/,
  );
  await call(
    'check_proposals',
    { onto: base, proposals: [{ ...p, oldType: '2' }] },
    /supported/,
  );
  let reads = 0;
  state.intercept = (path) => {
    if (path.endsWith('/snapshot') && ++reads === 2)
      state.head = { ...state.head, commit: randomUUID() };
    return false;
  };
  await call('check_proposals', { onto: base, proposals: [p] }, /branch/);
  assert.equal(reads, 2);
  assert.equal(state.published, 0);
  assert.ok(state.posts.every((url) => url === '/flexo-api/preview'));
});

test('check_proposals follows verified pages once and flags earlier collisions even after restoration', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, false, false, true).call;
  const b = stdio(t, port, true).call;
  const { proposals } = await a('review_plan', { base, edits: planEdits });
  let onto = base;
  const commits = [];
  for (const value of ['14', '15', '16', '17', '11']) {
    const peer = await b('review_change', edit(onto, 'height', value));
    onto = (await b('commit_change', confirm(peer))).commit;
    commits.push(onto);
  }
  const history = [];
  state.intercept = (path) => {
    if (path.includes('/history')) history.push(path);
    return false;
  };
  const result = await a('check_proposals', { onto, proposals });
  assert.equal(result.steps, 5);
  assert.equal(history.length, 2);
  assert.equal(result.results[0].status, 'reviewable');
  assert.deepEqual(result.results[0].overlapsWith, []);
  assert.equal(result.results[1].status, 'conflict');
  assert.equal(result.results[1].change.commit, commits[0]);
  assert.equal(state.published, 5);
});
test('check_proposals flags competing new names and combined cycles without invalidating independent edits', async (t) => {
  const { port, state } = await fixture(t);
  const a = stdio(t, port, false, false, true).call;
  const proposals = [];
  for (const item of [
    { kind: 'rename', owner: 'Plot', name: 'a', value: 'leaf' },
    { kind: 'addition', owner: 'Plot', name: 'leaf', value: 'Tree' },
    { kind: 'addition', owner: 'Leaf', name: 'child', value: 'Tree' },
    { kind: 'addition', owner: 'Tree', name: 'child', value: 'Leaf' },
    ...planEdits,
    { kind: 'attribute', owner: 'Plot', name: 'depth', value: '0' },
    { kind: 'definition', owner: 'Garden', name: 'Bud' },
  ])
    proposals.push((await a('review_change', { base, ...item })).proposal);
  const result = await a('check_proposals', { onto: base, proposals });
  assert.equal(result.steps, 0);
  assert.deepEqual(
    result.results.map((r) => r.overlapsWith),
    [[1], [0], [3], [2], [], [], [], []],
  );
  assert.equal(state.ticket, undefined);
  assert.equal(state.published, 0);
});
test('check_proposals tracks renamed targets and refuses a forged UUID even for a historical match', async (t) => {
  const { port, state } = await fixture(t, { ...element, b: element.a });
  const a = stdio(t, port, false, false, true).call;
  const b = stdio(t, port, true).call;
  const draft = await a('review_change', partEdit(base, 'retype', 'a', 'Leaf'));
  const rename = await a('review_change', partEdit(base, 'rename', 'a', 'b'));
  const { commit: onto } = await savePart(b, base, 'rename', 'a', 'b');
  const args = { onto, proposals: [draft.proposal, rename.proposal] };
  const { results } = await a('check_proposals', args);
  assert.equal(results[0].edit.oldName, 'b');
  assert.equal(results[0].edit.newType, 'Leaf');
  assert.equal(results[1].status, 'matched');
  await a(
    'check_proposals',
    { onto, proposals: [{ ...rename.proposal, element: randomUUID() }] },
    /different element/,
  );
  assert.equal(state.published, 1);
});
