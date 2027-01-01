import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { sep } from 'node:path';
import {
  checkpoint,
  emptyModel,
  seedSource,
  record,
  sameProject,
  description,
} from './flexo-checkpoint.mjs';
import { drawing } from './flexo-rename.mjs';
const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const seed = id(4);
const target = { name: 'Drawing-' + id(1), project: id(2), branch: id(3) };
const state = {
  ...target,
  commit: seed,
  token: 'must never be saved',
  elements: [{ unneeded: true }],
};
const version = { head: seed, tag: '"strong-1"' };

async function scratch(t) {
  const sandbox = new URL('../sandbox/', import.meta.url);
  await mkdir(sandbox, { recursive: true });
  const path = await mkdtemp(new URL('checkpoint-', sandbox));
  t.after(() => rm(path, { recursive: true, force: true }));
  return pathToFileURL(path + sep);
}

test('stores the last verified identity and editable source without credentials or payloads', async (t) => {
  const dir = await scratch(t);
  const file = new URL('checkpoint.json', dir);
  const journal = checkpoint(dir);
  assert.equal(await journal.load(), undefined);
  const first = record(target, state, version, seed);
  await journal.save(first);
  const written = await readFile(file, 'utf8');
  assert.ok(!written.includes(state.token));
  assert.ok(!written.includes('unneeded'));
  assert.deepEqual(await checkpoint(dir).load(), first);
  await assert.rejects(journal.save(first), { code: 'EEXIST' });
  const next = record(
    target,
    {
      ...state,
      commit: id(10),
      editable: drawing.replace('part mark :', 'part endDot :'),
    },
    { head: id(10), tag: '"strong-2"' },
    seed,
  );
  await journal.save(next, first);
  assert.deepEqual(await checkpoint(dir).load(), next);
  await assert.rejects(journal.save(first, first), /changed the checkpoint/);
  assert.equal((await journal.load()).commit, id(10));
});

test('rejects invalid checkpoint data and damaged JSON without starting over', async (t) => {
  const dir = await scratch(t);
  const journal = checkpoint(dir);
  const file = new URL('checkpoint.json', dir);
  const first = record(target, state, version, seed);
  for (const patch of [
    { tag: '*' },
    { tag: 'W/"weak"' },
    { project: '../../' },
    { name: 'other' },
    { originalNames: ['label', 'mark'] },
    { token: 'unexpected' },
    { version: 2 },
    { editable: 'not a drawing' },
  ]) {
    await writeFile(file, JSON.stringify({ ...first, ...patch }));
    await assert.rejects(journal.load());
  }
  for (const body of ['{', 'a'.repeat(8193)]) {
    await writeFile(file, body);
    await assert.rejects(journal.load());
  }
});

test('a different default branch, project or name cannot resume a saved drawing', () => {
  const first = record(target, state, version, seed);
  const project = {
    '@type': 'Project',
    '@id': target.project,
    name: target.name,
    defaultBranch: { '@id': target.branch },
    description,
  };
  sameProject(first, project);
  for (const patch of [
    { '@id': id(11) },
    { name: 'Drawing-' + id(10) },
    { defaultBranch: { '@id': id(12) } },
    { description: 'Unrelated' },
    { '@type': 'Branch' },
  ]) {
    assert.throws(
      () => sameProject(first, { ...project, ...patch }),
      /does not match/,
    );
  }
  assert.throws(() => record(target, state, { ...version, head: id(5) }, seed));
});

test('a custom checkpoint recovers its empty root without inventing seed parts', async (t) => {
  const journal = checkpoint(await scratch(t));
  const text = emptyModel('Garden', 'Plot');
  assert.equal(text, 'package Garden {\n    part def Plot;\n}\n');
  const initial = record(
    target,
    { ...state, editable: text, originalNames: [] },
    version,
    seed,
  );
  await journal.save(initial);
  const next = record(
    target,
    {
      ...state,
      editable:
        'package Garden {\n    part def Plot {\n        part oak : Garden::Tree;\n    }\n    part def Tree;\n}\n',
      originalNames: ['sapling'],
    },
    version,
    seed,
  );
  await journal.save(next, initial);
  const resumed = await journal.load();
  assert.deepEqual(resumed, next);
  assert.equal(seedSource(resumed.editable), text);
  assert.equal(seedSource(drawing), drawing);
  assert.throws(() =>
    record(
      target,
      { ...state, editable: text, originalNames: ['mark', 'label'] },
      version,
      seed,
    ),
  );
});
test('custom seed identifiers cannot insert source or replace the legacy package', () => {
  for (const bad of [
    '',
    '9root',
    'Side::Tree',
    'x;\n    part def Y',
    'a'.repeat(65),
    null,
    undefined,
  ]) {
    assert.throws(() => emptyModel(bad, 'Root'));
    assert.throws(() => emptyModel('Garden', bad));
  }
  assert.throws(() => emptyModel('Drawing', 'Root'));
  assert.throws(() => emptyModel('Plot', 'Plot'));
});

const imported = [
  'package Orchard {',
  '    part def Plot {',
  '        part apple : Orchard::Tree;',
  '        attribute width = 8;',
  '    }',
  '    part def Tree {',
  '        part branchA : Limb;',
  '    }',
  '    part def Limb;',
  '}',
  '',
].join('\n');

test('restores a populated seed and its original identities after edits in two owners', async (t) => {
  const journal = checkpoint(await scratch(t));
  const history = ['apple', 'branchA'];
  const first = record(
    target,
    { ...state, editable: imported, originalNames: history },
    version,
    seed,
    imported,
  );
  assert.equal(first.version, 2);
  assert.equal(first.importText, imported);
  await journal.save(first);
  const updated = imported
    .replace('part apple', 'part pear')
    .replace('width = 8;', 'width = 0;\n        part second : Tree;');
  const next = record(
    target,
    {
      ...state,
      commit: id(10),
      editable: updated,
      originalNames: ['apple', 'second', 'branchA'],
    },
    { head: id(10), tag: '"v2"' },
    seed,
    imported,
  );
  await journal.save(next, first);
  assert.deepEqual(await journal.load(), next);
  assert.equal(next.importText, imported);
  assert.equal(next.seed, seed);
});
test('refuses a corrupted import seed, swapped owner or edited original name', async (t) => {
  const dir = await scratch(t);
  const journal = checkpoint(dir);
  const atHead = record(
    target,
    {
      ...state,
      commit: id(10),
      editable: imported,
      originalNames: ['apple', 'branchA'],
    },
    { head: id(10), tag: '"v2"' },
    seed,
    imported,
  );
  for (const patch of [
    { version: 1 },
    { importText: drawing },
    { importText: imported + '\n' },
    { importText: imported.replaceAll('Orchard', 'Zone') },
    { importText: imported.replace('Plot', 'Field') },
    { importText: imported.replace('apple', 'pear') },
    { importText: imported.replace('width', 'depth') },
    {
      importText: imported.replace('part branchA : Limb;', 'part twig : Limb;'),
    },
    { originalNames: ['branchA', 'apple'] },
    { commit: seed, editable: imported.replace('width = 8', 'width = 0') },
    { extra: true },
  ]) {
    await writeFile(
      new URL('checkpoint.json', dir),
      JSON.stringify({ ...atHead, ...patch }),
    );
    await assert.rejects(journal.load());
  }
});

test('two sessions cannot both replace the same checkpoint', async (t) => {
  const dir = await scratch(t);
  const first = record(target, state, version, seed);
  await checkpoint(dir).save(first);
  const candidates = Array.from({ length: 6 }, (_, i) =>
    record(
      target,
      {
        ...state,
        commit: id(i + 10),
        editable: drawing.replace('part mark :', 'part endDot' + i + ' :'),
      },
      { head: id(i + 10), tag: '"strong-' + (i + 2) + '"' },
      seed,
    ),
  );
  const outcomes = await Promise.allSettled(
    candidates.map(async (next) => {
      await checkpoint(dir).save(next, first);
      return next;
    }),
  );
  const winners = outcomes.filter((o) => o.status === 'fulfilled');
  assert.equal(winners.length, 1);
  assert.deepEqual(await checkpoint(dir).load(), winners[0].value);
});

test('an existing checkpoint lock is never taken over or removed', async (t) => {
  const dir = await scratch(t);
  const first = record(target, state, version, seed);
  const journal = checkpoint(dir);
  await journal.save(first);
  const lock = new URL('checkpoint.lock/', dir);
  await mkdir(lock);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(journal.save(first, first), { code: 'EEXIST' });
    assert.deepEqual(await journal.load(), first);
  }
});
