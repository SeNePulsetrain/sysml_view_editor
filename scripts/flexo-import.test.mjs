import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { importSession } from './flexo-import.mjs';
import { openLibrary } from './flexo-library.mjs';
import { verifyFirstCommit } from './serve-drawing.mjs';
import { checkpoint, record } from './flexo-checkpoint.mjs';

const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const text =
  'package Orchard {\n    part def Plot {\n        part apple : Tree;\n    }\n    part def Tree;\n}\n';
const draft = { alias: 'one', text };
const unavailable = { status: 409 };

async function fixture(t, overrides = {}) {
  const root = new URL('../sandbox/', import.meta.url);
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(new URL('model-import-', root));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const directory = pathToFileURL(dir + sep);
  const drawings = [];
  const calls = [];
  const inspect = async (input) => {
    calls.push('inspect');
    return { text: input, expected: { elements: Array(12).fill({}) } };
  };
  const open = async (journal, plan) => {
    calls.push('open');
    const target = { project: id(1), branch: id(2), name: 'Drawing-' + id(3) };
    await journal.save(
      record(
        target,
        {
          ...target,
          commit: id(4),
          editable: plan.text,
          originalNames: ['apple'],
        },
        { head: id(4), tag: '"strong"' },
        id(4),
        plan.text,
      ),
    );
    return target;
  };
  return {
    drawings,
    directory,
    calls,
    session: importSession({
      directory,
      drawings,
      inspect,
      open,
      ...overrides,
    }),
  };
}

test('explicit import mode may start with no drawings and no read-through', async (t) => {
  const { directory } = await fixture(t);
  const list = await openLibrary({
    directory,
    allowEmpty: true,
    original: { load: async () => undefined },
    open: () => assert.fail(),
  });
  assert.deepEqual(list, []);
});
test('review does not reserve anything, confirm binds an immutable model, alias and new target', async (t) => {
  const { session, drawings, calls, directory } = await fixture(t);
  const candidate = { ...draft };
  const { ticket, ...review } = await session.review(candidate);
  assert.deepEqual(review, { ...draft, count: 12 });
  candidate.alias = 'other';
  candidate.text = '';
  assert.deepEqual(await readdir(directory), []);
  assert.deepEqual(drawings, []);
  for (const extra of [
    { project: id(42) },
    { alias: 'other' },
    { text: '' },
    { branch: id(2) },
  ]) {
    await assert.rejects(session.confirm({ ticket, ...extra }), {
      status: 400,
    });
  }
  assert.deepEqual(calls, ['inspect']);
  const created = await session.confirm({ ticket });
  assert.deepEqual(created, {
    alias: 'one',
    project: id(1),
    branch: id(2),
    commit: id(4),
  });
  assert.equal(drawings.length, 1);
  assert.equal(drawings[0].name, draft.alias);
  await assert.rejects(session.confirm({ ticket }), unavailable);
  await assert.rejects(session.review(draft), unavailable);
  assert.deepEqual(calls, ['inspect', 'open']);
});
test('rejects unknown fields, unsupported source, paths and non-canonical input before conversion', async (t) => {
  const { session, calls } = await fixture(t);
  for (const body of [
    null,
    undefined,
    [],
    {},
    { ...draft, filename: 'test.sysml' },
    { ...draft, project: id(2) },
    { ...draft, token: 'value' },
    { ...draft, text: 4 },
  ]) {
    await assert.rejects(session.review(body), { status: 400 });
  }
  for (const alias of [
    'demo',
    '../../project',
    'name.with.dots',
    '/a',
    'alias\n',
    'Alias',
    '',
    null,
  ]) {
    await assert.rejects(session.review({ ...draft, alias }), { status: 400 });
  }
  for (const invalid of [
    'package A {}',
    text + '\n',
    text.replace('apple', '// apple'),
    text.replace('Tree;', 'Foreign::Tree;'),
    text.replaceAll('\n', '\r\n'),
  ]) {
    await assert.rejects(session.review({ ...draft, text: invalid }), {
      status: 422,
    });
  }
  assert.deepEqual(calls, []);
});
test('review requires both engines and hides engine diagnostics', async (t) => {
  const { session, directory } = await fixture(t, {
    inspect: async () => {
      throw new Error('confidential text');
    },
  });
  await assert.rejects(
    session.review(draft),
    (error) => error.status === 422 && !error.message.includes('confidential'),
  );
  assert.deepEqual(await readdir(directory), []);
});
test('a ticket is short-lived and cannot be reused after a gateway restart', async (t) => {
  const { session, calls } = await fixture(t);
  const { ticket } = await session.review(draft);
  const other = await fixture(t);
  await assert.rejects(other.session.confirm({ ticket }), unavailable);
  const future = Date.now() + 300001;
  t.mock.method(Date, 'now', () => future);
  await assert.rejects(session.confirm({ ticket }), unavailable);
  assert.deepEqual(calls, ['inspect']);
});
test('a second alias claim or reaching capacity between review and confirmation prevents a write', async (t) => {
  const { session, directory, calls } = await fixture(t);
  const first = await session.review(draft);
  const second = await session.review({ ...draft, alias: 'two' });
  await mkdir(new URL('one/', directory));
  await assert.rejects(session.confirm({ ticket: first.ticket }), unavailable);
  for (let i = 1; i < 8; i++)
    await mkdir(new URL('extra' + i + '/', directory));
  await assert.rejects(session.confirm({ ticket: second.ticket }), unavailable);
  await assert.rejects(
    session.review({ ...draft, alias: 'free' }),
    unavailable,
  );
  assert.deepEqual(calls, ['inspect', 'inspect']);
});
test('an in-flight creation excludes a second request, even with a different ticket', async (t) => {
  const started = Promise.withResolvers(),
    gate = Promise.withResolvers();
  let writes = 0;
  const { session, drawings } = await fixture(t, {
    open: async () => {
      writes++;
      started.resolve();
      await gate.promise;
      throw new Error('unacknowledged');
    },
  });
  const a = await session.review(draft),
    b = await session.review(draft);
  const flight = session.confirm({ ticket: a.ticket });
  await started.promise;
  await assert.rejects(session.confirm({ ticket: b.ticket }), { status: 503 });
  await assert.rejects(session.review(draft), { status: 503 });
  gate.resolve();
  await assert.rejects(
    flight,
    (error) =>
      error.status === 502 && !error.message.includes('unacknowledged'),
  );
  await assert.rejects(session.confirm({ ticket: a.ticket }), unavailable);
  await assert.rejects(session.confirm({ ticket: b.ticket }), unavailable);
  await assert.rejects(session.review(draft), unavailable);
  assert.deepEqual(drawings, []);
  assert.equal(writes, 1);
});
test('no receipt when the server session lacks a matching checkpoint', async (t) => {
  const { session, drawings } = await fixture(t, {
    open: async () => ({ project: id(1), branch: id(2) }),
  });
  const { ticket } = await session.review(draft);
  assert.equal(session.uncertainImport, false);
  await assert.rejects(session.confirm({ ticket }), { status: 502 });
  assert.equal(session.uncertainImport, true);
  assert.deepEqual(drawings, []);
});

test('only the first import accepts an explicit null parent from the hidden Flexo root', () => {
  const first = {
    '@id': id(4),
    '@type': 'Commit',
    owningProject: { '@id': id(1) },
    previousCommit: null,
  };
  const check = (patch) =>
    verifyFirstCommit({ ...first, ...patch }, id(1), id(4), id(3));
  check({});
  check({ previousCommit: { '@id': id(3) } });
  for (const patch of [
    { '@id': id(7) },
    { '@type': 'Project' },
    { owningProject: { '@id': id(9) } },
    { previousCommit: undefined },
    { previousCommit: {} },
    { previousCommit: { '@id': id(2) } },
  ])
    assert.throws(() => check(patch));
});
test('pending import is write-once and contains no credentials, then yields to the verified checkpoint', async (t) => {
  const { directory } = await fixture(t);
  const journal = checkpoint(directory);
  const target = {
    project: id(1),
    branch: id(2),
    name: 'Drawing-' + id(3),
    token: 'SECRET',
  };
  const root = { head: id(5), tag: '"empty"' };
  await journal.begin(target, root, text);
  await assert.rejects(journal.begin(target, root, text), { code: 'EEXIST' });
  const reopened = checkpoint(directory);
  assert.equal(await reopened.load(), undefined);
  assert.deepEqual(await reopened.pending(), {
    version: 1,
    name: target.name,
    project: id(1),
    branch: id(2),
    initial: id(5),
    tag: '"empty"',
    text,
  });
  const saved = record(
    target,
    { ...target, commit: id(4), editable: text, originalNames: ['apple'] },
    { head: id(4), tag: '"stored"' },
    id(4),
    text,
  );
  await reopened.save(saved);
  assert.equal(await journal.pending(), undefined);
  assert.deepEqual(await journal.load(), saved);
  await assert.rejects(journal.begin(target, root, text));
});
test('a failed recovery never calls the project creator and keeps the reserved alias', async (t) => {
  const { directory } = await fixture(t);
  await mkdir(new URL('broken/', directory));
  let attempts = 0,
    opens = 0;
  const library = {
    directory,
    allowEmpty: true,
    original: { load: async () => undefined },
    warn: () => {},
    open() {
      opens++;
      throw new Error('unexpected');
    },
    recover: async () => {
      attempts++;
      throw new Error('unverified');
    },
  };
  assert.deepEqual(await openLibrary(library), []);
  assert.equal(attempts, 1);
  assert.equal(opens, 0);
  assert.deepEqual(await readdir(directory), ['broken']);
});
