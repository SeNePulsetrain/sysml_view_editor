import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { createFlexoServer } from './serve-flexo.mjs';
import {
  checkoutWithLibraries,
  previewUsage,
  readUsageSources,
} from './flexo-project-usage.mjs';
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
  const lookup = route + '/elements/' + id(7);
  assert.equal((await native(ordinary + lookup, { headers })).status, 404);
  assert.equal(
    (await native(gateway + lookup + '?latest=1', { headers })).status,
    404,
  );
  const hits = await native(gateway + lookup, { headers });
  assert.equal(hits.status, 200);
  assert.deepEqual(await hits.json(), {
    root,
    element: id(7),
    checked: 2,
    paths: [[root], [root, from]],
  });
  const resolve = route + '/elements/' + id(77) + '/typing';
  assert.equal(
    (await native(gateway + route + '/typing', { headers })).status,
    404,
  );
  const target = await native(gateway + resolve, { headers });
  assert.equal(target.status, 200);
  assert.deepEqual(await target.json(), {
    root,
    element: id(77),
    checked: 2,
    paths: [[root]],
    typing: { element: id(78), path: [root, from] },
  });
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

function install(t, advanced = false, extra = []) {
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
    for (const pin of [root, from, to, ...extra]) {
      const base = '/projects/' + pin.project + '/commits/' + pin.commit;
      if (path === base && pin.denied)
        return new Response('denied', { status: 403 });
      if (path === base)
        return Response.json({
          '@id': pin.commit,
          '@type': 'Commit',
          owningProject: { '@id': pin.project },
        });
      if (path !== base + '/elements') continue;
      if (init.headers.Accept === 'text/plain')
        return new Response(
          pin === root
            ? drawing
            : pin === from
              ? shapes
              : pin === to
                ? changed
                : pin.text,
        );
      const elements = [{ '@id': id(7), '@type': 'Package' }];
      if (pin === root)
        elements.push({
          '@id': id(77),
          '@type': 'PartUsage',
          declaredName: 'spot',
          qualifiedName: 'Drawing::Canvas::spot',
        });
      if (pin === from)
        elements.push({
          '@id': id(78),
          '@type': 'PartDefinition',
          declaredName: 'Mark',
          qualifiedName: 'Shapes::Mark',
        });
      if (pin.extraRow) elements.push(pin.extraRow);

      if (pin === root)
        elements.push({
          '@id': id(8),
          '@type': 'ProjectUsage',
          usedProject: { '@id': from.project },
          usedProjectCommit: { '@id': from.commit },
        });
      if (pin === root)
        extra.forEach(({ project, commit }, i) =>
          elements.push({
            '@id': id(100 + i),
            '@type': 'ProjectUsage',
            usedProject: { '@id': project },
            usedCommit: { '@id': commit },
          }),
        );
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

test('each exact snapshot is fetched once inside a comparison and reauthorized on the next request', async (t) => {
  const others = Array.from({ length: 18 }, (_, i) => ({
    project: id(20 + i),
    commit: id(50 + i),
    text: 'package Extra' + i + ' {}',
  }));
  const paths = install(t, false, others);
  const report = await inspectUsage(config, inputs);
  assert.equal(report.current.documents, 20);
  assert.equal(report.current.clean, true);
  assert.equal(report.candidate.references, 1);
  assert.equal(report.candidate.documents, 20);
  // Two branch reads plus metadata, elements and notation for each of
  // twenty baseline snapshots and the new revision of the changed library.
  assert.equal(paths.length, 2 + 3 * 21);
  for (const { project, commit } of [root, from, to, ...others]) {
    const path = '/projects/' + project + '/commits/' + commit;
    assert.equal(paths.filter((r) => r.path === path).length, 1);
    assert.equal(paths.filter((r) => r.path === path + '/elements').length, 2);
  }
  paths.length = 0;
  others[0].denied = true;
  await assert.rejects(inspectUsage(config, inputs), /HTTP 403/);
  assert.ok(paths.some((r) => r.path.endsWith('/commits/' + others[0].commit)));
  assert.ok(!paths.some((r) => r.path.endsWith('/commits/' + to.commit)));
});

test('reusing a verified read never shares mutable documents between comparison results', async (t) => {
  const extra = { project: id(20), commit: id(50), text: 'package Extra {}' };
  const paths = install(t, false, [extra]);
  const { previous, proposed } = await readUsageSources(config, inputs);
  const find = (graph) =>
    graph.projects.find((p) => p.project === extra.project);
  const saved = structuredClone(previous);
  find(proposed).documents[0].text = 'package Modified {}';
  find(proposed).usages.push(from);
  assert.deepEqual(previous, saved);
  assert.equal(
    paths.filter((r) => r.path.endsWith('/commits/' + extra.commit)).length,
    1,
  );
});

test('resolved types require an unambiguous server row in the declaring toolkit unit', async (t) => {
  const { locateElement } = await import('./flexo-library-location.mjs');
  const args = [root.project, branch, root.commit, id(77), 'typing'];
  for (const extraRow of [
    {
      '@id': id(79),
      '@type': 'PartDefinition',
      qualifiedName: 'Shapes::Mark',
      declaredName: 'Mark',
    },
    {
      '@id': id(78),
      '@type': 'PartDefinition',
      qualifiedName: 'Other::Mark',
      declaredName: 'Mark',
    },
    {
      '@id': id(77),
      '@type': 'PartUsage',
      qualifiedName: 'Other::spot',
      declaredName: 'spot',
    },
  ]) {
    install(t, false, [
      {
        project: id(10),
        commit: id(11),
        text: 'package Other { part def Mark; }',
        extraRow,
      },
    ]);
    await assert.rejects(locateElement(config, args));
    t.mock.restoreAll();
  }
  install(t, true);
  await assert.rejects(locateElement(config, args), /Unverified/);
});
