import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkpoint, record } from './flexo-checkpoint.mjs';
import { verifySuccessor, recoverChange } from './flexo-save-recovery.mjs';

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
  assert.deepEqual(pending, {
    version: 1,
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
