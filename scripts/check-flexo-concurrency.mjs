// Opt-in live exercise. Create a fresh disposable project and never accept
// an existing project, destination, model file or checkpoint as input.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDrawing, launchDrawing } from './serve-drawing.mjs';
import { checkpoint } from './flexo-checkpoint.mjs';
import { localConverter } from './flexo-convert.mjs';
import { checkout } from './flexo-reader.mjs';
import { inspectImport } from '../src/lib/workbench/entry/import-source.ts';

const config = {
  endpoint: 'http://127.0.0.1:8183',
  token: process.env.FLEXO_TOKEN,
  structure: true,
  imports: true,
  size: 10,
  converter: localConverter,
};
const source = inspectImport(
  'package Orchard { part def Plot { part apple : Orchard::Tree; attribute width = 8; } part def Tree; }',
);
const nativeFetch = globalThis.fetch;
async function seed(directory) {
  assert.ok(source.ok);
  const server = await launchDrawing(
    {
      ...config,
      library: { directory, original: { load: async () => undefined } },
    },
    0,
  );
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    async function send(action, body) {
      const result = await nativeFetch(origin + '/flexo-api/import/' + action, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'X-Flexo-Client': 'editor',
        },
        body: JSON.stringify(body),
        redirect: 'error',
      });
      assert.equal(result.status, 200, action);
      return result.json();
    }
    const { ticket } = await send('review', {
      alias: 'race',
      text: source.text,
    });
    const receipt = await send('confirm', { ticket });
    const saved = await checkpoint(new URL('race/', directory)).load();
    assert.equal(saved.project, receipt.project);
    assert.equal(saved.commit, receipt.commit);
    return saved;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function writer(directory, saved, value) {
  const journal = checkpoint(new URL('writer-' + value + '/', directory));
  await journal.save(saved);
  const session = await createDrawing({ ...config, journal });
  const { project, branch, commit } = saved;
  const text = saved.editable.replace(/width = \d+/, 'width = ' + value);
  assert.notEqual(text, saved.editable);
  const { ticket } = await session.review({ project, branch, commit, text });
  return {
    journal,
    session,
    ticket,
    text,
    confirm: () => session.confirm({ ticket }),
  };
}

async function compete(directory, saved) {
  const first = await writer(directory, saved, 11);
  const second = await writer(directory, saved, 12);
  const late = await writer(directory, saved, 13);
  const ready = Promise.withResolvers();
  let posts = 0;
  const responses = [];
  // Hold the first real POST until both writers have finished local checks.
  globalThis.fetch = async (url, options) => {
    if (
      options?.method !== 'POST' ||
      !String(url).startsWith(config.endpoint + '/projects/')
    )
      return nativeFetch(url, options);
    assert.equal(options.headers['If-Match'], saved.tag);
    if (++posts === 2) ready.resolve();
    await ready.promise;
    const response = await nativeFetch(url, options);
    responses.push(response.status);
    return response;
  };
  try {
    const clients = [first, second];
    const results = await Promise.allSettled(clients.map((w) => w.confirm()));
    console.log('Concurrent commit responses', responses);
    assert.equal(posts, 2);
    const rejection = responses.find((s) => s === 409 || s === 412);
    assert.ok(rejection);
    assert.equal(responses.filter((s) => s >= 200 && s < 300).length, 1);
    const index = results.findIndex((r) => r.status === 'fulfilled');
    assert.ok(index >= 0);
    const winner = clients[index],
      loser = clients[1 - index];
    assert.equal(results[1 - index].reason.status, rejection);
    const actual = await checkout(config, saved.project, saved.branch);
    assert.equal(actual.commit, results[index].value.commit);
    assert.equal((await winner.journal.load()).editable, winner.text);
    assert.deepEqual(await loser.journal.load(), saved);
    assert.equal(await loser.journal.pendingChange(), undefined);
    await assert.rejects(loser.confirm(), { status: rejection });
    console.log(
      'PASS one direct successor, unchanged losing checkpoint, replay blocked',
    );
    await assert.rejects(late.confirm(), { status: 412 });
    assert.equal(posts, 2, 'A known stale review must not send another POST');
    assert.deepEqual(await late.journal.load(), saved);
    assert.equal(await late.journal.pendingChange(), undefined);
    assert.equal(
      (await checkout(config, saved.project, saved.branch)).commit,
      actual.commit,
    );
    console.log('PASS stale review stopped before transmission');
    return { winner: await winner.journal.load(), loser, late };
  } finally {
    globalThis.fetch = nativeFetch;
  }
}
async function resolveCompetition(saved, { winner, loser, late }) {
  const { project, branch } = saved;
  const request = {
    project,
    branch,
    base: saved.commit,
    commit: winner.commit,
  };
  let posts = 0;
  globalThis.fetch = async (url, options) => {
    if (
      options?.method === 'POST' &&
      String(url).startsWith(config.endpoint + '/projects/')
    ) {
      assert.equal(options.headers['If-Match'], winner.tag);
      posts++;
    }
    return nativeFetch(url, options);
  };
  try {
    const preview = await loser.session.checkTransfer({
      ...request,
      ticket: loser.ticket,
    });
    const stale = await late.session.checkTransfer({
      ...request,
      ticket: late.ticket,
    });
    assert.deepEqual(preview.transfer, { kind: 'conflict', text: loser.text });
    assert.equal(preview.text, winner.editable);
    assert.deepEqual(await loser.journal.load(), saved);
    const accept = { project, branch, ticket: preview.ticket };
    await loser.session.acceptTransfer(accept);
    await assert.rejects(loser.session.acceptTransfer(accept), { status: 409 });
    assert.deepEqual(await loser.journal.load(), winner);
    await assert.rejects(loser.confirm(), { status: 409 });
    const fresh = await loser.session.review({
      project,
      branch,
      commit: winner.commit,
      text: preview.transfer.text,
    });
    assert.notEqual(fresh.ticket, loser.ticket);
    assert.equal(posts, 0, 'Checking and adopting a transfer must not publish');
    const receipt = await loser.session.confirm({ ticket: fresh.ticket });
    assert.notEqual(receipt.commit, winner.commit);
    assert.equal(posts, 1);
    console.log(
      'PASS one explicit re-review against the current tag, exactly one POST',
    );
    await assert.rejects(
      late.session.acceptTransfer({ project, branch, ticket: stale.ticket }),
      { status: 409 },
    );
    assert.deepEqual(await late.journal.load(), saved);
    assert.equal(await late.journal.pendingChange(), undefined);
    const current = await loser.journal.load();
    assert.equal(current.editable, loser.text);
    assert.equal(current.commit, receipt.commit);
    await createDrawing({ ...config, journal: loser.journal });
    const subsequent = await late.session.checkTransfer({
      ...request,
      commit: receipt.commit,
      ticket: late.ticket,
    });
    assert.deepEqual(subsequent.intermediate, [
      { commit: winner.commit, text: winner.editable },
    ]);
    assert.deepEqual(subsequent.transfer, {
      kind: 'conflict',
      text: late.text,
    });
    await late.session.acceptTransfer({
      project,
      branch,
      ticket: subsequent.ticket,
    });
    assert.deepEqual(await late.journal.load(), current);
    await createDrawing({ ...config, journal: late.journal });
    assert.equal(posts, 1);
    console.log(
      'PASS verified two intervening changes, adopted only the latest checkpoint without a write',
    );
    assert.equal(posts, 1);
    console.log(
      'PASS another advance blocks adoption, verified winning checkpoint reopens',
    );
    return current;
  } finally {
    globalThis.fetch = nativeFetch;
  }
}

async function delayedSave(directory, saved) {
  const { journal, text, confirm } = await writer(directory, saved, 14);
  const reopen = () => createDrawing({ ...config, journal });
  let posts = 0,
    accepted = false;
  globalThis.fetch = async (url, options) => {
    if (
      options?.method !== 'POST' ||
      !String(url).startsWith(config.endpoint + '/projects/')
    )
      return nativeFetch(url, options);
    posts++;
    const pending = await journal.pendingChange();
    assert.equal(pending.text, text);
    await assert.rejects(reopen());
    assert.deepEqual(await journal.pendingChange(), pending);
    assert.deepEqual(await journal.load(), saved);
    const response = await nativeFetch(url, options);
    accepted = response.ok;
    await response.body?.cancel();
    throw new Error('Simulate a lost reply after commit');
  };
  try {
    await assert.rejects(confirm(), { status: 502 });
    assert.ok(accepted);
    await assert.rejects(confirm(), { status: 502 });
    const pending = await journal.pendingChange();
    const other = checkpoint(new URL('same-edit/', directory));
    await other.save(saved);
    const duplicate = await other.beginChange(saved, pending);
    assert.notEqual(pending.attempt, duplicate.attempt);
    await assert.rejects(createDrawing({ ...config, journal: other }));
    assert.deepEqual(await other.pendingChange(), duplicate);
    assert.deepEqual(await other.load(), saved);
    await reopen();
    const next = await journal.load();
    assert.equal(next.editable, text);
    assert.equal(
      next.commit,
      (await checkout(config, saved.project, saved.branch)).commit,
    );
    assert.equal(await journal.pendingChange(), undefined);
    assert.equal(posts, 1);
    console.log(
      'PASS restart during a save, lost reply, identical foreign edit rejected, no replay',
    );
  } finally {
    globalThis.fetch = nativeFetch;
  }
}

async function reviewOnRestart(directory, saved, current) {
  const journal = checkpoint(new URL('race/', directory));
  const { project, branch } = saved;
  let writes = 0;
  globalThis.fetch = async (url, options) => {
    if (
      options?.method === 'POST' &&
      String(url).startsWith(config.endpoint + '/projects/')
    )
      writes++;
    return nativeFetch(url, options);
  };
  try {
    const resumed = await createDrawing({ ...config, journal });
    const latest = await checkout(config, project, branch);
    assert.equal(latest.commit, current.commit);
    assert.equal(resumed.editableSource(latest), undefined);
    const preview = resumed.checkpointReview(latest);
    assert.equal(preview.previous.length, 2);
    assert.deepEqual(preview.previous[0], {
      commit: saved.commit,
      text: saved.editable,
    });
    assert.equal(preview.text, current.editable);
    await assert.rejects(
      resumed.review({
        project,
        branch,
        commit: latest.commit,
        text: current.editable,
      }),
      { status: 409 },
    );
    assert.deepEqual(await journal.load(), saved);
    const ticket = preview.ticket;
    const receipt = await resumed.acceptTransfer({ project, branch, ticket });
    assert.deepEqual(receipt, {
      project,
      branch,
      ticket,
      commit: latest.commit,
    });
    assert.deepEqual(await journal.load(), current);
    assert.equal(resumed.editableSource(latest), current.editable);
    await assert.rejects(resumed.acceptTransfer({ project, branch, ticket }), {
      status: 409,
    });
    const reopened = await createDrawing({ ...config, journal });
    assert.equal(reopened.editableSource(latest), current.editable);
    assert.equal(writes, 0);
    console.log(
      'PASS restart with a stale checkpoint, explicit review and local update only',
    );
  } finally {
    globalThis.fetch = nativeFetch;
  }
}

async function run() {
  assert.ok(config.token, 'Set FLEXO_TOKEN for the isolated local lab');
  const sandbox = new URL('../sandbox/', import.meta.url);
  await mkdir(sandbox, { recursive: true });
  const directory = pathToFileURL(
    (await mkdtemp(new URL('concurrency-', sandbox))) + sep,
  );
  const saved = await seed(directory);
  const race = await compete(directory, saved);
  const current = await resolveCompetition(saved, race);
  await reviewOnRestart(directory, saved, current);
  await delayedSave(directory, current);
}
if (import.meta.main) await run();
