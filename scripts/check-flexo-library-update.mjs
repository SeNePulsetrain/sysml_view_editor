// Called only by the disposable two-project exercise after the original
// read-only, competition and history checks. No external project inputs.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from '@playwright/test';
import { createFlexoServer } from './serve-flexo.mjs';
import { readCommit, readCommitInfo } from './flexo-reader.mjs';
import { checkoutWithLibraries } from './flexo-project-usage.mjs';

async function send(origin, action, body, status) {
  const reply = await fetch(origin + '/flexo-api/library/' + action, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(310_000),
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'X-Flexo-Client': 'editor',
    },
    body: JSON.stringify(body),
  });
  assert.equal(
    reply.status,
    status,
    'Unexpected ' + action + ' status ' + reply.status,
  );
  return reply.json();
}

async function browserUpdate(origin, change, usage, consumer) {
  const browser = await chromium.launch({
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !name.startsWith('FLEXO_'),
      ),
    ),
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(175_000);
    const posts = [];
    page.on('request', (req) => {
      if (req.method() === 'POST') posts.push(req);
    });
    await page.goto(origin + '/app');
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Open from Flexo').click();
    const dlg = page.getByRole('dialog');
    await dlg
      .getByRole('combobox', { name: 'Project' })
      .selectOption(change.project);
    await dlg
      .getByRole('combobox', { name: 'Branch' })
      .selectOption(change.branch);
    await dlg.getByText('1 pinned library', { exact: true }).click();
    await dlg.getByText(change.from, { exact: true }).waitFor();
    await dlg
      .getByRole('textbox', { name: 'Candidate commit UUID' })
      .fill(change.to);
    await button('Compare commits').click();
    await button('Review library update').click();
    await button('Confirm library update').waitFor();
    await consumer.guard(change.base);
    assert.equal(posts.length, 1);
    const cancelled = page.waitForResponse(
      origin + '/flexo-api/library/cancel',
    );
    await button('Cancel review').click();
    const response = await cancelled;
    assert.equal(response.status(), 200);
    assert.deepEqual(await response.json(), { cancelled: true });
    await send(origin, 'confirm', posts[1].postDataJSON(), 409);
    await consumer.guard(change.base);
    console.log(
      'PASS cancellation revoked the browser ticket and left the branch unchanged',
    );
    await button('Compare commits').click();
    await button('Review library update').click();
    await button('Confirm library update').waitFor();
    const reply = page.waitForResponse(origin + '/flexo-api/library/confirm', {
      timeout: 310_000,
    });
    await button('Confirm library update').click();
    const result = await reply;
    assert.equal(result.status(), 200);
    const { commit, ...verified } = await result.json();
    assert.deepEqual(verified, { ...change, usage });
    assert.notEqual(commit, change.base);
    await dlg.getByText(commit, { exact: true }).waitFor();
    await button('Reload branch').click();
    await button('Open local copy').waitFor();
    await dlg.getByText('1 pinned library', { exact: true }).waitFor();
    const selected = dlg.getByText(change.to, { exact: true });
    if (!(await selected.isVisible()))
      await dlg.getByText('1 pinned library', { exact: true }).click();
    await selected.waitFor();
    assert.deepEqual(
      posts.map((p) => p.url()),
      ['review', 'cancel', 'review', 'confirm'].map(
        (a) => origin + '/flexo-api/library/' + a,
      ),
    );
    assert.ok(posts.every((p) => !p.headers().authorization));
    const replay = posts[3].postDataJSON();
    await send(origin, 'confirm', replay, 409);
    await consumer.guard(commit);
    return commit;
  } finally {
    await browser.close();
  }
}

export async function verifyUpdate(config, consumer, change, broken, usage) {
  const { project, branch, base, from, to } = change;
  const server = await createFlexoServer({
    ...config,
    pinTarget: { project, branch },
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const before = await readCommit(config, project, base);
    await send(origin, 'review', { ...change, to: broken }, 422);
    await consumer.guard(base);
    console.log(
      'PASS broken library refused by the writer before any branch change',
    );
    const commit = await browserUpdate(origin, change, usage, consumer);
    const upgraded = await checkoutWithLibraries(config, project, branch);
    assert.equal(upgraded.commit, commit);
    assert.equal(upgraded.dependencies.libraries[0].commit, to);
    console.log(
      'PASS reviewed browser update, fresh checkout and stale ticket rejection',
    );
    const reverse = { ...change, base: commit, from: to, to: from };
    const approved = await send(origin, 'review', reverse, 200);
    assert.equal(approved.usage, usage);
    const request = { ...reverse, ticket: approved.ticket };
    const [one, two] = await Promise.all(
      [0, 1].map(async () => {
        const response = await fetch(origin + '/flexo-api/library/confirm', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(310_000),
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            'X-Flexo-Client': 'editor',
          },
          body: JSON.stringify(request),
        });
        return { status: response.status, body: await response.json() };
      }),
    );
    assert.deepEqual([one.status, two.status].sort(), [200, 409]);
    const result = one.status === 200 ? one.body : two.body;
    const { commit: restored, ...receipt } = result;
    assert.deepEqual(receipt, { ...reverse, usage });
    await consumer.guard(restored);
    const info = await readCommitInfo(config, project, restored);
    assert.equal(info.previousCommit?.['@id'], commit);
    const after = await readCommit(config, project, restored);
    assert.deepEqual(after, { ...before, commit: restored });
    console.log(
      'PASS competing confirmations yielded one compensating commit and restored all consumer data',
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
