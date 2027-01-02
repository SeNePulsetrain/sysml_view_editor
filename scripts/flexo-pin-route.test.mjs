import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFlexoServer } from './serve-flexo.mjs';

const project = randomUUID(),
  branch = randomUUID(),
  base = randomUUID(),
  library = randomUUID(),
  from = randomUUID(),
  to = randomUUID();
const change = { project, branch, base, library, from, to };
const headers = {
  'X-Flexo-Client': 'editor',
  'Content-Type': 'application/json',
};

async function fixture(t) {
  const calls = [];
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  }
  const endpoint = await listen(
    createServer((req, res) => {
      calls.push(req.method + ' ' + req.url);
      res.writeHead(403).end();
    }),
  );
  const directory = await mkdtemp(join(tmpdir(), 'editor-pin-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'index.html'), '<html><head></head></html>');
  const config = { endpoint, projectUsage: true, token: 'synthetic' };
  const open = async (options) =>
    listen(await createFlexoServer({ ...config, ...options }, directory));
  return { calls, open };
}

function post(origin, body, overrides = {}, action = 'review') {
  return fetch(origin + '/flexo-api/library/' + action, {
    method: 'POST',
    headers: { ...headers, origin, ...overrides },
    body: JSON.stringify(body),
  });
}

test('library writes require an explicit single target and a loopback API', async (t) => {
  const { open, calls } = await fixture(t);
  const readonly = await open({});
  assert.equal((await post(readonly, change)).status, 405);
  const pinTarget = { project, branch };
  for (const options of [
    { pinTarget, projectUsage: false },
    { pinTarget, endpoint: undefined },
    { pinTarget, endpoint: 'https://example.invalid:8000' },
    { pinTarget: { project } },
    { pinTarget: { ...pinTarget, other: true } },
    { pinTarget: { ...pinTarget, branch: 'bad' } },
    { pinTarget, imports: true },
  ])
    await assert.rejects(open(options));
  assert.deepEqual(calls, []);
});

test('pin gateway rejects foreign scope, missing origin and forged or malformed confirmations before contacting Flexo', async (t) => {
  const { open, calls } = await fixture(t);
  const url = await open({ pinTarget: { project, branch } });
  const get = (path) => fetch(url + '/flexo-api/' + path, { headers });
  const projects = await (await get('projects')).json();
  assert.deepEqual(
    projects.map((p) => p.id),
    [project],
  );
  const branches = await (
    await get('projects/' + project + '/branches')
  ).json();
  assert.deepEqual(
    branches.map((b) => b.id),
    [branch],
  );
  for (const [p, b] of [
    [randomUUID(), branch],
    [project, randomUUID()],
  ]) {
    const root = 'projects/' + p + '/branches/' + b;
    for (const path of [root + '/snapshot', root + '/usage/' + base])
      assert.equal((await get(path)).status, 404);
    assert.equal(
      (await post(url, { ...change, project: p, branch: b })).status,
      403,
    );
  }
  for (const invalid of [
    { origin: '' },
    { origin: 'http://localhost' },
    { 'X-Flexo-Client': '' },
    { 'Content-Type': 'text/plain' },
    { 'sec-fetch-site': 'cross-site' },
  ])
    assert.equal((await post(url, change, invalid)).status, 403);
  for (const bad of [
    { ...change, to: from },
    { ...change, library: project },
    { ...change, tag: 'unsafe' },
    { ...change, base: 'x'.repeat(5000) },
  ])
    assert.equal((await post(url, bad)).status, 400);
  assert.equal(
    (await post(url, { ...change, ticket: randomUUID() }, {}, 'confirm'))
      .status,
    409,
  );
  assert.equal((await post(url, change, {}, 'other')).status, 405);
  assert.equal((await post(url, change, {}, 'review?extra=1')).status, 405);
  assert.deepEqual(calls, []);
});

test('proposals are local to the configured library launcher and never accept save fields', async (t) => {
  const { open, calls } = await fixture(t);
  const url = await open({ pinTarget: { project, branch } });
  const read = await open({});
  const state =
    '/flexo-api/library/state?project=' + project + '&branch=' + branch;
  assert.equal((await fetch(read + state, { headers })).status, 404);
  assert.equal(
    (await fetch(url + state + '&extra=1', { headers })).status,
    404,
  );
  assert.equal(
    (await fetch(url + state.replace(project, randomUUID()), { headers }))
      .status,
    404,
  );
  assert.equal((await post(read, change, {}, 'propose')).status, 405);
  for (const action of ['propose', 'rebase']) {
    assert.equal(
      (await post(url, { ...change, ticket: randomUUID() }, {}, action)).status,
      400,
    );
    assert.equal((await post(url, change, { origin: '' }, action)).status, 403);
  }
  assert.equal(
    (await post(url, { ...change, project: randomUUID() }, {}, 'propose'))
      .status,
    403,
  );
  assert.equal(
    (
      await post(
        url,
        { ...change, id: randomUUID(), previous: randomUUID() },
        {},
        'rebase',
      )
    ).status,
    409,
  );
  assert.deepEqual(calls, []);
});
