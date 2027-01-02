import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import fs, {
  mkdtempDisposable,
  writeFile,
  readdir,
  access,
} from 'node:fs/promises';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkpoint, record } from './flexo-checkpoint.mjs';

const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const text =
  'package Orchard {\n    part def Plot {\n        part apple : Tree;\n    }\n    part def Tree;\n}\n';
const target = { project: id(1), branch: id(2), name: 'Drawing-' + id(3) };
const saved = record(
  target,
  { ...target, commit: id(4), editable: text, originalNames: ['apple'] },
  { head: id(4), tag: '"strong"' },
  id(4),
  text,
);
const plan = {
  text: text.replace('apple', 'pear'),
  kind: 'rename',
  element: id(6),
};
const confirmed = {
  ...saved,
  commit: id(5),
  tag: '"confirmed"',
  editable: plan.text,
};

// Exercise the real journal and lock on every OS. Only intercept rename
// in this test process and restore the built-in bindings before cleanup.
async function exercise(t, platform, attempt, check) {
  await using tmp = await mkdtempDisposable(join(tmpdir(), 'view-checkpoint-'));
  const directory = pathToFileURL(tmp.path + sep);
  const journal = checkpoint(directory);
  await journal.save(saved);
  const pending = await journal.beginChange(saved, plan);
  const move = fs.rename;
  let calls = 0;
  try {
    t.mock.property(process, 'platform', platform);
    t.mock.method(fs, 'rename', async (temp, file) => {
      await access(new URL('checkpoint.lock/', directory));
      await attempt(++calls, { temp, file, directory, pending });
      return move(temp, file);
    });
    syncBuiltinESMExports();
    await check({
      save: () => journal.save(confirmed, saved, pending),
      journal,
      pending,
      calls: () => calls,
    });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual((await readdir(directory)).sort(), [
    'checkpoint.json',
    'pending-change.json',
  ]);
}

const failure = (code) =>
  Object.assign(new Error('Simulated rename error'), { code });
test('brief Windows sharing errors retry the same local rename under the existing lock', async (t) => {
  const paths = new Set();
  await exercise(
    t,
    'win32',
    (call, { temp }) => {
      paths.add(temp.href);
      if (call <= 2) throw failure(call === 1 ? 'EPERM' : 'EBUSY');
    },
    async ({ save, calls, journal, pending }) => {
      await save();
      assert.equal(calls(), 3);
      assert.equal(paths.size, 1);
      assert.deepEqual(await journal.load(), confirmed);
      assert.deepEqual(await journal.pendingChange(), pending);
    },
  );
});

test('exhausted or ineligible rename failures preserve the previous checkpoint and pending change', async (t) => {
  for (const [platform, code, expected] of [
    ['win32', 'EPERM', 4],
    ['linux', 'EPERM', 1],
    ['win32', 'EACCES', 1],
  ]) {
    const error = failure(code);
    await exercise(
      t,
      platform,
      () => {
        throw error;
      },
      async ({ save, calls, journal, pending }) => {
        await assert.rejects(save(), (reason) => reason === error);
        assert.equal(calls(), expected);
        assert.deepEqual(await journal.load(), saved);
        assert.deepEqual(await journal.pendingChange(), pending);
      },
    );
  }
});

test('a different checkpoint, changed pending receipt or altered staged file cancels the retry', async (t) => {
  for (const changed of ['checkpoint', 'pending', 'staged']) {
    const other = { ...confirmed, commit: id(7), tag: '"other"' };
    await exercise(
      t,
      'win32',
      async (_call, { temp, file, directory, pending }) => {
        if (changed === 'checkpoint')
          await writeFile(file, JSON.stringify(other));
        if (changed === 'pending')
          await writeFile(
            new URL('pending-change.json', directory),
            JSON.stringify({ ...pending, attempt: id(11) }),
          );
        if (changed === 'staged') await writeFile(temp, JSON.stringify(other));
        throw failure('EBUSY');
      },
      async ({ save, calls, journal, pending }) => {
        await assert.rejects(save(), /checkpoint|pending change/i);
        assert.equal(calls(), 1);
        assert.deepEqual(
          await journal.load(),
          changed === 'checkpoint' ? other : saved,
        );
        assert.deepEqual(
          await journal.pendingChange(),
          changed === 'pending' ? { ...pending, attempt: id(11) } : pending,
        );
      },
    );
  }
});
