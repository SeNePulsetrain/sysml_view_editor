import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { structureChange } from '../src/lib/workbench/entry/drawing-source.ts';
import {
  inverseSource,
  validateHistory,
} from '../src/lib/workbench/entry/flexo-history.ts';
import { drawingSession } from './serve-drawing.mjs';
import { historyReader } from './flexo-history.mjs';

const project = randomUUID();
const branch = randomUUID();
const seed = randomUUID();
const base = `package Orchard {
    part def Plot {
        part apple : Orchard::Tree;
        attribute width = 8;
    }
    part def Tree;
    part def Pot;
}
`;
const wider = base.replace('width = 8', 'width = 10');
const renamed = wider.replace('apple', 'maple');
const retyped = renamed.replace('Orchard::Tree', 'Orchard::Pot');

function step(before, after, parent = seed, element = randomUUID()) {
  const edit = structureChange(before, after);
  assert.ok(edit);
  return { ...edit, commit: randomUUID(), parent, element, before, after };
}

function response(...oldestFirst) {
  const changes = [];
  const last = oldestFirst.at(-1);
  const version = {
    project,
    branch,
    commit: last?.commit ?? seed,
    text: last?.after ?? base,
  };
  for (const item of oldestFirst.toReversed()) {
    const revertText = inverseSource(version.text, item, changes);
    changes.push({ ...item, revertText });
  }
  return { version, history: { ...version, more: false, changes } };
}

test('replay only the selected inverse on the head and keep later edits', () => {
  const first = step(base, wider);
  const second = step(wider, renamed, first.commit);
  const third = step(renamed, retyped, second.commit, second.element);
  const { version, history } = response(first, second, third);
  const [type, name, value] = validateHistory(history, version).changes;
  assert.equal(type.revertText, renamed);
  assert.equal(name.revertText, null);
  assert.equal(value.revertText, retyped.replace('width = 10', 'width = 8'));
  assert.equal(response(first, second).history.changes[0].revertText, wider);
  const added = step(
    retyped,
    retyped.replace(
      'width = 10;',
      'width = 10;\n        attribute height = 6;',
    ),
    third.commit,
  );
  assert.equal(
    response(first, second, third, added).history.changes[0].revertText,
    null,
  );
});

test('a later edit followed by a restoration still protects that member', () => {
  const first = step(base, wider);
  const second = step(wider, base, first.commit, first.element);
  const third = step(base, wider, second.commit, first.element);
  const { version, history } = response(first, second, third);
  const checked = validateHistory(history, version);
  assert.deepEqual(
    checked.changes.map((c) => c.revertText),
    [base, null, null],
  );
  history.changes[2].revertText = base;
  assert.throws(() => validateHistory(history, version), /Could not verify/);
});

test('reject a stale or malformed history, broken parent chain, or false delta', () => {
  const first = step(base, wider);
  const second = step(wider, renamed, first.commit);
  const { version, history } = response(first, second);
  const [newest, oldest] = history.changes;
  const created = '2027-01-01T10:15:12.123Z';
  newest.created = created;
  assert.equal(validateHistory(history, version).changes[0].created, created);
  for (const invalid of [
    { ...history, project: randomUUID() },
    { ...history, branch: randomUUID() },
    { ...history, commit: randomUUID() },
    { ...history, text: wider },
    { ...history, more: true },
    { ...history, changes: [oldest, newest] },
    { ...history, changes: Array(5).fill(oldest) },
    ...[
      { parent: second.commit.toUpperCase() },
      { element: 'invalid' },
      { created: 'not-a-time' },
      { newName: 'apple' },
      { newType: '9' },
      { kind: 'rename' },
      { owner: 'Elsewhere' },
      { after: renamed },
      { before: wider },
      { revertText: base },
      { extra: 'do not disclose' },
    ].map((patch) => ({
      ...history,
      changes: [newest, { ...oldest, ...patch }],
    })),
  ])
    assert.throws(() => validateHistory(invalid, version), {
      message: 'Could not verify history for this version. Reopen the branch.',
    });
});

test('a seed has no edits and requires a stable branch and checkpoint', async () => {
  const saved = {
    version: 2,
    seed,
    commit: seed,
    project,
    branch,
    editable: base,
    importText: base,
    tag: 'test',
  };
  const target = { version: async () => ({ head: seed, tag: 'test' }) };
  const journal = {
    load: async () => saved,
    pendingChange: async () => undefined,
  };
  const read = () =>
    historyReader({ journal }, target)(
      saved,
      { ...saved },
      new AbortController().signal,
    );
  assert.deepEqual(await read(), response().history);
  let checks = 0;
  target.version = async () => ({
    head: seed,
    tag: ++checks === 1 ? 'test' : 'stale',
  });
  await assert.rejects(read, { status: 409 });
  assert.equal(checks, 2);
  journal.pendingChange = async () => ({ attempt: randomUUID() });
  await assert.rejects(read, { status: 409 });
  assert.equal(checks, 2);
});

test('a concurrent save blocks new and in-flight history requests', async () => {
  const before = { project, branch, commit: seed, editable: base };
  const published = Promise.withResolvers();
  const inFlight = Promise.withResolvers();
  const session = drawingSession(
    before,
    async () => published.promise,
    async () => ({ text: wider }),
    { history: async () => inFlight.promise },
  );
  const signal = new AbortController().signal;
  const initial = session.history(signal);
  const { ticket } = await session.review({
    project,
    branch,
    commit: seed,
    text: wider,
  });
  const saving = session.confirm({ ticket });
  await assert.rejects(session.history(signal), { status: 409 });
  published.resolve({ ...before, commit: randomUUID(), editable: wider });
  await saving;
  inFlight.resolve({});
  await assert.rejects(initial, { status: 412 });
});

test('only consecutive pages can continue a history from its verified head', () => {
  const first = step(base, wider);
  const second = step(wider, renamed, first.commit);
  const third = step(renamed, retyped, second.commit, second.element);
  const fourth = step(retyped, renamed, third.commit, second.element);
  const fifth = step(renamed, wider, fourth.commit, second.element);
  const { version, history } = response(first, second, third, fourth, fifth);
  const recent = {
    ...history,
    changes: history.changes.slice(0, 4),
    more: true,
  };
  const older = { ...history, changes: history.changes.slice(4) };
  const prior = [validateHistory(recent, version)];
  const read = (page, previous = prior) =>
    validateHistory(page, version, previous);
  assert.equal(read(older).changes[0].revertText, base);
  for (const invalid of [
    { ...older, changes: [] },
    { ...older, more: true },
    { ...older, changes: [{ ...older.changes[0], parent: fifth.commit }] },
    { ...older, changes: [{ ...older.changes[0], commit: randomUUID() }] },
    { ...older, changes: [{ ...older.changes[0], revertText: renamed }] },
  ])
    assert.throws(() => read(invalid), /Could not verify/);
  for (const bad of [
    [],
    [recent, recent],
    [{ ...recent, more: false }],
    [{ ...recent, text: base }],
    [{ ...recent, changes: recent.changes.slice(1) }],
    Array(16).fill(recent),
  ])
    assert.throws(() => read(older, bad), /Could not verify/);
  const latest = step(wider, base, fifth.commit, first.element);
  const chain = response(first, second, third, fourth, fifth, latest);
  const previous = [
    {
      ...chain.history,
      changes: chain.history.changes.slice(0, 4),
      more: true,
    },
  ];
  const end = { ...chain.history, changes: chain.history.changes.slice(4) };
  assert.equal(
    validateHistory(end, chain.version, previous).changes.at(-1).revertText,
    null,
  );
  end.changes.at(-1).revertText = wider;
  assert.throws(
    () => validateHistory(end, chain.version, previous),
    /Could not verify/,
  );
});

test('cached revisions stay private, abortable, and bound to the current branch and checkpoint', async () => {
  const saved = {
    version: 2,
    seed,
    commit: seed,
    project,
    branch,
    editable: base,
    importText: base,
    tag: 'test',
  };
  const head = { ...saved };
  let checked = 0;
  const target = {
    version: async () => {
      checked++;
      return { head: seed, tag: 'test' };
    },
  };
  const journal = {
    load: async () => saved,
    pendingChange: async () => undefined,
  };
  const read = historyReader({ journal }, target);
  const signal = new AbortController().signal;
  const result = await read(saved, head, signal);
  assert.equal(checked, 2);
  result.changes.push('tampered');
  assert.deepEqual(await read(saved, head, signal), response().history);
  assert.equal(checked, 3);
  for (const page of [2, 3, 17, 0, -1, '1'])
    await assert.rejects(read(saved, head, signal, page), { status: 409 });
  await assert.rejects(read(saved, head, AbortSignal.abort()), { status: 409 });
  target.version = async () => ({ head: seed, tag: 'stale' });
  await assert.rejects(read(saved, head, signal), { status: 409 });
  target.version = async () => ({ head: seed, tag: 'test' });
  journal.load = async () => ({ ...saved, tag: 'other' });
  await assert.rejects(read(saved, head, signal), { status: 409 });
  journal.load = async () => saved;
  journal.pendingChange = async () => ({ write: true });
  await assert.rejects(read(saved, head, signal), { status: 409 });
});
