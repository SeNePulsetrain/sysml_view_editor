import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawingSession, checkedResponse } from './serve-drawing.mjs';

const project = 'p',
  branch = 'b',
  base = 'first',
  commit = 'second';
const before = {
  project,
  branch,
  commit: base,
  text: 'base',
  editable: 'base',
  count: 3,
};
const input = { project, branch, commit: base, text: 'local' };
const next = { ...before, commit, text: 'notation', editable: 'remote' };
const transfer = { kind: 'independent', text: 'merged' };
const invalid = { status: 409 };

async function rejected(t, options = {}) {
  const publish = t.mock.fn(async (plan, prev) => {
    if (prev === before) {
      if (options.lost) throw new Error('lost');
      checkedResponse(
        new Response(null, { status: options.status ?? 412 }),
        true,
      );
    }
    return { ...prev, commit: 'third', editable: plan.text };
  });
  const inspect = t.mock.fn(
    options.inspect ??
      (async () => ({ next, transfer, version: { tag: 'private' } })),
  );
  const adopt = t.mock.fn(options.adopt ?? (async () => {}));
  const session = drawingSession(
    before,
    publish,
    async (_, text) => ({ text }),
    { inspect, adopt },
  );
  const first = await session.review(input);
  const stale = await session.review(input);
  const check = { project, branch, base, commit, ticket: first.ticket };
  await assert.rejects(session.checkTransfer(check), invalid);
  await assert.rejects(session.confirm({ ticket: first.ticket }), {
    status: options.lost ? 502 : (options.status ?? 412),
  });
  return { session, check, first, stale, publish, inspect, adopt };
}

for (const status of [409, 412])
  test(
    'a ' +
      status +
      ' permits a verified local transfer but only a new review can publish it',
    async (t) => {
      const { session, check, first, stale, publish, inspect, adopt } =
        await rejected(t, { status });
      const result = await session.checkTransfer(check);
      assert.deepEqual(result, {
        project,
        branch,
        base,
        commit,
        ticket: result.ticket,
        notation: 'notation',
        local: 'local',
        text: 'remote',
        transfer,
      });
      assert.notEqual(result.ticket, first.ticket);
      assert.equal(inspect.mock.callCount(), 1);
      assert.equal(adopt.mock.callCount(), 0);
      assert.equal(publish.mock.callCount(), 1);
      const approval = { project, branch, ticket: result.ticket };
      await assert.rejects(
        session.acceptTransfer({ ...approval, commit: 'other' }),
        invalid,
      );
      await assert.rejects(
        session.acceptTransfer({ ...approval, ticket: first.ticket }),
        invalid,
      );
      assert.equal(adopt.mock.callCount(), 0);
      assert.deepEqual(await session.acceptTransfer(approval), {
        ...approval,
        commit,
      });
      assert.equal(adopt.mock.callCount(), 1);
      assert.equal(publish.mock.callCount(), 1);
      assert.equal(session.editableSource(next), next.editable);
      await assert.rejects(session.acceptTransfer(approval), invalid);
      await assert.rejects(session.confirm({ ticket: stale.ticket }), invalid);
      await assert.rejects(session.review(input), { status: 412 });
      const fresh = await session.review({
        ...input,
        commit,
        text: transfer.text,
      });
      assert.equal(publish.mock.callCount(), 1);
      assert.deepEqual(await session.confirm({ ticket: fresh.ticket }), {
        commit: 'third',
      });
      assert.equal(publish.mock.calls[1].arguments[1], next);
    },
  );

test('rejects unknown outcomes, stale tickets, payloads and unrelated selections', async (t) => {
  const lost = await rejected(t, { lost: true });
  await assert.rejects(lost.session.checkTransfer(lost.check), invalid);
  assert.equal(lost.inspect.mock.callCount(), 0);
  const { session, check, inspect, stale } = await rejected(t);
  for (const patch of [
    { ticket: stale.ticket },
    { project: 'other' },
    { branch: 'other' },
    { base: 'other' },
    { commit: base },
    { text: 'change' },
    { commit: undefined },
  ]) {
    await assert.rejects(
      session.checkTransfer({ ...check, ...patch }),
      invalid,
    );
  }
  assert.equal(inspect.mock.callCount(), 0);
});

test('expired or replaced transfer reviews cannot change the checkpoint', async (t) => {
  const { session, check, adopt } = await rejected(t);
  const old = await session.checkTransfer(check);
  const current = await session.checkTransfer(check);
  await assert.rejects(
    session.acceptTransfer({ project, branch, ticket: old.ticket }),
    invalid,
  );
  const future = Date.now() + 300001;
  t.mock.method(Date, 'now', () => future);
  await assert.rejects(
    session.acceptTransfer({ project, branch, ticket: current.ticket }),
    invalid,
  );
  assert.equal(adopt.mock.callCount(), 0);
});

test('an in-flight adoption is exclusive and failing it leaves the old save blocked', async (t) => {
  const gate = Promise.withResolvers();
  const { session, check, publish, adopt } = await rejected(t, {
    adopt: () => gate.promise,
  });
  const { ticket } = await session.checkTransfer(check);
  const request = { ticket, project, branch };
  const pending = session.acceptTransfer(request);
  await assert.rejects(session.acceptTransfer(request), invalid);
  await assert.rejects(session.checkTransfer(check), invalid);
  await assert.rejects(session.review(input));
  gate.reject(new Error('private details'));
  await assert.rejects(
    pending,
    (e) => e.status === 409 && !e.message.includes('private'),
  );
  await assert.rejects(session.acceptTransfer(request), invalid);
  assert.equal(adopt.mock.callCount(), 1);
  assert.equal(publish.mock.callCount(), 1);
  assert.equal(session.editableSource(before), undefined);
});

test('a different head or unverifiable projection cannot become the new base', async (t) => {
  for (const inspect of [
    async () => ({ next: { ...next, commit: 'other' } }),
    async () => {
      throw new Error('private');
    },
  ]) {
    const { session, check, adopt } = await rejected(t, { inspect });
    await assert.rejects(
      session.checkTransfer(check),
      (e) => e.status === 409 && !e.message.includes('private'),
    );
    assert.equal(adopt.mock.callCount(), 0);
  }
});
