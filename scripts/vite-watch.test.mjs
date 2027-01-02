import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { resolve, sep } from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';

// Exercise Vite's real watcher: generated engine checkouts and test artifacts
// must never consume watchers or trigger reloads, while app source stays live.
test('dev watcher excludes generated directories and retains source watching', async () => {
  // Keep this meaningful on a fresh checkout without prepared engines.
  const fixtures = [];
  for (const directory of ['sandbox', 'static/vendor']) {
    await mkdir(directory, { recursive: true });
    fixtures.push(await mkdtemp(resolve(directory, 'watch-probe-')));
  }
  const server = await createServer({
    server: { middlewareMode: true, hmr: false },
    logLevel: 'silent',
  });
  try {
    await waitForSource(server, process.cwd());
    const watched = Object.keys(server.watcher.getWatched());
    for (const directory of ['sandbox', 'static/vendor']) {
      const generated = resolve(directory);
      assert.equal(
        watched.some(
          (path) => path === generated || path.startsWith(generated + sep),
        ),
        false,
        `${directory} must be excluded from development watching`,
      );
    }
    assert.ok(watched.includes(resolve('src')));
  } finally {
    await server.close();
    await Promise.all(fixtures.map((path) => rm(path, { recursive: true })));
  }
});

async function waitForSource(server, root) {
  const deadline = Date.now() + 30_000;
  while (!server.watcher.getWatched()[resolve(root, 'src')]) {
    assert.ok(Date.now() < deadline, 'source watcher must become ready');
    await setTimeout(20);
  }
}

test('a checkout under a parent sandbox still watches its own source', async (t) => {
  await mkdir('sandbox', { recursive: true });
  const root = await mkdtemp(resolve('sandbox', 'nested-checkout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await copyFile('vite.config.ts', resolve(root, 'vite.config.ts'));
  await mkdir(resolve(root, 'src'));
  await writeFile(
    resolve(root, 'src', 'probe.ts'),
    'export const example = 1;\n',
  );
  await mkdir(resolve(root, 'sandbox', 'generated'), { recursive: true });
  const server = await createServer({
    root,
    server: { middlewareMode: true, hmr: false },
    logLevel: 'silent',
  });
  try {
    await waitForSource(server, root);
    const watched = Object.keys(server.watcher.getWatched());
    assert.ok(!watched.includes(resolve(root, 'sandbox', 'generated')));
  } finally {
    await server.close();
  }
});
