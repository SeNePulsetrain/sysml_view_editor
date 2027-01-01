import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { sep } from 'node:path';
import { openLibrary } from './flexo-library.mjs';
import { record, checkpoint } from './flexo-checkpoint.mjs';
const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
function saved(n) {
  const target = {
    name: 'Drawing-' + id(n),
    project: id(n + 10),
    branch: id(n + 20),
  };
  const commit = id(n + 30);
  return record(
    target,
    { ...target, commit },
    { head: commit, tag: '"v1"' },
    commit,
  );
}
async function fixture(t) {
  const sandbox = new URL('../sandbox/', import.meta.url);
  await mkdir(sandbox, { recursive: true });
  const dir = await mkdtemp(new URL('library-', sandbox));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = pathToFileURL(dir + sep);
  const original = checkpoint(root);
  await original.save(saved(1));
  const directory = new URL('projects/', root);
  const events = [];
  let created = 1;
  const open = async (journal) => {
    const data = await journal.load();
    if (data) {
      events.push('resume');
      return data;
    }
    events.push('create');
    const next = saved(++created);
    await journal.save(next);
    return next;
  };
  const library = {
    directory,
    original,
    open,
    warn: () => events.push('skip'),
  };
  return { library, events, slot: (name) => new URL(name + '/', directory) };
}

test('reopens named projects alongside the original without creating on restart', async (t) => {
  const { library, events } = await fixture(t);
  await openLibrary({ ...library, create: 'red' });
  await openLibrary({ ...library, create: 'blue' });
  const list = await openLibrary(library);
  assert.deepEqual(
    list.map(({ name, project }) => [name, project]),
    [
      ['demo', id(11)],
      ['blue', id(13)],
      ['red', id(12)],
    ],
  );
  assert.equal(events.filter((x) => x === 'create').length, 2);
  assert.deepEqual(await library.original.load(), saved(1));
  await assert.rejects(openLibrary({ ...library, create: 'blue' }), {
    code: 'EEXIST',
  });
  assert.equal(events.filter((x) => x === 'create').length, 2);
});
test('only explicit private aliases create projects, reserving failed starts', async (t) => {
  const { library, events } = await fixture(t);
  for (const create of [
    'demo',
    '',
    '../a',
    '/tmp',
    'a/b',
    'a.b',
    'a b',
    'a'.repeat(25),
    '\n',
    'X',
    1,
  ]) {
    await assert.rejects(openLibrary({ ...library, create }));
  }
  assert.deepEqual(events, []);
  const open = async (journal) => {
    if (await journal.load()) return library.open(journal);
    throw new Error('Uncertain server outcome');
  };
  await assert.rejects(
    openLibrary({ ...library, create: 'red', open }),
    /Uncertain/,
  );
  await assert.rejects(openLibrary({ ...library, create: 'red' }), {
    code: 'EEXIST',
  });
  assert.ok(!events.includes('create'));
});
test('a stale, corrupt or missing slot cannot replace itself or block healthy drawings', async (t) => {
  const { library, events, slot } = await fixture(t);
  await openLibrary({ ...library, create: 'valid' });
  await openLibrary({ ...library, create: 'stale' });
  await mkdir(slot('empty'));
  await mkdir(slot('damaged'));
  await writeFile(new URL('checkpoint.json', slot('damaged')), '{');
  events.length = 0;
  const list = await openLibrary({
    ...library,
    open: async (journal) => {
      const data = await journal.load();
      assert.ok(data);
      if (data.project === id(13)) throw new Error('stale');
      return library.open(journal);
    },
  });
  assert.deepEqual(
    list.map((d) => d.name),
    ['demo', 'valid'],
  );
  assert.equal(events.filter((x) => x === 'skip').length, 3);
  assert.ok(!events.includes('create'));
});
test('never falls back to the general reader on an empty or ambiguous library', async (t) => {
  const { library, slot } = await fixture(t);
  await assert.rejects(
    openLibrary({ ...library, original: { load: async () => undefined } }),
    /No verified drawings/,
  );
  await checkpoint(slot('copy')).save(saved(1));
  await assert.rejects(openLibrary(library), /Duplicate/);
});
test('pin the checkpoint while reopening, then read the latest durable value after a save', async (t) => {
  const { library } = await fixture(t);
  const first = saved(1);
  const updated = { ...first, commit: id(91), tag: '"v2"' };
  let present = true;
  const [session] = await openLibrary({
    ...library,
    original: {
      ...library.original,
      load: async () => (present ? library.original.load() : undefined),
    },
    open: async (journal) => {
      // Losing the slot during open must never switch a restore into creation.
      present = false;
      const snapshot = await journal.load();
      assert.deepEqual(snapshot, first);
      present = true;
      return {
        project: snapshot.project,
        load: journal.load,
        save: journal.save,
      };
    },
  });
  await session.save(updated, first);
  assert.deepEqual(await session.load(), updated);
  // Also observe disappearance and another session's save after opening.
  present = false;
  assert.equal(await session.load(), undefined);
  present = true;
  await library.original.save({ ...updated, tag: '"v3"' }, updated);
  assert.equal((await session.load()).tag, '"v3"');
});
