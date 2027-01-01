import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, get } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkedResponse, drawingSession } from './serve-drawing.mjs';
import { createFlexoServer } from './serve-flexo.mjs';

const project = '11111111-1111-4111-8111-111111111111';
const auth = 'test-only-credential';
const headers = { 'X-Flexo-Client': 'editor' };
async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}
async function gateway(t, drawing, drawings, importer) {
  const calls = [];
  const endpoint = await listen(
    t,
    createServer((req, res) => {
      calls.push([req.method, req.url, req.headers.authorization]);
      res.setHeader('content-type', 'application/json');
      if (req.url.startsWith('/projects?'))
        res.end(
          JSON.stringify([
            {
              '@id': project,
              '@type': 'Project',
              name: 'Drawing',
              description: 'unused',
            },
          ]),
        );
      else res.writeHead(401).end(JSON.stringify({ message: auth }));
    }),
  );
  const directory = await mkdtemp(join(tmpdir(), 'editor-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, 'index.html'),
    '<html><head></head><body></body></html>',
  );
  await writeFile(join(directory, 'engine.wasm'), 'asset');
  await mkdir(join(directory, 'vendor'));
  await writeFile(join(directory, 'vendor/engine.wasm'), 'wasm'.repeat(4096));
  await writeFile(join(directory, 'vendor/stdlib.gz'), 'gzip'.repeat(4096));
  await writeFile(join(directory, 'sample.sysml'), 'model'.repeat(4096));
  const url = await listen(
    t,
    await createFlexoServer(
      {
        token: auth,
        endpoint,
        drawing,
        drawings,
        importer,
        imports: Boolean(importer),
      },
      directory,
    ),
  );
  return { url, calls, directory };
}
test('only an opted-in drawing serves history for its own branch through GET', async (t) => {
  const branch = '22222222-2222-4222-8222-222222222222';
  const commit = '33333333-3333-4333-8333-333333333333';
  const path =
    '/flexo-api/projects/' + project + '/branches/' + branch + '/history';
  const result = {
    project,
    branch,
    commit,
    text: 'synthetic',
    more: false,
    changes: [],
  };
  let reads = 0;
  const { url, calls } = await gateway(t, undefined, [
    {
      project,
      branch,
      history: async (signal, page) => {
        assert.equal(page, reads + 1);
        assert.ok(signal instanceof AbortSignal);
        reads++;
        return result;
      },
    },
  ]);
  for (const [target, options, code] of [
    [path, {}, 403],
    [path, { headers: { ...headers, Origin: 'https://example.org' } }, 403],
    [path, { method: 'POST', headers }, 405],
    [path.replace(branch, commit), { headers }, 404],
    [path.replace(project, commit), { headers }, 404],
    [path + '?cursor=' + commit, { headers }, 404],
    [path + '?page=0', { headers }, 404],
    [path + '?page=01', { headers }, 404],
    [path + '?page=2&extra=1', { headers }, 404],
    [path.replace('history', 'snapshot?page=2'), { headers }, 404],
  ])
    assert.equal((await fetch(url + target, options)).status, code);
  assert.equal(reads, 0);
  const response = await fetch(url + path, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), result);
  assert.equal(reads, 1);
  const next = await fetch(url + path + '?page=2', { headers });
  assert.equal(next.status, 200);
  assert.equal(reads, 2);
  assert.deepEqual(calls, []);
  for (const drawing of [undefined, { project, branch }]) {
    const other = await gateway(t, drawing);
    assert.equal((await fetch(other.url + path, { headers })).status, 404);
    assert.deepEqual(other.calls, []);
  }
});

test('incomplete import libraries signal missing projects without exposing private reservations', async (t) => {
  const importer = { uncertainImport: false };
  const { url, calls } = await gateway(t, undefined, [], importer);
  const projects = () => fetch(url + '/flexo-api/projects', { headers });
  const ready = await projects();
  assert.equal(ready.headers.get('x-flexo-incomplete'), null);
  assert.deepEqual(await ready.json(), []);
  importer.uncertainImport = true;
  const incomplete = await projects();
  assert.equal(incomplete.headers.get('x-flexo-incomplete'), '1');
  assert.deepEqual(await incomplete.json(), []);
  assert.deepEqual(calls, []);
});

test('the local launcher serves build assets and keeps credentials on the server', async (t) => {
  const { url, calls } = await gateway(t);
  const app = await fetch(url + '/app?example=1');
  const html = await app.text();
  assert.match(html, /<meta name="flexo-gateway" content="enabled">/);
  assert(!html.includes(auth));
  const wasm = await fetch(url + '/engine.wasm');
  assert.equal(wasm.headers.get('content-type'), 'application/wasm');
  assert.equal(await wasm.text(), 'asset');
  const projects = await fetch(url + '/flexo-api/projects', { headers });
  assert.equal(projects.headers.get('cache-control'), 'no-store');
  assert.equal(projects.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(await projects.json(), [{ id: project, name: 'Drawing' }]);
  assert.deepEqual(calls, [
    ['GET', '/projects?page%5Bsize%5D=100', 'Bearer ' + auth],
  ]);
  const failure = await fetch(
    url + '/flexo-api/projects/' + project + '/branches',
    { headers },
  );
  assert.equal(failure.status, 502);
  const body = await failure.text();
  assert.match(body, /401/);
  assert(!body.includes(auth));
});

test('rejects foreign origins, writes, unlisted routes and missing client headers before contacting Flexo', async (t) => {
  const { url, calls } = await gateway(t);
  const target = url + '/flexo-api/projects';
  for (const [path, options, status] of [
    [target, {}, 403],
    [target, { headers: { ...headers, Origin: 'https://example.org' } }, 403],
    [target, { method: 'POST', headers }, 405],
    [target, { method: 'OPTIONS', headers }, 405],
    [target + '?url=https://example.org', { headers }, 404],
    [target + '/' + project + '/commits', { headers }, 404],
    [url + '/scripts/serve-flexo.mjs', {}, 404],
  ]) {
    const response = await fetch(path, options);
    assert.equal(response.status, status);
    await response.text();
  }
  const [response] = await once(
    get(target, { headers: { ...headers, Host: 'example.org' } }),
    'response',
  );
  assert.equal(response.statusCode, 403);
  response.resume();
  assert.deepEqual(calls, []);
});

test('the gateway distinguishes branch contention from an expired ticket', async (t) => {
  const branch = '22222222-2222-4222-8222-222222222222';
  const base = { project, branch, commit: 'base', text: 'original' };
  const drawing = drawingSession(
    base,
    async () => checkedResponse(new Response(null, { status: 409 }), true),
    async (_, text) => ({ text }),
  );
  const { url } = await gateway(t, { ...drawing, name: 'Drawing' });
  const post = (ticket) =>
    fetch(url + '/flexo-api/commit', {
      method: 'POST',
      headers: { ...headers, origin: url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    });
  const review = await drawing.review({ ...base, text: 'edited' });
  const expired = await post('invalid');
  assert.equal(expired.status, 409);
  assert.equal((await expired.json()).code, undefined);
  const conflict = await post(review.ticket);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'branch-busy');
});

test('only the demo accepts same-origin JSON review and confirmation', async (t) => {
  const received = [];
  const drawing = {
    name: 'Drawing',
    project,
    branch: '22222222-2222-4222-8222-222222222222',
    async review(data) {
      received.push(data);
      return { ticket: 'example' };
    },
    async confirm(data) {
      received.push(data);
      return { commit: 'ok' };
    },
  };
  const { url, calls } = await gateway(t, drawing);
  const endpoint = url + '/flexo-api/';
  const list = await fetch(endpoint + 'projects', { headers });
  assert.deepEqual(await list.json(), [{ id: project, name: 'Drawing' }]);
  const other = await fetch(
    endpoint + 'projects/' + drawing.branch + '/branches',
    { headers },
  );
  assert.equal(other.status, 404);
  assert.deepEqual(calls, []);

  const valid = { ...headers, origin: url, 'Content-Type': 'application/json' };
  const post = (route, body, options = valid) =>
    fetch(endpoint + route, { method: 'POST', headers: options, body });
  for (const [route, data, h, status] of [
    ['review', '{}', { ...valid, origin: 'https://example.org' }, 403],
    ['review', '{}', headers, 403],
    ['review', '{}', { ...valid, 'Content-Type': 'text/plain' }, 403],
    ['review', '{', valid, 400],
    ['review', 'x'.repeat(4097), valid, 400],
    ['commit?url=other', '{}', valid, 405],
    ['projects', '{}', valid, 405],
  ]) {
    const res = await post(route, data, h);
    assert.equal(res.status, status);
    await res.text();
  }
  assert.deepEqual(received, []);
  assert.deepEqual(calls, []);
  const review = await post('review', JSON.stringify({ project }));
  const ticket = await review.json();
  const confirmation = await post('commit', JSON.stringify(ticket));
  assert.deepEqual(await confirmation.json(), { commit: 'ok' });
  assert.deepEqual(received, [{ project }, { ticket: 'example' }]);
});

test('two projects keep their own branch, review tickets and publish targets', async (t) => {
  const other = '22222222-2222-4222-8222-222222222222';
  const hidden = '33333333-3333-4333-8333-333333333333';
  const writes = [];
  const sessions = [project, other].map((id, i) => {
    const before = {
      project: id,
      branch: i ? project : other,
      commit: 'base',
      text: 'old',
    };
    return {
      ...drawingSession(
        before,
        async ({ text }) => {
          writes.push([id, text]);
          return { ...before, commit: 'next', editable: text };
        },
        async (_, text) => ({ text }),
      ),
      name: 'alias' + i,
    };
  });
  const { url, calls } = await gateway(t, undefined, sessions);
  const api = url + '/flexo-api/';
  const get = (path) => fetch(api + 'projects' + path, { headers });
  const post = (path, body) =>
    fetch(api + path, {
      method: 'POST',
      headers: { ...headers, origin: url, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  assert.deepEqual(await (await get('')).json(), [
    { id: project, name: 'alias0' },
    { id: other, name: 'alias1' },
  ]);
  assert.equal((await get('/' + hidden + '/branches')).status, 404);
  assert.equal(
    (await get('/' + project + '/branches/' + project + '/snapshot')).status,
    404,
  );
  const a = { project, branch: other, commit: 'base', text: 'first' };
  const b = { project: other, branch: project, commit: 'base', text: 'second' };
  assert.equal((await post('review', { ...a, project: hidden })).status, 409);
  assert.equal((await post('review', { ...a, branch: project })).status, 412);
  const left = await (await post('review', a)).json();
  assert.equal((await post('preview', { ...a, project: hidden })).status, 409);
  assert.equal((await post('preview', { ...a, branch: project })).status, 412);
  // More than the review capacity, without consuming the pending approval.
  for (let i = 0; i < 20; i++) {
    const response = await post('preview', a);
    assert.equal(response.status, 200);
    const preview = await response.json();
    assert.equal(preview.project, project);
    assert.equal(preview.commit, 'base');
    assert.equal(Object.hasOwn(preview, 'ticket'), false);
  }
  assert.deepEqual(writes, []);
  const right = await (await post('review', b)).json();
  assert.equal(
    (await post('commit', { ticket: left.ticket, project: other })).status,
    409,
  );
  assert.equal((await post('commit', { ticket: 'no-ticket' })).status, 409);
  assert.deepEqual(writes, []);
  assert.equal((await post('commit', { ticket: right.ticket })).status, 200);
  assert.equal((await post('commit', { ticket: left.ticket })).status, 200);
  assert.equal((await post('commit', { ticket: left.ticket })).status, 412);
  assert.deepEqual(writes, [
    [other, 'second'],
    [project, 'first'],
  ]);
  assert.deepEqual(calls, []);
});

test('only an opted-in library exposes import actions on the same origin', async (t) => {
  const calls = [];
  const importer = {
    review(body) {
      calls.push(body);
      return { ticket: 'example' };
    },
    confirm(body) {
      calls.push(body);
      return { alias: 'garden' };
    },
  };
  const draft = { alias: 'garden', text: 'candidate' };
  const send = (url, action, data, options = {}) =>
    fetch(url + '/flexo-api/import/' + action, {
      method: 'POST',
      headers: {
        ...headers,
        Origin: url,
        'Content-Type': 'application/json',
        ...options,
      },
      body: JSON.stringify(data),
    });
  const ordinary = await gateway(t, undefined, []);
  assert.equal((await send(ordinary.url, 'review', draft)).status, 405);
  assert.doesNotMatch(
    await (await fetch(ordinary.url + '/app')).text(),
    /name="flexo-import"/,
  );
  const { url, calls: upstream } = await gateway(t, undefined, [], importer);
  assert.match(
    await (await fetch(url + '/app')).text(),
    /name="flexo-import" content="enabled"/,
  );
  assert.equal(
    (await send(url, 'review', draft, { Origin: 'https://example.org' }))
      .status,
    403,
  );
  assert.equal((await send(url, 'confirm?project=x', {})).status, 405);
  assert.equal(
    (await send(url, 'confirm', {}, { 'Content-Type': 'text/plain' })).status,
    403,
  );
  assert.equal(
    (await send(url, 'review', { text: 'x'.repeat(4100) })).status,
    400,
  );
  assert.equal(
    (await send(url, 'review', draft, { 'X-Flexo-Client': 'other' })).status,
    403,
  );
  assert.equal(
    (await send(url, 'review', draft, { 'Sec-Fetch-Site': 'cross-site' }))
      .status,
    403,
  );
  assert.deepEqual(calls, []);
  const ticket = await (await send(url, 'review', draft)).json();
  assert.deepEqual(ticket, { ticket: 'example' });
  const receipt = await (await send(url, 'confirm', ticket)).json();
  assert.deepEqual(receipt, { alias: 'garden' });
  assert.deepEqual(calls, [draft, ticket]);
  assert.deepEqual(upstream, []);
});

test('transfer routes are local to the selected drawing and never fall through to Flexo', async (t) => {
  const records = [];
  const drawing = {
    project,
    checkTransfer: async (body) => {
      records.push(['check', body]);
      return { ticket: 'preview' };
    },
    acceptTransfer: async (body) => {
      records.push(['accept', body]);
      return { commit: 'advanced' };
    },
  };
  const { url, calls } = await gateway(t, undefined, [
    { project: 'other' },
    drawing,
  ]);
  const post = (path, body, origin = url) =>
    fetch(url + '/flexo-api/transfer/' + path, {
      method: 'POST',
      headers: { ...headers, origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  for (const path of ['check', 'accept']) {
    assert.equal(
      (await post(path, { project }, 'https://example.org')).status,
      403,
    );
    assert.equal((await post(path, { project: 'other' })).status, 409);
    assert.equal((await post(path, { project: 'missing' })).status, 409);
  }
  assert.equal((await post('accept?alias=external', { project })).status, 405);
  assert.deepEqual(records, []);
  assert.deepEqual(await (await post('check', { project })).json(), {
    ticket: 'preview',
  });
  assert.deepEqual(
    await (await post('accept', { project, ticket: 'preview' })).json(),
    { commit: 'advanced' },
  );
  assert.deepEqual(records, [
    ['check', { project }],
    ['accept', { project, ticket: 'preview' }],
  ]);
  assert.deepEqual(calls, []);
});
test('compresses large public engine binaries only on request and revalidates the bytes', async (t) => {
  const { url, calls, directory } = await gateway(t);
  const path = url + '/vendor/engine.wasm';
  const response = await fetch(path, {
    headers: { 'Accept-Encoding': 'br, GZIP; q=0.8' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/wasm');
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.equal(response.headers.get('vary'), 'Accept-Encoding');
  assert.equal(response.headers.get('cache-control'), 'private, no-cache');
  const tag = response.headers.get('etag');
  assert.match(tag, /^W\/"[a-f0-9]{64}"$/);
  assert.equal(await response.text(), 'wasm'.repeat(4096));
  for (const header of [
    'identity',
    'gzip;q=0',
    'gzip;q=0.000, *',
    'notgzip',
    'gzip; q=invalid',
  ]) {
    const raw = await fetch(path, { headers: { 'Accept-Encoding': header } });
    assert.equal(raw.headers.get('content-encoding'), null);
    assert.equal(await raw.text(), 'wasm'.repeat(4096));
  }
  const warm = await fetch(path, { headers: { 'If-None-Match': tag } });
  assert.equal(warm.status, 304);
  assert.equal(await warm.text(), '');
  const different = await fetch(path, {
    headers: { 'If-None-Match': 'W/"other"' },
  });
  assert.equal(different.status, 200);
  assert.equal(await different.text(), 'wasm'.repeat(4096));
  await writeFile(join(directory, 'vendor/engine.wasm'), 'next'.repeat(4096));
  const rebuilt = await fetch(path, { headers: { 'If-None-Match': tag } });
  assert.equal(rebuilt.status, 200);
  assert.notEqual(rebuilt.headers.get('etag'), tag);
  assert.equal(await rebuilt.text(), 'next'.repeat(4096));
  const library = await fetch(url + '/vendor/stdlib.gz');
  assert.equal(library.headers.get('content-encoding'), null);
  assert.equal(await library.text(), 'gzip'.repeat(4096));
  assert.deepEqual(calls, []);
});

test('a warm tab can reuse its semantic worker and only the pinned runtime pair', async (t) => {
  const { directory, url: plain } = await gateway(t);
  const marker = /<meta name="flexo-runtime" content="([a-f0-9]{64})">/;
  const launcher = async (url) => (await fetch(url + '/app')).text();
  assert.doesNotMatch(await launcher(plain), marker);
  const path = '/vendor/opensysml/';
  const file = (name) => join(directory, path, name);
  await mkdir(file(''));
  await mkdir(join(directory, 'assets'));
  const worker = '/assets/semantic.worker-Ab0_cd-E.js';
  for (const asset of [worker, '/assets/semantic.worker.js'])
    await writeFile(join(directory, asset), 'worker');
  const wasm = 'wasm'.repeat(4096);
  await writeFile(file('sysml-wasm.wasm'), wasm);
  await writeFile(file('wasm_exec.js'), 'host');
  const start = async () => {
    const url = await listen(
      t,
      await createFlexoServer({ token: auth }, directory),
    );
    const [, id] = (await launcher(url)).match(marker);
    return { url, prefix: path + id + '/' };
  };
  const old = await start();
  for (const [asset, content] of [
    [worker, 'worker'],
    [old.prefix + 'sysml-wasm.wasm', wasm],
    [old.prefix + 'wasm_exec.js', 'host'],
  ]) {
    const response = await fetch(old.url + asset);
    assert.equal(
      response.headers.get('cache-control'),
      'private, max-age=86400, immutable',
    );
    assert.equal(await response.text(), content);
  }
  for (const asset of [path + 'wasm_exec.js', '/assets/semantic.worker.js']) {
    const response = await fetch(old.url + asset);
    assert.equal(response.headers.get('cache-control'), 'private, no-cache');
  }
  await writeFile(file('wasm_exec.js'), 'new host');
  const next = await start();
  assert.notEqual(old.prefix, next.prefix);
  assert.equal(
    await (await fetch(old.url + old.prefix + 'wasm_exec.js')).text(),
    'host',
  );
  assert.equal(
    await (await fetch(next.url + next.prefix + 'wasm_exec.js')).text(),
    'new host',
  );
  await writeFile(file('sysml-wasm.wasm'), 'new engine');
  const updated = await start();
  assert.notEqual(next.prefix, updated.prefix);
  for (const asset of [
    old.prefix + 'sysml-wasm.wasm',
    next.prefix + 'wasm_exec.js',
    updated.prefix + 'sample.sysml',
  ]) {
    const missing = await fetch(updated.url + asset);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
  }
});

test('the browser cache never covers the launcher, API or model files', async (t) => {
  const { url } = await gateway(t);
  for (const path of [
    '/app',
    '/index.html',
    '/flexo-api/projects',
    '/sample.sysml',
    '/missing.wasm',
  ]) {
    const response = await fetch(url + path, {
      headers: { ...headers, 'If-None-Match': '*' },
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('etag'), null);
    assert.equal(response.headers.get('content-encoding'), null);
    assert.notEqual(response.status, 304);
  }
});
