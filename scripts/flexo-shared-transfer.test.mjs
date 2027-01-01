import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawingSession } from './serve-drawing.mjs';

const project = 'garden',
  branch = 'main',
  target = { project, branch };
const before = {
  ...target,
  commit: 'start',
  text: 'generated start',
  editable: 'start',
  count: 3,
};
const version = (head) => ({ head, tag: 'private-' + head });
const invalid = { status: 409 };

async function fixture(t) {
  let current = before;
  const publish = t.mock.fn(async (plan) => {
    current = {
      ...current,
      commit: plan.text,
      text: 'generated ' + plan.text,
      editable: plan.text,
    };
    return current;
  });
  const inspect = t.mock.fn(async (original, plan, commit, base) => {
    assert.equal(original, before);
    assert.deepEqual(base, version(before.commit));
    assert.equal(current.commit, commit);
    return {
      next: current,
      version: version(commit),
      transfer: {
        kind: 'independent',
        text: current.editable + ' + ' + plan.text,
      },
    };
  });
  const verify = t.mock.fn(async ({ version: expected }) =>
    assert.deepEqual(expected, version(current.commit)),
  );
  const adopt = t.mock.fn(() =>
    assert.fail('never replace a shared checkpoint during draft transfer'),
  );
  const session = drawingSession(
    before,
    publish,
    async (_, text) => ({ text }),
    {
      version: () => version(current.commit),
      inspect,
      verifyCurrent: verify,
      adopt,
    },
  );
  const review = (text) =>
    session.review({ ...target, commit: current.commit, text });
  const approve = ({ ticket }) => session.confirm({ ticket });
  const one = await review('one'),
    two = await review('two');
  await approve(await review('server'));
  const check = ({ ticket }) =>
    session.checkTransfer({
      ...target,
      ticket,
      base: 'start',
      commit: current.commit,
    });
  const accept = ({ ticket }) => session.acceptTransfer({ ...target, ticket });
  return {
    session,
    one,
    two,
    approve,
    review,
    check,
    accept,
    publish,
    verify,
    inspect,
    adopt,
    current: () => current,
  };
}

test('a stale shared review can stage an independent transfer without mutating the checkpoint or other tickets', async (t) => {
  const {
    session,
    one,
    two,
    approve,
    review,
    check,
    accept,
    publish,
    verify,
    inspect,
    adopt,
    current,
  } = await fixture(t);
  await assert.rejects(check(one), invalid);
  await assert.rejects(approve(one), { status: 412 });
  await assert.rejects(approve(two), { status: 412 });
  const concurrent = await review('third');
  const a = await check(one),
    b = await check(two);
  assert.equal(a.notation, current().editable);
  assert.equal(a.text, current().editable);
  assert.equal(a.local, 'one');
  assert.equal(a.transfer.text, 'server + one');
  assert.equal(b.transfer.text, 'server + two');
  assert.equal(inspect.mock.callCount(), 2);
  assert.ok(!JSON.stringify(a).includes('private'));
  assert.notEqual(a.ticket, b.ticket);
  await assert.rejects(accept(one), invalid);
  assert.equal((await accept(a)).commit, current().commit);
  await assert.rejects(accept(a), invalid);
  await assert.rejects(check(one), invalid);
  assert.equal((await accept(b)).commit, current().commit);
  assert.equal(verify.mock.callCount(), 2);
  assert.equal(adopt.mock.callCount(), 0);
  assert.equal(publish.mock.callCount(), 1);
  assert.equal(session.editableSource(current()), 'server');
  assert.deepEqual(await approve(concurrent), { commit: 'third' });
  assert.equal(publish.mock.callCount(), 2);
});

test('a new head invalidates the shared acceptance without losing the original local edit', async (t) => {
  const { one, approve, review, check, accept, publish, adopt } =
    await fixture(t);
  await assert.rejects(approve(one), { status: 412 });
  const proposal = await check(one);
  await approve(await review('third'));
  await assert.rejects(accept(proposal), invalid);
  const refreshed = await check(one);
  assert.equal(refreshed.local, 'one');
  assert.equal(refreshed.commit, 'third');
  assert.equal((await accept(refreshed)).commit, 'third');
  assert.equal(publish.mock.callCount(), 2);
  assert.equal(adopt.mock.callCount(), 0);
});

test('a concurrent save during shared verification never activates the stale base', async (t) => {
  const {
    one,
    approve,
    review,
    check,
    accept,
    publish,
    adopt,
    verify,
    current,
  } = await fixture(t);
  await assert.rejects(approve(one), { status: 412 });
  const proposal = await check(one);
  const other = await review('third');
  verify.mock.mockImplementation(async () => {
    await approve(other);
  });
  await assert.rejects(accept(proposal), invalid);
  assert.equal(current().commit, 'third');
  assert.equal(publish.mock.callCount(), 2);
  assert.equal(adopt.mock.callCount(), 0);
});

test('transfer approval is scoped to the most recent valid comparison and current version', async (t) => {
  const { one, approve, check, accept, adopt, verify, publish } =
    await fixture(t);
  await assert.rejects(approve(one), { status: 412 });
  const old = await check(one);
  const latest = await check(one);
  await assert.rejects(accept(old), invalid);
  verify.mock.mockImplementation(async () => {
    throw new Error('version changed');
  });
  await assert.rejects(accept(latest), invalid);
  await assert.rejects(accept(latest), invalid);
  assert.equal(verify.mock.callCount(), 1);
  assert.equal(adopt.mock.callCount(), 0);
  assert.equal(publish.mock.callCount(), 1);
});

test('discarded shared reviews cannot revive an earlier comparison', async (t) => {
  const { one, approve, review, check, accept, adopt, publish } =
    await fixture(t);
  await assert.rejects(approve(one), { status: 412 });
  const prepared = await check(one);
  for (let i = 0; i < 16; i++) await review('valid-' + i);
  await assert.rejects(accept(prepared), invalid);
  await assert.rejects(check(one), invalid);
  assert.equal(adopt.mock.callCount(), 0);
  assert.equal(publish.mock.callCount(), 1);
});
