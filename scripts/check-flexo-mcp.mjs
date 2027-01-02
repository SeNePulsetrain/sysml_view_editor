// Opt-in: creates one disposable project. Never accepts an existing model,
// checkpoint, gateway URL or project identifier as input.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, mkdtempDisposable, writeFile } from 'node:fs/promises';
import { sep } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { launchDrawing, createDrawing } from './serve-drawing.mjs';
import { configuredConverter } from './flexo-convert.mjs';
import { checkout, readCommitInfo } from './flexo-reader.mjs';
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

export function connectMcpProbe(port, views, access = 'write') {
  assert.ok(['read', 'preview', 'write'].includes(access));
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
        JSON.stringify({
          alias,
          port,
          writable: access === 'write',
          reviewOnly: access === 'preview',
          views,
        }) +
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
    if (
      [
        'render_view',
        'review_layout',
        'rebase_layout',
        'review_layout_revert',
        'review_layout_proposal',
      ].includes(name)
    ) {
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

async function exchange(preview, write, read, base, journal) {
  const usage = await read('find_type_usages', { base, type: 'Leaf' });
  assert.deepEqual(
    usage.direct.map((part) => [part.owner, part.name, part.type]),
    [['Greenhouse', 'leaf', 'Leaf']],
  );
  assert.deepEqual(usage.indirect, []);
  const plan = await preview('review_plan', {
    base,
    edits: [
      {
        kind: 'value',
        owner: 'Greenhouse',
        name: 'width',
        value: { expected: '8', delta: '+1' },
      },
      { kind: 'value', owner: 'Greenhouse', name: 'height', value: '22' },
    ],
  });
  assert.equal(
    plan.previewText,
    source.text
      .replace('width = 8', 'width = 9')
      .replace('height = 11', 'height = 22'),
  );
  assert.ok(!('review' in plan));
  assert.equal((await read('read_model')).commit, base);
  const change = await preview(
    'review_change',
    draft(base, 'width', { expected: '8', delta: '+1' }),
  );
  const competing = await preview('review_change', draft(base, 'height', '22'));
  assert.deepEqual(plan.proposals, [change.proposal, competing.proposal]);
  console.log(
    'PASS type usages and ticket-free two-target plan with unchanged head',
  );
  await write('commit_change', confirm(change), /unavailable/);
  let head = base;
  for (const height of ['12', '13', '14', '15', '16']) {
    const next = await write('review_change', draft(head, 'height', height));
    head = (await write('commit_change', confirm(next))).commit;
  }
  const proposal = change.proposal;
  const reviewed = await write('review_proposal', { proposal, onto: head });
  assert.equal(reviewed.rebasedAcross, 5);
  assert.equal(
    reviewed.after,
    source.text
      .replace('width = 8', 'width = 9')
      .replace('height = 11', 'height = 16'),
  );
  await preview(
    'review_proposal',
    { proposal: competing.proposal, onto: head },
    /conflict/,
  );
  const previous = await journal.load();
  const saved = await write('commit_change', confirm(reviewed));
  const confirmed = await journal.load();
  assert.equal(previous.commit, head);
  assert.equal(confirmed.commit, saved.commit);
  assert.equal(saved.text, reviewed.after);
  const delta = await read('compare_model', { from: base, base: saved.commit });
  assert.equal(delta.before, source.text);
  assert.equal(delta.after, saved.text);
  assert.deepEqual(
    delta.changes.map((step) => step.newType),
    ['12', '13', '14', '15', '16', '9'],
  );
  assert.deepEqual(
    delta.netChanges.map((item) => [
      item.before.name,
      item.before.value,
      item.after.value,
      item.status,
      item.commits.length,
    ]),
    [
      ['height', '11', '16', 'modified', 5],
      ['width', '8', '9', 'modified', 1],
    ],
  );
  const proposedUndo = await preview('review_revert', {
    base: saved.commit,
    commit: saved.commit,
  });
  await write('commit_change', confirm(proposedUndo), /unavailable/);
  const undo = await write('review_proposal', {
    proposal: proposedUndo.reversal,
    onto: saved.commit,
  });
  assert.equal(undo.reversal.commit, saved.commit);
  assert.notEqual(undo.review, proposedUndo.review);
  assert.equal(undo.after, proposedUndo.after);
  assert.equal(undo.rebasedAcross, 0);
  const restored = await write('commit_change', confirm(undo));
  assert.equal(
    restored.text,
    source.text.replace('height = 11', 'height = 16'),
  );
  assert.notEqual(restored.commit, head);
  await write(
    'review_proposal',
    { proposal, onto: restored.commit },
    /already saved/,
  );
  const history = await read('compare_model', {
    from: head,
    base: restored.commit,
  });
  assert.equal(history.before, history.after);
  assert.equal(history.netChanges.length, 1);
  assert.equal(history.netChanges[0].status, 'restored');
  assert.deepEqual(history.netChanges[0].commits, [
    saved.commit,
    restored.commit,
  ]);
  assert.deepEqual(
    history.changes.map((step) => step.newType),
    ['9', '8'],
  );
  console.log(
    'PASS three clients, proposal over five commits, conflict refusal, read-only comparison and independently reviewed selective undo',
  );
  return { restored, restart: { previous, confirmed, reviewed } };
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

// Recreate the state after flushing a confirmed checkpoint and before
// removing its pending record. The original alias remains untouched.
async function checkRestart(
  config,
  readback,
  { previous, confirmed, reviewed },
) {
  const { project, branch, commit, tag } = previous;
  const receipt = await readCommitInfo(config, project, confirmed.commit);
  const attempt = / \[save ([a-f0-9-]{36})\]$/.exec(receipt.description)?.[1];
  assert.ok(attempt);
  const pending = {
    version: 2,
    attempt,
    project,
    branch,
    commit,
    tag,
    kind: reviewed.kind,
    element: reviewed.element,
    text: confirmed.editable,
  };
  await using folder = await mkdtempDisposable(
    new URL('../sandbox/interrupted-', import.meta.url),
  );
  const root = pathToFileURL(folder.path + sep);
  const journal = checkpoint(root);
  await journal.save(confirmed);
  await writeFile(
    new URL('pending-change.json', root),
    JSON.stringify(pending),
    { flag: 'wx', mode: 0o600 },
  );
  const session = await createDrawing({ ...config, journal });
  assert.equal(await journal.pendingChange(), undefined);
  assert.deepEqual(await journal.load(), confirmed);
  assert.equal(session.editableSource(readback), undefined);
  const proposal = session.checkpointReview(readback);
  assert.deepEqual(proposal.previous, [
    { commit: confirmed.commit, text: confirmed.editable },
  ]);
  assert.equal(proposal.text, previous.editable);
  await assert.rejects(session.review({}), (error) => error.status === 409);
  assert.deepEqual(await journal.load(), confirmed);
  assert.equal(
    (await checkout(config, project, branch)).commit,
    readback.commit,
  );
  console.log(
    'PASS restart verified the original receipt and left the subsequent reversal pending explicit adoption',
  );
}

async function reversible(a, b, base) {
  const rename = await a('review_change', {
    base,
    kind: 'rename',
    owner: 'Greenhouse',
    name: 'leaf',
    value: 'sprout',
    requireReversible: true,
  });
  assert.equal(rename.requireReversible, true);
  const first = await a('commit_change', confirm(rename));
  assert.equal(first.reversal.element, rename.element);
  const amount = await b('review_change', {
    ...draft(first.commit, 'width', { expected: '8', delta: '+2' }),
    requireReversible: true,
  });
  const second = await b('commit_change', confirm(amount));
  assert.equal(second.reversal.element, amount.element);
  assert.notEqual(first.reversal.element, second.reversal.element);
  console.log(
    'PASS part rename and attribute change have distinct verified inverses',
  );
  const revert = await b('review_proposal', {
    proposal: first.reversal,
    onto: second.commit,
  });
  assert.equal(revert.rebasedAcross, 1);
  assert.equal(revert.after, source.text.replace('width = 8', 'width = 10'));
  const third = await b('commit_change', confirm(revert));
  const undo = await a('review_proposal', {
    proposal: second.reversal,
    onto: third.commit,
  });
  assert.equal(undo.after, source.text);
  const restored = await a('commit_change', confirm(undo));
  assert.equal(restored.text, source.text);
  const delta = await b('compare_model', { from: base, base: restored.commit });
  assert.deepEqual(
    delta.changes.map((step) => step.commit),
    [first.commit, second.commit, third.commit, restored.commit],
  );
  assert.equal(delta.netChanges.length, 2);
  assert.ok(delta.netChanges.every((item) => item.status === 'restored'));
  console.log(
    'PASS separate compensations preserve independent edits and restore both targets',
  );
  return restored;
}

async function competing(a, b, writer, base) {
  const [first, second, third] = await Promise.all([
    a('review_change', {
      ...draft(base, 'width', '9'),
      requireReversible: true,
    }),
    b('review_change', {
      ...draft(base, 'height', '13'),
      requireReversible: true,
    }),
    writer('review_change', {
      ...draft(base, 'width', '10'),
      requireReversible: true,
    }),
  ]);
  const proposals = [first.proposal, second.proposal, third.proposal];
  const initial = await a('check_proposals', { onto: base, proposals });
  assert.deepEqual(
    initial.results.map((r) => r.overlapsWith),
    [[2], [], [0]],
  );
  const winner = await writer('commit_change', confirm(third));
  const args = { onto: winner.commit, proposals };
  const reports = await Promise.all([
    a('check_proposals', args),
    b('check_proposals', args),
  ]);
  assert.deepEqual(reports[0], reports[1]);
  const { results } = reports[0];
  assert.deepEqual(
    results.map((r) => r.status),
    ['conflict', 'reviewable', 'matched'],
  );
  assert.equal(results[0].change.commit, winner.commit);
  assert.equal(results[2].change.commit, winner.commit);
  await writer(
    'review_proposal',
    { proposal: first.proposal, onto: winner.commit },
    /conflict/,
  );
  console.log(
    'PASS three clients agree on competing, independent and saved edits',
  );
  const reviewed = await writer('review_proposal', {
    proposal: second.proposal,
    onto: winner.commit,
  });
  assert.equal(reviewed.requireReversible, true);
  const next = await writer('commit_change', confirm(reviewed));
  const undo = await writer('review_proposal', {
    proposal: winner.reversal,
    onto: next.commit,
  });
  const kept = await writer('commit_change', confirm(undo));
  assert.equal(kept.text, source.text.replace('height = 11', 'height = 13'));
  const last = await writer('review_proposal', {
    proposal: next.reversal,
    onto: kept.commit,
  });
  const restored = await writer('commit_change', confirm(last));
  assert.equal(restored.text, source.text);
  const report = await b('check_proposals', {
    onto: restored.commit,
    proposals,
  });
  assert.deepEqual(
    report.results.map((r) => r.status),
    ['conflict', 'matchedEarlier', 'matchedEarlier'],
  );
  const history = await a('compare_model', {
    from: base,
    base: restored.commit,
  });
  assert.deepEqual(
    history.changes.map((c) => c.commit),
    [winner.commit, next.commit, kept.commit, restored.commit],
  );
  console.log(
    'PASS four verified commits preserve the independent edit and detect reuse after restoration',
  );
  return restored;
}

function verifyReadback(flag, readback) {
  const proposals = flag === '--with-proposals',
    editor = flag === '--with-editor',
    competition = flag === '--with-competition';
  if (competition || flag === '--with-reversible') {
    const reference = configuredConverter().preserveQualification
      ? 'Clover::Leaf'
      : 'Leaf';
    assert.ok(readback.text.includes('part leaf : ' + reference + ';'));
    assert.ok(readback.text.includes('width = 8;'));
    assert.ok(readback.text.includes('height = 11;'));
  } else
    assert.ok(
      proposals
        ? readback.text.includes('width = 8;') &&
            readback.text.includes('height = 16;')
        : editor
          ? readback.text.includes('width = 10;') &&
            readback.text.includes('height = 11;')
          : readback.text.includes('width = 11;') &&
            readback.text.includes('height = 13;'),
    );
}
async function teamExercise(config, directory) {
  const { checkModelTeam } = await import('./check-flexo-model-team.mjs');
  const server = await launchDrawing(config, 0);
  try {
    await seed(server.address().port);
  } finally {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
  await checkModelTeam(config, new URL(alias + '/', directory));
}
async function run(flag) {
  const competition = flag === '--with-competition';
  const editor = flag === '--with-editor';
  const proposals = flag === '--with-proposals';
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
    converter: configuredConverter(),
    library: { directory, original: { load: async () => undefined } },
    ...(views ? { viewDirectory: new URL('layouts/', directory) } : {}),
  };
  if (flag === '--with-model-team') return teamExercise(config, directory);
  const server = await launchDrawing(config, 0);
  const port = server.address().port;
  let saves = 0;
  server.on('request', (req) => {
    if (req.method === 'POST' && req.url === '/flexo-api/commit') saves++;
  });
  const clients = [];
  try {
    const { project, branch, commit } = await seed(port);
    clients.push(
      connectMcpProbe(
        port,
        views,
        proposals || competition ? 'preview' : 'write',
      ),
    );
    clients.push(
      connectMcpProbe(port, views, competition ? 'preview' : 'write'),
    );
    const [a, b] = clients.map((client) => client.call);
    const journal = checkpoint(new URL(alias + '/', directory));
    let latest, restart;
    if (competition) {
      const writer = connectMcpProbe(port, false);
      clients.push(writer);
      latest = await competing(a, b, writer.call, commit);
    } else if (proposals) {
      const reader = connectMcpProbe(port, false, 'read');
      clients.push(reader);
      ({ restored: latest, restart } = await exchange(
        a,
        b,
        reader.call,
        commit,
        journal,
      ));
    } else if (flag === '--with-reversible') {
      latest = await reversible(a, b, commit);
    } else if (editor) {
      const { mixedSessions } = await import('./check-flexo-mcp-editor.mjs');
      latest = await mixedSessions(port, a, b, commit);
    } else {
      if (views) await shareViews(a, b, commit);
      latest = await collaborate(a, b, commit);
    }
    assert.equal(saves, proposals ? 7 : editor ? 5 : 4);
    const readback = await checkout(config, project, branch);
    assert.equal(readback.commit, latest.commit);
    verifyReadback(flag, readback);
    if (restart) await checkRestart(config, readback, restart);
    assert.equal((await journal.load()).editable, latest.text);
    assert.equal(await journal.pendingChange(), undefined);
    console.log(
      'PASS final head, commit request count and checkpoint verified',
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
    (flag !== undefined &&
      ![
        '--enable-views',
        '--with-editor',
        '--with-proposals',
        '--with-reversible',
        '--with-competition',
        '--with-model-team',
      ].includes(flag))
  ) {
    console.error(
      'Requires the isolated Flexo lab, FLEXO_TOKEN and --create-synthetic-project [--enable-views|--with-editor|--with-proposals|--with-reversible|--with-competition|--with-model-team].',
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
