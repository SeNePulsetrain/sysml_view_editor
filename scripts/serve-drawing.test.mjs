import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkedResponse,
  drawingSession,
  launchDrawing,
} from './serve-drawing.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DrawingError } from './flexo-errors.mjs';

const before = {
  project: 'drawing',
  branch: 'main',
  commit: 'base',
  text: 'original',
};
const input = { ...before, text: 'new' };
const plan = {
  text: 'new',
  oldName: 'mark',
  newName: 'spot',
  element: 'id',
  change: { serverOnly: true },
};
const prepare = async () => plan;

test('binds a one-use review to a specific checkout and refuses extra fields', async () => {
  let calls = 0;
  const session = drawingSession(
    before,
    async (candidate) => {
      calls++;
      assert.equal(candidate, plan);
      return {
        ...before,
        commit: 'saved',
        text: 'annotated',
        editable: plan.text,
      };
    },
    prepare,
  );
  assert.equal(session.editableSource(before), before.text);
  assert.equal(session.editableSource(input), undefined);
  for (const key of ['project', 'branch', 'commit', 'extra']) {
    await assert.rejects(session.review({ ...input, [key]: 'other' }), {
      status: 412,
    });
  }
  const review = await session.review(input);
  assert.equal('change' in review, false);
  assert.equal('text' in review, false);
  assert.equal(calls, 0);
  const { ticket } = review;
  await assert.rejects(session.confirm({ ticket, change: {} }), {
    status: 409,
  });
  await assert.rejects(session.confirm({ ticket: 'other' }), { status: 409 });
  assert.deepEqual(await session.confirm({ ticket }), { commit: 'saved' });
  await assert.rejects(session.confirm({ ticket }), { status: 412 });
  assert.equal(session.editableSource(before), undefined);
  assert.equal(calls, 1);
});

test('rejects expired reviews without publishing', async (t) => {
  let calls = 0;
  const session = drawingSession(
    before,
    async () => {
      calls++;
    },
    prepare,
  );
  const { ticket } = await session.review(input);
  const future = Date.now() + 301000;
  t.mock.method(Date, 'now', () => future);
  await assert.rejects(session.confirm({ ticket }), { status: 409 });
  assert.equal(calls, 0);
});

test('one in-flight commit, no retry after a stale or unverified outcome', async () => {
  for (const error of [
    new DrawingError(412, 'conflict'),
    new Error('private response'),
  ]) {
    const expected = error instanceof DrawingError ? 412 : 502;
    const gate = Promise.withResolvers();
    let calls = 0;
    const session = drawingSession(
      before,
      async () => {
        calls++;
        return gate.promise;
      },
      prepare,
    );
    const a = await session.review(input),
      b = await session.review(input);
    const first = session.confirm({ ticket: a.ticket });
    await assert.rejects(session.confirm({ ticket: b.ticket }), {
      status: 409,
    });
    gate.reject(error);
    await assert.rejects(
      first,
      (e) => e.status === expected && !e.message.includes('private response'),
    );
    await assert.rejects(session.review(input), { status: expected });
    await assert.rejects(session.confirm({ ticket: b.ticket }), {
      status: expected,
    });
    assert.equal(session.editableSource(before), undefined);
    assert.equal(calls, 1);
  }
});

test('advances to the exact verified projection and rejects a late review of the old head', async () => {
  const gate = Promise.withResolvers();
  const committed = [];
  const session = drawingSession(
    before,
    async (p, base) => {
      committed.push([base.commit, p.text]);
      return {
        ...before,
        commit: 'saved-' + committed.length,
        text: 'annotated ' + p.text,
        editable: p.text,
      };
    },
    async (_, text) => (text === 'late' ? gate.promise : { ...plan, text }),
  );
  const late = session.review({ ...input, text: 'late' });
  const stale = await session.review(input);
  const { ticket } = await session.review(input);
  const saved = await session.confirm({ ticket });
  assert.deepEqual(saved, { commit: 'saved-1' });
  gate.resolve(plan);
  await assert.rejects(late, { status: 412 });
  await assert.rejects(session.confirm({ ticket: stale.ticket }), {
    status: 412,
  });
  await assert.rejects(session.review(input), { status: 412 });
  const snapshot = { ...before, ...saved, text: 'annotated new' };
  assert.equal(session.editableSource(snapshot), 'new');
  assert.equal(
    session.editableSource({ ...snapshot, text: 'tampered' }),
    undefined,
  );
  const again = await session.review({
    ...input,
    ...saved,
    text: 'changed again',
  });
  assert.deepEqual(await session.confirm({ ticket: again.ticket }), {
    commit: 'saved-2',
  });
  assert.deepEqual(committed, [
    ['base', 'new'],
    ['saved-1', 'changed again'],
  ]);
});

test('an inconsistent verification result holds the session closed', async () => {
  for (const patch of [
    { commit: before.commit },
    { branch: 'other' },
    { project: 'other' },
    { editable: 'wrong text' },
  ]) {
    const session = drawingSession(
      before,
      async () => ({ ...before, commit: 'saved', editable: 'new', ...patch }),
      prepare,
    );
    const { ticket } = await session.review(input);
    await assert.rejects(session.confirm({ ticket }), { status: 502 });
    await assert.rejects(session.review(input), { status: 502 });
  }
});

for (const rejection of [409, 412]) {
  test(`only a conditional POST rejection with ${rejection} is definitive`, async () => {
    for (const duringWrite of [true, false]) {
      const session = drawingSession(
        before,
        async () => {
          checkedResponse(
            new Response(null, { status: duringWrite ? rejection : 201 }),
            true,
          );
          checkedResponse(new Response(null, { status: rejection }), false);
        },
        prepare,
      );
      const { ticket } = await session.review(input);
      const status = duringWrite ? rejection : 502;
      await assert.rejects(session.confirm({ ticket }), { status });
      await assert.rejects(session.review(input), { status });
      await assert.rejects(session.confirm({ ticket }), { status });
      assert.equal(session.editableSource(before), undefined);
    }
  });
}

test('missing assets or an occupied port do not create a remote drawing', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'drawing-start-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = { token: 'dummy', endpoint: 'http://127.0.0.1:8183' };
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('unexpected request');
  });
  await assert.rejects(launchDrawing(config, 0, directory));
  await writeFile(join(directory, 'index.html'), '<html><head></head></html>');
  const busy = createServer().listen(0, '127.0.0.1');
  await once(busy, 'listening');
  t.after(() => busy.close());
  await assert.rejects(launchDrawing(config, busy.address().port, directory), {
    code: 'EADDRINUSE',
  });
  assert.equal(requests.mock.callCount(), 0);
});

test('invalid custom starts fail before reserving an alias or contacting Flexo', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'model-start-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'index.html'), '<html><head></head></html>');
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('unexpected remote request');
  });
  const converter = {
    compile: async () => Array(5).fill({}),
    print: async () => 'different',
  };
  const config = {
    token: 'dummy',
    endpoint: 'http://127.0.0.1:8183',
    library: { create: 'garden' },
    converter,
    structure: true,
    packageName: 'Garden',
    rootName: 'Plot',
  };
  for (const [patch, pattern] of [
    [{ rootName: undefined }, /Invalid model name/],
    [{ packageName: 'Drawing' }, /Reserved model name/],
    [{ library: undefined }, /explicit new structure/],
    [{ library: {} }, /explicit new structure/],
    [{ structure: false }, /explicit new structure/],
    [{ converter: { ...converter, compile: async () => [] } }, /0 !== 5/],
    [{}, /different/],
  ])
    await assert.rejects(
      launchDrawing({ ...config, ...patch }, 0, directory),
      pattern,
    );
  assert.equal(requests.mock.callCount(), 0);
});
