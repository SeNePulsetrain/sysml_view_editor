import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdtempDisposable,
  readdir,
  readFile,
  rename,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { layoutDefinition } from '../src/lib/workbench/entry/shared-view.ts';
import { previousLayout, versionedLayout } from './flexo-layout.mjs';

const source = 'package Orchard {\n    part def Plot;\n}\n';
const key = {
  project: randomUUID(),
  branch: randomUUID(),
  commit: randomUUID(),
  owner: 'Plot',
  kind: 'overview',
};
function layout(base, x) {
  return {
    base,
    presentation: {
      sourceHash: createHash('sha256')
        .update(JSON.stringify(layoutDefinition(source, key).documents))
        .digest('hex'),
      modelHash: '1'.repeat(64),
      positions: { n0: { x, y: 5 } },
    },
  };
}

async function setup(root) {
  for (let base = 0; base < 3; base++)
    await versionedLayout(root, { key }, source, layout(base, base));
  const [directory] = await readdir(root);
  return new URL(directory + '/', root);
}

async function verifyBlocked(root, folder) {
  const call = (version, body) =>
    versionedLayout(root, { key, version }, source, body);
  const unavailable = { status: 503 };
  const entries = await readdir(folder);
  await assert.rejects(call(), unavailable);
  await assert.rejects(call(1), unavailable);
  await assert.rejects(call(3), unavailable);
  await assert.rejects(call(undefined, layout(3, 10)), unavailable);
  const next = { ...key, commit: randomUUID() };
  await assert.rejects(
    previousLayout(root, next, source, {
      ...next,
      text: source,
      changes: [{ parent: key.commit, before: source }],
    }),
    unavailable,
  );
  assert.deepEqual((await readdir(folder)).sort(), entries.sort());
}

async function missingVersion() {
  await using tmp = await mkdtempDisposable(join(tmpdir(), 'view-gap-'));
  const root = pathToFileURL(tmp.path + sep);
  const folder = await setup(root);
  const interrupted = new URL(randomUUID() + '.tmp', folder);
  await writeFile(interrupted, '{');
  assert.equal((await versionedLayout(root, { key }, source)).version, 3);
  for (const version of [1, 2]) {
    const path = new URL(version + '.json', folder);
    const displaced = new URL(randomUUID() + '.tmp', folder);
    await rename(path, displaced);
    await verifyBlocked(root, folder);
    await rename(displaced, path);
  }
  assert.equal(
    (await versionedLayout(root, { key }, source, layout(3, 10))).version,
    4,
  );
}

async function brokenVersion() {
  await using tmp = await mkdtempDisposable(join(tmpdir(), 'view-corrupt-'));
  const root = pathToFileURL(tmp.path + sep);
  const folder = await setup(root);
  const path = new URL('2.json', folder);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  for (const damage of [
    '{',
    JSON.stringify({ ...saved, latest: 3 }),
    JSON.stringify({ ...saved, commit: randomUUID() }),
    JSON.stringify({
      ...saved,
      presentation: { ...saved.presentation, modelHash: '2'.repeat(64) },
    }),
  ]) {
    await writeFile(path, damage);
    await verifyBlocked(root, folder);
  }
  await writeFile(path, JSON.stringify(saved));
  await writeFile(new URL('3.json', folder), '');
  await assert.rejects(versionedLayout(root, { key, version: 1 }, source), {
    status: 503,
  });
}

async function longHistory() {
  await using tmp = await mkdtempDisposable(join(tmpdir(), 'view-batches-'));
  const root = pathToFileURL(tmp.path + sep);
  const folder = await setup(root);
  for (let base = 3; base < 17; base++)
    await versionedLayout(root, { key }, source, layout(base, base));
  const historical = await versionedLayout(root, { key, version: 9 }, source);
  assert.equal(historical.presentation.positions.n0.x, 8);
  assert.equal(historical.latest, 17);
  for (const name of ['01.json', '9007199254740991.json']) {
    const unexpected = new URL(name, folder);
    await writeFile(unexpected, '{}');
    await assert.rejects(versionedLayout(root, { key }, source), {
      status: 503,
    });
    await rename(unexpected, new URL(randomUUID() + '.tmp', folder));
  }
  await writeFile(new URL('16.json', folder), '{');
  await assert.rejects(versionedLayout(root, { key, version: 9 }, source), {
    status: 503,
  });
  await assert.rejects(versionedLayout(root, { key }, source, layout(17, 17)), {
    status: 503,
  });
}

// The IPC barrier starts both independent writers only after they have
// loaded the gateway. No HTTP service or external project is involved.
async function compete() {
  await using tmp = await mkdtempDisposable(join(tmpdir(), 'view-race-'));
  const root = pathToFileURL(tmp.path + sep);
  const signal = AbortSignal.timeout(60000);
  const writers = [0, 1].map(() =>
    fork(new URL(import.meta.url), ['--layout-writer'], {
      execArgv: [],
      windowsHide: true,
    }),
  );
  const done = writers.map((child) => once(child, 'exit'));
  try {
    const receive = () =>
      Promise.all(
        writers.map(
          async (child) => (await once(child, 'message', { signal }))[0],
        ),
      );
    const ready = await receive();
    assert.deepEqual(
      ready,
      writers.map((child) => child.pid),
    );
    for (let base = 0; base < 3; base++) {
      const responses = receive();
      const requests = writers.map((_, i) => layout(base, base * 10 + i));
      writers.forEach((child, i) =>
        child.send({ root: root.href, key, body: requests[i] }),
      );
      const results = await responses;
      const winner = results.findIndex((result) => result.version === base + 1);
      assert.notEqual(winner, -1);
      assert.deepEqual(results[1 - winner], { status: 409 });
      const saved = await versionedLayout(root, { key }, source);
      assert.deepEqual(saved, results[winner]);
      assert.deepEqual(saved.presentation, requests[winner].presentation);
    }
    const [name] = await readdir(root);
    const folder = new URL(name + '/', root);
    assert.deepEqual((await readdir(folder)).sort(), [
      '1.json',
      '2.json',
      '3.json',
    ]);
    await rename(
      new URL('2.json', folder),
      new URL(randomUUID() + '.tmp', folder),
    );
    const blocked = receive();
    for (const child of writers)
      child.send({ root: root.href, key, body: layout(3, 33) });
    assert.deepEqual(await blocked, [{ status: 503 }, { status: 503 }]);
    assert.ok(!(await readdir(folder)).includes('4.json'));
  } finally {
    for (const child of writers) if (child.connected) child.disconnect();
    await Promise.all(done);
  }
}

if (process.argv[2] === '--layout-writer' && process.send) {
  process.on('message', async ({ root, key, body }) => {
    try {
      process.send(await versionedLayout(new URL(root), { key }, source, body));
    } catch (error) {
      process.send({ status: error.status });
    }
  });
  process.send(process.pid);
} else {
  test(
    'verify the full chain across batches and reject ambiguous or sparse numbering',
    longHistory,
  );
  test(
    'block reads, carry-forward and appends across a gap, ignoring unpublished temporary files',
    missingVersion,
  );
  test(
    'reject corrupt and inconsistent earlier snapshots and a broken head on historical reads',
    brokenVersion,
  );
  test(
    'two gateway processes elect one writer for each version and both refuse a gapped chain',
    compete,
  );
}
