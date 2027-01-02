// Disposable exercise only. The caller creates both test projects and the
// service configuration. The two subprocesses never inherit Flexo credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import { createFlexoServer } from './serve-flexo.mjs';
import { readCommit, readCommitInfo } from './flexo-reader.mjs';

export function connect({ project, branch }, port, account) {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import {serveProposalMcp} from './scripts/flexo-proposal-mcp.mjs'; await serveProposalMcp(process.argv.slice(1,3),process.stdin,process.stdout,Number(process.argv[3]),process.env.FLEXO_PROPOSAL_ACCOUNT);",
      project,
      branch,
      String(port),
    ],
    {
      cwd: new URL('../', import.meta.url),
      env: account ? { FLEXO_PROPOSAL_ACCOUNT: account } : {},
      timeout: 1_500_000,
      windowsHide: true,
    },
  );
  const replies = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let next = 0;
  async function call(name, args = {}, failure = false) {
    const id = ++next;
    const params = {
      name,
      arguments: args,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    };
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }) +
        '\n',
    );
    const reply = JSON.parse((await replies.next()).value);
    assert.equal(reply.id, id);
    assert.equal(
      Boolean(reply.result.isError),
      failure,
      'Unexpected result for ' + name,
    );
    assert.doesNotMatch(
      JSON.stringify(reply),
      /Shapes|FlexoToken|package Drawing|Bearer |"ticket"/,
    );
    if (failure) return;
    return reply.result.structuredContent;
  }

  return { call, close: () => child.stdin.end() };
}

async function confirmAfterDisconnect(page, origin, button) {
  const saved = Promise.withResolvers();
  let attempts = 0;
  await page.route(origin + '/flexo-api/library/confirm', async (route) => {
    try {
      assert.equal(++attempts, 1);
      const response = await route.fetch({ timeout: 310_000, maxRetries: 0 });
      assert.equal(response.status(), 200);
      saved.resolve(await response.json());
    } catch (error) {
      saved.reject(error);
    } finally {
      await route.abort('connectionreset');
    }
  });
  const [receipt, status] = await Promise.all([
    saved.promise,
    page.waitForResponse(origin + '/flexo-api/library/status', {
      timeout: 340_000,
    }),
    button.click(),
  ]);
  assert.equal(attempts, 1);
  assert.equal(status.status(), 200);
  const recovered = await status.json();
  assert.deepEqual(recovered, receipt);
  return recovered;
}

async function confirmNormally(page, origin, button) {
  const [reply] = await Promise.all([
    page.waitForResponse(origin + '/flexo-api/library/confirm', {
      timeout: 310_000,
    }),
    button.click(),
  ]);
  assert.equal(reply.status(), 200);
  return reply.json();
}

export async function approve(
  origin,
  request,
  consumer,
  { id, undo = false, httpCredentials, author, single = false },
) {
  const browser = await chromium.launch({
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !name.startsWith('FLEXO_'),
      ),
    ),
  });
  try {
    const page = await browser.newPage({ httpCredentials });
    page.setDefaultTimeout(180_000);
    const posts = [];
    page.on('request', (req) => {
      if (req.method() === 'POST') posts.push(req);
    });
    await page.goto(origin + '/app');
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Open from Flexo').click();
    const dlg = page.getByRole('dialog');
    for (const [name, value] of [
      ['Project', request.project],
      ['Branch', request.branch],
    ]) {
      await dlg.getByRole('combobox', { name }).selectOption(value);
    }
    await dlg.getByText('1 pinned library', { exact: true }).click();
    await button('Load proposals').click();
    const inbox = dlg.getByRole('region', { name: 'Library proposals' });
    if (!undo && !single)
      await inbox.getByRole('combobox', { name: 'Proposal' }).selectOption(id);
    await inbox.getByText(id, { exact: true }).waitFor();
    if (author) await inbox.getByText(author, { exact: true }).waitFor();
    await button('Use proposal').click();
    assert.equal(
      await dlg
        .getByRole('textbox', { name: 'Candidate commit UUID' })
        .inputValue(),
      request.to,
    );
    assert.equal(posts.length, 0);
    await button('Compare commits').click();
    await button('Review library update').click();
    const confirm = button('Confirm library update');
    await confirm.waitFor();
    if (author)
      await dlg
        .getByRole('region', { name: 'Library update' })
        .getByText(author, { exact: true })
        .waitFor();
    await dlg
      .getByRole('region', { name: 'Library impact' })
      .getByText('Shapes::Triangle', { exact: true })
      .waitFor();
    await consumer.guard(request.base);
    assert.equal(posts.length, 1);
    const submit = undo ? confirmAfterDisconnect : confirmNormally;
    const { commit, ...verified } = await submit(page, origin, confirm);
    assert.deepEqual(verified, request);
    await dlg.getByText(commit, { exact: true }).waitFor();
    const expected = undo
      ? ['review', 'confirm', 'status']
      : ['review', 'confirm'];
    assert.deepEqual(
      posts.map((p) => p.url()),
      expected.map((a) => origin + '/flexo-api/library/' + a),
    );
    if (undo) assert.ok(posts[1].postData() === posts[2].postData());
    assert.ok(
      posts.every(
        (p) =>
          !p.headers().authorization ||
          (httpCredentials && p.headers().authorization.startsWith('Basic ')),
      ),
    );
    return commit;
  } finally {
    await browser.close();
  }
}

async function readChild(config, project, commit, parent) {
  const info = await readCommitInfo(config, project, commit);
  assert.equal(info.previousCommit?.['@id'], parent);
  return readCommit(config, project, commit);
}

function byId(snapshot) {
  return snapshot.elements.toSorted((a, b) => a['@id'].localeCompare(b['@id']));
}

export async function checkProposals(
  config,
  consumer,
  library,
  { base, from, broken, usage },
) {
  const { project, branch } = consumer;
  const pinTarget = { project, branch };
  const to = await library.commit(
    'package Shapes { part def Mark; part def Triangle; }',
    true,
  );
  const square = await library.commit(
    'package Shapes { part def Mark; part def Square; }',
    true,
  );
  assert.notEqual(square, to);
  const server = await createFlexoServer({ ...config, pinTarget });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const first = connect(pinTarget, port);
  const second = connect(pinTarget, port);
  try {
    const change = { base, library: library.project, from, to };
    const state = await first.call('library_state');
    assert.deepEqual(state, {
      project,
      branch,
      base,
      pins: [{ library: library.project, commit: from }],
    });
    await first.call('propose_library_change', { ...change, to: broken }, true);
    await consumer.guard(base);
    console.log(
      'PASS incompatible MCP proposal rejected before a branch change',
    );
    const alternate = { ...change, to: square };
    const [proposal, competing] = await Promise.all([
      first.call('propose_library_change', change),
      second.call('propose_library_change', alternate),
    ]);
    assert.notEqual(proposal.id, competing.id);
    assert.equal(proposal.to, to);
    assert.equal(competing.to, square);
    for (const item of [proposal, competing]) {
      assert.deepEqual(item.report.preview.direct, [project]);
      assert.equal(item.impact.lost, 0);
      assert.equal(item.base, base);
    }
    assert.deepEqual(await second.call('library_state'), state);
    console.log(
      'PASS concurrent Triangle and Square proposals have distinct IDs on one unchanged pin',
    );
    const next = await consumer.commit(
      'package Notes { part def Label; }',
      false,
      await consumer.guard(base),
    );
    const fresh = await second.call('library_state');
    assert.equal(fresh.base, next);
    assert.deepEqual(fresh.pins, state.pins);
    await second.call('propose_library_change', change, true);
    // Put Square first so the browser must explicitly select Triangle.
    const rival = await second.call('rebase_library_proposal', {
      ...alternate,
      previous: base,
      id: competing.id,
      base: next,
    });
    const rebased = await first.call('rebase_library_proposal', {
      ...change,
      previous: base,
      id: proposal.id,
      base: next,
    });
    assert.equal(
      new Set([proposal.id, competing.id, rival.id, rebased.id]).size,
      4,
    );
    assert.equal(rival.to, square);
    assert.equal(rebased.to, to);
    await consumer.guard(next);
    const before = await readChild(config, project, next, base);
    assert.ok(before.text.includes('Label'));
    console.log(
      'PASS independent Label edit preserved, stale base rejected and both proposals rebased',
    );
    const commit = await approve(
      origin,
      { project, branch, ...change, base: next, usage },
      consumer,
      { id: rebased.id },
    );
    const seen = await second.call('library_state');
    assert.deepEqual(seen, {
      project,
      branch,
      base: commit,
      pins: [{ library: library.project, commit: to }],
    });
    const after = await readChild(config, project, commit, next);
    assert.equal(after.text, before.text);
    const unrelated = (s) => byId(s).filter((e) => e['@id'] !== usage);
    assert.deepEqual(unrelated(before), unrelated(after));
    console.log(
      'PASS browser approval changed exactly the selected binding and retained independent edits',
    );
    await second.call(
      'rebase_library_proposal',
      { ...alternate, id: rival.id, previous: next, base: commit },
      true,
    );
    await consumer.guard(commit);
    console.log('PASS Square cannot rebase over confirmed Triangle');
    const reverse = {
      base: commit,
      library: change.library,
      from: to,
      to: from,
    };
    const undo = await second.call('propose_library_change', reverse);
    assert.notEqual(undo.id, rival.id);
    await consumer.guard(commit);
    const restored = await approve(
      origin,
      { project, branch, ...reverse, usage },
      consumer,
      { id: undo.id, undo: true },
    );
    await consumer.guard(restored);
    assert.deepEqual(await first.call('library_state'), {
      ...state,
      base: restored,
    });
    const final = await readChild(config, project, restored, commit);
    assert.equal(final.text, before.text);
    assert.deepEqual(byId(final), byId(before));
    console.log(
      'PASS reviewed undo restored the pin and Label in one child commit, lost receipt recovered without replay',
    );
  } finally {
    first.close();
    second.close();
    server.closeAllConnections();
    server.close();
  }
}
