import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectConsumers } from './inspect-flexo-consumers.mjs';

const id = (n) => 'aa000000-0000-4000-8000-' + String(n).padStart(12, '0');
const config = { token: 'test-only' };
const library = id(1);
const from = id(2);
const exact = { project: library, commit: from };
const newer = { project: library, commit: id(3) };
const bridge = { project: id(4), commit: id(5), pins: [exact] };
const otherBridge = { project: id(6), commit: id(7), pins: [newer] };
const unrelated = { project: id(8), commit: id(9) };

function consumer(n, pins, project = id(10 + n)) {
  return { project, branch: id(20 + n), commit: id(30 + n), pins };
}

const direct = consumer(1, [exact]);
const nested = consumer(2, [bridge]);
const different = consumer(3, [newer], nested.project);
const both = consumer(4, [bridge, exact]);
const unused = consumer(5, []);
const pair = ({ project, branch }) => [project, branch];
const args = (...roots) => [library, from, ...roots.flatMap(pair)];
const branchPath = ({ project, branch }) =>
  `/projects/${project}/branches/${branch}`;
const commitPath = ({ project, commit }) =>
  `/projects/${project}/commits/${commit}`;

function elements({ pins = [] }) {
  return [
    { '@type': 'Package', '@id': id(90) },
    ...pins.map(({ project, commit }, index) => ({
      '@type': 'ProjectUsage',
      '@id': id(91 + index),
      usedProject: { '@id': project },
      usedCommit: { '@id': commit },
    })),
  ];
}

function install(t, roots, { denied, advanceAfter } = {}) {
  const calls = [];
  const revisions = [...roots, exact, newer, bridge, otherBridge, unrelated];
  let advanced = false;
  t.mock.method(globalThis, 'fetch', async ({ pathname }, init) => {
    calls.push({ path: pathname, method: init.method });
    const root = roots.find((item) => pathname === branchPath(item));
    if (root)
      return Response.json({
        '@type': 'Branch',
        '@id': root.branch,
        owningProject: { '@id': root.project },
        head: { '@id': advanced && root === roots[0] ? id(99) : root.commit },
      });
    for (const item of revisions) {
      const path = commitPath(item);
      if (pathname === path && item === denied)
        return new Response('RestrictedShapes test-only', { status: 403 });
      if (pathname === path)
        return Response.json({
          '@type': 'Commit',
          '@id': item.commit,
          owningProject: { '@id': item.project },
        });
      if (pathname !== path + '/elements') continue;
      if (item === advanceAfter) advanced = true;
      if (init.headers.Accept === 'text/plain')
        return new Response('package RestrictedShapes {}');
      return Response.json(elements(item));
    }
    return new Response('Unlisted path', { status: 404 });
  });
  t.after(() => assert.ok(calls.every(({ method }) => method === 'GET')));
  return calls;
}

test('reports up to eight explicit consumers in input order without following library heads', async (t) => {
  const roots = [
    nested,
    direct,
    both,
    unused,
    different,
    consumer(6, [otherBridge]),
    consumer(7, [unrelated]),
    consumer(8, [exact]),
  ];
  const calls = install(t, roots);
  const expected = [
    ['indirect', from],
    ['direct', from],
    ['direct', from],
    ['unused', null],
    ['other-version', newer.commit],
    ['other-version', newer.commit],
    ['unused', null],
    ['direct', from],
  ];
  const report = await inspectConsumers(config, args(...roots));
  assert.deepEqual(report, {
    library,
    from,
    consumers: roots.map(({ project, branch, commit }, i) => ({
      project,
      branch,
      base: commit,
      relation: expected[i][0],
      pin: expected[i][1],
    })),
  });
  const heads = calls
    .filter(({ path }) => path.includes('/branches/'))
    .map(({ path }) => path);
  assert.deepEqual(heads.slice(0, roots.length), roots.map(branchPath));
  assert.deepEqual(
    heads.slice(roots.length).sort(),
    roots.map(branchPath).sort(),
  );
});

test('a single unused consumer requires no library or project discovery', async (t) => {
  const calls = install(t, [unused]);
  const result = await inspectConsumers(config, args(unused));
  assert.deepEqual(result.consumers, [
    {
      project: unused.project,
      branch: unused.branch,
      base: unused.commit,
      relation: 'unused',
      pin: null,
    },
  ]);
  assert.ok(
    calls.every(({ path }) =>
      path.startsWith('/projects/' + unused.project + '/'),
    ),
  );
});

async function rejected(input) {
  await assert.rejects(inspectConsumers(config, input), (error) => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(
      error.message + JSON.stringify(error),
      /test-only|RestrictedShapes|aa000000-|Bearer|consumers":/,
    );
    return true;
  });
}

test('refuses malformed, duplicate, self-referential and unbounded scopes before any read', async (t) => {
  const calls = install(t, [direct, nested]);
  const valid = args(direct);
  for (const input of [
    [],
    args(),
    [...valid, nested.project],
    args(direct, nested, direct),
    args(direct, { ...nested, project: library }),
    args(...Array.from({ length: 9 }, (_, i) => consumer(i, []))),
  ])
    await rejected(input);
  for (const index of valid.keys())
    for (const bad of [valid[index].toUpperCase(), 'invalid', [valid[index]]])
      await rejected(valid.with(index, bad));
  assert.deepEqual(calls, []);
});

test('a denied transitive dependency prevents release of an earlier result', async (t) => {
  const calls = install(t, [unused, nested], { denied: exact });
  await rejected(args(unused, nested));
  assert.ok(calls.some(({ path }) => path === commitPath(exact)));
});

test('an earlier head changing during the second checkout invalidates the whole report', async (t) => {
  const calls = install(t, [direct, nested], { advanceAfter: nested });
  await rejected(args(direct, nested));
  assert.equal(
    calls.filter(({ path }) => path === branchPath(direct)).length,
    2,
  );
});

test('inconsistent direct and transitive revisions are not a verified direct pin', async (t) => {
  const conflict = consumer(6, [exact, otherBridge]);
  install(t, [conflict]);
  await rejected(args(conflict));
});
