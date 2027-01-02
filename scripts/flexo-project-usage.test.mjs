import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkoutWithLibraries } from './flexo-project-usage.mjs';
import { createFlexoServer } from './serve-flexo.mjs';

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ref = (n) => ({ '@id': id(n) });
const root = { project: id(1), branch: id(2), commit: id(3) };
const config = { token: 'test-only', projectUsage: true };
const open = (options = config) =>
  checkoutWithLibraries(options, root.project, root.branch);
const pin = (n) => ({ project: id(n), commit: id(n + 1) });
const notation = (n) => 'package P' + n + ' {}';
function usage(n) {
  return {
    '@type': 'ProjectUsage',
    usedProject: ref(n),
    usedCommit: ref(n + 1),
  };
}

function fixture(t, graph, metadata, advance = false) {
  let reads = 0;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = url.pathname;
    calls.push({ path, init });
    if (path === '/projects/' + id(1) + '/branches/' + id(2))
      return Response.json({
        ...ref(2),
        '@type': 'Branch',
        owningProject: ref(1),
        head: ref(advance && reads++ ? 20 : 3),
      });
    for (const [key, items] of Object.entries(graph)) {
      const n = Number(key);
      const commit = n === 1 ? 3 : n + 1;
      const base = '/projects/' + id(n) + '/commits/' + id(commit);
      if (path === base)
        return Response.json({
          '@type': 'Commit',
          ...ref(commit),
          owningProject: ref(n),
          ...metadata?.[n],
        });
      if (path !== base + '/elements') continue;
      if (init.headers.Accept === 'text/plain')
        return new Response(notation(n));
      if (!items) return new Response('private response', { status: 403 });
      return Response.json(
        [{ '@type': 'Package' }, ...items].map((e, i) => ({
          ...ref(i + 100),
          ...e,
        })),
      );
    }
    return new Response('unexpected', { status: 404 });
  });
  return calls;
}

const location = async (target) => {
  const { locateElement } = await import('./flexo-library-location.mjs');
  return locateElement(config, [
    root.project,
    root.branch,
    root.commit,
    target,
  ]);
};

test('element locations keep ambiguous UUIDs and one shortest path per pinned revision', async (t) => {
  const target = id(401);
  const match = { '@type': 'PartDefinition', ...ref(401) };
  const calls = fixture(t, {
    1: [usage(6), usage(4)],
    4: [usage(8), match],
    6: [usage(8)],
    8: [match],
  });
  const result = await location(target);
  const first = { project: root.project, commit: root.commit };
  assert.deepEqual(result, {
    root: first,
    element: target,
    checked: 4,
    paths: [
      [first, pin(4)],
      [first, pin(4), pin(8)],
    ],
  });
  assert.equal(
    calls.filter(({ path }) => path.endsWith('/branches/' + root.branch))
      .length,
    2,
  );
  assert.equal(
    calls.filter(
      ({ path }) => path.endsWith('/elements') && path.includes(id(8)),
    ).length,
    2,
  );
});

test('missing UUIDs, root matches and direct shortcuts are distinguished', async (t) => {
  fixture(t, {
    1: [usage(4), usage(8)],
    4: [usage(8)],
    8: [{ '@type': 'PartUsage', ...ref(201) }],
  });
  const first = { project: root.project, commit: root.commit };
  assert.deepEqual((await location(id(201))).paths, [[first, pin(8)]]);
  assert.deepEqual((await location(id(100))).paths[0], [first]);
  assert.deepEqual((await location(id(999))).paths, []);
});

test('no partial locations on denied, cyclic or inconsistent snapshots', async (t) => {
  for (const graph of [
    { 1: [usage(4)], 4: null },
    { 1: [usage(4)], 4: [{ ...usage(1), usedCommit: ref(3) }] },
    {
      1: [usage(4), usage(6)],
      4: [{ ...usage(6), usedCommit: ref(9) }],
      6: [],
    },
  ]) {
    fixture(t, graph);
    await assert.rejects(location(id(100)));
    t.mock.restoreAll();
  }
});

test('reads only exact library revisions once across a diamond, retaining the original edges', async (t) => {
  const { usedCommit, ...other } = usage(6);
  const calls = fixture(t, {
    1: [usage(4), { ...other, usedProjectCommit: usedCommit }],
    4: [usage(8)],
    6: [usage(8)],
    8: [],
  });
  const data = await open();
  assert.deepEqual(data, {
    ...root,
    text: notation(1),
    count: 3,
    pages: 1,
    dependencies: {
      usages: [pin(4), pin(6)],
      libraries: [4, 6, 8].map((n) => ({
        ...pin(n),
        documents: [{ name: 'generated.sysml', text: notation(n) }],
        usages: n === 8 ? [] : [pin(8)],
      })),
    },
  });
  assert.equal(
    calls.filter(({ path }) => path.includes('/branches/')).length,
    1,
  );
  assert.equal(
    calls.filter(({ init }) => init.headers.Accept === 'text/plain').length,
    4,
  );
  for (const { init } of calls) {
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer test-only');
  }
});
test('a project without usages retains the ordinary snapshot shape', async (t) => {
  fixture(t, { 1: [] });
  assert.deepEqual(await open(), {
    ...root,
    text: notation(1),
    count: 1,
    pages: 1,
  });
});
test('an unpinned, malformed or contradictory reference never issues a library request', async (t) => {
  for (const broken of [
    { usedCommit: null },
    { usedCommit: undefined },
    { usedProject: { '@id': 'https://example.test/' } },
    { usedProjectCommit: ref(9) },
    { usedProjectCommit: null },
    { usedCommit: [ref(5)] },
  ]) {
    const calls = fixture(t, { 1: [{ ...usage(4), ...broken }] });
    await assert.rejects(open(), /ProjectUsage/);
    assert.ok(
      calls.every(({ path }) => path.startsWith('/projects/' + id(1) + '/')),
    );
    t.mock.restoreAll();
  }
});
test('cycles, duplicates, contradictory revisions and excess fanout do not expose partial results', async (t) => {
  for (const graph of [
    { 1: [usage(4)], 4: [{ ...usage(1), usedCommit: ref(3) }] },
    { 1: [usage(4), usage(4)], 4: [] },
    { 1: [usage(4), { ...usage(4), usedCommit: ref(8) }], 4: [] },
    { 1: Array.from({ length: 20 }, (_, i) => usage(i + 10)) },
  ]) {
    fixture(t, graph);
    await assert.rejects(open(), /ProjectUsage/);
    t.mock.restoreAll();
  }
});
test('denied access, a mismatched commit or abort cannot degrade to a partial project', async (t) => {
  fixture(t, { 1: [usage(4)], 4: null });
  await assert.rejects(open(), /HTTP 403/);
  t.mock.restoreAll();
  for (const metadata of [
    { owningProject: ref(1) },
    ref(55),
    { '@type': 'Branch' },
  ]) {
    fixture(t, { 1: [usage(4)], 4: [] }, { 4: metadata });
    await assert.rejects(open(), /ProjectUsage/);
    t.mock.restoreAll();
  }
  const calls = fixture(t, { 1: [] });
  await assert.rejects(
    open({ ...config, signal: AbortSignal.abort() }),
    /cancelled/,
  );
  assert.equal(calls.length, 0);
});
test('the drawing gateway never follows external links', async () => {
  for (const extra of [{ drawings: [] }, { drawing: {} }, { imports: true }])
    await assert.rejects(
      createFlexoServer({ ...config, ...extra }),
      /read-only/,
    );
});

test('a head change during a location lookup invalidates even a root hit', async (t) => {
  fixture(t, { 1: [usage(4)], 4: [] }, {}, true);
  await assert.rejects(location(id(100)), /Unverified/);
});
