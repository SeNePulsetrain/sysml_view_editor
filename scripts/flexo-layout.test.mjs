import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdtemp,
  rm,
  readdir,
  readFile,
  writeFile,
  mkdir,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { layoutDefinition } from '../src/lib/workbench/entry/shared-view.ts';
import { createFlexoServer } from './serve-flexo.mjs';
import { layoutRoute, versionedLayout } from './flexo-layout.mjs';

const project = randomUUID(),
  branch = randomUUID(),
  commit = randomUUID();
const path =
  '/flexo-api/projects/' +
  project +
  '/branches/' +
  branch +
  '/views/' +
  commit +
  '/Plot/structure';
const route = layoutRoute(path);
const source = 'package Orchard {\n    part def Plot;\n    part def Leaf;\n}\n';
const digest = (choice) =>
  createHash('sha256')
    .update(JSON.stringify(layoutDefinition(source, choice).documents))
    .digest('hex');
function layout(x, base = 0) {
  return {
    base,
    presentation: {
      sourceHash: digest(route.key),
      modelHash: 'b'.repeat(64),
      positions: { n0: { x, y: 0 } },
    },
  };
}
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'editor-views-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return pathToFileURL(dir + sep);
}

test('package layouts expose exactly the package, isolate versions and reject a foreign owner', async (t) => {
  const root = await folder(t);
  const url = path.replace('Plot/structure', 'Orchard/package');
  const overview = layoutRoute(url);
  assert.ok(overview);
  const data = layoutDefinition(source, overview.key);
  assert.equal(data.view, 'SharedViews::packageOverview');
  assert.equal(data.documents[0].text, source);
  assert.ok(
    data.documents[1].text.includes(
      'view packageOverview : GeneralView { expose Orchard; }',
    ),
  );
  const reserved = layoutDefinition(source.replace('Orchard', 'SharedViews'), {
    ...overview.key,
    owner: 'SharedViews',
  });
  assert.equal(reserved.view, 'LocalViews::packageOverview');
  assert.throws(() =>
    layoutDefinition(source, { ...overview.key, owner: 'Plot' }),
  );
  await assert.rejects(
    versionedLayout(root, layoutRoute(url.replace('Orchard', 'Plot')), source),
    { status: 400 },
  );
  const body = layout(22);
  await assert.rejects(versionedLayout(root, overview, source, body), {
    status: 400,
  });
  body.presentation.sourceHash = digest(overview.key);
  const saved = await versionedLayout(root, overview, source, body);
  assert.equal(saved.version, 1);
  assert.deepEqual(
    await versionedLayout(root, layoutRoute(url + '/1'), source),
    saved,
  );
  assert.equal((await versionedLayout(root, route, source)).latest, 0);
  assert.equal(
    (
      await versionedLayout(
        root,
        layoutRoute(path.replace('structure', 'overview')),
        source,
      )
    ).latest,
    0,
  );
});

test('layout versions preserve old positions and bind project, branch, revision, owner and kind', async (t) => {
  const root = await folder(t);
  const call = (query = path, body) =>
    versionedLayout(root, layoutRoute(query), source, body);
  assert.equal((await call()).latest, 0);
  const first = await call(path, layout(10));
  assert.equal(first.version, 1);
  assert.deepEqual(first, await call());
  assert.equal((await call(path, layout(-20, 1))).version, 2);
  assert.deepEqual(await call(path + '/1'), { ...first, latest: 2 });
  for (const query of [
    path.replace('Plot', 'Leaf'),
    path.replace('structure', 'overview'),
    ...[project, branch, commit].map((id) => path.replace(id, randomUUID())),
  ]) {
    assert.equal((await call(query)).version, 0);
    await assert.rejects(call(query + '/1'), { status: 404 });
  }
  await assert.rejects(call(path + '/1', layout(2, 2)), { status: 400 });
  await assert.rejects(call(path, layout(-20, 2)), { status: 409 });
  await assert.rejects(call(path, layout(20, 0)), { status: 409 });
  const restore = await call(path, {
    base: 2,
    presentation: first.presentation,
  });
  assert.equal(restore.version, 3);
  assert.deepEqual(restore.presentation, first.presentation);
  assert.equal((await call(path + '/2')).presentation.positions.n0.x, -20);
  const [dir] = await readdir(root);
  assert.deepEqual((await readdir(new URL(dir + '/', root))).sort(), [
    '1.json',
    '2.json',
    '3.json',
  ]);
  const file = new URL(dir + '/3.json', root);
  assert.ok(!(await readFile(file, 'utf8')).includes('package Orchard'));
  await writeFile(file, '{}');
  await assert.rejects(call(), { status: 503 });
  await assert.rejects(call(path, layout(1, 3)), { status: 503 });
});

test('one writer wins each shared layout version', async (t) => {
  const dir = await folder(t);
  for (let base = 0; base < 3; base++) {
    const outcomes = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        versionedLayout(dir, route, source, layout(base * 10 + i, base)),
      ),
    );
    const saved = outcomes.filter((o) => o.status === 'fulfilled');
    assert.equal(saved.length, 1);
    const failures = outcomes.filter((o) => o.status === 'rejected');
    assert.ok(failures.every((o) => o.reason.status === 409));
    assert.deepEqual(await versionedLayout(dir, route, source), saved[0].value);
  }
});

test('layouts reject extra fields, source replacement, wrong hashes, invalid coordinates and unsafe path segments', async (t) => {
  const root = await folder(t);
  const original = layout(40);
  const post = (value) => versionedLayout(root, route, source, value);
  for (const bad of [
    { ...original, source },
    { ...original, base: -1 },
    { ...original, base: 0.2 },
    ...[
      { text: source },
      { sourceHash: '0'.repeat(64) },
      { modelHash: 'anything' },
      ...[
        {},
        { n0: { x: null, y: 0 } },
        { n0: { x: 1e10, y: 0 } },
        { n0: { x: NaN, y: 1 } },
        { n0: { x: 1, y: 0, z: 1 } },
        { constructor: { x: 1, y: 1 } },
      ].map((positions) => ({ positions })),
    ].map((p) => ({
      ...original,
      presentation: { ...original.presentation, ...p },
    })),
  ])
    await assert.rejects(post(bad), { status: 400 });
  for (const extra of [
    '/../bad',
    '/0',
    '/1.2',
    '?other=1',
    '/-1',
    '/1/2',
    '/1%2F..',
  ])
    assert.equal(layoutRoute(path + extra), undefined);
  assert.equal(layoutRoute(path.replace('Plot', '%2E%2E')), undefined);
  await assert.rejects(
    versionedLayout(
      root,
      layoutRoute(path.replace('Plot', 'Other')),
      source,
      original,
    ),
    { status: 400 },
  );
  assert.deepEqual(await readdir(root), []);
});

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

test('sharing is opt-in, limited to a verified import and only reads the model API', async (t) => {
  const root = await folder(t);
  const build = join(fileURLToPath(root), 'build');
  await mkdir(build);
  await writeFile(join(build, 'index.html'), '<html><head></head></html>');
  let head = commit;
  const calls = [];
  const endpoint = await listen(
    t,
    createServer((req, res) => {
      calls.push(req.method);
      if (req.headers.accept === 'text/plain') {
        res.setHeader('content-type', 'text/plain');
        res.end(source);
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify(
          req.url.endsWith('/branches/' + branch)
            ? {
                '@type': 'Branch',
                '@id': branch,
                owningProject: { '@id': project },
                head: { '@id': head },
              }
            : [{ '@id': randomUUID(), '@type': 'PartDefinition' }],
        ),
      );
    }),
  );
  const drawing = {
    project,
    branch,
    canExtend: true,
    canAppend: true,
    checkTransfer: () => {},
    editableSource: (s) => (s.commit === commit ? source : undefined),
  };
  const config = {
    token: 'dummy',
    endpoint,
    imports: true,
    drawings: [drawing],
  };
  const url = await listen(t, await createFlexoServer(config, build));
  const headers = { 'X-Flexo-Client': 'editor' };
  const read = (path) => fetch(url + path, { headers });
  const snapshot = path.split('/views/')[0] + '/snapshot';
  assert.equal((await read(path)).status, 404);
  assert.equal((await (await read(snapshot)).json()).canShareViews, undefined);
  config.viewDirectory = root;
  assert.equal((await (await read(snapshot)).json()).canShareViews, true);
  assert.equal((await (await read(path)).json()).latest, 0);
  assert.equal((await read(path + '/prior')).status, 404);
  const parent = randomUUID();
  const previous = {
    project,
    branch,
    commit,
    text: source,
    changes: [{ parent, before: source }],
  };
  drawing.history = async (_signal, page) => {
    assert.equal(page, 1);
    return previous;
  };
  assert.deepEqual(await (await read(path + '/prior')).json(), {
    history: previous,
    revision: null,
  });
  const old = layoutRoute(path.replace(commit, parent));
  const previousLayout = await versionedLayout(root, old, source, layout(34));
  assert.deepEqual(await (await read(path + '/prior')).json(), {
    history: previous,
    revision: previousLayout,
  });
  assert.equal((await read(path.replace(commit, parent))).status, 409);
  assert.equal((await read(path + '/prior/1')).status, 404);
  assert.equal(
    (
      await fetch(url + path + '/prior', {
        method: 'POST',
        headers: {
          ...headers,
          Origin: url,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(layout(42)),
      })
    ).status,
    404,
  );
  drawing.history = async () => ({ ...previous, commit: randomUUID() });
  assert.equal((await read(path + '/prior')).status, 409);
  const save = (opts = {}, body = layout(40)) =>
    fetch(url + path, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        Origin: url,
        ...opts,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await save({ Origin: 'http://example.org' })).status, 403);
  assert.equal((await save({ 'X-Flexo-Client': 'other' })).status, 403);
  assert.equal((await save({}, 'x'.repeat(33000))).status, 400);
  assert.equal((await read(path.replace(project, randomUUID()))).status, 404);
  const saved = await save();
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).version, 1);
  assert.equal((await save()).status, 409);
  head = randomUUID();
  assert.equal((await read(path)).status, 409);
  assert.equal((await save({}, layout(77, 1))).status, 409);
  assert.ok(calls.length > 0 && calls.every((m) => m === 'GET'));
});
