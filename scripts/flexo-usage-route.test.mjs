import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedChecks } from './flexo-usage-route.mjs';

function deferred() {
  const checks = [];
  const request = sharedChecks((pin, signal) => {
    const task = Promise.withResolvers();
    checks.push({ pin, signal, ...task });
    return task.promise;
  });
  return { checks, request };
}

test('two clients share only identical in-flight checks and the next request revalidates the head', async () => {
  const { request, checks } = deferred();
  const client = new AbortController();
  const a = request(['project', 'commit'], client.signal);
  const b = request(['project', 'commit'], new AbortController().signal);
  const c = request(['project', 'other'], new AbortController().signal);
  assert.equal(checks.length, 2);
  client.abort();
  await assert.rejects(a, { name: 'AbortError' });
  assert.equal(checks[0].signal.aborted, false);
  checks[0].resolve('first');
  checks[1].resolve('second');
  assert.deepEqual(await Promise.all([b, c]), ['first', 'second']);
  const fresh = request(['project', 'commit'], new AbortController().signal);
  assert.equal(checks.length, 3);
  checks[2].reject(new Error('stale'));
  await assert.rejects(fresh, /stale/);
});

test('one stalled client cannot start an unbounded number of checks', async () => {
  const { request, checks } = deferred();
  const client = new AbortController();
  const a = request(['a'], client.signal),
    b = request(['b'], client.signal);
  await assert.rejects(request(['c'], client.signal), /busy/);
  client.abort();
  await Promise.all(
    [a, b].map((p) => assert.rejects(p, { name: 'AbortError' })),
  );
  assert.ok(checks.every((c) => c.signal.aborted));
  for (const c of checks) c.reject(new Error('aborted'));
  await assert.rejects(request(['next'], client.signal), {
    name: 'AbortError',
  });
  assert.equal(checks.length, 2);
});

test('a late callback after every client leaves cannot satisfy a new check', async () => {
  const { request, checks } = deferred();
  const left = new AbortController();
  const a = request(['a'], left.signal);
  left.abort();
  const b = request(['a'], new AbortController().signal);
  checks[0].resolve('old');
  checks[1].resolve('new');
  await assert.rejects(a, { name: 'AbortError' });
  assert.equal(await b, 'new');
});
