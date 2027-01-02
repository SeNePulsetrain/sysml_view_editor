import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { serveProposalMcp } from './flexo-proposal-mcp.mjs';

const [project, branch, base, library, from, to, id, onto] = Array.from(
  { length: 8 },
  () => randomUUID(),
);
const scope = { project, branch };
const change = { base, library, from, to };
const transfer = { ...change, id, previous: base, base: onto };
const current = { ...scope, base, pins: [{ library, commit: from }] };
const state = 'library_state',
  propose = 'propose_library_change',
  rebase = 'rebase_library_proposal';
const prefix = '/flexo-api/library/';
const secret = 'private-gateway-content';
const upper = 'AAAAAAAA-0000-4000-8000-000000000000';
const modern = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};

function proposal(commit = base, proposalId = id) {
  const root = { project, commit };
  const pin = (commit) => ({ project: library, commit });
  const summary = (commit) => ({
    revisions: [root, pin(commit)],
    documents: 2,
    clean: true,
    diagnostics: 0,
    errors: 0,
    warnings: 0,
    references: 0,
  });
  return {
    ...scope,
    ...change,
    base: commit,
    id: proposalId,
    impact: {
      current: { views: 0, unavailable: 0 },
      candidate: { views: 0, unavailable: 0 },
      added: 0,
      removed: 0,
      changed: 0,
      lost: 0,
      recovered: 0,
      unchanged: 0,
      unverified: 0,
    },
    report: {
      current: summary(from),
      candidate: summary(to),
      preview: {
        from: pin(from),
        to: pin(to),
        root: { kind: 'simulation', base: root },
        direct: [project],
        indirect: [],
        files: [],
      },
    },
  };
}

async function client(t, ...replies) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks).toString();
    calls.push({
      path: req.url,
      method: req.method,
      body: data ? JSON.parse(data) : undefined,
      headers: req.headers,
    });
    const reply = replies.shift();
    res.setHeader('content-type', 'application/json; charset=utf-8');
    if (typeof reply === 'function') return reply(res);
    if (!reply) return res.writeHead(500).end(secret);
    res.end(JSON.stringify(reply));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const input = new PassThrough(),
    output = new PassThrough();
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const done = serveProposalMcp([project, branch], input, output, port);
  t.after(async () => {
    input.end();
    await done;
    output.end();
    server.close();
  });
  const send = (id, method, params) =>
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  async function receive() {
    const { value } = await lines.next();
    assert.ok(!value.includes(secret));
    return JSON.parse(value);
  }
  async function call(name, args = {}) {
    send(1, 'tools/call', { name, arguments: args, _meta: modern });
    return receive();
  }
  return { call, calls, port, receive, send };
}

test('the proposal launcher exposes only state and local proposal tools, with a fixed lowercase scope', () => {
  const launch = (...args) =>
    spawnSync(process.execPath, ['scripts/flexo-proposal-mcp.mjs', ...args], {
      encoding: 'utf8',
      timeout: 15000,
      input:
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: { _meta: modern },
        }) + '\n',
    });
  const valid = launch(project, branch);
  assert.equal(valid.status, 0, valid.stderr);
  const { tools } = JSON.parse(valid.stdout).result;
  assert.deepEqual(
    tools.map((t) => t.name),
    [state, propose, rebase],
  );
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.readOnlyHint, tool.name === state);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.openWorldHint, false);
  }
  for (const args of [
    [project],
    [upper, branch],
    [project, branch, '--allow-writes'],
  ]) {
    const rejected = launch(...args);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /Use node/);
  }
});

test('state, proposal and rebased proposal use only the configured local routes and return verified reports', async (t) => {
  const first = proposal(),
    next = proposal(onto, randomUUID());
  const { call, calls, port } = await client(t, current, first, next);
  for (const [name, args, expected] of [
    [state, {}, current],
    [propose, change, first],
    [rebase, transfer, next],
  ]) {
    const { result } = await call(name, args);
    assert.deepEqual(result.structuredContent, expected);
    assert.deepEqual(JSON.parse(result.content[0].text), expected);
  }
  assert.deepEqual(
    calls.map(({ method, path, body }) => [method, path, body]),
    [
      [
        'GET',
        prefix + 'state?project=' + project + '&branch=' + branch,
        undefined,
      ],
      ['POST', prefix + 'propose', { ...scope, ...change }],
      ['POST', prefix + 'rebase', { ...scope, ...transfer }],
    ],
  );
  for (const { method, headers } of calls) {
    assert.equal(headers.authorization, undefined);
    assert.equal(headers.cookie, undefined);
    assert.equal(headers['x-flexo-client'], 'editor');
    assert.equal(
      headers.origin,
      method === 'POST' ? 'http://127.0.0.1:' + port : undefined,
    );
    assert.equal(
      headers['content-type'],
      method === 'POST' ? 'application/json' : undefined,
    );
  }
});

test('invalid input, approval arguments and foreign tools cannot reach the gateway', async (t) => {
  const { call, calls } = await client(t);
  for (const [name, args] of [
    ['commit_change', {}],
    ['confirm_library_change', {}],
    ['read_model', {}],
    [state, { branch }],
    [propose, { ...change, project }],
    [propose, { ...change, library: project }],
    [propose, { ...change, to: from }],
    [propose, { ...change, from: upper }],
    [propose, { ...change, base: base + '/other' }],
    [propose, { ...change, confirm: true }],
    [propose, { ...change, ticket: randomUUID() }],
    [propose, { ...change, token: secret }],
    [rebase, { ...transfer, previous: onto }],
    [rebase, { ...transfer, endpoint: 'http://127.0.0.1/' }],
    [rebase, change],
    [propose, transfer],
  ])
    assert.equal((await call(name, args)).error.code, -32602);
  assert.deepEqual(calls, []);
});

async function refused(call, name, args) {
  const { result } = await call(name, args);
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined);
  assert.equal(result.content.length, 1);
  return result.content[0].text;
}

test('state binds the configured pair and allows at most 19 unique direct libraries', async (t) => {
  const pins = Array.from({ length: 19 }, () => ({
    library: randomUUID(),
    commit: from,
  }));
  const bad = [
    { ...current, project: randomUUID() },
    { ...current, branch: randomUUID() },
    { ...current, base: upper },
    { ...current, pins: [{ library: project, commit: from }] },
    { ...current, pins: [...current.pins, { library, commit: to }] },
    { ...current, pins: [...pins, ...current.pins] },
    { ...current, pins: [{ library, commit: from, text: secret }] },
  ];
  const { call } = await client(t, { ...current, pins }, ...bad);
  assert.deepEqual((await call(state)).result.structuredContent.pins, pins);
  for (let i = 0; i < bad.length; i++) await refused(call, state, {});
});

test('a report must match the request, be clean on both sides and contain no extra data', async (t) => {
  const dirty = proposal(),
    invalid = proposal();
  Object.assign(dirty.report.current, {
    clean: false,
    diagnostics: 1,
    errors: 1,
  });
  Object.assign(invalid.report.candidate, {
    clean: false,
    diagnostics: 1,
    warnings: 1,
  });
  const bad = [
    dirty,
    invalid,
    { ...proposal(), report: proposal(onto).report },
    ...Object.keys({ ...scope, ...change }).map((field) => ({
      ...proposal(),
      [field]: randomUUID(),
    })),
    { ...proposal(), ticket: secret },
    { ...proposal(), id: upper },
    { ...proposal(), report: { ...proposal().report, text: secret } },
    { ...proposal(), impact: undefined },
    { ...proposal(), impact: { ...proposal().impact, text: secret } },
    { ...proposal(), impact: { ...proposal().impact, changed: 33 } },
  ];
  const { call } = await client(t, ...bad, proposal(onto, id), proposal());
  for (let i = 0; i < bad.length; i++) await refused(call, propose, change);
  await refused(call, rebase, transfer);
  await refused(call, rebase, transfer);
});

test('unverified replies and HTTP failures never leak server details, redirect or retry', async (t) => {
  const replies = [
    ...[409, 422, 502].map(
      (status) => (res) => res.writeHead(status).end(secret),
    ),
    (res) => res.writeHead(307, { location: '/other' }).end(secret),
    (res) =>
      res
        .writeHead(200, { 'content-type': 'text/plain' })
        .end(JSON.stringify(proposal())),
    (res) => res.end(' '.repeat(65536) + JSON.stringify(proposal())),
    (res) => res.end(secret),
    (res) => res.destroy(),
  ];
  const { call, calls } = await client(t, ...replies);
  const errors = [];
  for (let i = 0; i < replies.length; i++) {
    errors.push(await refused(call, propose, change));
    assert.equal(calls.length, i + 1);
  }
  assert.equal(new Set(errors.slice(0, 3)).size, 3);
  assert.ok(calls.every((request) => request.path === prefix + 'propose'));
});

test(
  'cancellation closes the local request with no late reply or second attempt',
  { timeout: 10000 },
  async (t) => {
    const ready = Promise.withResolvers(),
      closed = Promise.withResolvers();
    const { send, receive, calls } = await client(t, (res) => {
      res.once('close', closed.resolve);
      res.write('{');
      ready.resolve();
    });
    send(1, 'tools/call', { name: propose, arguments: change, _meta: modern });
    await ready.promise;
    send(undefined, 'notifications/cancelled', { requestId: 1 });
    await closed.promise;
    send(2, 'ping', { _meta: modern });
    assert.equal((await receive()).id, 2);
    assert.equal(calls.length, 1);
  },
);
