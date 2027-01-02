import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { libraryProposals } from './flexo-pin-proposals.mjs';

const [project, branch, base, library, from, to, usage, packageId] = Array.from(
  { length: 8 },
  () => randomUUID(),
);
const scope = { project, branch };
const change = { ...scope, base, library, from, to };
const ref = (id) => ({ '@id': id });
const pin = (commit = from, id = usage) => ({
  ...ref(id),
  '@type': 'ProjectUsage',
  usedProject: ref(library),
  usedCommit: ref(commit),
});
const impact = {
  current: { views: 1, unavailable: 0 },
  candidate: { views: 2, unavailable: 0 },
  added: 1,
  changed: 1,
  removed: 0,
  lost: 0,
  recovered: 0,
  unchanged: 0,
  unverified: 0,
};
const lifetime = 8 * 60 * 60 * 1000;

function inspection([project, , base, library, from, to]) {
  const root = { project, commit: base };
  const revision = (commit) => ({ project: library, commit });
  const summary = (commit) => ({
    revisions: [root, revision(commit)],
    documents: 2,
    clean: true,
    diagnostics: 0,
    errors: 0,
    warnings: 0,
    references: 0,
  });
  return {
    impact: structuredClone(impact),
    report: {
      current: summary(from),
      candidate: summary(to),
      preview: {
        from: revision(from),
        to: revision(to),
        root: { kind: 'simulation', base: root },
        direct: [project],
        indirect: [],
        files: [
          {
            project: library,
            changed: ['generated.sysml'],
            added: [],
            removed: [],
          },
        ],
      },
    },
  };
}

function mockReader(t, state) {
  const root = '/projects/' + project;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    state.calls.push({
      method: init.method,
      origin: url.origin,
      path: url.pathname,
    });
    if (url.pathname === root + '/branches/' + branch)
      return Response.json({
        ...ref(branch),
        '@type': 'Branch',
        head: ref(state.head),
        owningProject: ref(project),
      });
    const [, path, owner, kind, id, leaf] = url.pathname.split('/');
    const revision = state.revisions.get(id);
    if (
      path !== 'projects' ||
      owner !== project ||
      kind !== 'commits' ||
      !revision
    )
      return new Response('missing', { status: 404 });
    if (!leaf)
      return Response.json({
        ...ref(id),
        '@type': 'Commit',
        owningProject: ref(project),
        previousCommit: ref(revision.parent),
        ...revision.metadata,
      });
    if (leaf !== 'elements') return new Response('missing', { status: 404 });
    if (init.headers.Accept === 'text/plain')
      return new Response('package ' + revision.name + ' {}');
    state.duringRead?.();
    return Response.json([
      { ...ref(packageId), '@type': 'Package', name: revision.name },
      ...revision.pins,
    ]);
  });
  t.after(() => {
    for (const call of state.calls) {
      assert.equal(call.method, 'GET');
      assert.equal(call.origin, 'http://127.0.0.1:8123');
      assert.ok(call.path.startsWith(root + '/'));
    }
  });
}

function lab(t) {
  const s = {
    calls: [],
    checks: [],
    now: 0,
    head: base,
    revisions: new Map([[base, { pins: [pin()], name: 'Garden' }]]),
  };
  mockReader(t, s);
  const config = {
    pinTarget: scope,
    endpoint: 'http://127.0.0.1:8123',
    token: 'fixture-only',
  };
  const act = libraryProposals(
    config,
    async (ids) => {
      s.checks.push(ids);
      const result = inspection(ids);
      await s.duringCheck?.(result);
      return result;
    },
    () => s.now,
  );
  const call = (action, body, signal = new AbortController().signal) =>
    act(action, body, signal);
  function advance(pins = [pin()]) {
    const id = randomUUID();
    s.revisions.set(id, {
      parent: s.head,
      pins,
      name: 'Garden' + s.revisions.size,
    });
    s.head = id;
    return id;
  }
  const offer = (extra = {}) =>
    call('propose', { ...change, base: s.head, ...extra });
  const rebase = (prior, extra = {}) =>
    call('rebase', {
      ...change,
      id: prior.id,
      previous: prior.base,
      base: s.head,
      ...extra,
    });
  const inbox = async () => (await call('proposals')).proposals;
  return { s, call, advance, offer, rebase, inbox };
}

test('proposals are local, idempotent and list only the current pins and safe impact', async (t) => {
  const { s, call, offer, inbox } = lab(t);
  assert.deepEqual(await call('state'), {
    ...scope,
    base,
    pins: [{ library, commit: from }],
  });
  const first = await offer();
  assert.deepEqual(first, {
    ...change,
    id: first.id,
    ...inspection(Object.values(change)),
  });
  first.impact.changed = 99;
  const second = await offer();
  assert.equal(first.id, second.id);
  const expected = [{ id: first.id, library, from, to, impact }];
  const listed = await inbox();
  assert.deepEqual(listed, expected);
  listed[0].impact.current.views = 42;
  assert.deepEqual(await inbox(), expected);
  assert.deepEqual(s.checks, [Object.values(change), Object.values(change)]);
  s.duringCheck = (result) =>
    Object.assign(result.impact, { unchanged: 1, changed: 0 });
  await assert.rejects(offer(), { status: 409 });
  assert.deepEqual(await inbox(), expected);
});

test('wrong scope, approval fields and invalid transfers fail before contacting Flexo', async (t) => {
  const { s, call, offer } = lab(t);
  for (const key of ['project', 'branch'])
    await assert.rejects(offer({ [key]: randomUUID() }), { status: 403 });
  for (const extra of [
    { ticket: randomUUID() },
    { confirm: true },
    { from: to },
    { library: project },
    { base: '../' },
  ])
    await assert.rejects(offer(extra), { status: 400 });
  await assert.rejects(call('confirm', change), { status: 400 });
  await assert.rejects(
    call('rebase', { ...change, id: randomUUID(), previous: base }),
    { status: 400 },
  );
  await assert.rejects(
    call('rebase', { ...change, id: randomUUID(), previous: randomUUID() }),
    { status: 409 },
  );
  assert.deepEqual(s.calls, []);
});

test('malformed, duplicate, self-referential or foreign pins cannot produce an offer', async (t) => {
  const { s, offer } = lab(t);
  for (const pins of [
    [{ ...pin(), extra: true }],
    [pin(), pin(from, randomUUID())],
    [{ ...pin(), usedProject: ref(project) }],
  ]) {
    s.revisions.get(base).pins = pins;
    await assert.rejects(offer(), { status: 422 });
  }
  s.revisions.get(base).pins = [pin()];
  await assert.rejects(offer({ library: randomUUID() }), { status: 409 });
  await assert.rejects(offer({ from: randomUUID() }), { status: 409 });
  assert.deepEqual(s.checks, []);
});

test('rebase rechecks the proposal at a new head after eight unrelated changes and uses a fresh ID', async (t) => {
  const { s, offer, advance, rebase, inbox } = lab(t);
  const first = await offer();
  for (let i = 0; i < 8; i++) advance();
  assert.deepEqual(await inbox(), []);
  await assert.rejects(offer({ base }), { status: 409 });
  for (const field of ['id', 'previous', 'library', 'from', 'to'])
    await assert.rejects(rebase(first, { [field]: randomUUID() }), {
      status: 409,
    });
  const next = await rebase(first);
  assert.notEqual(next.id, first.id);
  assert.equal(next.base, s.head);
  assert.deepEqual(s.checks, [
    Object.values(change),
    [project, branch, s.head, library, from, to],
  ]);
  assert.deepEqual(await inbox(), [{ id: next.id, library, from, to, impact }]);
  advance();
  await assert.rejects(rebase(first), { status: 409 });
  assert.equal(s.checks.length, 2);
});

test('rebase rejects replaced, removed or temporarily changed pins even after restoration', async (t) => {
  const { s, offer, advance, rebase, inbox } = lab(t);
  const first = await offer();
  for (const pins of [[pin(from, randomUUID())], [], [pin(to)]]) {
    s.head = base;
    advance(pins);
    await assert.rejects(rebase(first), { status: 409 });
    advance();
    await assert.rejects(rebase(first), { status: 409 });
    assert.deepEqual(await inbox(), []);
  }
  assert.equal(s.checks.length, 1);
});

test('cycles and mismatched commit identities are not an ancestry proof', async (t) => {
  const { s, offer, advance, rebase } = lab(t);
  const first = await offer();
  const id = advance();
  for (const metadata of [
    { previousCommit: ref(id) },
    { owningProject: ref(randomUUID()) },
    ref(randomUUID()),
    { previousCommit: null },
  ]) {
    s.revisions.get(id).metadata = metadata;
    await assert.rejects(rebase(first), { status: 409 });
  }
  assert.equal(s.checks.length, 1);
});

test('a head movement during inspection or listing cannot publish a stale result', async (t) => {
  const { s, offer, advance, call, inbox } = lab(t);
  s.duringCheck = () => advance();
  await assert.rejects(offer(), { status: 409 });
  s.head = base;
  assert.deepEqual(await inbox(), []);
  s.duringRead = () => advance();
  await assert.rejects(call('state'), { status: 409 });
  await assert.rejects(inbox(), { status: 409 });
});

test('expiry is not extended by a duplicate and is rechecked while transferring a proposal', async (t) => {
  const { s, offer, advance, rebase, inbox } = lab(t);
  const first = await offer();
  s.now = lifetime - 1;
  assert.equal((await offer()).id, first.id);
  advance();
  s.duringCheck = () => {
    s.now = lifetime;
  };
  await assert.rejects(rebase(first), { status: 409 });
  assert.deepEqual(await inbox(), []);
  s.head = base;
  assert.deepEqual(await inbox(), []);
  assert.notEqual((await offer()).id, first.id);
});

test('incomplete or unsafe view comparisons and inconsistent reports leave no proposal', async (t) => {
  const { s, offer, inbox } = lab(t);
  for (const extra of [
    { lost: 1 },
    { removed: 1 },
    { unverified: 1 },
    { candidate: { views: 2, unavailable: 1 } },
    { changed: 0 },
    { text: 'hidden' },
  ]) {
    s.duringCheck = (result) => Object.assign(result.impact, extra);
    await assert.rejects(offer(), { status: 422 });
  }
  s.duringCheck = ({ report }) =>
    Object.assign(report.candidate, {
      diagnostics: 1,
      clean: false,
      warnings: 1,
    });
  await assert.rejects(offer(), { status: 422 });
  s.duringCheck = ({ report }) => {
    report.preview.to.commit = randomUUID();
  };
  await assert.rejects(offer(), { status: 422 });
  assert.deepEqual(await inbox(), []);
});

test('the per-head limit preserves duplicates and eviction retires the oldest historical entry', async (t) => {
  const { offer, advance, rebase, inbox } = lab(t);
  const first = await offer();
  for (let head = 0; head < 4; head++) {
    if (head) advance();
    for (let i = head ? 0 : 1; i < 16; i++) await offer({ to: randomUUID() });
  }
  await assert.rejects(offer(), { status: 429 });
  const entries = await inbox();
  assert.equal(entries.length, 16);
  assert.equal((await offer({ to: entries[0].to })).id, entries[0].id);
  advance();
  await offer({ to: randomUUID() });
  await assert.rejects(rebase(first), { status: 409 });
});

test('two active checks bound concurrency and cancellation does not reserve a proposal', async (t) => {
  const { s, call, offer, inbox } = lab(t);
  const gate = Promise.withResolvers(),
    ready = Promise.withResolvers();
  s.duringCheck = () => {
    if (s.checks.length === 2) ready.resolve();
    return gate.promise;
  };
  const controller = new AbortController();
  const first = call('propose', change, controller.signal);
  const second = offer({ to: randomUUID() });
  await ready.promise;
  await assert.rejects(offer(), { status: 429 });
  controller.abort();
  gate.resolve();
  await assert.rejects(first, { status: 422 });
  const accepted = await second;
  assert.deepEqual(
    (await inbox()).map((item) => item.id),
    [accepted.id],
  );
});
