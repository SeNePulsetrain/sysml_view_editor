import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { structureChange } from '../src/lib/workbench/entry/drawing-source.ts';
import { BranchBusyError, DrawingError } from './flexo-errors.mjs';
import { modelLedger } from './flexo-model-ledger.mjs';
import { reviewServer, reviewClient } from './serve-flexo-model-team.mjs';
import { drawingSession } from './serve-drawing.mjs';

const project = randomUUID(),
  branch = randomUUID(),
  base = randomUUID(),
  element = randomUUID();
const actor = { name: 'alice', role: 'author' },
  bob = { name: 'bob', role: 'reviewer' },
  peer = { name: 'casey', role: 'reviewer' };
const operation = {
  base,
  owner: 'Plot',
  kind: 'value',
  name: 'width',
  value: '10',
};
const text =
  'package Garden {\n    part def Plot {\n        attribute width = 8;\n    }\n}\n';
const signal = AbortSignal.timeout(120000);
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'model-review-'));
  const data = {
    head: { project, branch, commit: base, text },
    writes: 0,
    time: 1000,
    element,
  };
  const changes = [];
  const drawing = drawingSession(
    data.head,
    async (plan) => {
      data.writes++;
      const commit = randomUUID();
      changes.unshift({
        parent: base,
        commit,
        element,
        before: text,
        after: plan.text,
      });
      data.head = { project, branch, commit, text: plan.text };
      if (data.drop) throw new Error('dropped');
      return { ...data.head, editable: plan.text };
    },
    async (before, after) => ({
      ...structureChange(before.text, after),
      element: data.element,
      text: after,
    }),
    {
      history: () => ({ changes }),
      verifyReversal: async () => {
        if (data.expire) data.time += 300000;
      },
    },
  );
  const options = {
    database: join(dir, 'model.sqlite'),
    scope: 'local',
    drawing,
    snapshot: async () => data.head,
    now: () => data.time,
  };
  function restart() {
    data.book?.close();
    data.book = modelLedger(options);
  }
  restart();
  t.after(async () => {
    data.book.close();
    await rm(dir, { recursive: true, force: true });
  });
  const call = (account, name, args = {}) =>
    data.book.call(account, name, args, signal);
  async function proposed() {
    const { id } = await call(actor, 'propose_model_change', operation);
    const { proof } = await call(bob, 'get_model_change', { id });
    return { id, proof, base, confirm: true };
  }
  async function approved() {
    const pending = await proposed();
    const { decision, id } = await call(bob, 'approve_model_change', pending);
    return { id, base, decision, confirm: true };
  }
  return { restart, data, options, call, proposed, approved };
}
test('distinct accounts review after restart, preserve a decision, then save at most once', async (t) => {
  const { call, data, restart, proposed } = await fixture(t);
  const args = await proposed();
  restart();
  await assert.rejects(call(actor, 'approve_model_change', args));
  const approved = await call(bob, 'approve_model_change', args);
  assert.equal(approved.state, 'approved');
  restart();
  const { id, decision } = approved;
  assert.equal(
    (await call(bob, 'get_model_change', { id })).decision,
    decision,
  );
  for (const account of [actor, peer])
    assert.equal(
      (await call(account, 'get_model_change', { id })).decision,
      undefined,
    );
  const body = { id, base, decision, confirm: true };
  await assert.rejects(call(peer, 'publish_model_change', body));
  await assert.rejects(
    call(bob, 'publish_model_change', { ...body, confirm: false }),
  );
  assert.equal(data.writes, 0);
  const attempts = await Promise.allSettled([
    call(bob, 'publish_model_change', body),
    call(bob, 'publish_model_change', body),
  ]);
  assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1);
  restart();
  const item = await call(actor, 'get_model_change', { id });
  assert.equal(item.saved, data.head.commit);
  assert.equal(item.state, 'saved');
  await assert.rejects(call(bob, 'publish_model_change', body));
  assert.equal(data.writes, 1);
  const { events } = await call(actor, 'model_events');
  assert.deepEqual(
    events.map((e) => [e.action, e.actor]),
    [
      ['saved', 'bob'],
      ['sending', 'bob'],
      ['approved', 'bob'],
      ['proposed', 'alice'],
    ],
  );
  assert.equal(
    (await call(actor, 'model_events', { before: 2 })).events.length,
    1,
  );
});

test('a proof is bound to the reviewed proposal and reviewer, even for identical deltas', async (t) => {
  const { call, data, proposed } = await fixture(t);
  const first = await proposed(),
    second = await proposed();
  await assert.rejects(
    call(bob, 'approve_model_change', { ...second, proof: first.proof }),
  );
  await assert.rejects(call(peer, 'approve_model_change', first));
  data.element = randomUUID();
  await assert.rejects(call(bob, 'approve_model_change', first));
  assert.equal(data.writes, 0);
});
test('revocation survives restart and cannot be performed by a different reviewer', async (t) => {
  const { call, data, restart, approved } = await fixture(t);
  const body = await approved();
  const revoke = { id: body.id, base, confirm: true };
  await assert.rejects(call(peer, 'decline_model_change', revoke));
  await call(bob, 'decline_model_change', revoke);
  restart();
  await assert.rejects(call(bob, 'publish_model_change', body));
  assert.equal(data.writes, 0);
});
test('expiry during final verification, a stale head and cross-branch reuse fail closed', async (t) => {
  const { call, data, approved, options } = await fixture(t);
  const body = await approved();
  assert.throws(() => modelLedger({ ...options, scope: 'elsewhere' }));
  data.expire = true;
  await assert.rejects(call(bob, 'publish_model_change', body));
  data.expire = false;
  const next = await approved();
  data.head = { ...data.head, commit: randomUUID() };
  await assert.rejects(call(bob, 'publish_model_change', next));
  assert.equal(data.writes, 0);
});
test('a missing receipt blocks another write across process restart', async (t) => {
  const { call, data, approved, restart } = await fixture(t);
  const body = await approved();
  data.drop = true;
  await assert.rejects(call(bob, 'publish_model_change', body));
  restart();
  assert.equal(
    (await call(actor, 'get_model_change', { id: body.id })).state,
    'unknown',
  );
  await assert.rejects(call(bob, 'publish_model_change', body));
  assert.equal(data.writes, 1);
});
test('review HTTP checks the account independently of MCP capabilities', async (t) => {
  const { data } = await fixture(t);
  const secrets = [actor, bob].map(() => randomBytes(32).toString('base64url'));
  const users = [actor, bob].map((a, i) => ({
    ...a,
    digest: createHash('sha256').update(secrets[i]).digest('hex'),
  }));
  const server = reviewServer(users, data.book);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address();
    const author = reviewClient(port, 'author', 'alice:' + secrets[0]);
    const forged = reviewClient(port, 'reviewer', 'alice:' + secrets[0]);
    assert.equal(
      author.accepts('propose_model_change', { ...operation, confirm: true }),
      false,
    );
    assert.equal(
      author.accepts('propose_model_change', {
        ...operation,
        kind: 'addition',
      }),
      false,
    );
    const { id } = await author.invoke(
      'propose_model_change',
      operation,
      signal,
    );
    await assert.rejects(
      forged.invoke(
        'decline_model_change',
        { id, base, confirm: true },
        signal,
      ),
    );
    const res = await fetch('http://127.0.0.1:' + port + '/model', {
      method: 'POST',
    });
    assert.equal(res.status, 403);
    assert.equal(data.writes, 0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
test('only an explicit refusal of the send releases the branch for a new proposal', async (t) => {
  for (const error of [new BranchBusyError(), new DrawingError(412, 'stale')]) {
    const { call, options, restart, approved, proposed } = await fixture(t);
    const args = await approved();
    options.drawing.confirm = async () => {
      throw error;
    };
    await assert.rejects(call(bob, 'publish_model_change', args));
    restart();
    assert.equal(
      (await call(actor, 'get_model_change', { id: args.id })).state,
      'refused',
    );
    await assert.rejects(call(bob, 'publish_model_change', args));
    assert.notEqual((await proposed()).id, args.id);
  }
});
test('a late conflict after the write cannot prove refusal', async (t) => {
  const { call, data, options, approved, restart } = await fixture(t);
  const args = await approved();
  options.drawing.history = async () => {
    throw new DrawingError(412, 'late');
  };
  await assert.rejects(call(bob, 'publish_model_change', args));
  restart();
  assert.equal(
    (await call(actor, 'get_model_change', { id: args.id })).state,
    'unknown',
  );
  assert.equal(data.writes, 1);
});
test('a former reviewer cannot read the grant after a role change', async (t) => {
  const { call, approved, restart } = await fixture(t);
  const { id } = await approved();
  restart();
  const demoted = { name: bob.name, role: 'author' };
  assert.equal(
    (await call(demoted, 'get_model_change', { id })).decision,
    undefined,
  );
});
test('publishing never rewrites older review events', async (t) => {
  const { call, approved } = await fixture(t);
  const args = await approved();
  const before = await call(bob, 'model_events');
  const saved = await call(bob, 'publish_model_change', args);
  const { events } = await call(bob, 'model_events');
  assert.deepEqual(events.slice(2), before.events);
  assert.equal(events[0].saved, saved.saved);
  assert.equal(events[1].saved, null);
});
