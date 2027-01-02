import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { createFlexoServer } from './serve-flexo.mjs';
import { checkoutWithLibraries, previewUsage } from './flexo-project-usage.mjs';
import { inspectSources, inspectUsage } from './inspect-flexo-usage.mjs';

const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const root = { project: id(1), commit: id(2) };
const from = { project: id(3), commit: id(4) };
const to = { ...from, commit: id(5) };
const branch = id(6);
const config = { token: 'test-only' };
const drawing =
  'package Drawing { private import Shapes::*; part def Canvas { part spot : Mark; } }';
const shapes = 'package Shapes { part def Mark; }';
const changed = 'package Shapes { part def Ring; }';
test('only an opted-in local reader can simulate a library change and only counts leave the worker', async (t) => {
  const native = globalThis.fetch;
  const paths = install(t);
  const api = createServer(async (req, res) => {
    const data = await fetch(new URL(req.url, 'http://127.0.0.1'), {
      method: req.method,
      headers: { Accept: req.headers.accept },
    });
    res.setHeader('content-type', data.headers.get('content-type'));
    res.writeHead(data.status).end(await data.text());
  });
  async function listen(server) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return 'http://127.0.0.1:' + server.address().port;
  }
  const endpoint = await listen(api);
  const ordinary = await listen(
    await createFlexoServer({ ...config, endpoint }),
  );
  const gateway = await listen(
    await createFlexoServer({ ...config, endpoint, projectUsage: true }),
  );
  const route =
    '/flexo-api/projects/' +
    root.project +
    '/branches/' +
    branch +
    '/usage/' +
    root.commit;
  const change = route + '/' + [from.project, from.commit, to.commit].join('/');
  const headers = { 'X-Flexo-Client': 'editor' };
  for (const [url, options, status] of [
    [ordinary + change, { headers }, 404],
    [gateway + change, {}, 403],
    [gateway + change, { headers, method: 'POST' }, 405],
    [gateway + change + '?latest=1', { headers }, 404],
    [gateway + change + '/extra', { headers }, 404],
  ])
    assert.equal((await native(url, options)).status, status);
  assert.equal(paths.length, 0);
  const stale = await native(gateway + change.replace(root.commit, id(11)), {
    headers,
  });
  assert.equal(stale.status, 502);
  assert.doesNotMatch(await stale.text(), /test-only|Shapes|Mark/);
  const before = paths.length;
  const [result, peer, snapshot] = await Promise.all([
    native(gateway + change, { headers }),
    native(gateway + change, { headers }),
    native(gateway + route, { headers }),
  ]);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const body = await result.json();
  assert.ok(body.current.clean);
  assert.equal(body.candidate.references, 1);
  assert.doesNotMatch(JSON.stringify(body), /test-only|Shapes|Mark/);
  assert.deepEqual(await peer.json(), body);
  const reads = paths
    .slice(before)
    .filter((item) => item.path.endsWith('/branches/' + branch));
  assert.equal(reads.length, 4, 'each distinct check reads the consumer twice');
  assert.deepEqual(await snapshot.json(), { current: body.current });
  assert.ok(paths.every((item) => item.method === 'GET'));
});

const inputs = [
  root.project,
  branch,
  root.commit,
  from.project,
  from.commit,
  to.commit,
];

function install(t, advanced = false) {
  const paths = [];
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = url.pathname;
    paths.push({ path, method: init.method });
    if (path === '/projects/' + root.project + '/branches/' + branch)
      return Response.json({
        '@id': branch,
        '@type': 'Branch',
        head: { '@id': advanced && reads++ > 0 ? id(17) : root.commit },
        owningProject: { '@id': root.project },
      });
    for (const pin of [root, from, to]) {
      const base = '/projects/' + pin.project + '/commits/' + pin.commit;
      if (path === base)
        return Response.json({
          '@id': pin.commit,
          '@type': 'Commit',
          owningProject: { '@id': pin.project },
        });
      if (path !== base + '/elements') continue;
      if (init.headers.Accept === 'text/plain')
        return new Response(
          pin === root ? drawing : pin === from ? shapes : changed,
        );
      const elements = [{ '@id': id(7), '@type': 'Package' }];
      if (pin === root)
        elements.push({
          '@id': id(8),
          '@type': 'ProjectUsage',
          usedProject: { '@id': from.project },
          usedProjectCommit: { '@id': from.commit },
        });
      return Response.json(elements);
    }
    return new Response(null, { status: 404 });
  });
  return paths;
}

test('discard an analysis if the consumer advances while libraries are being checked', async (t) => {
  install(t, true);
  await assert.rejects(inspectUsage(config, inputs), /changed/);
});

test('simulating a direct library upgrade reports the broken reference without following a library branch', async (t) => {
  const paths = install(t);
  const review = await inspectUsage(config, inputs);
  assert.deepEqual(review.preview.root, { kind: 'simulation', base: root });
  assert.deepEqual(review.preview.direct, [root.project]);
  assert.deepEqual(review.preview.files, [
    {
      project: from.project,
      added: [],
      removed: [],
      changed: ['generated.sysml'],
    },
  ]);
  assert.equal(review.current.clean, true);
  assert.equal(review.candidate.clean, false);
  assert.equal(review.candidate.references, 1);
  assert.equal(review.candidate.warnings, 1);
  assert.doesNotMatch(
    JSON.stringify(review),
    /Mark|Ring|Canvas|Shapes|test-only/,
  );
  assert.equal(
    paths.filter(({ path }) => path.includes('/branches/')).length,
    2,
  );
  assert.ok(
    paths
      .filter(({ path }) => path.includes('/branches/'))
      .every(
        ({ path }) =>
          path === '/projects/' + root.project + '/branches/' + branch,
      ),
  );
  assert.ok(paths.every(({ method }) => method === 'GET'));
});

test('rejects stale inputs, unrelated libraries and malformed revisions before a candidate read', async (t) => {
  const paths = install(t);
  for (const [index, value] of [
    [2, id(10)],
    [3, id(11)],
    [4, id(12)],
    [5, from.commit],
    [5, 'branch'],
  ]) {
    await assert.rejects(inspectUsage(config, inputs.with(index, value)));
  }
  assert.ok(!paths.some(({ path }) => path.includes(to.commit)));
  const data = await checkoutWithLibraries(config, root.project, branch);
  const previous = structuredClone(data);
  await previewUsage(config, data, from, to);
  assert.deepEqual(data, previous);
});

test('real toolkit checks separate named sources including imports and diagnostics in an explicit offline graph', async () => {
  const graph = {
    root,
    projects: [
      {
        ...root,
        documents: [
          { name: 'src/drawing.sysml', text: drawing },
          { name: 'notes.sysml', text: 'package Notes {}' },
        ],
        usages: [from],
      },
      {
        ...from,
        documents: [{ name: 'src/shape.sysml', text: shapes }],
        usages: [],
      },
    ],
  };
  const checked = await inspectSources(graph);
  assert.equal(checked.clean, true);
  assert.equal(checked.documents, 3);
  assert.deepEqual(checked.revisions, [root, from]);
  graph.projects[0].documents[1].text = 'package Incomplete {';
  await assert.rejects(inspectSources(graph), {
    message: 'Cannot parse or check the complete project.',
  });
  graph.projects.pop();
  await assert.rejects(inspectSources(graph));
});
