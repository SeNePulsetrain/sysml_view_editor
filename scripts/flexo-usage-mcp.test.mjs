import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { serveUsageMcp } from './flexo-usage-mcp.mjs';

const [project, branch, base, library, from, to] = Array.from(
  { length: 6 },
  () => randomUUID(),
);
const root = { project, commit: base };
const oldPin = { project: library, commit: from };
const newPin = { project: library, commit: to };
const current = {
  revisions: [root, oldPin],
  documents: 2,
  clean: true,
  diagnostics: 0,
  errors: 0,
  warnings: 0,
  references: 0,
};
const simulation = {
  current,
  preview: {
    from: oldPin,
    to: newPin,
    root: { kind: 'simulation', base: root },
    direct: [project],
    indirect: [],
    files: [
      {
        project: library,
        added: [],
        removed: [],
        changed: ['generated.sysml'],
      },
    ],
  },
  candidate: {
    ...current,
    revisions: [root, newPin],
    clean: false,
    diagnostics: 1,
    errors: 1,
    references: 1,
  },
};
const path =
  '/flexo-api/projects/' + project + '/branches/' + branch + '/usage/' + base;
const inspect = 'inspect_project_usage',
  preview = 'preview_library_change';
const request = { base, library, from, to };
const secret = 'gateway-private-data';
const modern = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};

async function client(t, respond) {
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    assert.equal(req.method, 'GET');
    assert.equal(req.headers['x-flexo-client'], 'editor');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.origin, undefined);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    respond(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const input = new PassThrough(),
    output = new PassThrough();
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const done = serveUsageMcp(
    [project, branch],
    input,
    output,
    server.address().port,
  );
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
  async function call(name, args) {
    send(1, 'tools/call', { name, arguments: args, _meta: modern });
    return receive();
  }
  return { paths, call, send, receive };
}

test('usage launcher accepts exactly one project and branch and exposes only the read tools', () => {
  const launch = (...args) =>
    spawnSync(process.execPath, ['scripts/flexo-usage-mcp.mjs', ...args], {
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
    [inspect, preview, 'locate_library_element', 'resolve_library_type'],
  );
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(tool.annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
  }
  for (const args of [
    [project],
    [secret, branch],
    [project, branch, '--allow-writes'],
  ]) {
    const rejected = launch(...args);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /Use node/);
    assert.ok(!rejected.stderr.includes(secret));
  }
});

test('both usage requests bind the configured pair and return matching text and structured reports', async (t) => {
  const { call, paths } = await client(t, (req, res) =>
    res.end(JSON.stringify(req.url === path ? { current } : simulation)),
  );
  for (const [name, args, expected] of [
    [inspect, { base }, { current }],
    [preview, request, simulation],
  ]) {
    const { result } = await call(name, args);
    assert.deepEqual(result.structuredContent, expected);
    assert.deepEqual(result.content, [
      { type: 'text', text: JSON.stringify(expected) },
    ]);
  }
  assert.deepEqual(paths, [path, path + '/' + library + '/' + from + '/' + to]);
});

test('usage tools refuse a valid report bound to a different root or candidate revision', async (t) => {
  const { call } = await client(t, (req, res) =>
    res.end(
      JSON.stringify(req.url.endsWith('/' + to) ? simulation : { current }),
    ),
  );
  for (const [name, args] of [
    [inspect, { base: randomUUID() }],
    [preview, { ...request, from: randomUUID() }],
  ]) {
    const { result } = await call(name, args);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.ok(!result.content[0].text.includes(base));
  }
});

test('usage tools reject other capabilities, duplicate revisions and path or credential arguments before GET', async (t) => {
  const { call, paths } = await client(t, (_, res) => res.writeHead(500).end());
  for (const [name, args] of [
    ['read_model', {}],
    ['commit_change', {}],
    ['review_plan', {}],
    [inspect, {}],
    [inspect, { base, branch }],
    [inspect, { base, project }],
    [inspect, { base, token: secret }],
    [inspect, { base, endpoint: 'http://127.0.0.1/' }],
    [inspect, { base: base + '/other' }],
    [preview, { base, library, from }],
    [preview, { ...request, to: from.toUpperCase() }],
    [preview, { ...request, library: project.toUpperCase() }],
    [preview, { ...request, confirm: true }],
  ])
    assert.equal((await call(name, args)).error.code, -32602);
  assert.deepEqual(paths, []);
});

test('usage client refuses redirects, oversized responses and invalid transport without leaking details', async (t) => {
  const cases = [
    (res) => res.writeHead(302, { location: '/other' }).end(secret),
    (res) => res.writeHead(403).end(secret),
    (res) =>
      res
        .writeHead(200, { 'content-type': 'text/plain' })
        .end(JSON.stringify({ current })),
    (res) => res.end(' '.repeat(65536) + JSON.stringify({ current })),
    (res) => res.end(Buffer.from([0xff])),
    (res) => res.end(secret),
  ];
  const { call, paths } = await client(t, (_, res) =>
    cases[paths.length - 1](res),
  );
  for (let i = 0; i < cases.length; i++) {
    const { result } = await call(inspect, { base });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.equal(paths.length, i + 1);
  }
  assert.ok(paths.every((url) => url === path));
});

test(
  'cancelling the usage request closes its HTTP stream without a late result',
  { timeout: 10000 },
  async (t) => {
    const started = Promise.withResolvers(),
      closed = Promise.withResolvers();
    const { send, receive } = await client(t, (_, res) => {
      res.on('close', closed.resolve);
      res.write('{');
      started.resolve();
    });
    send(1, 'tools/call', {
      name: inspect,
      arguments: { base },
      _meta: modern,
    });
    await started.promise;
    send(undefined, 'notifications/cancelled', { requestId: 1 });
    await closed.promise;
    send(2, 'ping', { _meta: modern });
    assert.equal((await receive()).id, 2);
  },
);

test('element lookups bind the caller request, check paths and hide unexpected data', async (t) => {
  const name = 'locate_library_element';
  const element = randomUUID();
  const valid = { root, element, checked: 2, paths: [[root, oldPin]] };
  const reports = [
    valid,
    { ...valid, element: randomUUID() },
    { ...valid, root: oldPin },
    { ...valid, paths: [[oldPin]] },
    {
      ...valid,
      paths: [
        [root, oldPin],
        [root, oldPin],
      ],
    },
    { ...valid, paths: [[root, oldPin, root]] },
    {
      ...valid,
      paths: [
        [root, oldPin],
        [root, newPin, { project: randomUUID(), commit: randomUUID() }],
      ],
      checked: 3,
    },
    { ...valid, text: secret },
  ];
  const { call, paths } = await client(t, (_, res) =>
    res.end(JSON.stringify(reports[paths.length - 1])),
  );
  for (const invalid of [
    { base },
    { base, element: '../secret' },
    { base, element, project },
  ])
    assert.equal((await call(name, invalid)).error.code, -32602);
  assert.equal(paths.length, 0);
  assert.deepEqual(
    (await call(name, { base, element })).result.structuredContent,
    valid,
  );
  for (let i = 1; i < reports.length; i++)
    assert.equal((await call(name, { base, element })).result.isError, true);
  assert.ok(paths.every((url) => url === path + '/elements/' + element));
});

test('typed lookup accepts only the requested root and one distinct external declaration', async (t) => {
  const element = randomUUID(),
    target = randomUUID();
  const valid = {
    root,
    checked: 2,
    element,
    paths: [[root]],
    typing: { element: target, path: [root, oldPin] },
  };
  const reports = [
    valid,
    { ...valid, typing: undefined },
    { ...valid, typing: { element, path: [root, oldPin] } },
    { ...valid, typing: { element: target, path: [root] } },
    {
      ...valid,
      typing: { element: target, path: [root, oldPin], name: secret },
    },
  ];
  const { call, paths } = await client(t, (_, res) =>
    res.end(JSON.stringify(reports[paths.length - 1])),
  );
  const query = () => call('resolve_library_type', { base, element });
  assert.deepEqual((await query()).result.structuredContent, valid);
  for (let i = 1; i < reports.length; i++)
    assert.equal((await query()).result.isError, true);
  assert.ok(
    paths.every((url) => url === path + '/elements/' + element + '/typing'),
  );
});
