import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withCheckpointReview } from './flexo-checkpoint-review.mjs';

const project = 'p',
  branch = 'b',
  commit = 'c';
const next = {
  project,
  branch,
  commit,
  text: 'notation',
  editable: 'new source',
};
const previous = [
  { commit: 'a', text: 'checkpoint source' },
  { commit: 'b', text: 'intermediate' },
];
const invalid = { status: 409 };

function setup(t, action = async () => {}) {
  const review = t.mock.fn(async () => ({ ticket: 'save' }));
  const accept = t.mock.fn(async () => true);
  const adopt = t.mock.fn(action);
  const session = withCheckpointReview(
    {
      project,
      branch,
      editableSource: (s) => (s === next ? next.editable : undefined),
      review,
      acceptTransfer: accept,
    },
    previous,
    adopt,
  );
  const prepare = () => session.checkpointReview(next);
  const confirm = (ticket) =>
    session.acceptTransfer({ project, branch, ticket });
  return { session, prepare, confirm, adopt, review, accept };
}

test('older local checkpoints need an explicit, one-use decision before normal editing', async (t) => {
  const { session, prepare, confirm, adopt, review, accept } = setup(t);
  assert.equal(session.editableSource(next), undefined);
  await assert.rejects(session.review({}), invalid);
  const first = prepare();
  assert.deepEqual(first.previous, previous);
  assert.equal(first.text, next.editable);
  const check = prepare();
  await assert.rejects(confirm(first.ticket), invalid);
  for (const mismatch of [
    { project: 'other' },
    { branch: 'other' },
    { text: 'change' },
  ]) {
    await assert.rejects(
      session.acceptTransfer({
        project,
        branch,
        ticket: check.ticket,
        ...mismatch,
      }),
      invalid,
    );
  }
  assert.equal(review.mock.callCount(), 0);
  assert.equal(adopt.mock.callCount(), 0);
  assert.deepEqual(await confirm(check.ticket), {
    project,
    branch,
    commit,
    ticket: check.ticket,
  });
  assert.equal(adopt.mock.callCount(), 1);
  assert.equal(session.checkpointReview(next), undefined);
  assert.equal(session.editableSource(next), next.editable);
  assert.deepEqual(await session.review({}), { ticket: 'save' });
  await confirm('normal');
  assert.equal(accept.mock.callCount(), 1);
  assert.equal(adopt.mock.callCount(), 1);
});
test('expired, mismatched and stale updates cannot enable editing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 });
  const { session, prepare, confirm, adopt } = setup(t, async () => {
    throw new Error('private');
  });
  const old = prepare();
  t.mock.timers.tick(300000);
  await assert.rejects(confirm(old.ticket), invalid);
  assert.equal(adopt.mock.callCount(), 0);
  const fresh = prepare();
  assert.throws(
    () => session.checkpointReview({ ...next, commit: 'other' }),
    invalid,
  );
  await assert.rejects(confirm(fresh.ticket), invalid);
  assert.equal(adopt.mock.callCount(), 0);
  const valid = prepare();
  await assert.rejects(confirm(valid.ticket), invalid);
  await assert.rejects(confirm(valid.ticket), invalid);
  assert.equal(adopt.mock.callCount(), 1);
  assert.equal(session.editableSource(next), undefined);
  await assert.rejects(session.review({}), invalid);
});
test('a concurrent preview or approval cannot race an active checkpoint update', async (t) => {
  const held = Promise.withResolvers();
  const { session, prepare, confirm, adopt } = setup(t, () => held.promise);
  const { ticket } = prepare();
  const started = confirm(ticket);
  assert.throws(prepare, invalid);
  await assert.rejects(confirm(ticket), invalid);
  await assert.rejects(session.review({}), invalid);
  assert.equal(adopt.mock.callCount(), 1);
  held.resolve();
  await started;
  assert.equal(session.editableSource(next), next.editable);
});
