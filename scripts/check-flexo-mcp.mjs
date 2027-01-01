// Opt-in: creates one disposable project. Never accepts an existing model,
// checkpoint, gateway URL or project identifier as input.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { sep } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { launchDrawing } from './serve-drawing.mjs';
import { localConverter } from './flexo-convert.mjs';
import { checkout } from './flexo-reader.mjs';
import { checkpoint } from './flexo-checkpoint.mjs';
import { inspectImport } from '../src/lib/workbench/entry/import-source.ts';

const alias = 'duet';
const source = inspectImport(
  'package Clover { part def Greenhouse { part leaf : Clover::Leaf; attribute width = 8; attribute height = 11; } part def Leaf; }',
);

async function seed(port) {
  const origin = 'http://127.0.0.1:' + port;
  async function send(action, body) {
    const response = await fetch(origin + '/flexo-api/import/' + action, {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Flexo-Client': 'editor',
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(240000),
    });
    assert.equal(response.status, 200, action);
    return response.json();
  }
  assert.ok(source.ok);
  const { ticket } = await send('review', { alias, text: source.text });
  return send('confirm', { ticket });
}

export function connectMcpProbe(port, views) {
  const env = {};
  if (views)
    for (const key of [
      'PATH',
      'SystemRoot',
      'TEMP',
      'TMP',
      'LD_LIBRARY_PATH',
      'FONTCONFIG_FILE',
      'PLAYWRIGHT_BROWSERS_PATH',
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
  // Port zero reserves an isolated listener. Only its assigned port and the
  // hard-coded example alias enter a client. No gateway credentials.
  const worker = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import {serveFlexoMcp} from './scripts/flexo-mcp.mjs'; await serveFlexoMcp(" +
        JSON.stringify({ alias, port, writable: true, views }) +
        ');',
    ],
    {
      cwd: new URL('../', import.meta.url),
      env,
      windowsHide: true,
      timeout: 900000,
    },
  );
  const replies = createInterface({ input: worker.stdout })[
    Symbol.asyncIterator
  ]();
  let id = 0;
  async function call(name, args = {}, failure) {
    const params = {
      name,
      arguments: args,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    };
    worker.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: ++id,
        method: 'tools/call',
        params,
      }) + '\n',
    );
    const reply = JSON.parse((await replies.next()).value);
    assert.equal(reply.id, id);
    if (failure) {
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.content[0].text, failure);
      return;
    }
    assert.ok(!reply.result.isError);
    if (['render_view', 'review_layout', 'rebase_layout'].includes(name)) {
      const image = reply.result.content[1];
      assert.equal(image.type, 'image');
      assert.equal(image.mimeType, 'image/png');
      const bytes = Buffer.from(image.data, 'base64');
      assert.ok(
        bytes.length > 1000 &&
          bytes.length < 1024 * 1024 &&
          bytes.subarray(1, 4).toString() === 'PNG',
      );
    }
    return reply.result.structuredContent;
  }
  return { call, close: () => worker.stdin.end() };
}

const draft = (base, name, value) => ({
  base,
  kind: 'value',
  owner: 'Greenhouse',
  name,
  value,
});
const confirm = ({ review, base }) => ({ review, base, confirm: true });

async function collaborate(a, b, commit) {
  const [x, y] = await Promise.all([a('read_model'), b('read_model')]);
  assert.deepEqual(x, y);
  assert.ok(x.commit === commit && x.text === source.text);
  const [left, right] = await Promise.all([
    a('review_change', draft(commit, 'width', '9')),
    b('review_change', draft(commit, 'height', '13')),
  ]);
  await b('commit_change', confirm(left), /unavailable/);
  const first = await a('commit_change', confirm(left));
  await b('commit_change', confirm(right), /branch/);
  const fresh = await b('rebase_change', {
    review: right.review,
    onto: first.commit,
  });
  assert.equal(
    fresh.after,
    source.text
      .replace('width = 8', 'width = 9')
      .replace('height = 11', 'height = 13'),
  );
  const second = await b('commit_change', confirm(fresh));
  const history = await a('get_history');
  assert.deepEqual(
    history.changes.map((item) => item.commit),
    [second.commit, first.commit],
  );
  console.log(
    'PASS independent clients, stale save blocked, rebase reviewed and history verified',
  );

  const undo = await a('review_revert', {
    base: second.commit,
    commit: first.commit,
  });
  assert.equal(undo.after, source.text.replace('height = 11', 'height = 13'));
  const reverted = await a('commit_change', confirm(undo));
  assert.equal(reverted.text, undo.after);
  assert.notEqual(reverted.commit, commit);
  console.log('PASS new selective revert retains the independent edit');

  const [one, two] = await Promise.all([
    a('review_change', draft(reverted.commit, 'width', '11')),
    b('review_change', draft(reverted.commit, 'width', '15')),
  ]);
  const latest = await a('commit_change', confirm(one));
  await b('commit_change', confirm(two), /branch/);
  await b(
    'rebase_change',
    { review: two.review, onto: latest.commit },
    /conflict/,
  );
  return latest;
}

async function shareViews(a, b, base) {
  const view = { base, owner: 'Greenhouse', kind: 'overview' };
  const structure = await a('render_view', { ...view, kind: 'structure' });
  assert.equal(structure.symbols.length, 4);
  const review = { ...view, version: 0, moves: [] };
  const proposed = await a('review_layout', review);
  const concurrent = await b('review_layout', review);
  assert.equal(proposed.next, 1);
  assert.equal(proposed.version, 0);
  assert.equal((await a('read_view', view)).version, 0);
  const approval = ({ base, review, version }) => ({
    base,
    review,
    version,
    confirm: true,
  });
  await b('save_layout', approval(proposed), /unavailable/);
  const saved = await a('save_layout', approval(proposed));
  assert.equal(saved.version, 1);
  await b('save_layout', approval(concurrent), /changed/);
  const restored = await b('render_view', view);
  assert.equal(restored.modelHash, proposed.modelHash);
  assert.equal(restored.sourceHash, proposed.sourceHash);
  assert.deepEqual(restored.positions, proposed.positions);
  assert.equal((await b('read_model')).commit, base);
  console.log(
    'PASS PNGs for both diagrams, concurrent layout review, explicit save and unchanged model',
  );
}

async function run(flag) {
  const editor = flag === '--with-editor';
  const views = editor || flag === '--enable-views';
  const sandbox = new URL('../sandbox/', import.meta.url);
  await mkdir(sandbox, { recursive: true });
  const directory = pathToFileURL(
    (await mkdtemp(new URL('mcp-', sandbox))) + sep,
  );
  const config = {
    endpoint: 'http://127.0.0.1:8183',
    token: process.env.FLEXO_TOKEN,
    structure: true,
    imports: true,
    size: 10,
    converter: localConverter,
    library: { directory, original: { load: async () => undefined } },
    ...(views ? { viewDirectory: new URL('layouts/', directory) } : {}),
  };
  const server = await launchDrawing(config, 0);
  const port = server.address().port;
  let saves = 0;
  server.on('request', (req) => {
    if (req.method === 'POST' && req.url === '/flexo-api/commit') saves++;
  });
  const clients = [];
  try {
    const { project, branch, commit } = await seed(port);
    clients.push(connectMcpProbe(port, views));
    clients.push(connectMcpProbe(port, views));
    const [a, b] = clients.map((client) => client.call);
    let latest;
    if (editor) {
      const { mixedSessions } = await import('./check-flexo-mcp-editor.mjs');
      latest = await mixedSessions(port, a, b, commit);
    } else {
      if (views) await shareViews(a, b, commit);
      latest = await collaborate(a, b, commit);
    }
    assert.equal(saves, editor ? 5 : 4);
    const readback = await checkout(config, project, branch);
    assert.equal(readback.commit, latest.commit);
    assert.ok(
      editor
        ? readback.text.includes('width = 10;') &&
            readback.text.includes('height = 11;')
        : readback.text.includes('width = 11;') &&
            readback.text.includes('height = 13;'),
    );
    const journal = checkpoint(new URL(alias + '/', directory));
    assert.equal((await journal.load()).editable, latest.text);
    assert.equal(await journal.pendingChange(), undefined);
    console.log(
      'PASS four confirmed saves, final head and checkpoint verified',
    );
  } finally {
    for (const client of clients) client.close();
    server.closeAllConnections();
    server.close();
  }
}

if (import.meta.main) {
  const [create, flag, ...extra] = process.argv.slice(2);
  if (
    !process.env.FLEXO_TOKEN ||
    create !== '--create-synthetic-project' ||
    extra.length ||
    (flag !== undefined && !['--enable-views', '--with-editor'].includes(flag))
  ) {
    console.error(
      'Requires the isolated Flexo lab, FLEXO_TOKEN and --create-synthetic-project [--enable-views|--with-editor].',
    );
    process.exitCode = 1;
  } else {
    try {
      await run(flag);
    } catch {
      console.error(
        'Live MCP exercise failed. Check the isolated server and private checkpoint before another run.',
      );
      process.exitCode = 1;
    }
  }
}
