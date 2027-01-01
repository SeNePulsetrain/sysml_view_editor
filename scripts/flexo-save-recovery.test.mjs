import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDrawing, writeOnce, checkedResponse } from './serve-drawing.mjs';
import { checkpoint, record, description } from './flexo-checkpoint.mjs';
import {
  verifySuccessor,
  recoverChange,
  verifyReceipt,
  receiptSuffix,
} from './flexo-save-recovery.mjs';

const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const text =
  'package Orchard {\n    part def Plot {\n        part apple : Tree;\n    }\n    part def Tree;\n}\n';
const target = { project: id(1), branch: id(2), name: 'Drawing-' + id(3) };
const version = { head: id(4), tag: '"strong"' };
const saved = record(
  target,
  { ...target, commit: id(4), editable: text, originalNames: ['apple'] },
  version,
  id(4),
  text,
);
const plan = {
  text: text.replace('apple', 'pear'),
  kind: 'rename',
  element: id(6),
  private: 'omitted',
};
const history = {
  '@id': id(5),
  '@type': 'Commit',
  owningProject: { '@id': id(1) },
  previousCommit: { '@id': id(4) },
};
async function fixture(t) {
  const sandbox = new URL('../sandbox/', import.meta.url);
  await mkdir(sandbox, { recursive: true });
  const path = await mkdtemp(new URL('save-recovery-', sandbox));
  t.after(() => rm(path, { recursive: true, force: true }));
  const directory = pathToFileURL(path + sep),
    journal = checkpoint(directory);
  await journal.save(saved);
  return { journal, directory };
}

test('stale head or tag stops before journaling and posting', async (t) => {
  const { journal } = await fixture(t);
  const writes = t.mock.fn();
  for (const observed of [
    { ...version, head: id(7) },
    { ...version, tag: '"another"' },
  ]) {
    const remote = { version: async () => observed, post: writes };
    await assert.rejects(writeOnce(remote, version, plan, journal, saved), {
      status: 412,
    });
    assert.equal(await journal.pendingChange(), undefined);
  }
  assert.equal(writes.mock.callCount(), 0);
  assert.deepEqual(await journal.load(), saved);
});

test('one writer wins after both pass preflight, and a late writer sends no POST', async () => {
  let head = version;
  let posts = 0;
  const remote = {
    version: async () => head,
    post: async (change, tag) => {
      posts++;
      assert.equal(tag, version.tag);
      if (tag !== head.tag)
        checkedResponse(new Response(null, { status: 412 }), true);
      head = { head: id(5), tag: '"winner"' };
      return head.head;
    },
  };
  const confirm = () =>
    writeOnce(remote, version, { change: { description: 'edit' } });
  const outcomes = await Promise.allSettled([confirm(), confirm()]);
  assert.equal(outcomes[0].value.head, id(5));
  assert.equal(outcomes[1].reason.status, 412);
  await assert.rejects(confirm(), { status: 412 });
  assert.equal(posts, 2);
  assert.equal(head.head, id(5));
});

test('only the matching save receipt allows recovery of an identical edit', async (t) => {
  const { journal } = await fixture(t);
  const change = { description: 'rename' };
  const remote = {
    version: async () => version,
    post: async (data, tag) => {
      const pending = await journal.pendingChange();
      assert.equal(tag, saved.tag);
      assert.equal(
        data.description,
        change.description + receiptSuffix(pending),
      );
      return history['@id'];
    },
  };
  const { pending } = await writeOnce(
    remote,
    version,
    { ...plan, change },
    journal,
    saved,
  );
  assert.equal(change.description, 'rename');
  const receipt = {
    ...history,
    description: 'rename' + receiptSuffix(pending),
  };
  verifyReceipt(receipt, pending);
  for (const description of [
    '',
    undefined,
    'rename' + receiptSuffix({ ...pending, attempt: id(9) }),
    receipt.description + ' extra',
  ]) {
    await assert.rejects(
      recoverChange(
        { journal },
        target,
        saved,
        { head: id(5), tag: '"next"' },
        { commit: id(5) },
        { ...history, description },
        pending,
      ),
      /Unverified save receipt/,
    );
  }
  assert.deepEqual(await journal.pendingChange(), pending);
  assert.deepEqual(await journal.load(), saved);
});

test('a rejected conditional POST clears its intent but a gateway failure retains it', async (t) => {
  const { journal } = await fixture(t);
  for (const status of [409, 412, 502]) {
    const remote = {
      version: async () => version,
      post: async () => checkedResponse(new Response(null, { status }), true),
    };
    await assert.rejects(
      writeOnce(
        remote,
        version,
        { ...plan, change: { description: 'edit' } },
        journal,
        saved,
      ),
    );
    assert.equal(Boolean(await journal.pendingChange()), status === 502);
    assert.deepEqual(await journal.load(), saved);
  }
});

test('a restart while the original save is still in flight retains its intent and blocks reopening', async (t) => {
  const { journal } = await fixture(t);
  const pending = await journal.beginChange(saved, plan);
  const root = 'http://127.0.0.1:8183/projects/' + saved.project;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method]);
    if (url === root)
      return Response.json({
        '@type': 'Project',
        '@id': saved.project,
        name: saved.name,
        description,
        defaultBranch: { '@id': saved.branch },
      });
    if (url === root + '/branches/' + saved.branch)
      return Response.json(
        {
          '@type': 'Branch',
          '@id': saved.branch,
          owningProject: { '@id': saved.project },
          head: { '@id': saved.commit },
        },
        {
          headers: { 'Flexo-Branch-Precondition': 'if-match', ETag: saved.tag },
        },
      );
    throw new Error('unexpected request');
  });
  const open = () =>
    createDrawing({
      journal,
      token: 'test',
      endpoint: 'http://127.0.0.1:8183',
      structure: true,
      imports: true,
      converter: {},
    });
  await assert.rejects(open());
  assert.deepEqual(await journal.pendingChange(), pending);
  assert.deepEqual(await journal.load(), saved);
  assert.deepEqual(calls, [
    [root, 'GET'],
    [root + '/branches/' + saved.branch, 'GET'],
  ]);
});

test('recovery requires the exact visible predecessor, project and successor', () => {
  const check = (patch) =>
    verifySuccessor({ ...history, ...patch }, target, id(5), id(4));
  check({});
  for (const bad of [
    { previousCommit: null },
    { previousCommit: { '@id': id(7) } },
    { '@id': id(4) },
    { owningProject: { '@id': id(8) } },
    { '@type': 'Tag' },
  ])
    assert.throws(() => check(bad));
});
test('records only the reviewed operation bound to the current branch version', async (t) => {
  const { journal, directory } = await fixture(t);
  await assert.rejects(journal.beginChange({ ...saved, tag: '"other"' }, plan));
  const pending = await journal.beginChange(saved, plan);
  assert.match(pending.attempt, /^[a-f0-9-]{36}$/);
  assert.deepEqual(pending, {
    version: 2,
    attempt: pending.attempt,
    project: id(1),
    branch: id(2),
    commit: id(4),
    tag: '"strong"',
    kind: 'rename',
    element: id(6),
    text: plan.text,
  });
  await assert.rejects(journal.beginChange(saved, plan), { code: 'EEXIST' });
  const reopened = checkpoint(directory);
  assert.deepEqual(await reopened.pendingChange(), pending);
  await assert.rejects(reopened.finishChange({ ...pending, commit: id(9) }));
  await reopened.finishChange(pending);
  assert.equal(await reopened.pendingChange(), undefined);
  assert.deepEqual(await reopened.load(), saved);
});
test('legacy pending files without a save ID stay available for manual inspection', async (t) => {
  const { journal, directory } = await fixture(t);
  const old = { ...(await journal.beginChange(saved, plan)), version: 1 };
  delete old.attempt;
  const file = new URL('pending-change.json', directory);
  await writeFile(file, JSON.stringify(old));
  await assert.rejects(journal.pendingChange());
  await assert.rejects(journal.beginChange(saved, plan), { code: 'EEXIST' });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), old);
  assert.deepEqual(await journal.load(), saved);
});

test('corrupt pending change stays blocked without replacing the saved checkpoint', async (t) => {
  const { journal, directory } = await fixture(t);
  const file = new URL('pending-change.json', directory);
  const pending = await journal.beginChange(saved, plan);
  const raw = await readFile(file, 'utf8');
  assert.ok(!raw.includes('omitted'));
  for (const patch of [
    { extra: 1 },
    { text: 'other' },
    { kind: 'delete' },
    { tag: '*' },
    { element: 'wrong' },
    { project: 'missing' },
    { version: 7 },
    { attempt: 'invalid' },
  ]) {
    await writeFile(file, JSON.stringify({ ...pending, ...patch }));
    await assert.rejects(journal.pendingChange());
    await assert.rejects(journal.finishChange(pending));
    assert.deepEqual(await journal.load(), saved);
  }
});
test('a different branch, base, version, or second intervening commit cannot be recovered', async (t) => {
  const { journal } = await fixture(t);
  const pending = await journal.beginChange(saved, plan);
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('unexpected remote request');
  });
  const attempt = (p, h = history) =>
    recoverChange(
      { journal },
      target,
      saved,
      { head: id(5), tag: '"next"' },
      { commit: id(5) },
      h,
      p,
    );
  for (const patch of [
    { commit: id(7) },
    { branch: id(7) },
    { project: id(7) },
    { tag: '"stale"' },
  ]) {
    await assert.rejects(attempt({ ...pending, ...patch }));
  }
  await assert.rejects(
    attempt(pending, { ...history, previousCommit: { '@id': id(7) } }),
  );
  assert.equal(requests.mock.callCount(), 0);
  assert.deepEqual(await journal.pendingChange(), pending);
  assert.deepEqual(await journal.load(), saved);
});

test('a local checkpoint transfer cannot bypass an outstanding server save', async (t) => {
  const { journal, directory } = await fixture(t);
  const other = checkpoint(directory);
  const pending = await journal.beginChange(saved, plan);
  const next = { ...saved, commit: id(5), tag: '"next"', editable: plan.text };
  await assert.rejects(other.save(next, saved), /pending change/);
  await assert.rejects(
    other.save(next, saved, { ...pending, attempt: id(11) }),
    /pending change/,
  );
  assert.deepEqual(await journal.load(), saved);
  assert.deepEqual(await journal.pendingChange(), pending);
  await journal.save(next, saved, pending);
  await journal.finishChange(pending);
  assert.deepEqual(await journal.load(), next);
});
test('competing adoption and save preparation cannot both win', async (t) => {
  const { journal, directory } = await fixture(t);
  const next = { ...saved, commit: id(5), tag: '"next"', editable: plan.text };
  const [start, transfer] = await Promise.allSettled([
    journal.beginChange(saved, plan),
    checkpoint(directory).save(next, saved),
  ]);
  assert.notEqual(start.status, transfer.status);
  assert.deepEqual(
    await journal.load(),
    transfer.status === 'fulfilled' ? next : saved,
  );
  assert.deepEqual(
    await journal.pendingChange(),
    start.status === 'fulfilled' ? start.value : undefined,
  );
});
