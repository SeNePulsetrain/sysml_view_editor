import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { BranchBusyError, DrawingError } from './flexo-errors.mjs';
import {
  PinOutcomeUnknown,
  preparePin,
  recoverPin,
} from './flexo-pin-commit.mjs';

const ids = Array.from({ length: 6 }, () => randomUUID());
const [project, branch, base, library, from, to] = ids;
const usage = randomUUID(),
  saved = randomUUID();
const endpoint = 'http://127.0.0.1:8123';
const tag = '"branch:1"';
const ref = (id) => ({ '@id': id });
const type = (name, id) => ({ '@type': name, ...ref(id) });
const pin = (commit) => ({
  ...type('ProjectUsage', usage),
  usedProject: ref(library),
  usedCommit: ref(commit),
});
const unchanged = { ...type('Package', randomUUID()), name: 'Garden' };
const source = 'package Garden {}';
const secret = 'private-test-content';

function branchReply(state, commit) {
  state.onGuard?.();
  return Response.json(
    {
      ...type('Branch', branch),
      owningProject: ref(project),
      head: ref(commit),
      referencedCommit: ref(commit),
      ...state.branch,
    },
    {
      headers: {
        'Flexo-Branch-Precondition': 'if-match',
        ETag: commit === saved ? '"branch:2"' : tag,
        ...state.headers,
      },
    },
  );
}

function receipt(state, init) {
  if (state.reject) return new Response(secret, { status: state.reject });
  if (state.lost) throw new Error(secret);
  state.onPost?.();
  return Response.json(
    {
      ...type('Commit', saved),
      owningProject: ref(project),
      description: JSON.parse(init.body).description,
      previousCommit: null,
      ...state.receipt,
    },
    { status: 201 },
  );
}

function fixture(t) {
  const controller = new AbortController();
  const options = { endpoint, token: secret, signal: controller.signal };
  const calls = [],
    posts = [];
  const state = { controller, options, calls, posts };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { origin, pathname, search } = new URL(url);
    calls.push({ origin, pathname, search, init });
    const after = posts.length > 0;
    const commit = after ? saved : base;
    if (init.method === 'POST') {
      posts.push({ pathname, search, ...init });
      return receipt(state, init);
    }
    const route = '/projects/' + project;
    if (pathname === route + '/branches/' + branch) {
      return branchReply(state, commit);
    }
    for (const [owner, id] of [
      [library, from],
      [library, to],
      [project, base],
      [project, saved],
    ]) {
      if (pathname !== '/projects/' + owner + '/commits/' + id) continue;
      if (id === saved && state.readbackStatus)
        return new Response(secret, { status: state.readbackStatus });
      const extra =
        id === saved
          ? {
              previousCommit: ref(base),
              description: JSON.parse(posts[0].body).description,
              ...state.info,
            }
          : state.original;
      return Response.json({
        ...type('Commit', id),
        owningProject: ref(owner),
        ...extra,
      });
    }
    if (after && pathname === route + '/commits/' + base + '/elements') {
      return init.headers.Accept === 'text/plain'
        ? new Response(source)
        : Response.json([unchanged, pin(from)]);
    }
    if (pathname === route + '/commits/' + commit + '/elements') {
      if (init.headers.Accept === 'text/plain')
        return new Response(after && state.text ? state.text : source);
      const elements = after
        ? (state.after ?? [pin(to), unchanged])
        : (state.before ?? [unchanged, pin(from)]);
      return Response.json(elements);
    }
    throw new Error('Unexpected request');
  });
  return state;
}

const refused = (status) => (error) =>
  error instanceof DrawingError &&
  error.status === status &&
  !error.message.includes(secret);

test('preparation reads only, then one guarded change keeps the usage ID and verifies the successor', async (t) => {
  const s = fixture(t);
  const planned = await preparePin(s.options, ids);
  assert.equal(planned.usage, usage);
  assert.equal(planned.tag, tag);
  assert.equal(s.posts.length, 0);
  s.onPost = () => s.controller.abort();
  assert.deepEqual(await planned.save(), { commit: saved });
  await assert.rejects(planned.save());
  assert.equal(s.posts.length, 1);
  const [post] = s.posts;
  assert.equal(post.pathname, '/projects/' + project + '/commits');
  assert.equal(post.search, '?branchId=' + branch);
  assert.equal(post.headers['If-Match'], tag);
  const { description, ...body } = JSON.parse(post.body);
  assert.ok(description.length > 0);
  assert.deepEqual(body, {
    '@type': 'Commit',
    change: [
      {
        '@type': 'DataVersion',
        identity: ref(usage),
        payload: {
          '@type': 'ProjectUsage',
          usedProject: ref(library),
          usedCommit: ref(to),
        },
      },
    ],
  });
  assert.ok(
    s.calls.every(
      (call) => call.origin === endpoint && call.init.redirect === 'error',
    ),
  );
  assert.ok(
    s.calls.every(
      (call) => call.init.headers.Authorization === 'Bearer ' + secret,
    ),
  );
  assert.ok(
    s.calls.some((call) => call.pathname.endsWith('/commits/' + saved)),
  );
  assert.equal(
    s.calls.filter((call) => call.pathname.endsWith('/branches/' + branch))
      .length,
    3,
  );
  assert.equal(post.signal.aborted, false);
});

test('reject invalid pin identities or a non-loopback configuration before any request', async (t) => {
  const s = fixture(t);
  for (const endpoint of [
    undefined,
    'https://example.invalid:8000',
    'http://127.0.0.1:8183/path',
    'http://127.0.0.1:0',
    'http://127.0.0.1',
  ]) {
    await assert.rejects(
      preparePin({ ...s.options, endpoint }, ids),
      refused(422),
    );
  }
  for (const input of [
    ids.slice(0, 5),
    [...ids, 'extra'],
    [project, branch, base, library, from, from],
    [project, branch, base, project, from, to],
    [project, branch, '../', library, from, to],
    ['AAAAAAAA-0000-4000-8000-000000000000', branch, base, library, from, to],
  ]) {
    await assert.rejects(preparePin(s.options, input), refused(422));
  }
  assert.equal(s.calls.length, 0);
});

test('unknown or ambiguous usage payloads cannot lose metadata', async (t) => {
  const s = fixture(t);
  for (const before of [
    [unchanged],
    [pin(to)],
    [pin(from), { ...pin(from), ...ref(randomUUID()) }],
    [{ ...pin(from), name: secret }],
    [{ ...pin(from), usedCommit: { ...ref(from), extra: true } }],
    [{ ...pin(from), usedProjectCommit: ref(from) }],
  ]) {
    s.before = before;
    await assert.rejects(preparePin(s.options, ids), refused(422));
  }
  assert.equal(s.posts.length, 0);
});

test('unsafe guards, foreign metadata or changed branch state never send a conditional POST', async (t) => {
  const s = fixture(t);
  for (const headers of [
    { ETag: 'W/"weak"' },
    { ETag: '"a", "b"' },
    { 'Flexo-Branch-Precondition': 'unsupported' },
  ]) {
    s.headers = headers;
    await assert.rejects(preparePin(s.options, ids), refused(422));
  }
  delete s.headers;
  s.original = { owningProject: ref(randomUUID()) };
  await assert.rejects(preparePin(s.options, ids), refused(422));
  delete s.original;
  const changed = await preparePin(s.options, ids);
  s.headers = { ETag: '"new"' };
  await assert.rejects(changed.save(), refused(412));
  const other = await preparePin(s.options, ids);
  s.branch = { head: ref(saved), referencedCommit: ref(saved) };
  await assert.rejects(other.save(), refused(412));
  delete s.branch;
  const cancelled = await preparePin(s.options, ids);
  s.controller.abort();
  await assert.rejects(cancelled.save(), refused(422));
  assert.equal(s.posts.length, 0);
});

test('a concurrent second confirmation cannot retarget or repeat the prepared write', async (t) => {
  const s = fixture(t);
  const target = [...ids];
  const pending = await preparePin(s.options, target);
  target[5] = randomUUID();
  s.options.endpoint = 'http://127.0.0.1:8124';
  const [first, second] = await Promise.allSettled([
    pending.save(),
    pending.save(),
  ]);
  assert.deepEqual(first, { status: 'fulfilled', value: { commit: saved } });
  assert.equal(second.status, 'rejected');
  assert.equal(s.posts.length, 1);
  assert.ok(s.calls.every((call) => call.origin === endpoint));
  assert.deepEqual(
    JSON.parse(s.posts[0].body).change[0].payload.usedCommit,
    ref(to),
  );
});

test('final preflight rejects changed identities, lost capability and cancellation before transmission', async (t) => {
  for (const drift of [
    { branch: { ...ref(randomUUID()) } },
    { branch: { owningProject: ref(randomUUID()) } },
    { branch: { referencedCommit: ref(randomUUID()) } },
    { headers: { 'Flexo-Branch-Precondition': 'unsupported' } },
    { headers: { ETag: 'W/"branch:1"' } },
    {
      onGuard() {
        this.controller.abort(new Error(secret));
      },
    },
  ]) {
    const s = fixture(t);
    const prepared = await preparePin(s.options, ids);
    Object.assign(s, drift);
    await assert.rejects(prepared.save(), refused(422));
    assert.equal(s.posts.length, 0);
  }
});

test('only the conditional write can prove a busy or stale refusal', async (t) => {
  const s = fixture(t);
  for (const status of [409, 412]) {
    const prepared = await preparePin(s.options, ids);
    s.reject = status;
    await assert.rejects(
      prepared.save(),
      status === 409 ? BranchBusyError : refused(412),
    );
    await assert.rejects(prepared.save());
    assert.equal(s.posts.length, 1);
    s.posts.length = 0;
  }
});

test('a lost success reply is recovered from the exact guarded successor, never by rewriting', async (t) => {
  for (const outcome of [{ lost: true }, { reject: 502 }]) {
    const s = fixture(t);
    const plan = await preparePin(s.options, ids);
    Object.assign(s, outcome);
    assert.deepEqual(await plan.save(), { commit: saved });
    await assert.rejects(plan.save());
    assert.equal(s.posts.length, 1);
    assert.ok(
      s.calls
        .slice(s.calls.findIndex(({ init }) => init.method === 'POST') + 1)
        .every(({ init }) => !init.method || init.method === 'GET'),
    );
  }
});

test('loss, ambiguous receipts and post-write drift have an uncertain outcome and never retry', async (t) => {
  for (const failure of [
    { lost: true, info: { description: 'another writer' } },
    { lost: true, info: { previousCommit: ref(randomUUID()) } },
    { lost: true, after: [pin(from), unchanged] },
    { lost: true, text: source + ' ' },
    { lost: true, readbackStatus: 404 },
    { lost: true, branch: { head: ref(base), referencedCommit: ref(base) } },
    { lost: true, headers: { ETag: tag } },
    { reject: 500, readbackStatus: 502 },
    { readbackStatus: 409 },
    { readbackStatus: 412 },
    { receipt: { owningProject: ref(randomUUID()) } },
    { receipt: ref(base) },
    { receipt: { previousCommit: ref(randomUUID()) } },
    { receipt: { description: 'foreign receipt' } },
    { info: { previousCommit: ref(randomUUID()) } },
    { info: { description: 'another writer' } },
    { text: source + ' ' },
    { after: [pin(from), unchanged] },
    { after: [pin(to)] },
    { after: [pin(to), unchanged, type('PartUsage', randomUUID())] },
    { after: [{ ...pin(to), usedProject: ref(randomUUID()) }, unchanged] },
    { after: [pin(to), { ...unchanged, name: secret }] },
    { after: [{ ...pin(to), ...ref(randomUUID()) }, unchanged] },
    {
      onPost() {
        this.headers = { ETag: tag };
      },
    },
    {
      onPost() {
        this.branch = { head: ref(base), referencedCommit: ref(base) };
      },
    },
  ]) {
    const s = fixture(t);
    const prepared = await preparePin(s.options, ids);
    Object.assign(s, failure);
    await assert.rejects(
      prepared.save(),
      (e) => e instanceof PinOutcomeUnknown && refused(502)(e),
    );
    await assert.rejects(prepared.save());
    assert.equal(s.posts.length, 1);
  }
});

test('restart recovery accepts only a matching marker, parent, exact element delta and tag change', async (t) => {
  const state = fixture(t);
  const marker = randomUUID();
  const plan = await preparePin(state.options, ids);
  await plan.save(marker);
  const evidence = { marker, usage, tag };
  const restore = (extra) =>
    recoverPin(state.options, ids, { ...evidence, ...extra });
  assert.deepEqual(await restore({}), { commit: saved });
  await assert.rejects(restore({ marker: randomUUID() }));
  await assert.rejects(restore({ tag: '"branch:2"' }));
  await assert.rejects(restore({ usage: randomUUID() }));
  state.info = { previousCommit: ref(randomUUID()) };
  await assert.rejects(restore({}));
  state.info = {};
  state.after = [pin(to)];
  await assert.rejects(restore({}));
  assert.equal(state.posts.length, 1);
});
