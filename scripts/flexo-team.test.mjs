import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { openTeam } from './flexo-team.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { createFlexoServer } from './serve-flexo.mjs';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { pinReviews } from './flexo-pin-review.mjs';

const project = randomUUID(),
  branch = randomUUID(),
  base = randomUUID(),
  library = randomUUID(),
  from = randomUUID(),
  to = randomUUID(),
  usage = randomUUID(),
  commit = randomUUID();
const change = { project, branch, base, library, from, to };
function analysis(pin) {
  return {
    revisions: [
      { project, commit: base },
      { project: library, commit: pin },
    ],
    documents: 2,
    clean: true,
    diagnostics: 0,
    errors: 0,
    warnings: 0,
    references: 0,
  };
}

function report() {
  return {
    current: analysis(from),
    candidate: analysis(to),
    preview: {
      from: { project: library, commit: from },
      to: { project: library, commit: to },
      root: { base: { project, commit: base }, kind: 'simulation' },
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
  };
}
function impact() {
  return {
    summary: {
      current: { views: 1, unavailable: 0 },
      candidate: { views: 1, unavailable: 0 },
      added: 0,
      removed: 0,
      changed: 1,
      lost: 0,
      recovered: 0,
      unchanged: 0,
      unverified: 0,
    },
    types: [{ name: 'Shapes::Triangle', status: 'added' }],
    usages: [],
    views: [{ view: 'Drawing::Overview', status: 'changed' }],
  };
}

const ids = Object.values(change);
const endpoint = 'http://127.0.0.1:8123';
const actor = (name, role) => ({ name, role });
const author = actor('alice', 'author');
const reviewer = actor('bob', 'reviewer');
const peer = actor('casey', 'reviewer');
const signal = new AbortController().signal;
const key = () => randomBytes(32).toString('base64url');
function user(person) {
  const secret = key();
  const digest = createHash('sha256').update(secret).digest('hex');
  return {
    account: { ...person, digest },
    authorization:
      'Basic ' + Buffer.from(person.name + ':' + secret).toString('base64'),
  };
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'team-'));
  const [a, b, c] = [author, reviewer, peer].map(user);
  const credentials = [a, b, c].map((x) => x.authorization);
  const database = join(dir, 'reviews.sqlite');
  const config = {
    database,
    users: [a, b, c].map((x) => x.account),
    project,
    branch,
    endpoint,
  };
  const state = {
    writes: 0,
    time: 1000,
    details: impact(),
    tag: 'version',
    save: () => ({ commit }),
  };
  function restart() {
    state.team?.close();
    const team = openTeam(config, () => state.time);
    state.team = team;
    state.run = pinReviews(
      { project, branch },
      {
        team,
        prepare: async () => ({
          tag: state.tag,
          usage,
          save: async () => {
            state.writes++;
            return state.save();
          },
        }),
        inspect: async () => ({ report: report(), details: state.details }),
      },
    );
  }
  restart();
  t.after(async () => {
    state.team.close();
    await rm(dir, { recursive: true, force: true });
  });
  const proposal = randomUUID();
  function add() {
    state.team.record(author, undefined, (entries) => {
      entries.set(proposal, {
        usage,
        impact: impact().summary,
        ids,
        expires: state.time + 1000000,
      });
      return proposal;
    });
  }
  const act = (action, ticket, person = reviewer) =>
    state.run(action, ticket ? { ...change, ticket } : change, signal, person);
  return {
    dir,
    proposal,
    config,
    credentials,
    database,
    state,
    restart,
    act,
    add,
  };
}
test('reopen each step, verify the same review and read a durable receipt without replay or persisted names', async (t) => {
  const { proposal, database, credentials, state, act, add, restart } =
    await fixture(t);
  await assert.rejects(act('review'), { status: 409 });
  add();
  restart();
  const { ticket, identity } = await act('review');
  assert.deepEqual(identity, { author: 'alice', proposal });
  restart();
  await assert.rejects(act('confirm', ticket, peer), { status: 409 });
  await assert.rejects(act('cancel', ticket, peer), { status: 409 });
  const receipt = await act('confirm', ticket);
  restart();
  assert.deepEqual(await act('status', ticket), receipt);
  assert.deepEqual(receipt, { ...change, usage, commit });
  await assert.rejects(act('confirm', ticket), { status: 409 });
  assert.equal(state.writes, 1);
  assert.deepEqual(
    state.team.history(reviewer).map((e) => [e.actor, e.action]),
    [
      ['alice', 'proposed'],
      ['bob', 'reviewed'],
      ['bob', 'requested'],
      ['bob', 'approved'],
      ['bob', 'saved'],
    ],
  );
  assert.equal(state.team.history(peer, 4)[0].related, commit);
  const bytes = await readFile(database);
  for (const name of ['Triangle', 'Overview', ticket, ...credentials])
    assert.ok(!bytes.includes(name));
  state.time += 300000;
  await assert.rejects(act('status', ticket), { status: 409 });
});

test('refuse foreign or incompatible persistence, bad accounts, reused secrets and self approval', async (t) => {
  const { config, credentials, state, add, act } = await fixture(t);
  const { team } = state;
  assert.deepEqual(team.login(credentials[0]), author);
  assert.equal(team.login(credentials[0].slice(0, -5)), undefined);
  assert.throws(() => openTeam({ ...config, branch: randomUUID() }));
  assert.throws(() =>
    openTeam({ ...config, endpoint: 'http://127.0.0.1:8089' }),
  );
  const [a, b] = config.users;
  for (const users of [
    [a],
    [b, b],
    [a, { ...b, digest: a.digest }],
    [a, { ...b, role: 'admin' }],
  ])
    assert.throws(() => openTeam({ ...config, users }));
  add();
  await assert.rejects(act('review', null, author), { status: 403 });
  await assert.rejects(act('review', null, actor('alice', 'reviewer')), {
    status: 409,
  });
  assert.throws(() => team.history(author), { status: 403 });
  assert.throws(() => team.record(peer, null, () => {}), { status: 403 });
  assert.equal(state.writes, 0);
});
test('stale reviews, explicit cancellation, expiry and changed projections survive restart', async (t) => {
  const { state, act, add, restart } = await fixture(t);
  add();
  const first = await act('review');
  await act('cancel', first.ticket);
  restart();
  await assert.rejects(act('confirm', first.ticket), { status: 409 });
  const second = await act('review');
  state.time += 300000;
  restart();
  await assert.rejects(act('confirm', second.ticket), { status: 409 });
  const third = await act('review');
  state.details.types[0].name = 'Different';
  await assert.rejects(act('confirm', third.ticket), { status: 409 });
  assert.equal(state.writes, 0);
});
test('an uncertain submission keeps the branch blocked across restarts', async (t) => {
  const { state, act, add, restart } = await fixture(t);
  add();
  const { ticket } = await act('review');
  state.save = () => {
    throw new Error('dropped');
  };
  await assert.rejects(act('confirm', ticket), { status: 502 });
  state.time += 320000;
  restart();
  await assert.rejects(act('review'), { status: 502 });
  assert.equal(state.team.history(peer).at(-1).action, 'unknown');
  assert.equal(state.writes, 1);
});
test('two gateways consuming one ticket cannot both start a write, including a restart during transmission', async (t) => {
  const { config, state, act, add, restart } = await fixture(t);
  add();
  const { ticket } = await act('review');
  const other = openTeam(config, () => state.time);
  try {
    const row = other.redeem(reviewer, ticket, ids, false);
    await assert.rejects(act('confirm', ticket), { status: 409 });
    other.begin(row, {
      usage,
      tag: state.tag,
      report: report(),
      details: state.details,
    });
  } finally {
    other.close();
  }
  restart();
  await assert.rejects(act('review'), { status: 502 });
  assert.equal(state.writes, 0);
});

test('the team server separates reviewer, proposal and unauthenticated requests', async (t) => {
  const {
    dir,
    state,
    credentials: [a, b],
  } = await fixture(t);
  const { mkdir } = await import('node:fs/promises');
  const web = join(dir, 'web');
  await mkdir(web);
  await writeFile(join(web, 'index.html'), '<html><head></head></html>');
  const server = await createFlexoServer(
    {
      team: state.team,
      projectUsage: true,
      pinTarget: { project, branch },
      token: 'synthetic',
      endpoint,
    },
    web,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = (path, authorization, write = false) =>
    fetch(origin + path, {
      method: write ? 'POST' : 'GET',
      headers: {
        origin,
        'X-Flexo-Client': 'editor',
        'Content-Type': 'application/json',
        ...(authorization ? { authorization } : {}),
      },
      body: write ? '{}' : undefined,
    });
  try {
    for (const path of [
      '/app',
      '/flexo-api/projects',
      '/flexo-api/library/audit',
    ]) {
      assert.equal((await get(path)).status, 401);
      assert.equal((await get(path, a)).status, 403);
      assert.equal((await get(path, b)).status, 200);
    }
    assert.match(await (await get('/app', b)).text(), /flexo-team/);
    for (const operation of [
      'review',
      'confirm',
      'cancel',
      'status',
      'propose',
      'rebase',
    ]) {
      const path = '/flexo-api/library/' + operation;
      const suggest = ['propose', 'rebase'].includes(operation);
      assert.equal((await get(path, suggest ? b : a, true)).status, 403);
      assert.equal((await get(path, suggest ? a : b, true)).status, 400);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a receipt recovered after process loss unblocks only the exact pending operation', async (t) => {
  const { state, act, add, restart } = await fixture(t);
  add();
  const { ticket } = await act('review');
  const row = state.team.redeem(reviewer, ticket, ids, false);
  const marker = state.team.begin(row, {
    usage,
    tag: state.tag,
    report: report(),
    details: state.details,
  });
  restart();
  assert.equal(
    await state.team.recover(() => {
      throw new Error('unverified');
    }),
    false,
  );
  await assert.rejects(act('review'), { status: 502 });
  assert.equal(
    await state.team.recover((input, binding) => {
      assert.deepEqual(input, ids);
      assert.deepEqual(
        [binding.usage, binding.tag, binding.marker],
        [usage, state.tag, marker],
      );
      return { commit };
    }),
    true,
  );
  restart();
  assert.equal((await act('status', ticket)).commit, commit);
  assert.equal(await state.team.recover(() => assert.fail()), true);
  assert.equal(state.team.history(peer, 0, true)[0].action, 'saved');
  assert.equal(state.team.history(peer, 2, true)[0].action, 'proposed');
  await assert.rejects(act('confirm', ticket), { status: 409 });
  assert.equal(state.writes, 0);
});
test('an approval cannot expire during a slow final comparison and still send', async (t) => {
  const { state, act, add } = await fixture(t);
  add();
  const { ticket } = await act('review');
  const row = state.team.redeem(reviewer, ticket, ids, false);
  state.time += 300000;
  assert.throws(
    () =>
      state.team.begin(row, {
        usage,
        tag: state.tag,
        report: report(),
        details: state.details,
      }),
    { status: 409 },
  );
  assert.equal(state.writes, 0);
  assert.ok((await act('review')).ticket);
});
